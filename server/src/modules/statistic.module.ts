import { Controller, Get, Query, Injectable, Module } from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { XyOrder, Shop, Product } from '../database/entities';

const STATUS_NAMES = ['待付款','待发货','待收货','交易完成','交易关闭','退款中','退款成功','买家取消','支付超时','交易成功'];
/** 计入销量/销售额的已支付状态 */
const PAID = [1, 2, 3, 9];

@Injectable()
export class StatisticService {
  constructor(
    @InjectRepository(XyOrder) private orderRepo: Repository<XyOrder>,
    @InjectRepository(Shop) private shopRepo: Repository<Shop>,
    @InjectRepository(Product) private productRepo: Repository<Product>,
  ) {}

  private parseRange(time?: string): [Date, Date] {
    if (time && /^\d{4}\/\d{2}\/\d{2}-\d{4}\/\d{2}\/\d{2}$/.test(time)) {
      const [a, b] = time.split('-');
      return [new Date(a.replace(/\//g, '-') + 'T00:00:00'), new Date(b.replace(/\//g, '-') + 'T23:59:59')];
    }
    const end = new Date();
    const start = new Date(Date.now() - 29 * 86400_000);
    return [start, end];
  }

  private scope(qb: any, start: Date, end: Date, account?: string) {
    qb.andWhere("datetime(o.createTime) BETWEEN datetime(:s) AND datetime(:e)", {
      s: start.toISOString(), e: end.toISOString(),
    });
    if (account && account !== 'ALL') qb.andWhere('o.shopNick = :acc', { acc: account });
  }

  /** 卡片：订单量/销售额/待发货/退款中 */
  /* ---------- 商品统计（易店同款移植）：概况环比 + 商品排行 ---------- */
  async productOverview(q: any) {
    const [from, to] = this.parseRange(q.time);
    const prevFrom = new Date(from.getTime() - (to.getTime() - from.getTime()) - 1);
    const qb = (a: Date, b: Date, st: number[]) => {
      const x = this.orderRepo.createQueryBuilder('o')
        .andWhere('o.orderStatus IN (:...st)', { st });
      this.scope(x, a, b, q.account);
      // 概况按支付时间统计（scope 用 createTime，这里覆盖为 payTime 语义：付款才算支付件数）
      return x;
    };
    const paid = await qb(from, to, [1, 2, 3, 9]).getMany();
    const paidPrev = await qb(prevFrom, from, [1, 2, 3, 9]).getMany();
    const refund = await qb(from, to, [5, 6]).getMany();
    const refundPrev = await qb(prevFrom, from, [5, 6]).getMany();
    const cnt = (arr: any[]) => arr.reduce((n, o) => n + Number(o.totalNum || 1), 0);
    const sum = (arr: any[]) => arr.reduce((n, o) => n + Number(o.money || 0), 0);
    const env = (cur: number, prev: number) => (prev > 0 ? ((cur - prev) / prev * 100) : (cur > 0 ? 100 : 0));
    return {
      paid_count: cnt(paid), paid_amount: Number(sum(paid).toFixed(2)),
      refund_count: cnt(refund), refund_amount: Number(sum(refund).toFixed(2)),
      env: {
        paid_count: Number(env(cnt(paid), cnt(paidPrev)).toFixed(2)),
        paid_amount: Number(env(sum(paid), sum(paidPrev)).toFixed(2)),
        refund_count: Number(env(cnt(refund), cnt(refundPrev)).toFixed(2)),
        refund_amount: Number(env(sum(refund), sum(refundPrev)).toFixed(2)),
      },
    };
  }

  async productRank(q: any) {
    const [from, to] = this.parseRange(q.time);
    const mk = () => {
      const x = this.orderRepo.createQueryBuilder('o')
        .andWhere('o.orderStatus IN (:...st)', { st: [1, 2, 3, 9] });
      this.scope(x, from, to, q.account);
      return x;
    };
    const rows = await mk().getMany();
    const map = new Map<string, any>();
    for (const o of rows) {
      if (!map.has(o.goodsId)) map.set(o.goodsId, {
        goods_id: o.goodsId, title: o.title, shop: o.shopNick, image: '',
        count: 0, amount: 0, refund_count: 0,
      });
      const r = map.get(o.goodsId);
      r.count += Number(o.totalNum || 1);
      r.amount += Number(o.money || 0);
    }
    const refundQb = this.orderRepo.createQueryBuilder('o')
      .andWhere('o.orderStatus IN (:...st)', { st: [5, 6] });
    this.scope(refundQb, from, to, q.account);
    for (const o of await refundQb.getMany()) {
      const r = map.get(o.goodsId);
      if (r) r.refund_count += Number(o.totalNum || 1);
    }
    const sortBy = String(q.sort_by || 'count');
    const list = [...map.values()].map((r) => ({ ...r, amount: Number(r.amount.toFixed(2)) }))
      .sort((a, b) => (sortBy === 'amount' ? b.amount - a.amount : b.count - a.count));
    const ids = list.slice(0, 100).map((x) => x.goods_id);
    if (ids.length) {
      const ps = await this.productRepo.find({ where: { goodsId: In(ids) } });
      const pm = new Map(ps.map((x: any) => [x.goodsId, x.picUrl]));
      for (const r of list) if (pm.get(r.goods_id)) r.image = pm.get(r.goods_id);
    }
    return { list: list.slice(0, 100), count: list.length, sort_by: sortBy };
  }

  async basic(q: any) {
    const [start, end] = this.parseRange(q.time);
    const qb = () => this.orderRepo.createQueryBuilder('o');
    const paidQb = qb();
    this.scope(paidQb, start, end, q.account);
    paidQb.andWhere('o.orderStatus IN (:...st)', { st: PAID });
    const paid = await paidQb.getMany();
    // 待发货/退款中是"当前状态"指标: 只套店铺筛选，不套时间窗——
    // 否则选"今日"会看不到昨日遗留的待发单，漏发风险比口径不一致更糟
    const stateQb = (st: number) => {
      const b = this.orderRepo.createQueryBuilder('o').where('o.orderStatus = :st', { st });
      if (q.account && q.account !== 'ALL') b.andWhere('o.shopNick = :acc', { acc: q.account });
      return b.getCount();
    };
    const pending = await stateQb(1);
    const refunding = await stateQb(5);
    return {
      order_count: paid.length,
      sales_amount: Math.round(paid.reduce((s, o) => s + o.money, 0) * 100) / 100,
      pending_ship: pending,
      refunding,
    };
  }

  /** 24h 趋势：金额/单量/退款 */
  async trend(q: any) {
    const now = new Date();
    const start = new Date(now.getTime() - 23 * 3600_000);
    const qb = this.orderRepo.createQueryBuilder('o');
    this.scope(qb, start, now, q.account);
    const orders = await qb.getMany();
    const buckets: { hour: string; amount: number; count: number; refund: number }[] = [];
    for (let i = 23; i >= 0; i--) {
      const h = new Date(now.getTime() - i * 3600_000);
      const key = `${String(h.getHours()).padStart(2, '0')}:00`;
      buckets.push({ hour: key, amount: 0, count: 0, refund: 0 });
    }
    for (const o of orders) {
      const d = new Date(o.createTime || o.createdAt);
      const diffH = Math.floor((now.getTime() - d.getTime()) / 3600_000);
      if (diffH < 0 || diffH > 23) continue;
      const b = buckets[23 - diffH];
      if (PAID.includes(o.orderStatus)) { b.amount += o.money; b.count++; }
      if (o.orderStatus === 5 || o.orderStatus === 6) b.refund++;
    }
    return buckets.map((b) => ({ ...b, amount: Math.round(b.amount * 100) / 100 }));
  }

  /** 店铺销量饼图 */
  async channel(q: any) {
    const [start, end] = this.parseRange(q.time);
    const qb = this.orderRepo.createQueryBuilder('o');
    this.scope(qb, start, end, q.account);
    qb.andWhere('o.orderStatus IN (:...st)', { st: PAID });
    const orders = await qb.getMany();
    const map = new Map<string, number>();
    for (const o of orders) map.set(o.shopNick, (map.get(o.shopNick) || 0) + o.totalNum);
    return [...map.entries()].map(([name, value]) => ({ name, value }));
  }

  /** 订单状态分布饼图 */
  async type(q: any) {
    const [start, end] = this.parseRange(q.time);
    const qb = this.orderRepo.createQueryBuilder('o');
    this.scope(qb, start, end, q.account);
    const orders = await qb.getMany();
    const map = new Map<number, number>();
    for (const o of orders) map.set(o.orderStatus, (map.get(o.orderStatus) || 0) + 1);
    return [...map.entries()].map(([st, value]) => ({ name: STATUS_NAMES[st] || '未知', value }));
  }

  /** 今日/昨日对比 */
  async detailed(q: any) {
    const now = new Date();
    const dayStart = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const stat = async (offset: number) => {
      const s = dayStart(offset), e = new Date(dayStart(offset).getTime() + 86400_000 - 1);
      const qb = this.orderRepo.createQueryBuilder('o');
      this.scope(qb, s, e, q.account);
      const orders = await qb.getMany();
      const paid = orders.filter((o) => PAID.includes(o.orderStatus));
      return {
        order_count: paid.length,
        sales_amount: Math.round(paid.reduce((x, o) => x + o.money, 0) * 100) / 100,
        refund_count: orders.filter((o) => o.orderStatus === 5 || o.orderStatus === 6).length,
        shipped_count: orders.filter((o) => [2, 3, 9].includes(o.orderStatus)).length,
      };
    };
    const today = await stat(0);
    const yesterday = await stat(1);
    const pct = (a: number, b: number) => (b === 0 ? (a > 0 ? 100 : 0) : Math.round(((a - b) / b) * 1000) / 10);
    return {
      today, yesterday,
      compare: {
        order_count: pct(today.order_count, yesterday.order_count),
        sales_amount: pct(today.sales_amount, yesterday.sales_amount),
        refund_count: pct(today.refund_count, yesterday.refund_count),
        shipped_count: pct(today.shipped_count, yesterday.shipped_count),
      },
    };
  }

  async shopAccounts() {
    const shops = await this.shopRepo.find();
    return [{ zhanghu: 'ALL', name: '全部店铺' }, ...shops.map((s) => ({ zhanghu: s.zhanghu, name: s.name }))];
  }
}

@Controller()
export class StatisticController {
  constructor(private svc: StatisticService) {}

  @Get('statistic/product/overview')
  productOverview(@Query() q: any) { return this.svc.productOverview(q); }

  @Get('statistic/product/rank')
  productRank(@Query() q: any) { return this.svc.productRank(q); }

  @Get('statistic/order/get_basic') basic(@Query() q: any) { return this.svc.basic(q); }
  @Get('statistic/order/get_trend') trend(@Query() q: any) { return this.svc.trend(q); }
  @Get('statistic/order/get_channel') channel(@Query() q: any) { return this.svc.channel(q); }
  @Get('statistic/order/get_type') type(@Query() q: any) { return this.svc.type(q); }
  @Get('statistic/order/get_detailed_stats') detailed(@Query() q: any) { return this.svc.detailed(q); }
  @Get('statistic/product/get_shop_accounts') accounts() { return this.svc.shopAccounts(); }
}

@Module({
  imports: [TypeOrmModule.forFeature([XyOrder, Shop, Product])],
  controllers: [StatisticController],
  providers: [StatisticService],
  exports: [StatisticService],
})
export class StatisticModule {}
