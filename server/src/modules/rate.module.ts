import {
  Controller, Get, Post, Query, Body, Injectable, Module, Req,
  HttpException, HttpStatus,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository, Like } from 'typeorm';
import { RateConfig, RateRecord, OrderLog } from '../database/entities';
import { LogService, LogModule } from './log.service';
import { CdkModule } from './cdk.module';
import { PanService, PanModule } from './pan.module';

const DEFAULT_CFG: any = {
  id: 1, autoRate: 0, autoRateTrigger: 0, autoRateAnonymous: 0,
  rateContent1: '买家很爽快，好评！', rateContent2: '愉快的交易，感谢支持～', rateContent3: '靠谱买家，推荐！',
  giftType: 0, giftDiskType: 0, giftCdkTxt: '', giftCdkStartName: '', giftCdkName: '',
  giftCdkTypeId: null, giftCdkSendNum: 1, giftWpTxt: '', giftWpStartName: '', bindGoodsIds: '',
};

@Injectable()
export class RateService {
  constructor(
    @InjectRepository(RateConfig) private cfgRepo: Repository<RateConfig>,
    @InjectRepository(RateRecord) private recordRepo: Repository<RateRecord>,
    @InjectRepository(OrderLog) private orderLogRepo: Repository<OrderLog>,
    private logs: LogService,
    private pan: PanService,
  ) {}

  out(c: RateConfig) {
    return {
      auto_rate: c.autoRate, auto_rate_trigger: c.autoRateTrigger, auto_rate_anonymous: c.autoRateAnonymous,
      rate_content_1: c.rateContent1, rate_content_2: c.rateContent2, rate_content_3: c.rateContent3,
      gift_type: c.giftType, gift_disk_type: c.giftDiskType,
      gift_cdk_txt: c.giftCdkTxt, gift_cdk_start_name: c.giftCdkStartName,
      gift_cdk_name: c.giftCdkName, gift_cdk_type_id: c.giftCdkTypeId, gift_cdk_send_num: c.giftCdkSendNum,
      gift_wp_txt: c.giftWpTxt, gift_wp_start_name: c.giftWpStartName,
      bind_goods_ids: c.bindGoodsIds,
    };
  }

  async getConfig() {
    let c = await this.cfgRepo.findOne({ where: { id: 1 } });
    if (!c) c = await this.cfgRepo.save({ ...DEFAULT_CFG } as any);
    return this.out(c);
  }

  async saveConfig(body: any, adminId: number) {
    let c = await this.cfgRepo.findOne({ where: { id: 1 } });
    if (!c) c = this.cfgRepo.create({ ...DEFAULT_CFG } as any) as unknown as RateConfig;
    c.autoRate = Number(body.auto_rate || 0);
    c.autoRateTrigger = Number(body.auto_rate_trigger || 0);
    c.autoRateAnonymous = Number(body.auto_rate_anonymous || 0);
    c.rateContent1 = String(body.rate_content_1 || '');
    c.rateContent2 = String(body.rate_content_2 || '');
    c.rateContent3 = String(body.rate_content_3 || '');
    c.giftType = Number(body.gift_type || 0);
    c.giftDiskType = Number(body.gift_disk_type || 0);
    c.giftCdkTxt = String(body.gift_cdk_txt || '');
    c.giftCdkStartName = String(body.gift_cdk_start_name || '');
    c.giftCdkName = String(body.gift_cdk_name || '');
    c.giftCdkTypeId = body.gift_cdk_type_id ? Number(body.gift_cdk_type_id) : null;
    c.giftCdkSendNum = Number(body.gift_cdk_send_num || 1);
    c.giftWpTxt = String(body.gift_wp_txt || '');
    c.giftWpStartName = String(body.gift_wp_start_name || '');
    c.bindGoodsIds = String(body.bind_goods_ids || '');
    await this.cfgRepo.save(c);
    await this.logs.add('系统', '保存自动评价配置', 1, `开关=${c.autoRate}`, adminId);
    return this.out(c);
  }

  /** 评价记录：pg页码 lt每页 qc条件 dt日期 brs买家 oid订单号 at账号 bn买家昵称 */
  async list(q: any) {
    const page = Math.max(1, Number(q.pg || q.page || 1));
    const limit = Math.min(100, Number(q.lt || q.limit || 10));
    const qb = this.recordRepo.createQueryBuilder('r');
    if (q.oid) qb.andWhere('r.orderId LIKE :oid', { oid: `%${q.oid}%` });
    if (q.brs || q.bn) qb.andWhere('r.buyerNick LIKE :bn', { bn: `%${q.brs || q.bn}%` });
    if (q.at) qb.andWhere('r.shopAccount = :at', { at: q.at });
    if (q.srs !== undefined && q.srs !== '' && q.srs !== 'ALL') qb.andWhere('r.isSeller = :srs', { srs: Number(q.srs) });
    if (q.dt) qb.andWhere('date(r.createdAt) = date(:dt)', { dt: q.dt });
    if (q.aid) qb.andWhere('r.content LIKE :aid', { aid: `%${q.aid}%` });
    const [list, count] = await qb.orderBy('r.id', 'DESC').skip((page - 1) * limit).take(limit).getManyAndCount();
    return {
      list: list.map((r) => ({
        id: r.id, shop_account: r.shopAccount, order_id: r.orderId,
        buyer_info: { avatar: r.buyerAvatar || '', nickName: r.buyerNick },
        score: r.score, content: r.content,
        is_seller: r.isSeller, anonymous: r.anonymous,
        time: r.createdAt,
      })),
      count,
    };
  }

  /** 评价送礼卡卷列表（取订单日志中的送礼记录） */
  async giftList(q: any) {
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Number(q.limit || 10));
    const qb = this.orderLogRepo.createQueryBuilder('l').where('l.action = :a', { a: '好评送礼' });
    const [rows, count] = await qb.orderBy('l.id', 'DESC').skip((page - 1) * limit).take(limit).getManyAndCount();
    return {
      list: rows.map((l) => ({ id: l.id, order_id: l.orderId, detail: l.detail, ok: l.ok, created_at: l.createdAt })),
      count,
    };
  }

  /* ============ 真实评价数据（2026-11-23 审查后新增）============
   * 引擎(Ydisks)的 auto_rate 任务是唯一真实发评价的通道——本平台评价管理此前
   * 只展示本地 rate_record（假数据）。此组端点直读引擎 SQLite（只读）呈现
   * 买家真实评价状态，并可手动触发引擎回评扫描。 */
  private engineDb(): string {
    return process.env.ENGINE_DB || '/var/lib/ydisks-xianyu-helper/data/xianyu_data.db';
  }

  /** 买家已评清单（引擎 orders.buyer_reviewed_at）+ 本地已回评标记 + 引擎配置 */
  async rateReal() {
    let db: any;
    try {
      const Database = require('better-sqlite3');
      db = new Database(this.engineDb(), { readonly: true });
    } catch (e: any) {
      throw new HttpException('引擎数据库不可读（' + String(e?.message || e).slice(0, 60) + '）', HttpStatus.BAD_REQUEST);
    }
    try {
      const rows: any[] = db.prepare(
        `SELECT o.order_id, o.item_id, o.buyer_id, o.amount, o.order_status, o.buyer_reviewed_at,
                COALESCE(i.item_title, '') as item_title
         FROM orders o LEFT JOIN item_info i ON i.item_id = o.item_id
         WHERE o.buyer_reviewed_at IS NOT NULL AND o.buyer_reviewed_at > 0
         ORDER BY o.buyer_reviewed_at DESC LIMIT 200`).all();
      const rated = new Set((await this.recordRepo.find({ select: ['orderId'] })).map((r) => r.orderId));
      const list = rows.map((r: any) => ({
        order_id: r.order_id, goods_id: String(r.item_id || ''),
        title: String(r.item_title || '').slice(0, 40),
        buyer: String(r.buyer_id || ''), amount: Number(r.amount || 0),
        order_status: r.order_status,
        buyer_rated_at: r.buyer_reviewed_at ? new Date(String(r.buyer_reviewed_at)).toISOString() : null,
        seller_rated: rated.has(r.order_id),
      }));
      const stats: any = db.prepare(
        `SELECT SUM(CASE WHEN buyer_reviewed_at > 0 THEN 1 ELSE 0 END) as buyer_rated,
                SUM(CASE WHEN (buyer_reviewed_at IS NULL OR buyer_reviewed_at = 0) AND order_status = 'completed' THEN 1 ELSE 0 END) as buyer_unrated,
                COUNT(*) as total FROM orders`).get();
      const cfg: any = db.prepare('SELECT auto_rate_enabled, rate_content FROM account_task_settings LIMIT 1').get();
      return { list, stats, engine: { auto_rate_enabled: !!cfg?.auto_rate_enabled, rate_content: cfg?.rate_content || '' } };
    } finally { db.close(); }
  }

  /** 触发引擎 auto_rate 扫描（立即回评买家已评订单） */
  async rateScan() {
    try {
      const d: any = await this.pan.callXy('get', '/api/yd/items', undefined, 30_000);
      const arr = Array.isArray(d?.data) ? d.data : (Array.isArray(d) ? d : []);
      const cid = arr[0]?.cookie_id || '';
      if (!cid) throw new Error('无法确定引擎账号（items 为空）');
      await this.pan.callXy('post', `/api/yd/account-tasks/${cid}/run`, { task_type: 'auto_rate' }, 30_000);
      await this.logs.add('评价管理', '已触发引擎回评扫描', 1);
      return { ok: true, msg: '引擎回评扫描已触发（异步执行，几秒后刷新查看）' };
    } catch (e: any) {
      throw new HttpException('触发失败：' + String(e?.message || e).slice(0, 100), HttpStatus.BAD_REQUEST);
    }
  }
}

@Controller()
export class RateController {
  constructor(private svc: RateService, private logSvc: LogService) {}

  @Get('home/rate_config')
  get() { return this.svc.getConfig(); }

  @Post('home/rate_config')
  save(@Body() b: any, @Req() req: any) { return this.svc.saveConfig(b, req.adminId); }

  @Get('home/rate_list')
  list(@Query() q: any) { return this.svc.list(q); }

  @Get('home/rate_cdk_list')
  gifts(@Query() q: any) { return this.svc.giftList(q); }

  @Get('home/rate_real')
  rateReal() { return this.svc.rateReal(); }

  @Post('home/rate_scan')
  rateScan() { return this.svc.rateScan(); }
}

@Module({
  imports: [TypeOrmModule.forFeature([RateConfig, RateRecord, OrderLog]), LogModule, PanModule],
  controllers: [RateController],
  providers: [RateService],
  exports: [RateService],
})
export class RateModule {}
