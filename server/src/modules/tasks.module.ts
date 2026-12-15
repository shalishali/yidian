import {
  Injectable, Module, OnModuleInit, OnModuleDestroy, Controller, Get,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  Product, DeliveryConfig, GrouponOrder, XyOrder, Shop, BasicConfig,
} from '../database/entities';
import { LogService, LogModule } from './log.service';
import { SimulatorService, EngineService, EngineModule } from './engine.module';
import { PushService, PushModule } from './push.module';
import { PanService, PanModule } from './pan.module';

/**
 * 定时任务调度器（每 30 秒一轮，全部幂等可重入）
 *  1. 自动擦亮：polishingOpen=1 的商品每日到点亮亮置顶
 *  2. 定时发布：dsfabuTime 到点的商品自动上架
 *  3. 限购超时关单：auto_close=1 的商品，待付款订单超时自动关闭
 *  4. 免拼待刀成：≤免拼价的议价单延迟自动接受并发货；超时标记失败
 *  5. Token 保活：在线店铺滚动续期 Cookie；过期标记离线+日志
 */
const TICK_MS = 30_000;

@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private timer: any = null;
  private running = false;
  private tickCount = 0;
  /* 症状告警状态(2026-11-28 服务器事故复盘: session 过期 11 小时无告警 + 删号级联
     清空规则无告警, 两个盲区都与 Shop 表无关, 告警不再绑定店铺行) */
  private stuckAlarmed = new Map<string, number>(); // orderId → 上次告警时刻
  private lastSessionAlarm = 0;                     // 会话失效告警(1h 冷却)
  private lastEngineAlarm = 0;                      // 引擎进程告警(1h 冷却)
  private lastRuleAlarm = 0;                        // 规则滑坡告警(30min 冷却)
  private ruleCheckTicks = Number(process.env.RULE_ALARM_TICKS || 20); // 默认 20 轮=10min

  stats: any = {
    running: false,
    tick_interval_ms: TICK_MS,
    started_at: null,
    last_tick: null,
    tasks: {
      auto_polish: { count: 0, last_at: null, note: '每日到点自动擦亮置顶' },
      scheduled_publish: { count: 0, last_at: null, note: '到点自动上架定时商品' },
      limit_close: { count: 0, last_at: null, note: '待付款超时自动关单' },
      groupon_accept: { count: 0, last_at: null, note: '免拼议价延迟接受(60s)/超时失败(10min)' },
      token_keepalive: { count: 0, last_at: null, note: '店铺 Cookie 滚动续期' },
      pending_close: { count: 0, last_at: null, note: '全局待付款超时关单(auto_close_pending)' },
      stuck_order_alarm: { count: 0, last_at: null, note: '真实订单付款>2h未发货卡单告警' },
      rule_drop_alarm: { count: 0, last_at: null, note: '引擎自动发货规则数滑坡告警(10min一查)' },
      browse_stats: { count: 0, last_at: null, last_error: null, note: '官方数据罗盘采集曝光/浏览/成交指标(12h 一轮)' },
      netdisk_audit: { count: 0, last_at: null, last_error: null, note: '已发布商品 vs 网盘源文件对账(24h 一轮, 缺失即告警)' },
      delivery_retry: { count: 0, last_at: null, note: '到期自动重试发货（租约超时转人工核对）' },
    },
  };

  /* 曝光/浏览统计(mtop 通道专用) */
  private browseRunning = false;      // 进行中防重入
  private browseIntervalTicks = Number(process.env.BROWSE_INTERVAL_TICKS || 60); // 真实拉取间隔: 默认 60 轮 = 30 分钟
  private browseFirstTick = Number(process.env.BROWSE_FIRST_TICK || 10);          // 首次探测: 启动后 ~5min
  private lastBrowseRun = Number.NEGATIVE_INFINITY;  // 上次"真实拉取"的 tick, 初值 -∞ 保证启动后首轮探测即可触发(不受间隔配置影响)

  /* 网盘对账(m05299): 已发布商品 vs 实际网盘源文件, 24h 一轮; 失败 30min 后重试 */
  private netdiskRunning = false;
  private netdiskNextAt = Date.now() + 10 * 60_000; // 启动后 10min 首跑

  constructor(
    @InjectRepository(Product) private productRepo: Repository<Product>,
    @InjectRepository(DeliveryConfig) private cfgRepo: Repository<DeliveryConfig>,
    @InjectRepository(GrouponOrder) private grouponRepo: Repository<GrouponOrder>,
    @InjectRepository(XyOrder) private orderRepo: Repository<XyOrder>,
    @InjectRepository(Shop) private shopRepo: Repository<Shop>,
    @InjectRepository(BasicConfig) private basicRepo: Repository<BasicConfig>,
    @InjectRepository(XyOrder) private taskOrderRepo: Repository<XyOrder>,
    private logs: LogService,
    private sim: SimulatorService,
    private push: PushService,
    private panRef: PanService,
    private engine?: EngineService,
  ) {}

  onModuleInit() {
    this.stats.started_at = new Date().toISOString();
    this.timer = setInterval(() => this.tick().catch((e) => console.error('[tasks]', e)), TICK_MS);
    this.stats.running = true;
    console.log('[yidian] 定时任务调度器已启动（每 30s 一轮）');
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return; // 上一轮未结束则跳过
    this.running = true;
    try {
      this.tickCount += 1;
      await this.autoPolish();
      await this.scheduledPublish();
      await this.limitClose();
      await this.grouponAccept();
      await this.globalPendingClose();
      await this.tokenKeepalive();
      if (this.engine) {
        await this.engine.sweepDeliveryLeases();
        const retry = await this.engine.processDueDeliveries(50);
        if (retry.ok > 0) this.stats.tasks.delivery_retry.count += retry.ok;
        if (retry.attempted > 0) this.stats.tasks.delivery_retry.last_at = new Date().toISOString();
      }
      await this.stuckOrderAlarm();
      if (this.tickCount % this.ruleCheckTicks === 0) await this.ruleDropAlarm();
      // 曝光统计: 每 5min 探测一次(未登录=15s空转), 登录后立刻真实拉取, 之后 ≥30min 一轮
      if (this.tickCount >= this.browseFirstTick
        && (this.tickCount - this.browseFirstTick) % 10 === 0
        && this.tickCount - this.lastBrowseRun >= this.browseIntervalTicks) {
        this.browseStats().catch(() => {});
      }
      // 网盘对账: 24h 一轮(失败 30min 重试), 手动触发走 /adminapi/engine/netdisk_audit
      if (Date.now() >= this.netdiskNextAt) {
        this.netdiskAudit().catch(() => {});
      }
      this.stats.last_tick = new Date().toISOString();
    } catch (e: any) {
      this.stats.last_error = String(e?.message || e).slice(0, 160);
      console.error('[tasks] tick failed', this.stats.last_error);
    } finally {
      this.running = false;
    }
  }

  /* 1. 自动擦亮（真实版）：调 mtop.taobao.idle.item.polish 真擦亮，成功才记日期 */
  private async autoPolish() {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const targets = await this.productRepo.find({ where: { polishingOpen: 1 } });
    const hit: Product[] = [];
    for (const p of targets) {
      if (p.lastPolishDate === today) continue;
      const [h, m] = String(p.polishingTime || '00:00').split(':').map(Number);
      if (nowMin >= (h || 0) * 60 + (m || 0)) hit.push(p);
    }
    if (!hit.length) return;

    let ok = 0;
    let fail = 0;
    for (const p of hit) {
      try {
        // 真实调闲鱼擦亮接口
        const r: any = await this.panRef.callXy('post', '/api/mtop/call', {
          api: 'mtop.taobao.idle.item.polish',
          data: { itemId: p.goodsId }, version: '1.0',
        }, 30_000);
        const ret0 = String((r?.ret || [])[0] || '');
        if (ret0.includes('SUCCESS') || ret0.includes('ALREADY')) {
          p.lastPolishDate = today;
          p.updatedAt = new Date();
          await this.productRepo.save(p);
          ok++;
        } else {
          fail++;
          // 擦亮失败也记日期，避免反复重试触发风控
          p.lastPolishDate = today;
          await this.productRepo.save(p);
        }
        // 间隔 2 秒防风控
        await new Promise((res) => setTimeout(res, 2000));
      } catch {
        fail++;
        p.lastPolishDate = today;
        await this.productRepo.save(p);
      }
    }
    this.stats.tasks.auto_polish.count += ok;
    this.stats.tasks.auto_polish.last_at = new Date().toISOString();
    if (ok > 0) {
      await this.logs.add('系统', `⏰ 真实擦亮 ${ok} 件商品${fail ? `（${fail} 件失败）` : ''}`, 1);
    }
  }

  /* 2. 定时发布：dsfabuTime 到点 → 上架并消费标记 */
  private async scheduledPublish() {
    const now = Date.now();
    const targets = await this.productRepo.find({ where: { dsfabuOpen: 1 } });
    for (const p of targets) {
      if (!p.dsfabuTime) continue;
      const t = new Date(String(p.dsfabuTime).replace(/\//g, '-')).getTime();
      if (isNaN(t) || t > now) continue;
      p.itemStatus = 1;
      p.isShow = 1;
      p.dsfabuOpen = 0;
      await this.productRepo.save(p);
      this.stats.tasks.scheduled_publish.count += 1;
      this.stats.tasks.scheduled_publish.last_at = new Date().toISOString();
      await this.logs.add('商品', `⏰ 定时发布「${p.storeName}」已到点自动上架`, 1, `goods_id=${p.goodsId} 设定时间=${p.dsfabuTime}`);
    }
  }

  /* 3. 限购超时关单：auto_close=1 且 time_limit>0 的商品，待付款订单超时 → 交易关闭 */
  private async limitClose() {
    const cfgs = await this.cfgRepo.find();
    for (const cfg of cfgs) {
      const pl: any = cfg.purchaseLimit || {};
      if (!pl.auto_close || !pl.time_limit) continue;
      const deadline = new Date(Date.now() - Number(pl.time_limit) * 3600_000).toISOString();
      const stale = await this.orderRepo.createQueryBuilder('o')
        .where('o.goodsId = :g', { g: cfg.goodsId })
        .andWhere('o.orderStatus = 0')
        .andWhere("datetime(o.createTime) < datetime(:d)", { d: deadline })
        .getMany();
      for (const o of stale) {
        o.orderStatus = 4; // 交易关闭
        await this.orderRepo.save(o);
        this.stats.tasks.limit_close.count += 1;
        await this.logs.add('订单执行', `⏰ 限购超时自动关单 ${o.orderId}`, 1, `买家 ${o.buyerNick}，超过 ${pl.time_limit} 小时未付款`);
      }
      if (stale.length) this.stats.tasks.limit_close.last_at = new Date().toISOString();
    }
  }

  /* 4. 免拼待刀成：≥60s 且 ≤免拼价 → 自动接受（建单+自动发货）；>10min → 失败 */
  private async grouponAccept() {
    const pending = await this.grouponRepo.find({ where: { grouponStatus: 0 } });
    for (const g of pending) {
      const ageMs = Date.now() - new Date(g.createdAt).getTime();
      const product = await this.productRepo.findOne({ where: { goodsId: g.goodsId } });
      const gprice = product?.grouponPrice ?? null;
      if (ageMs >= 60_000 && gprice != null && g.price <= gprice) {
        // 自动接受：模拟买家确认议价 → 走正常自动发货
        try {
          const pay = await this.sim.simulatePayment({
            goods_id: g.goodsId, buyer_nick: g.buyerNick, money: g.price, num: 1, beizu: '免拼议价自动达成',
          });
          g.grouponStatus = 1;
          g.orderId = pay.order.order_id;
          await this.grouponRepo.save(g);
          this.stats.tasks.groupon_accept.count += 1;
          this.stats.tasks.groupon_accept.last_at = new Date().toISOString();
          await this.logs.add('订单执行', `⏰ 免拼议价自动达成 ¥${g.price} → 订单 ${pay.order.order_id}`, pay.ship_result.ok ? 1 : 0, `买家 ${g.buyerNick}`);
        } catch (e: any) {
          await this.logs.add('订单执行', `免拼议价达成但发货失败：${e?.message || e}`, 0, `groupon_id=${g.id}`);
        }
      } else if (ageMs > 10 * 60_000 && (gprice == null || g.price > gprice)) {
        g.grouponStatus = 2; // 已失败（买家未确认/价格未谈拢）
        await this.grouponRepo.save(g);
        await this.logs.add('订单执行', `⏰ 免拼议价超时未达成 ¥${g.price}（免拼价 ${gprice ?? '未设置'}）`, 1, `买家 ${g.buyerNick}`);
      }
    }
  }

  /* 6. 全局待付款超时关单（#9）：basic_config.auto_close_pending {enabled, minutes} */
  private async globalPendingClose() {
    const row = await this.basicRepo.findOne({ where: { key: 'auto_close_pending' } });
    let conf: any = { enabled: 0, minutes: 60 };
    try { conf = row ? { ...conf, ...JSON.parse(row.value) } : conf; } catch { /* ignore */ }
    if (!Number(conf.enabled) || !Number(conf.minutes)) return;
    const deadline = new Date(Date.now() - Number(conf.minutes) * 60_000).toISOString();
    const stale = await this.taskOrderRepo.createQueryBuilder('o')
      .where('o.orderStatus = 0')
      .andWhere('o.isReal = 1')   // 只管真实单：模拟/种子单不折腾
      .andWhere("datetime(o.createTime) < datetime(:d)", { d: deadline })
      .getMany();
    for (const o of stale) {
      o.orderStatus = 4;
      await this.taskOrderRepo.save(o);
      this.stats.tasks.pending_close.count += 1;
      await this.logs.add('订单执行', `⏰ 全局超时关单 ${o.orderId}`, 1, `待付款超过 ${conf.minutes} 分钟`);
    }
    if (stale.length) this.stats.tasks.pending_close.last_at = new Date().toISOString();
  }

  /* 5. Token 保活：真实探测引擎会话存活（替代旧版"假续期"——原先每轮无条件把 expiredAt
   * 推前 30 分钟，过期检测永不成立，Cookie 真过期也不会有任何告警）。
   * 判定链：引擎 /health 直连判进程存活 → pan→xy→引擎在售列表判闲鱼会话存活；
   * 会话连续 3 轮失败才判离线（防网络抖动误报）；引擎进程挂了只发基础设施告警不翻店铺。 */
  private sessionFails = 0;

  private async tokenKeepalive() {
    const now = Date.now();
    let engineAlive = false;
    try {
      const r = await fetch(process.env.ENGINE_BASE || 'http://127.0.0.1:59188/health', {
        signal: AbortSignal.timeout(5000),
      });
      engineAlive = r.ok;
    } catch { engineAlive = false; }
    let sessionAlive: boolean | null = null;   // null = 探测通道故障，无法判定
    if (engineAlive) {
      try {
        const d: any = await this.panRef.callXy('get', '/api/yd/items', undefined, 10_000);
        sessionAlive = Array.isArray(d?.data) || Array.isArray(d);
      } catch { sessionAlive = false; }
    }
    if (sessionAlive === false) {
      this.sessionFails += 1;
    } else {
      this.sessionFails = 0;
    }
    /* 事故复盘(2026-11-28): 告警原先只发给 shop 表里的店铺行, 而生产 shop 表
       为空(店铺在引擎侧) → session 死 11 小时无人知晓。现无条件告警(1h 冷却)。 */
    const nowMs = Date.now();
    if (!engineAlive && nowMs - this.lastEngineAlarm > 3600_000) {
      this.lastEngineAlarm = nowMs;
      await this.logs.add('系统', '⚠ 引擎进程不可达', 0, 'Ydisks 引擎 /health 无响应，自动发货/订单同步全部停摆');
      this.push.send('⚠ 引擎进程不可达', 'Ydisks 引擎 /health 无响应，自动发货/订单同步已停摆，请检查引擎服务').catch(() => {});
    }
    if (sessionAlive === false && this.sessionFails >= 3 && nowMs - this.lastSessionAlarm > 3600_000) {
      this.lastSessionAlarm = nowMs;
      await this.logs.add('系统', '🔴 引擎会话探测失败(连续3轮)', 0,
        'xy/引擎代理链路异常或闲鱼会话失效，自动发货可能已停摆，请到控制台检查账号登录状态');
      this.push.send('🔴 引擎会话失效', '连续3轮探测失败，闲鱼会话疑似过期，自动发货已停摆，请扫码重新登录').catch(() => {});
    }
    const shops = await this.shopRepo.find();
    let renewed = 0;
    for (const s of shops) {
      if (s.online !== 1) continue;
      if (!engineAlive) {
        // 引擎进程不可达：发一次告警(防刷屏: online 不动, 每轮只推一次)
        this.push.send('⚠ 引擎进程不可达', `店铺「${s.name}」心跳异常：Ydisks 引擎 /health 无响应，请检查引擎`).catch(() => {});
        continue;
      }
      if (sessionAlive === false && this.sessionFails >= 3) {
        s.online = 0;
        await this.shopRepo.save(s);
        await this.logs.add('系统', `⚠ 店铺「${s.name}」会话失效已离线`, 0, `连续 ${this.sessionFails} 轮在售列表拉取失败，请重新登录`);
        this.push.send('🔴 店铺离线', `「${s.name}」闲鱼会话失效（连续${this.sessionFails}轮探测失败），自动发货已停摆，请重新扫码登录`).catch(() => {});
        continue;
      }
      if (sessionAlive !== false) {
        // 探测通过(或通道故障保持现状): 续期是真实的——刚验证过会话活着
        s.lastHeartAt = new Date().toISOString();
        s.expiredAt = new Date(now + 30 * 60_000).toISOString();
        await this.shopRepo.save(s);
        renewed++;
      }
    }
    if (this.sessionFails === 1 || this.sessionFails === 2) {
      await this.logs.add('系统', `会话探测失败 ${this.sessionFails}/3`, 0, '连续 3 轮失败将判离线并告警');
    }
    if (renewed) {
      this.stats.tasks.token_keepalive.count = renewed;
      this.stats.tasks.token_keepalive.last_at = new Date().toISOString();
    }
  }

  /* 6. 卡单告警(症状网兜底): 真实订单付款后 2 小时仍未发货 → 推送+日志。
     不猜测死因(会话过期/规则被清/引擎挂掉/Mode B 失败)——只要症状出现就告警,
     同一订单 6 小时内不重复打扰。2026-11-28 服务器事故: 8 单卡 11 小时无告警。
     2026-12-05 扩展: 状态 0(引擎状态未知)的已付款真实单也纳入——引擎 SQLITE_BUSY
     崩掉自动化事件时, 订单状态同步与发货双双失灵, 行停在 0, 原告警漏网。 */
  private async stuckOrderAlarm() {
    const now = Date.now();
    const cutoff = new Date(now - 2 * 3600_000).toISOString();
    const stuck = await this.orderRepo.createQueryBuilder('o')
      .where('o.orderStatus IN (0, 1)')
      .andWhere('o.isReal = 1')
      .andWhere('o.sendTime IS NULL')
      .andWhere("datetime(o.payTime) < datetime(:d)", { d: cutoff })
      .getMany();
    let alarmed = 0;
    for (const o of stuck) {
      const last = this.stuckAlarmed.get(o.orderId) || 0;
      if (now - last < 6 * 3600_000) continue;
      this.stuckAlarmed.set(o.orderId, now);
      const hours = o.payTime
        ? Math.max(1, Math.round((now - new Date(o.payTime).getTime()) / 3600_000))
        : 2;
      await this.logs.add('系统', `🔴 卡单告警 ${o.orderId.slice(-6)}`, 0,
        `真实订单「${(o.title || '').slice(0, 24)}」¥${o.money} 付款已 ${hours} 小时未发货（买家 ${o.buyerUid}）。` +
        '可能原因：引擎会话过期 / 自动发货规则缺失 / 引擎不可达。');
      this.push.send('🔴 卡单告警', `订单 ...${o.orderId.slice(-6)}「${(o.title || '').slice(0, 20)}」付款已 ${hours} 小时未发货，请检查引擎登录与规则`).catch(() => {});
      alarmed += 1;
    }
    if (alarmed) {
      this.stats.tasks.stuck_order_alarm.count += alarmed;
      this.stats.tasks.stuck_order_alarm.last_at = new Date().toISOString();
    }
  }

  /* 7. 规则滑坡告警: 引擎自动发货规则数跌破基线一半 → 推送+日志(30min 冷却)。
     基线持久化在 basic_config(engine_rule_baseline), 规则数上涨时自动抬高。
     2026-11-28 服务器事故: xy webui 删除死号重登, 引擎级联清空 288 条规则 →
     登录恢复后自动发货依然全瘫, 无任何告警。 */
  private async ruleDropAlarm() {
    let count = -1;
    try {
      const r: any = await this.panRef.callXy('get', '/api/yd/automation-rules', undefined, 15_000);
      const list = r?.rules || r?.data || (Array.isArray(r) ? r : []);
      if (Array.isArray(list)) count = list.length;
    } catch {
      return; // xy/引擎不可达：进程存活另有探测，这里不重复报
    }
    if (count < 0) return;
    const row = await this.basicRepo.findOne({ where: { key: 'engine_rule_baseline' } });
    const baseline = row ? Number(JSON.parse(row.value || 'null')) : null;
    if (baseline == null || count > baseline) {
      const value = JSON.stringify(count);
      if (row) { row.value = value; await this.basicRepo.save(row); }
      else await this.basicRepo.save(this.basicRepo.create({ key: 'engine_rule_baseline', value }));
      return;
    }
    const nowMs = Date.now();
    if (baseline > 0 && count <= Math.floor(baseline / 2) && nowMs - this.lastRuleAlarm > 1800_000) {
      this.lastRuleAlarm = nowMs;
      await this.logs.add('系统', '🔴 自动发货规则滑坡', 0,
        `引擎自动发货规则 ${baseline} → ${count} 条（跌破一半）。常见原因：账号被删除(级联清空规则)、引擎数据被清。` +
        '请到控制台重新同步商品并重建规则。');
      this.push.send('🔴 发货规则滑坡', `引擎自动发货规则从 ${baseline} 降到 ${count} 条——新付款订单将不会自动发货！请检查账号并重建规则`).catch(() => {});
      this.stats.tasks.rule_drop_alarm.count += 1;
      this.stats.tasks.rule_drop_alarm.last_at = new Date().toISOString();
    }
  }

  /* 8. 官方数据罗盘采集: 曝光(showPv)/浏览(ipv)/成交指标, 按 itmId 去重+双扫;
   *    缺失或异常值不覆盖旧值。 */
  /* 网盘对账: 调 xy /api/audit/netdisk, 已发布商品的网盘源文件缺失→红色告警;
     每日推送一条摘要(可看清 分区库存/已上架/主库 结构)。 */
  private async netdiskAudit() {
    if (this.netdiskRunning) return;
    this.netdiskRunning = true;
    const status = this.stats.tasks.netdisk_audit as any;
    try {
      const r: any = await this.panRef.callXy('get', '/api/audit/netdisk', undefined, 240_000);
      if (r?.error) throw new Error(String(r.error));
      const rep = r?.data || r || {};
      // v3 语义: xy 侧已做引擎在售过滤 + 分享链活性探测, missing_live=死链(真风险);
      // 名字匹配不到但链接活着 = 盘点口径差异, 只计数。旧 v1/v2 兼容: 无 missing_live 时回退本地在售过滤。
      let liveMissing: any[] = Array.isArray(rep.missing_live) ? rep.missing_live : [];
      const missingCount = Array.isArray(rep.missing) ? rep.missing.length : (rep.name_unmatched ?? 0);
      if (!Array.isArray(rep.missing_live)) {
        const missing: any[] = Array.isArray(rep.missing) ? rep.missing : [];
        try {
          const ids = missing.map((m) => String(m.item_id || '')).filter(Boolean);
          if (ids.length) {
            const rows = await this.productRepo.find({ where: { itemStatus: 1 }, select: ['goodsId'] });
            const live = new Set(rows.map((x) => String(x.goodsId)));
            liveMissing = missing.filter((m) => live.has(String(m.item_id || '')));
          }
        } catch { liveMissing = missing; /* 查询失败保守: 全量告警 */ }
      }
      const zones: any = rep.zones || {};
      status.count += 1;
      status.last_at = new Date().toISOString();
      status.last_error = rep.warning ? String(rep.warning) : null;
      status.last_report = {
        published_total: rep.published_total ?? null,
        matched: rep.matched ?? null,
        name_unmatched: rep.name_unmatched ?? missingCount ?? null,
        live_unmatched: rep.live_unmatched ?? null,
        link_alive: rep.link_alive ?? null,
        missing: missingCount ?? null,
        missing_live: liveMissing.length,
        walked_total: rep.walked_total ?? null,
        zones,
      };
      const zoneLine = Object.entries(zones).map(([k, v]) => `${k}=${v}`).join(' ');
      if (rep.warning) {
        await this.logs.add('系统', '📦 网盘对账完成(带警告)', 0, String(rep.warning).slice(0, 160));
      }
      if (liveMissing.length) {
        const list = liveMissing.slice(0, 5).map((m) => `「${String(m.name).slice(0, 18)}」${m.reason ? `(${String(m.reason).slice(0, 20)})` : ''}`).join('、');
        this.push.send('🔴 网盘文件缺失',
          `${liveMissing.length} 个在售商品的网盘分享链已失效：${list}${liveMissing.length > 5 ? ' 等' : ''}——买家付款后将拿不到货，请补链或下架`).catch(() => {});
        await this.logs.add('系统', '📦 网盘对账发现缺失', 0,
          `在售死链 ${liveMissing.length}（名字未匹配 ${missingCount} 条但链接已核实存活的不计）: ${list}`);
      } else {
        this.push.send('📦 网盘对账正常',
          `在售商品分享链全部存活（名字盘点未匹配 ${missingCount} 条不报警）；网盘: ${zoneLine}`).catch(() => {});
        await this.logs.add('系统', '📦 网盘对账完成', 1,
          `在售链接全部存活; 名字未匹配 ${missingCount} 条; 网盘: ${zoneLine}`);
      }
      this.netdiskNextAt = Date.now() + 24 * 3600_000;
    } catch (e: any) {
      status.last_error = String(e?.message || e).slice(0, 160);
      this.netdiskNextAt = Date.now() + 30 * 60_000; // xy 离线时 30min 后重试
    } finally {
      this.netdiskRunning = false;
    }
  }

  /** 手动触发网盘对账(管理端路由 engine/netdisk_audit) */
  async netdiskAuditNow() {
    await this.netdiskAudit();
    return this.stats.tasks.netdisk_audit;
  }

  private async browseStats() {
    if (this.browseRunning) return;
    this.browseRunning = true;
    try {
      const status = this.stats.tasks.browse_stats;
      // 页面会话探活：数据罗盘走 agent 页面内调用，Node token 活不代表页面活。
      let probe: any = null;
      try { probe = await this.panRef.callXy('get', '/api/mtop/login_check?probe=1', undefined, 30_000); }
      catch { status.last_error = '无法检查 mtop 页面会话'; return; }
      if (probe?.state !== 'SUCCESS' || probe?.page_login !== true) {
        status.last_error = 'mtop 页面会话未登录，保留上次数据';
        return;
      }

      this.lastBrowseRun = this.tickCount; // 节流按尝试计，成功时间单独记录。
      let r: any = null;
      try {
        r = await this.panRef.callXy('post', '/api/mtop/datacompass', { dateType: 'recent1d', maxPages: 40 }, 300_000);
      } catch { status.last_error = '数据罗盘拉取超时/失败'; return; }
      const list = Array.isArray(r?.list) ? r.list : [];
      if (r?.ok !== true || !list.length) {
        status.last_error = `数据罗盘返回无效数据：${String(r?.error || '空列表').slice(0, 120)}`;
        return;
      }

      // 官方数据罗盘口径：showPv=曝光次数 ipv=浏览次数（近1天），只更新在售且本次返回的品。
      const rows = await this.productRepo.find({ where: { itemStatus: 1 }, select: ['goodsId'] });
      const live = new Set(rows.map((x) => String(x.goodsId)));
      const collectedAt = new Date().toISOString();
      let updated = 0;
      let failed = false;
      const seen = new Set(); // 罗盘翻页漂移可能返回重复 itmId——按 ID 去重，避免重复计数。
      for (const it of list) {
        const gid = String(it?.itmId ?? '');
        if (!gid || seen.has(gid) || !live.has(gid)) continue;
        seen.add(gid);
        const patch: Record<string, any> = {};
        // 整数计数指标（缺值/坏值不覆盖）
        const intFields: [string, string, any][] = [
          ['exposure', 'exposureCollectedAt', it.showPv],
          ['browse', 'browseCollectedAt', it.ipv],
          ['chatUv', 'compassCollectedAt', it.chatUv],
          ['payByrCnt', 'compassCollectedAt', it.payByrCnt],
          ['payOrdCnt', 'compassCollectedAt', it.payOrdCnt],
          ['rfdOrdCnt', 'compassCollectedAt', it.crtRfdOrdCnt],
          ['daysOnShelf', 'compassCollectedAt', it.daysOnShelf],
        ];
        for (const [key, stamp, raw] of intFields) {
          if (typeof raw !== 'number' && !(typeof raw === 'string' && /^\d+$/.test(raw.trim()))) continue;
          const value = Number(raw);
          if (Number.isSafeInteger(value) && value >= 0) {
            patch[key] = value;
            patch[stamp] = collectedAt;
          }
        }
        // 金额指标（罗盘返回元字符串 "0.30"；缺值/空串不写 0）
        for (const [key, raw] of [['payAmt', it.payAmt], ['rfdAmt', it.crtRfdAmt]] as const) {
          const text = typeof raw === 'string' ? raw.trim() : (typeof raw === 'number' ? String(raw) : '');
          if (!text) continue;
          const value = Number(text);
          if (Number.isFinite(value) && value >= 0) {
            patch[key] = Math.round(value * 100) / 100;
            patch.compassCollectedAt = collectedAt;
          }
        }
        // 文本指标（转化率/类目）
        if (typeof it.ipvPayUcvr === 'string' && /^\d+(\.\d+)?%$/.test(it.ipvPayUcvr.trim())) {
          patch.payUcvr = it.ipvPayUcvr.trim();
          patch.compassCollectedAt = collectedAt;
        }
        const cateSegs = [it.chnlCateIndustryName, it.chnlCateLevel2Name]
          .filter((s: any) => typeof s === 'string' && s.trim()).map((s: string) => s.trim());
        if (cateSegs.length) {
          const segs = [...new Set(cateSegs)];
          patch.chnlCate = segs.join('·');
          patch.compassCollectedAt = collectedAt;
        }
        if (!Object.keys(patch).length) continue;
        const result = await this.productRepo.update({ goodsId: gid, itemStatus: 1 }, patch);
        if (result.affected) updated++; else failed = true;
      }
      status.count += updated;
      status.last_error = failed ? `部分商品更新失败：${updated}/${list.length} 件已更新` : null;
      if (updated > 0) {
        status.last_at = new Date().toISOString();
        await this.logs.add('系统', `📊 流量/成交统计已更新 ${updated} 件商品`, failed ? 0 : 1,
          `官方数据罗盘(近1天)返回 ${list.length} 条；${status.last_error || '完成'}`);
      }
    } finally {
      this.browseRunning = false;
    }
  }
}

@Controller()
export class TasksController {
  constructor(private sched: SchedulerService) {}

  @Get('engine/tasks_status')
  status() { return this.sched.stats; }

  /** 手动触发一次网盘对账(已发布商品 vs 网盘文件) */
  @Get('engine/netdisk_audit')
  async netdiskAudit() { return this.sched.netdiskAuditNow(); }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([Product, DeliveryConfig, GrouponOrder, XyOrder, Shop, BasicConfig]),
    LogModule,
    EngineModule,
    PushModule,
    PanModule,
  ],
  controllers: [TasksController],
  providers: [SchedulerService],
  exports: [SchedulerService],
})
export class TasksModule {}
