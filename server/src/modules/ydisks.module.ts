import {
  Controller, Get, Post, Query, Body, Injectable, Module, OnModuleInit, OnModuleDestroy, HttpException,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { XyOrder, Product, DeliveryConfig, BasicConfig } from '../database/entities';
import { PanService, PanModule } from './pan.module';
import { withDbTransaction } from '../common/tx-lock';
import { Public } from '../common/index';
import { EngineService, EngineModule } from './engine.module';
import { PushService, PushModule } from './push.module';
import { LogService, LogModule } from './log.service';
import { ComplianceService, ComplianceModule } from './compliance.module';

/**
 * Ydisks 真实数据同步（方案 A）——把 Ydisks 托管的真实商品/订单同步进 yidian：
 *  - 链路：yidian → xy webui 通用代理 /api/yd/* → Ydisks（凭据只留 xy，符合整合方案原则）
 *  - 订单同步（60s）：GET /api/yd/orders 翻页 → upsert xy_order；新订单写通知日志
 *  - 商品同步（5min）：GET /api/yd/items → upsert product（executor 标 'ydisks' 托管）
 *  - Mode A 隔离不变：同步进来的商品/订单不触发 yidian 发货引擎
 */
const ORDER_INTERVAL = 10_000;  // 差距#1 补齐：60s→10s 准实时（Ydisks 本地读，便宜）
const ITEM_INTERVAL = 10 * 3600_000;

/** Ydisks 订单状态 → yidian 状态机 */
const STATUS_MAP: Record<string, number> = {
  pending: 1, paid: 1, buyer_paid: 1,          // 待发货
  shipped: 2,                                   // 待收货(已发货)
  completed: 3, finished: 3, success: 3,        // 交易完成
};

@Injectable()
export class YdisksService implements OnModuleInit, OnModuleDestroy {
  private orderTimer: any = null;
  private itemTimer: any = null;
  private running = false;
  private lastSyncAlertAt = 0;
  private itemSync: Promise<{ synced: number }> | null = null;
  private nickSync: Promise<number> | null = null;
  private lastNickSyncAt = 0;
  private lastMtopNickSyncAt = 0;

  stats: any = {
    enabled: true,
    last_order_sync: null,
    last_item_sync: null,
    new_orders_total: 0,
    orders_synced: 0,
    items_synced: 0,
    item_source: null,          // 商品同步数据源：mtop全量 / 引擎(不完整)
    item_source_note: null,
    archive_synced: 0,      // xy 上架档案（含真实发货文案）同步数
    last_error: null,
  };

  constructor(
    @InjectRepository(XyOrder) private orderRepo: Repository<XyOrder>,
    @InjectRepository(Product) private productRepo: Repository<Product>,
    @InjectRepository(DeliveryConfig) private cfgRepo: Repository<DeliveryConfig>,
    @InjectRepository(BasicConfig) private basicRepo: Repository<BasicConfig>,
    private pan: PanService,
    private logs: LogService,
    private engine: EngineService,
    private push: PushService,
    private compliance: ComplianceService,
  ) {}

  onModuleInit() {
    this.orderTimer = setInterval(() => this.syncOrders().catch(() => {}), ORDER_INTERVAL);
    this.itemTimer = setInterval(() => this.syncItems().catch(() => {}), ITEM_INTERVAL);
    // 启动 8 秒后先跑一轮（避开启动峰值）
    setTimeout(() => { this.syncOrders().catch(() => {}); this.syncItems().catch(() => {}); }, 8_000);
    console.log(`[yidian] Ydisks 真实数据同步已启动（订单 ${ORDER_INTERVAL / 1000}s / 商品 ${ITEM_INTERVAL / 3600_000}h）`);
  }

  onModuleDestroy() {
    if (this.orderTimer) clearInterval(this.orderTimer);
    if (this.itemTimer) clearInterval(this.itemTimer);
  }

  /* ---------- 订单同步 ---------- */
  async syncOrders(): Promise<{ synced: number; fresh: number }> {
    if (this.running) return { synced: 0, fresh: 0 };
    this.running = true;
    let synced = 0, fresh = 0;
    try {
      // 完整翻页拉取（每页 20）。旧实现固定 15 页，超过 300 单后最早的订单永远无法同步。
      // 页数上限只作失控保护；未确认拉全时明确记录为不完整，绝不静默当作全量。
      const PAGE_SIZE = 20;
      const MAX_PAGES = Math.max(1, Number(process.env.YDISKS_ORDER_MAX_PAGES || 500));
      const byId = new Map<string, any>();
      let engineTotal: number | null = null;
      let complete = false;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const d: any = await this.pan.callXy('get', `/api/yd/orders?page=${page}&page_size=${PAGE_SIZE}`);
        if (!d || typeof d !== 'object' || !Array.isArray(d.data)) {
          throw new Error(`订单同步第 ${page} 页响应格式异常`);
        }
        if (d.total !== undefined && d.total !== null) {
          const total = Number(d.total);
          if (!Number.isFinite(total) || total < 0) throw new Error(`订单同步第 ${page} 页 total 非法`);
          if (engineTotal === null || total > engineTotal) engineTotal = total;
        }
        const list = d.data as any[];
        let freshOnPage = 0;
        for (const o of list) {
          const id = String(o?.order_id || o?.orderId || '');
          if (!id) continue;
          if (!byId.has(id)) { byId.set(id, o); freshOnPage++; }
        }
        if (engineTotal !== null && byId.size >= engineTotal) { complete = true; break; }
        if (list.length === 0) { complete = engineTotal === null || byId.size >= engineTotal; break; }
        if (list.length < PAGE_SIZE) { complete = engineTotal === null || byId.size >= engineTotal; break; }
        if (freshOnPage === 0) throw new Error(`订单同步第 ${page} 页无进展，疑似分页参数被忽略`);
        if (page === MAX_PAGES) break;
        if (engineTotal === null && list.length >= PAGE_SIZE) continue;
      }
      const all = Array.from(byId.values());
      if (!complete || (engineTotal !== null && all.length < engineTotal)) {
        const msg = `引擎订单至少 ${engineTotal ?? '未知'} 单，本次仅拉取 ${all.length} 单（页数上限 ${MAX_PAGES} 或分页不一致）；较早订单可能未同步`;
        if (Date.now() - this.lastSyncAlertAt > 3600_000) {
          this.lastSyncAlertAt = Date.now();
          await this.logs.add('系统', '⚠ 订单同步不完整', 0, msg);
          this.push.send('⚠ 订单同步不完整', msg).catch(() => {});
        }
      }
      for (const o of all) {
        const orderId = String(o.order_id || o.orderId || '');
        if (!orderId) continue;
        // 部分列查询须带上守卫逻辑用到的列:
        // - orderStatus: 状态前进判定(P1)需要真实库值; 不加载则判定恒 false——
        //   存量单状态从不前进, 且下 sendTime 兜底每轮把已发货单擦成 null。
        // - sendTime/payTime 要保留库值；刻意不加载 buyerNick，避免 save 写回旧昵称。
        const exists = await this.orderRepo.findOne({ where: { orderId },
          select: ['orderId', 'beizu', 'orderStatus', 'buyerUid', 'sendTime', 'payTime', 'createTime', 'isBargain'] });
        const st = STATUS_MAP[String(o.order_status || o.status || '').toLowerCase()];
        const created = o.created_at ? String(o.created_at) : null;
        if (!exists) fresh += 1;
        const row = exists || this.orderRepo.create({ orderId });
        // 审查修复(P2): repository.create() 不应用列默认值——新单 orderStatus=undefined，
        // 状态前进判定(1 > undefined)恒 false，新单曾落库 0(待付款)；
        // 而 Mode B 钩子要求 orderStatus===1 → 新真实订单的自动发货曾永不触发（下轮
        // 同步状态才修正为 1，但钩子只在 !exists 时调用）。新单先归 0 再参与比较。
        // (exists 行经上方 select 已带真实 orderStatus, 不会误归 0 覆盖已发货状态。)
        if (row.orderStatus == null) row.orderStatus = 0;
        row.goodsId = String(o.item_id || row.goodsId || '');
        row.title = String(o.item_title || o.title || row.title || '');
        row.buyerUid = String(o.buyer_id || row.buyerUid || '');
        // 昵称由独立任务条件更新；订单状态 upsert 不应覆盖其并发结果。
        if (!exists) row.buyerNick = row.buyerUid;
        row.buyerName = String(o.receiver_name || row.buyerName || '');
        row.buyerPhone = String(o.receiver_phone || row.buyerPhone || '');
        row.buyerAddress = String(o.receiver_address || row.buyerAddress || '');
        row.money = Number(parseFloat(String(o.amount ?? row.money ?? 0)) || 0);
        row.pay = row.money;
        row.totalNum = Number(o.quantity ?? row.totalNum ?? 1) || 1;
        row.skuZhi = String(o.spec_value || o.spec_name || row.skuZhi || '');
        // 审查修复(P1): 平台滞后状态不得回退本地已推进的状态——
        // 曾致"已发货(2)/已收货(3)被滞后同步打回待发货(1)→运营人工补发=双发"。
        // 4(黑名单关单)是本地终态永不被平台覆盖; 其余只允许状态前进。
        if (st !== undefined) {
          if (row.orderStatus === 4) { /* 本地关单终态，保持 */ }
          else if (st > row.orderStatus || row.orderStatus <= 1) row.orderStatus = st;
        }
        row.isBargain = Number(o.is_bargain) ? 1 : (row.isBargain || 0);
        row.isReal = 1;  // 同步来源即真实订单
        // 账号归属以引擎返回的 cookie_id 为准；只有源缺失时才保留旧值/回退。
        row.shopNick = String(o.cookie_id || row.shopNick || 'ydisks');
        row.createTime = created || row.createTime;
        row.sendTime = row.sendTime || (row.orderStatus >= 2 ? (o.updated_at || created) : null);
        row.payTime = row.payTime || created;
        await this.orderRepo.save(row);
        synced += 1;
        // 新真实订单 → 通知日志（统计台/操作日志可见）
        if (!exists) {
          await this.logs.add('订单执行', `📦 真实订单 ${orderId.slice(-6)} ¥${row.money}「${row.title.slice(0, 24)}」`, 1,
            `买家 ${row.buyerUid} 数量 ${row.totalNum}${row.isBargain ? '（小刀单）' : ''}`);
          this.push.send('📦 新订单 ¥' + row.money, `「${row.title.slice(0, 30)}」×${row.totalNum}${row.isBargain ? '（小刀单）' : ''}`).catch(() => {});
          // Mode B 钩子：executor='yidian' 的商品由本引擎接管发货（SIM 守卫/live 开关在 shipReal 内）
          try {
            const cfg = await this.cfgRepo.findOne({ where: { goodsId: row.goodsId } });
            if (cfg?.executor === 'yidian' && row.orderStatus === 1) {
              const r = await this.engine.shipReal(orderId);
              await this.logs.add('自动发货', `Mode B 自动执行订单 ${orderId.slice(-6)}：${r.ok ? (r.drill ? '[演练]完成' : '已真实发货') : '失败-' + (r.reason || '')}`, r.ok ? 1 : 0);
              if (!r.ok) this.push.send('⚠️ 自动发货失败', `订单 ...${orderId.slice(-6)}：${r.reason || '未知原因'}，请人工处理`).catch(() => {});
            }
          } catch (e: any) {
            await this.logs.add('自动发货', `Mode B 执行异常 ${orderId.slice(-6)}：${String(e?.message || e).slice(0, 100)}`, 0);
          }
        }
      }
      // 昵称补全是低优先级慢 IO，不阻塞订单轮询；本轮先完成订单入库/发货。
      this.scheduleNickEnrichment();
      this.stats.last_order_sync = new Date().toISOString();
      this.stats.orders_synced = synced;
      this.stats.new_orders_total += fresh;
      this.stats.last_error = null;
      if (fresh > 0) {
        // 自适应加速：发现新单后 1.5s 立即复查（连单场景缩短 Mode B 响应）
        // 审查修复(P1): 原条件 !this.running 在 running=true 的 try 块内恒假(死代码)；
        // 移除该条件——syncOrders 入口的 running 守卫已防重入。
        setTimeout(() => this.syncOrders().catch(() => {}), 1_500);
      }
      return { synced, fresh };
    } catch (e: any) {
      // xy/Ydisks 离线属常态（用户没开），静默记录不刷屏
      this.stats.last_error = String(e?.message || e).slice(0, 120);
      return { synced, fresh };
    } finally {
      this.running = false;
    }
  }

  /* ---------- xy 上架档案同步（2026-11 新增） ----------
     源：GET /api/items?limit=0（shelf/items.json，xy 控制台上架流水线维护）
     提供 yidian 侧缺的深度信息：真实发货文案 delivery_text（含夸克链接）、
     分享链接、库存 quantity、免拼价 knife_price、无货标记 nocargo。
     覆盖规则保守：发货文案只在「空或占位（不含 http 链接的短文本）」时替换，
     已在 yidian 配置过真实链接的商品绝不覆盖。 */
  private async syncShelfArchive(): Promise<{ synced: number }> {
    try {
      const list: any = await this.pan.callXy('get', '/api/items?limit=0', undefined, 30_000);
      if (list?.error || list?.success === false) throw new Error('上架档案接口返回失败');
      const arr = Array.isArray(list) ? list : (Array.isArray(list?.items) ? list.items : Array.isArray(list?.data) ? list.data : null);
      if (!arr) throw new Error('上架档案响应不是商品数组');
      let n = 0;
      for (const it of arr) {
        const goodsId = String(it.item_id || '');
        if (!goodsId || goodsId.startsWith('L')) continue;
        const deliveryText = String(it.delivery_text || '');
        // 2026-11-19 对齐修复：档案只是「在售商品的补充信息源」，绝不新建商品——
        // 档案里 45 个引擎已不存在的旧品（已删/已卖完）曾因此混入，数量与闲鱼在售对不上。
        // 商品行的唯一来源 = 引擎在售同步（/api/yd/items）。
        const p = await this.productRepo.findOne({ where: { goodsId } });
        if (!p) continue;
        p.storeName = String(it.title || it.name || p.storeName || goodsId);
        if (it.description) p.storeInfo = String(it.description);
        if (it.created) p.publishTime = String(it.created).slice(0, 19);   // 上架时间：xy 档案 created
        p.nickId = String(it.cookie_id || p.nickId || 'ydisks');
        const price = Number(it.price) || 0;
        if (price > 0) p.price = price;
        if (it.quantity !== undefined && it.quantity !== null && it.quantity !== '') {
          p.quan = Math.max(0, Number(it.quantity) || 0);
        } else if (p.isVirtual === 1 && !p.quan) {
          p.quan = 1;   // 虚拟资料可无限卖：档案无量时默认可售 1，避免库存列显示 0 造成"售罄"错觉
        }
        // 档案同步: knife_price 字段存在(含 0)就无条件覆盖——只升不降会让已取消的小刀价
        // 在下轮同步复活，叠加自动接受把本该失败的小刀单按过期价放行；字段缺省才保留本地值
        if (it.knife_price !== undefined && it.knife_price !== null && it.knife_price !== '') {
          const kp = Number(it.knife_price) || 0;
          p.grouponPrice = kp > 0 ? kp : null;   // 0/null = 已取消 → 清空，与手动设置null同语义
        }
        // xy 档案只是补充信息源，nocargo 可能过期，不能据此覆盖平台在售状态。
        await this.productRepo.save(p);

        let cfg = await this.cfgRepo.findOne({ where: { goodsId } });
        const isPlaceholder = !cfg?.wpTxt || (!String(cfg.wpTxt).includes('http') && String(cfg.wpTxt).length < 60);
        if (!cfg) {
          cfg = this.cfgRepo.create({ goodsId, nickId: p.nickId, diskType: 1, executor: 'ydisks' });
          cfg.wpTxt = deliveryText;
        } else if (deliveryText && isPlaceholder) {
          cfg.wpTxt = deliveryText;   // 占位 → 真实文案（含链接）；已配真实链接的不动
        }
        if (cfg.diskType !== 0 && it.share_url) cfg.shareUrl = String(it.share_url);
        await this.cfgRepo.save(cfg);
        n++;
      }
      this.stats.archive_synced = n;
      return { synced: n };
    } catch (e: any) {
      this.stats.last_error = `档案同步: ${String(e?.message || e).slice(0, 100)}`;
      return { synced: 0 };
    }
  }

  /* ---------- 买家昵称补全 ----------
     主源(2026-11-28)：引擎 SQLite chat_sessions（buyer_id→buyer_name）——买家收过发货消息
     就有会话记录，本地直读不依赖 mtop 网页会话登录（旧 mtop 源因网页会话长期未登录
     从未生效，订单列表买家列一直是数字 ID）。
     兜底：mtop merchant.sold.get（网页会话可用时补充最新 60 单）。 */
  private nickFromEngineSessions(): Map<string, string> {
    const m = new Map<string, string>();
    try {
      const Database = require('better-sqlite3');
      const db = new Database(process.env.ENGINE_DB || '/var/lib/ydisks-xianyu-helper/data/xianyu_data.db', { readonly: true });
      try {
        // 源1: 会话表 buyer_name(部分会话有)
        const rows: any[] = db.prepare(
          `SELECT buyer_id, buyer_name FROM chat_sessions
           WHERE buyer_id != '' AND buyer_name != ''
           ORDER BY updated_at ASC`).all();   // 升序: 同 buyer 多会话取最新名
        for (const r of rows) m.set(String(r.buyer_id), String(r.buyer_name));
        // 源2: 买家主动发来的消息 sender_name(收货后回话的买家)
        const msgs: any[] = db.prepare(
          `SELECT sender_id, sender_name FROM chat_messages
           WHERE direction = 'incoming' AND sender_id != '' AND sender_name != ''
           ORDER BY created_at ASC`).all();
        for (const r of msgs) m.set(String(r.sender_id), String(r.sender_name));
      } finally { db.close(); }
    } catch { /* 引擎库不可读 → 空 Map, 走 mtop 兜底 */ }
    return m;
  }

  private scheduleNickEnrichment(): void {
    // 昵称是低优先级补充信息：订单轮询每 10 秒触发，但最多每 60 秒跑一次且只允许单飞。
    if (this.nickSync || Date.now() - this.lastNickSyncAt < 60_000) return;
    this.lastNickSyncAt = Date.now();
    this.nickSync = this.enrichBuyerNicks().then(n => {
      this.stats.nick_sync_error = null;
      return n;
    }).catch((e: any) => {
      this.stats.nick_sync_error = String(e?.message || e).slice(0, 100);
      return 0;
    }).finally(() => { this.nickSync = null; });
  }

  private async fillBuyerNick(order: Pick<XyOrder, 'orderId' | 'buyerUid'>, nick?: string): Promise<boolean> {
    const { orderId, buyerUid } = order;
    if (!buyerUid || !nick?.trim() || nick === buyerUid) return false;
    const result = await this.orderRepo.createQueryBuilder().update(XyOrder)
      .set({ buyerNick: nick }).where('orderId = :orderId AND buyerUid = :buyerUid AND isReal = 1', { orderId, buyerUid })
      .andWhere("(buyerNick IS NULL OR buyerNick = :buyerUid OR buyerNick = '')").execute();
    return !!result.affected;
  }

  private async enrichBuyerNicks(): Promise<number> {
    const needFix = await this.orderRepo.createQueryBuilder('o')
      .select(['o.orderId', 'o.buyerUid'])
      .where("(o.buyerNick = o.buyerUid OR o.buyerNick IS NULL OR o.buyerNick = '')")
      .andWhere("o.isReal = 1 AND o.buyerUid <> ''")
      .orderBy('o.createTime', 'DESC')
      .addOrderBy('o.orderId', 'DESC')
      .take(500)
      .getMany();
    if (!needFix.length) return 0;

    const nickMap = this.nickFromEngineSessions();
    let n = 0;
    for (const o of needFix) {
      if (await this.fillBuyerNick(o, nickMap.get(o.buyerUid))) n++;
    }
    if (n) await this.logs.add('系统', `会话表补全 ${n} 笔订单的买家昵称`, 1);

    // mtop 兜底(网页会话可用时): 只处理仍未补上的
    const still = needFix.filter((o) => !nickMap.get(String(o.buyerUid || '')) || nickMap.get(String(o.buyerUid || '')) === o.buyerUid);
    if (still.length && Date.now() - this.lastMtopNickSyncAt >= 10 * 60_000) {
      this.lastMtopNickSyncAt = Date.now();
      const mtopMap = new Map<string, string>();
      for (let page = 1; page <= 3; page++) {
        try {
          const r: any = await this.pan.callXy('post', '/api/mtop/call', {
            api: 'mtop.taobao.idle.trade.merchant.sold.get',
            data: { pageNumber: page, pageSize: 20 }, version: '1.0',
          }, 60_000);
          const ret0 = String((r?.ret || [])[0] || '');
          if (!ret0.includes('SUCCESS')) break;
          const items = (((r?.data || {}).module || {}).items) || [];
          if (!items.length) break;
          for (const it of items) {
            const vo = it.buyerInfoVO || {};
            const bid = String(vo.buyerId || '');
            const nick = String(vo.userNick || '');
            if (bid && nick) mtopMap.set(bid, nick);
          }
          if (items.length < 20) break;
        } catch { break; }
      }
      let m = 0;
      for (const o of still) {
        if (await this.fillBuyerNick(o, mtopMap.get(o.buyerUid))) m++;
      }
      if (m) await this.logs.add('系统', `mtop 补全 ${m} 笔订单的买家昵称`, 1);
      n += m;
    }
    return n;
  }
  /* ---------- 商品同步（双源，2026-11-19） ----------
     主源：mtop 全量在售（经 xy /api/mtop/items，闲鱼网页同款通路）——
           Ydisks 引擎 /items 实测漏拉 41%（166/264，缺 108 个；引擎为编译产物无法修复），
           易店（同款通路）确认闲鱼真实在售 264。需 mtop 扫码登录。
     回退：引擎 /api/yd/items（mtop 未登录/失败时），item_source 标注数据不完整。 */
  syncItems(): Promise<{ synced: number }> {
    // 手动与定时同步共享同一轮，避免交错写入。
    if (!this.itemSync) {
      this.itemSync = this.syncItemsOnce().finally(() => { this.itemSync = null; });
    }
    return this.itemSync;
  }

  private async syncItemsOnce(): Promise<{ synced: number }> {
    try {
      let list: any[] = [];
      // ① 首选：让引擎用自身闲鱼会话从平台全量刷新在售表（get-all-from-account）。
      //    引擎自己分页拉全并返回 success/total_count —— 这是可验证的权威名单，
      //    可以安全地"按缺项下架"（闲鱼 App 手动下架/违规移除的商品会自然消失）。
      //    不依赖 mtop 通道（mtop 登录态频繁被平台风控踢掉）。
      // 只有【所有】账号都成功拿到非空平台名单，合并后的引擎列表才可当作权威。
      // 旧逻辑某个账号成功就把全局标为权威，另一个账号刷新失败时会把它的商品误下架。
      let engineAuthoritative = false;
      try {
        const acc: any = await this.pan.callXy('get', '/api/yd/accounts', undefined, 30_000).catch(() => null);
        const accIds = Array.isArray(acc?.data) ? acc.data : (Array.isArray(acc) ? acc : []);
        let succeeded = 0;
        let failed = accIds.length === 0 ? 1 : 0;
        for (const cid of accIds) {
          const r: any = await this.pan.callXy('post', '/api/yd/items/get-all-from-account',
            { cookie_id: String(cid) }, 120_000).catch(() => null);
          // total_count>0 防止"账号异常返回空名单"被当成权威（空名单会误下架全店）
          if (r?.success === true && Number(r?.total_count) > 0) succeeded++;
          else failed++;
        }
        engineAuthoritative = accIds.length > 0 && failed === 0 && succeeded === accIds.length;
      } catch { /* 引擎刷新失败 → 走 mtop 回退 */ }
      if (engineAuthoritative) {
        const d: any = await this.pan.callXy('get', '/api/yd/items', undefined, 60_000);
        const rows = Array.isArray(d?.data) ? d.data : (Array.isArray(d) ? d : null);
        if (!rows || d?.success === false || d?.error) throw new Error('引擎商品接口返回无效数据');
        if (rows.length === 0) { engineAuthoritative = false; } // 空表不当作权威
        else {
          list = rows;
          this.stats.item_source = '引擎(平台刷新)';
          this.stats.item_source_note = '引擎会话从平台全量拉取，权威名单，支持缺项下架';
        }
      }
      if (!engineAuthoritative) {
      // ② 回退：mtop 全量在售（经 xy /api/mtop/items，闲鱼网页同款通路）——
      //    Ydisks 引擎 /items 实测漏拉 41%（166/264，缺 108 个；引擎为编译产物无法修复），
      //    易店（同款通路）确认闲鱼真实在售 264。需 mtop 扫码登录。
      // ③ 双回退：引擎本地表（未经刷新的快照），item_source 标注数据不完整。
      //    引擎目录可能过期：回退源只 upsert，不按缺项下架，也不把已下架商品拉回在售。
      const snapshot: any = await this.pan.callXy('get', '/api/mtop/items', undefined, 130_000).catch(() => null);
      const items = Array.isArray(snapshot?.items) && !snapshot.error && snapshot.success !== false ? snapshot.items : [];
      const validMtopItems = items.filter((it: any) => /^\d{8,}$/.test(String(it?.item_id ?? it?.itemId ?? '')));
      // count 是本次回包数，不是平台总数；当前来源没有可验证的全量证明。
      const hasMtopItems = validMtopItems.length > 0;
      this.stats.item_source = hasMtopItems ? 'mtop(未确认完整)' : '引擎(不完整)';
      this.stats.item_source_note = hasMtopItems ? '未确认全量，仅更新返回的商品，不按缺失项下架'
        : (snapshot?.error ? `mtop: ${String(snapshot.error).slice(0, 60)}` : 'mtop 未返回可用商品名单');
      if (hasMtopItems) {
        list = validMtopItems;
      } else {
        const d: any = await this.pan.callXy('get', '/api/yd/items');
        const rows = Array.isArray(d?.data) ? d.data : (Array.isArray(d) ? d : null);
        if (!rows || d?.success === false || d?.error) throw new Error('引擎商品接口返回无效数据');
        list = rows;
      }
      }
      let n = 0;
      for (const it of list) {
        const goodsId = String(it?.item_id ?? it?.itemId ?? '');
        if (!/^\d{8,}$/.test(goodsId)) continue; // 只同步有效的平台 ID
        const price = parseFloat(String(it.item_price ?? it.price ?? '0').replace(/[^\d.]/g, '')) || 0;
        const image = String(it.item_image || it.image || '');
        const existing = await this.productRepo.findOne({ where: { goodsId } });
        const p = existing ?? this.productRepo.create({ goodsId, nickId: String(it.cookie_id || 'ydisks') });
        p.storeName = String(it.item_title || it.title || p.storeName || goodsId);
        p.nickId = String(it.cookie_id || p.nickId || 'ydisks');
        if (image) {
          // 主图用 mtop 的闲鱼 CDN 图（真实在售图）；轮播多图已有（pipeline 回写的代理 URL）则保留，不覆盖回单图
          p.picUrl = image;
          if (!p.sliderImage?.length) p.sliderImage = [image];
        }
        if (price > 0) p.price = price;
        // 权威名单（引擎平台刷新）里的商品都在闲鱼真实在售：重新激活曾被误标的下架行；
        // 引擎目录可能过期：mtop/未刷新回退源不把已下架商品重新标为在售。
        // quan=0 的已下架行不复活：那是「售罄式下架」的产物（真实编辑库存→0，
        // 平台侧 listing 以售罄状态仍留在在售名单里，但买家已无法购买）。
        if ((engineAuthoritative && p.quan !== 0) || !existing) { p.itemStatus = 1; p.isShow = 1; }
        p.isVirtual = 1;
        // 新商品默认开自动擦亮（轮换 3 个时段防风控）
        if (!existing) {
          const slots = ['06:00', '07:30', '09:00'];
          p.polishingOpen = 1;
          p.polishingTime = slots[Math.abs(goodsId.split('').reduce((a, c) => a + c.charCodeAt(0), 0)) % 3];
        }
        await this.productRepo.save(p);
        // 无档案的真实商品标托管（有 pipeline 回写配置的保持原 executor 语义一致）
        const cfg = await this.cfgRepo.findOne({ where: { goodsId } });
        if (!cfg) {
          await this.cfgRepo.save(this.cfgRepo.create({
            goodsId, nickId: p.nickId, diskType: 1,
            wpTxt: String((it.item_description || '').split('\n')[0] || ''),
            executor: 'ydisks',
          }));
        }
        n++;
      }
      // ④ 权威名单对账：yidian 标着在售、但平台名单里已经没有的商品
      //    = 用户在闲鱼 App 手动下架 / 平台违规移除 —— 标记下架，让数量与闲鱼一致。
      if (engineAuthoritative && list.length > 0) {
        const liveIds = new Set(list.map((it: any) => String(it?.item_id ?? it?.itemId ?? '')).filter((g: string) => /^\d{8,}$/.test(g)));
        const liveRows = await this.productRepo.find({ where: { itemStatus: 1 } });
        const gone = liveRows.filter(p => /^\d{8,}$/.test(p.goodsId) && !liveIds.has(p.goodsId));
        if (gone.length) {
          for (const p of gone) { p.itemStatus = 0; p.isShow = 0; }
          await this.productRepo.save(gone);
          const sample = gone.slice(0, 3).map(p => String(p.storeName || p.goodsId).slice(0, 14)).join('、');
          await this.logs.add('系统', `平台对账：${gone.length} 个商品已不在闲鱼在售（${sample}${gone.length > 3 ? '…' : ''}），已自动标记下架`, 1);
        }
      }
      // 引擎在售同步后跑 xy 上架档案收尾（真实发货文案/库存/免拼价）。
      // xy 档案是补充信息源，不是可靠的在售名单；不允许根据 nocargo 下架。
      await this.syncShelfArchive();
      // dmap 发货映射同步
      await this.syncDeliveryMap().catch(() => {});
      // 同步 Ydisks 自动发货规则覆盖标记：无规则的真实商品实际无人发货（两边引擎都不管），
      // 必须在列表页显式警示，避免"标着托管却漏发"
      try {
        const first: any = await this.pan.callXy('get', '/api/yd/automation-rules?page=1&page_size=100', undefined, 30_000);
        const firstRows = Array.isArray(first?.data) ? first.data : Array.isArray(first?.rules) ? first.rules : Array.isArray(first) ? first : null;
        if (!firstRows || first?.success === false || first?.error) throw new Error('规则 API 响应无效，保留原标记');
        const legacy = Array.isArray(first);
        const total = legacy ? firstRows.length : first.total;
        const totalPages = legacy ? 1 : first.total_pages;
        const expectedPages = Math.ceil(total / 100);
        if (!Number.isInteger(total) || total < 0 || total > 10_000 || !Number.isInteger(totalPages)
          || (!legacy && (first.success !== true || first.page !== 1 || first.page_size !== 100
            || (totalPages !== expectedPages && !(total === 0 && totalPages === 1))
            || firstRows.length !== Math.min(total, 100)))) throw new Error('规则分页信息无效，保留原标记');
        const allRules = [...firstRows];
        for (let page = 2; page <= totalPages; page++) {
          const next: any = await this.pan.callXy('get', `/api/yd/automation-rules?page=${page}&page_size=100`, undefined, 30_000);
          if (!Array.isArray(next?.data) || next.success !== true || next.error || next.page !== page
            || next.page_size !== 100 || next.total !== total || next.total_pages !== totalPages
            || next.data.length !== Math.min(100, total - (page - 1) * 100)) {
            throw new Error(`规则第 ${page} 页无效，保留原标记`);
          }
          allRules.push(...next.data);
        }
        if (!legacy && (allRules.some(x => !Number.isSafeInteger(x?.id) || x.id <= 0)
          || new Set(allRules.map(x => x.id)).size !== total)) throw new Error('规则 ID 缺失或重复，保留原标记');
        if (allRules.some(x => typeof x?.enabled !== 'boolean' || typeof x.trigger_type !== 'string'
          || (x.enabled && x.trigger_type === 'order_paid' && (!Array.isArray(x.actions)
            || x.actions.some((a: any) => typeof a?.enabled !== 'boolean' || typeof a.action_type !== 'string'))))) {
          throw new Error('规则字段无效，保留原标记');
        }
        const ruled = [...new Set(allRules
          .filter((x: any) => x?.enabled === true && x.trigger_type === 'order_paid')
          .filter((x: any) => Array.isArray(x.actions) && x.actions.some((a: any) => a?.enabled === true && a.action_type === 'send_card' && Number(a.card_id) > 0))
          .map((x: any) => String(x.item_id || '')).filter(Boolean))];
        // 规则集合原子替换, 避免清零后失败留下半同步状态。
        await withDbTransaction(() => this.productRepo.manager.transaction(async (tx) => {
          await tx.createQueryBuilder().update(Product).set({ ydisksRule: 0 }).execute();
          if (ruled.length) {
            await tx.createQueryBuilder().update(Product).set({ ydisksRule: 1 })
              .where('goodsId IN (:...ids)', { ids: ruled }).execute();
          }
        }));
      } catch (e: any) {
        await this.logs.add('系统', `Ydisks 规则覆盖标记同步失败：${String(e?.message || e).slice(0, 80)}`, 0);
      }
      this.stats.last_item_sync = new Date().toISOString();
      this.stats.items_synced = n;
      return { synced: n };
    } catch (e: any) {
      this.stats.last_error = String(e?.message || e).slice(0, 120);
      return { synced: 0 };
    }
  }

  /* ---------- dmap 发货映射 + 卡组数（完整数据同步） ---------- */
  async syncDeliveryMap(): Promise<number> {
    try {
      const dmap: any = await this.pan.callXy('get', '/api/delivery/map', undefined, 20_000);
      if (!dmap || typeof dmap !== 'object' || Array.isArray(dmap) || dmap.error || dmap.success === false) return 0;
      let n = 0;
      for (const [itemId, info] of Object.entries(dmap)) {
        const gid = String(itemId);
        if (!gid || gid.startsWith('L')) continue;
        const cfg = await this.cfgRepo.findOne({ where: { goodsId: gid } });
        if (!cfg) continue;
        n++;
      }
      this.stats.dmap_synced = n;
      return n;
    } catch { return 0; }
  }

  /* ================== Mode B：接管/交还/重发布/删除/催收 ================== */

  private async kvGet(key: string, dft: any): Promise<any> {
    const row = await this.basicRepo.findOne({ where: { key } });
    if (!row) return dft;
    try { return JSON.parse(row.value); } catch { return dft; }
  }
  private async kvSet(key: string, value: any) {
    let row = await this.basicRepo.findOne({ where: { key } });
    if (!row) row = this.basicRepo.create({ key });
    row.value = JSON.stringify(value);
    await this.basicRepo.save(row);
  }

  /** 完整取回自动发货规则；分页元数据或 ID 不完整时抛错，调用方不得据此切换执行器。 */
  private async fetchAllAutomationRules(): Promise<any[]> {
    const first: any = await this.pan.callXy('get', '/api/yd/automation-rules?page=1&page_size=100', undefined, 30_000);
    const firstRows = Array.isArray(first?.data) ? first.data : Array.isArray(first?.rules) ? first.rules : Array.isArray(first) ? first : null;
    if (!firstRows || first?.success === false || first?.error) throw new Error('规则 API 响应无效');
    const legacy = Array.isArray(first);
    const total = legacy ? firstRows.length : first.total;
    const totalPages = legacy ? 1 : first.total_pages;
    const expectedPages = Math.ceil(total / 100);
    if (!Number.isInteger(total) || total < 0 || total > 10_000 || !Number.isInteger(totalPages)
      || (!legacy && (first.success !== true || first.page !== 1 || first.page_size !== 100
        || (totalPages !== expectedPages && !(total === 0 && totalPages === 1))
        || firstRows.length !== Math.min(total, 100)))) throw new Error('规则分页信息无效');
    const allRules = [...firstRows];
    for (let page = 2; page <= totalPages; page++) {
      const next: any = await this.pan.callXy('get', `/api/yd/automation-rules?page=${page}&page_size=100`, undefined, 30_000);
      if (!Array.isArray(next?.data) || next.success !== true || next.error || next.page !== page
        || next.page_size !== 100 || next.total !== total || next.total_pages !== totalPages
        || next.data.length !== Math.min(100, total - (page - 1) * 100)) throw new Error(`规则第 ${page} 页无效`);
      allRules.push(...next.data);
    }
    if (!legacy && new Set(allRules.map(x => x?.id)).size !== total) throw new Error('规则 ID 缺失或重复');
    return allRules;
  }

  async getModeBLive() { return Number(await this.kvGet('mode_b_live', 0)) === 1; }
  async setModeBLive(on: boolean) {
    await this.kvSet('mode_b_live', on ? 1 : 0);
    await this.logs.add('系统', `Mode B 实发开关 → ${on ? 'live（真实发送）' : '演练（不外发）'}`, 1);
    return { live: on };
  }

  /** 接管：删除该商品 Ydisks 规则（防双发）→ executor='yidian' */
  async takeover(goodsIds: string[]) {
    const out: any[] = [];
    let rules: any[];
    try {
      rules = await this.fetchAllAutomationRules();
    } catch (e: any) {
      const reason = '规则完整查询失败：' + String(e?.message || e).slice(0, 80);
      for (const gid of goodsIds) out.push({ goods_id: gid, ok: false, reason });
      return out;
    }
    for (const gid of goodsIds) {
      let removed = 0;
      let removeFail = 0;
      for (const r of rules) {
        if (String(r.item_id || '') === String(gid)) {
          try {
            await this.pan.callXy('delete', `/api/yd/automation-rules/${r.id ?? r.rule_id}`);
            removed++;
          } catch (e: any) {
            removeFail++;
            await this.logs.add('流水线', `接管商品 ${gid}：Ydisks 规则 ${r.id ?? r.rule_id} 删除失败——${String(e?.message || e).slice(0, 80)}`, 0);
          }
        }
      }
      // 审查修复(P0-4): 规则删除失败时绝不切换执行器——规则没删掉=Ydisks 仍在自动发货，
      // 若此时置 executor='yidian' 则双引擎同时发货。只有确认全部规则已删才接管。
      if (removeFail > 0) {
        out.push({ goods_id: gid, ok: false, reason: `${removeFail} 条 Ydisks 规则删除失败，已保持原执行器（防止双引擎双发），请到 xy 控制台检查规则` });
        await this.logs.add('流水线', `接管商品 ${gid} 失败：规则删除未全部成功（${removed}/${removed + removeFail}），执行器未切换`, 0);
        continue;
      }
      let cfg = await this.cfgRepo.findOne({ where: { goodsId: gid } });
      if (!cfg) cfg = this.cfgRepo.create({ goodsId: gid, diskType: 1 });
      cfg.executor = 'yidian';
      await this.cfgRepo.save(cfg);
      out.push({ goods_id: gid, ok: true, removed_rules: removed });
      await this.logs.add('流水线', `接管商品 ${gid}（移除 Ydisks 规则 ${removed} 条，yidian 引擎接管发货）`, 1);
    }
    return out;
  }

  /** 交还：用 wp_txt 建 text 卡 + 重建规则 → executor='ydisks' */
  async release(goodsIds: string[]) {
    const out: any[] = [];
    for (const gid of goodsIds) {
      const cfg = await this.cfgRepo.findOne({ where: { goodsId: gid } });
      const product = await this.productRepo.findOne({ where: { goodsId: gid } });
      if (!product) { out.push({ goods_id: gid, ok: false, reason: '商品不存在' }); continue; }
      const text = String(cfg?.wpTxt || '感谢购买，商品链接稍后通过消息发送。');
      try {
        const card: any = await this.pan.callXy('post', '/api/yd/cards', {
          name: `yidian-${gid}`, type: 'text', text_content: text,
          description: 'yidian 交还创建', enabled: true, delay_seconds: 0,
        });
        const cardId = card?.id ?? card?.card_id ?? card?.data?.id;
        const rule: any = await this.pan.callXy('post', '/api/yd/automation-rules', {
          cookie_id: product.nickId || 'ydisks', item_id: String(gid),
          name: '付款后自动发货(yidian交还)', trigger_type: 'order_paid',
          enabled: true, priority: 100, config_json: '{}',
          actions: [
            { id: 0, action_type: 'send_card', card_id: Number(cardId) || 0, delivery_count: 1, message_template: '', delay_seconds: 0, config_json: '{}', enabled: true, sort_order: 1, delivery_template_id: 0, template_bindings: [], custom_variables: {} },
            { id: 0, action_type: 'confirm_shipment', delay_seconds: 0, config_json: '{}', enabled: true, sort_order: 2 },
          ],
        });
        if (cfg) { cfg.executor = 'ydisks'; await this.cfgRepo.save(cfg); }
        // 交还成功：立即更新规则覆盖标记（不等 5 分钟同步）
        const p2 = await this.productRepo.findOne({ where: { goodsId: gid } });
        if (p2) { p2.ydisksRule = 1; await this.productRepo.save(p2); }
        out.push({ goods_id: gid, ok: true, card_id: cardId, rule_id: rule?.id ?? rule?.rule_id });
        await this.logs.add('流水线', `交还商品 ${gid} 给 Ydisks 规则发货（卡 ${cardId}）`, 1);
      } catch (e: any) {
        out.push({ goods_id: gid, ok: false, reason: String(e?.message || e).slice(0, 120) });
      }
    }
    return out;
  }

  /** 编辑重发布：转发 xy /api/republish —— P0.4：重发布前查 Product.sourceType，白名单外/未标注即拦截 */
  async republish(goodsId: string, patch: any) {
    const product = await this.productRepo.findOne({ where: { goodsId } });
    this.compliance.gateSources([{ idx: 0, title: product?.storeName || '', source: product?.sourceType ?? null }]);
    // Mode B(接管)商品重发布时告诉 xy 不建引擎规则——yidian 自己发货, 双通道会重复发
    const cfgRow = await this.cfgRepo.findOne({ where: { goodsId } });
    const executor = cfgRow?.executor === 'yidian' ? 'yidian' : 'ydisks';
    // 单件重发布同步执行文本+全部商品图 AI 合规检查，可能超过 30s
    const r: any = await this.pan.callXy('post', '/api/republish', { item_id: goodsId, patch, executor }, 180_000);
    await this.logs.add('流水线', `编辑重发布 ${goodsId} → ${r?.item_id}`, 1, JSON.stringify(patch).slice(0, 120));
    return r;
  }

  /** 批量重发布（多图升级）：逐件过 P0.4 来源门禁 → xy 批量任务（重提图+旧品售罄下架+重发+风控节奏）。
   *  in_place=true 时走「原地换图」：不下架不重发，上传新图到闲鱼 CDN 后 mtop edit 原地替换
   *  imageInfoDOList——item_id/销量/想要/上架天数全保留。 */
  async republishBatch(goodsIds: string[], inPlace = false) {
    const items: { id: string; executor: string; title: string }[] = [];
    const skipped: { id: string; title: string; reason: string }[] = [];
    for (const goodsId of goodsIds) {
      const product = await this.productRepo.findOne({ where: { goodsId } });
      try {
        this.compliance.gateSources([{ idx: 0, title: product?.storeName || '', source: product?.sourceType ?? null }]);
      } catch (e: any) {
        skipped.push({ id: goodsId, title: product?.storeName || goodsId, reason: String(e?.message || e).slice(0, 80) });
        continue;
      }
      const cfgRow = await this.cfgRepo.findOne({ where: { goodsId } });
      // title 传给 xy 做档案反查: 当前 listing id 不在 items.json(老 mtop 商品/换代重发)时按标题对回首发参数
      items.push({ id: goodsId, executor: cfgRow?.executor === 'yidian' ? 'yidian' : 'ydisks', title: product?.storeName || '' });
    }
    if (!items.length) {
      throw new HttpException(`全部 ${goodsIds.length} 件被来源门禁拦下（未标注或非白名单来源）`, 400);
    }
    const r: any = await this.pan.callXy('post', '/api/republish/batch', { items, in_place: inPlace }, 60_000);
    await this.logs.add('流水线', `${inPlace ? '原地换图' : '批量重发布'}排队 ${items.length} 件（跳过 ${skipped.length}）`, 1,
      JSON.stringify(skipped.map((s) => `${s.title}:${s.reason}`)).slice(0, 300));
    return { ...r, queued: items.length, skipped };
  }

  /** 删除：Ydisks 本地 + yidian 档案（平台侧无 API，需闲鱼 App 手动删） */
  async deleteItem(goodsId: string) {
    const product = await this.productRepo.findOne({ where: { goodsId } });
    if (!product) throw new Error('商品不存在');
    let engineDeleted = false;
    try {
      await this.pan.callXy('post', '/api/goods/batch-delete', { items: [{ cookie_id: product.nickId, item_id: goodsId }] });
      engineDeleted = true;
    } catch { /* xy 接口签名可能不同，失败不阻塞本地删除 */ }
    await this.productRepo.delete(goodsId);
    await this.cfgRepo.delete({ goodsId });
    await this.logs.add('流水线', `删除商品「${product.storeName}」${engineDeleted ? '（引擎本地已删）' : ''}`, 1,
      '闲鱼平台侧无删除 API，请到闲鱼 App 手动删除');
    return { ok: true, engine_deleted: engineDeleted, note: '闲鱼平台侧请到 App 手动删除' };
  }

  /** 真实催收货：给买家发提醒消息（复用引擎的会话定位+发送） */
  async remindReal(orderId: string) {
    const order = await this.orderRepo.findOne({ where: { orderId } });
    if (!order) throw new Error('订单不存在');
    if (!order.isReal) throw new Error('模拟订单不支持真实催收');
    const live = await this.getModeBLive();
    if (!live) throw new Error('Mode B 处于演练模式，请先在网盘管理页开启 live');
    const text = `亲，您的订单「${order.title.slice(0, 20)}」已发货，如已收到资料请记得确认收货哦～`;
    const r = await this.engine.sendRealMessagePublic(order, text);
    if (r.ok) await this.logs.add('订单执行', `真实催收货消息已发送 ${orderId.slice(-6)}`, 1);
    else await this.logs.add('订单执行', `催收货消息失败：${r.reason}`, 0);
    return r;
  }

  /* ============ mtop 轻量连接层（易店同款：网页登录态+私有接口，真实编辑/删除） ============ */

  mtopStatus() { return this.pan.callXy('get', '/api/mtop/status', undefined, 20_000); }
  mtopLoginCheck(probe?: string) { return this.pan.callXy('get', `/api/mtop/login_check${probe === '1' ? '?probe=1' : ''}`, undefined, 30_000); }
  mtopLogin(force?: string) { return this.pan.callXy('get', `/api/mtop/login${force === '1' ? '?force=1' : ''}`, undefined, 90_000); }
  mtopCall(api: string, data: any, version = '1.0') {
    return this.pan.callXy('post', '/api/mtop/call', { api, data, version }, 30_000);
  }

  /** 真实删除（引擎本地 + yidian 档案）。
   *  2026-11 实测结论：闲鱼 mtop 网关不存在删除 API（10 个候选名全部 API_NOT_FOUNDED，
   *  Ydisks 成品引擎亦无删除能力，重发场景采用本地档案下架）。故不再尝试 mtop 删除，
   *  平台侧一律提示到闲鱼 App 手动删除。mtop 通道的真实能力：擦亮（已实测）、
   *  改价/评价等可在 /ydisks/mtop/call 通用端点上扩展。 */
  async deleteItemReal(goodsId: string) {
    return this.deleteItem(goodsId);
  }

  /** 手动触发评价（#10）：调 Ydisks 账号级 auto_rate 立即执行（引擎批量扫描到期订单，非单笔） */
  async rateNow(cookieId: string) {
    const r: any = await this.pan.callXy('post', `/api/yd/account-tasks/${cookieId}/run`, { task_type: 'auto_rate' }, 20_000);
    await this.logs.add('订单执行', `手动触发评价任务（账号 ${cookieId}）`, 1,
      'Ydisks 引擎将立即扫描到期订单批量评价（账号级任务；单订单评价平台无 API）');
    return { triggered: true, detail: r };
  }

  /** 引擎总览（店铺页「连接总览」卡）：规则数/引擎商品数/账号 cookie_id/xy 连通性 */
  async engineOverview() {
    let rules = 0, engineItems = 0, cookieId = '';
    let xyOnline = true;
    try {
      const r: any = await this.pan.callXy('get', '/api/yd/automation-rules', undefined, 15_000);
      const rlist = r?.rules || r?.data || (Array.isArray(r) ? r : []);
      rules = rlist.length;
      cookieId = String(rlist[0]?.cookie_id || '');
    } catch { xyOnline = false; }
    let cardCount = 0;
    try {
      const cards: any = await this.pan.callXy('get', '/api/yd/cards', undefined, 15_000);
      const cl = Array.isArray(cards) ? cards : (cards?.cards || cards?.data || []);
      cardCount = cl.length;
    } catch {}
    try {
      const d: any = await this.pan.callXy('get', '/api/yd/items', undefined, 15_000);
      const list = Array.isArray(d?.data) ? d.data : (Array.isArray(d) ? d : []);
      engineItems = list.length;
      if (!cookieId) cookieId = String(list[0]?.cookie_id || '');
    } catch { /* ignore */ }
    return {
      xy_online: xyOnline,
      engine_online: xyOnline,           // 引擎经 xy 代理，代理通即引擎通
      cookie_id: cookieId,
      rule_count: rules,
      card_count: cardCount,
      engine_item_count: engineItems,
      ...this.stats,
    };
  }

  status() { return this.stats; }
}

@Controller()
export class YdisksController {
  constructor(private svc: YdisksService) {}

  @Get('ydisks/status')
  status() { return this.svc.status(); }

  @Get('ydisks/engine_overview')
  engineOverview() { return this.svc.engineOverview(); }

  @Post('ydisks/sync_now')
  async syncNow(@Query('kind') kind: string) {
    if (kind === 'items') return this.svc.syncItems();
    if (kind === 'orders') return this.svc.syncOrders();
    const [o, i] = await Promise.all([this.svc.syncOrders(), this.svc.syncItems()]);
    return { orders: o, items: i };
  }

  /* ---- Mode B ---- */
  @Get('ydisks/mode_b')
  getModeB() { return this.svc.getModeBLive().then((live) => ({ live })); }
  @Post('ydisks/mode_b')
  setModeB(@Body() b: any) { return this.svc.setModeBLive(!!b?.live); }
  @Post('ydisks/takeover')
  takeover(@Body() b: any) { return this.svc.takeover(b?.goods_ids || []); }
  @Post('ydisks/release')
  release(@Body() b: any) { return this.svc.release(b?.goods_ids || []); }
  @Post('ydisks/republish')
  republish(@Body() b: any) { return this.svc.republish(String(b?.goods_id || ''), b?.patch || {}); }
  @Post('ydisks/republish_batch')
  republishBatch(@Body() b: any) { return this.svc.republishBatch((b?.goods_ids || []).map(String), !!b?.in_place); }
  @Post('ydisks/delete_item')
  deleteItem(@Body() b: any) { return this.svc.deleteItem(String(b?.goods_id || '')); }
  @Get('ydisks/mtop/status') mtopStatus() { return this.svc.mtopStatus(); }
  // 扫码页专用: 免鉴权(登录页本身无token; 只暴露取码/查状态, 无数据风险)
  @Public()
  @Get('ydisks/mtop/login_check') mtopLoginCheck(@Query('probe') probe?: string) { return this.svc.mtopLoginCheck(probe); }
  @Public()
  @Get('ydisks/mtop/login') mtopLogin(@Query('force') force?: string) { return this.svc.mtopLogin(force); }
  @Post('ydisks/mtop/call') mtopCall(@Body() b: any) { return this.svc.mtopCall(String(b?.api || ''), b?.data || {}, b?.version || '1.0'); }
  @Post('ydisks/delete_item_real') deleteItemReal(@Body() b: any) { return this.svc.deleteItemReal(String(b?.goods_id || '')); }
  @Post('ydisks/rate_now')
  rateNow(@Body() b: any) { return this.svc.rateNow(String(b?.cookie_id || '')); }
  @Post('ydisks/remind_real')
  remindReal(@Body() b: any) { return this.svc.remindReal(String(b?.order_id || '')); }
}

@Module({
  imports: [TypeOrmModule.forFeature([XyOrder, Product, DeliveryConfig, BasicConfig]), PanModule, EngineModule, LogModule, PushModule, ComplianceModule],
  controllers: [YdisksController],
  providers: [YdisksService],
  exports: [YdisksService],
})
export class YdisksModule {}
