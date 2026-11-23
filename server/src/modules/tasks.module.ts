import {
  Injectable, Module, OnModuleInit, OnModuleDestroy, Controller, Get,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  Product, DeliveryConfig, GrouponOrder, XyOrder, Shop, BasicConfig,
} from '../database/entities';
import { LogService, LogModule } from './log.service';
import { SimulatorService, EngineModule } from './engine.module';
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
    },
  };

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
      await this.autoPolish();
      await this.scheduledPublish();
      await this.limitClose();
      await this.grouponAccept();
      await this.globalPendingClose();
      await this.tokenKeepalive();
      this.stats.last_tick = new Date().toISOString();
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
}

@Controller()
export class TasksController {
  constructor(private sched: SchedulerService) {}

  @Get('engine/tasks_status')
  status() { return this.sched.stats; }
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
