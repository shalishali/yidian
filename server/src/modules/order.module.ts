import {
  Controller, Get, Post, Query, Body, Param, HttpException, HttpStatus,
  Injectable, Module, Req,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { XyOrder, OrderLog, Product } from '../database/entities';
import { EngineService, EngineModule } from './engine.module';
import { LogService, LogModule } from './log.service';
import { PanService, PanModule } from './pan.module';

const STATUS_NAMES = ['待付款','待发货','待收货','交易完成','交易关闭','退款中','退款成功','买家取消','支付超时','交易成功'];

@Injectable()
export class OrderService {
  constructor(
    @InjectRepository(XyOrder) private orderRepo: Repository<XyOrder>,
    @InjectRepository(OrderLog) private orderLogRepo: Repository<OrderLog>,
    @InjectRepository(Product) private productRepo: Repository<Product>,
    private engine: EngineService,
    private logs: LogService,
    private pan: PanService,
  ) {}

  async list(q: any) {
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Number(q.limit || 10));
    const qb = this.orderRepo.createQueryBuilder('o');
    if (q.status !== undefined && q.status !== '' && q.status !== 'ALL') {
      qb.andWhere('o.orderStatus = :st', { st: Number(q.status) });
    }
    if (q.dianpuType) qb.andWhere('o.shopNick = :nick', { nick: q.dianpuType });
    if (q.real_name) qb.andWhere('o.buyerNick LIKE :rn', { rn: `%${q.real_name}%` });
    // field_key + type：按字段精确/模糊搜索
    if (q.type) {
      const kw = `%${q.type}%`;
      if (q.field_key === 'order_id') qb.andWhere('o.orderId LIKE :kw', { kw });
      else if (q.field_key === 'uid') qb.andWhere('o.buyerNick LIKE :kw', { kw });
      else if (q.field_key === 'goods_id') qb.andWhere('o.goodsId LIKE :kw', { kw });
      else qb.andWhere('o.title LIKE :kw', { kw });
    }
    if (q.data) qb.andWhere('(o.orderId LIKE :d OR o.title LIKE :d OR o.buyerNick LIKE :d)', { d: `%${q.data}%` });
    const [list, count] = await qb.orderBy('o.createTime', 'DESC')
      .skip((page - 1) * limit).take(limit).getManyAndCount();
    return { list: list.map((o) => this.out(o)), count };
  }

  out(o: XyOrder) {
    return {
      order_id: o.orderId, shop_nick: o.shopNick, goods_id: o.goodsId,
      name: o.title, title: o.title,
      uid: o.buyerNick, buyerId: o.buyerUid,
      uid_phone: o.buyerPhone, user_fullName: o.buyerName, user_address: o.buyerAddress,
      money: o.money, pay: o.pay, total_num: o.totalNum, sku_zhi: o.skuZhi,
      order_status: o.orderStatus, order_status_name: STATUS_NAMES[o.orderStatus] || '未知',
      pay_time: o.payTime, createTime: o.createTime, sendTime: o.sendTime,
      beizu: o.beizu, rate: o.rateStatus, feedback: '',
      is_bargain: o.isBargain,
      is_real: !!o.isReal,                       // Ydisks 同步的真实闲鱼订单
    };
  }

  async detail(orderId: string) {
    const o = await this.orderRepo.findOne({ where: { orderId } });
    if (!o) throw new HttpException('订单不存在', HttpStatus.BAD_REQUEST);
    const logs = await this.orderLogRepo.find({ where: { orderId }, order: { id: 'DESC' } });
    return {
      order: this.out(o),
      delivery_content: o.deliveryContent || null,
      logs: logs.map((l) => ({
        id: l.id, action: l.action, ok: l.ok, detail: l.detail, created_at: l.createdAt,
      })),
    };
  }

  async beizu(body: any, adminId: number) {
    const o = await this.orderRepo.findOne({ where: { orderId: String(body.order_id || '') } });
    if (!o) throw new HttpException('订单不存在', HttpStatus.BAD_REQUEST);
    o.beizu = String(body.beizu || '');
    await this.orderRepo.save(o);
    await this.logs.add('订单执行', `修改备注 ${o.orderId}`, 1, o.beizu, adminId);
    return '备注已更新';
  }

  async confirm(orderId: string, adminId: number) {
    const o = await this.orderRepo.findOne({ where: { orderId } });
    if (!o) throw new HttpException('订单不存在', HttpStatus.BAD_REQUEST);
    if (o.orderStatus === 2 || o.orderStatus === 1) {
      o.orderStatus = 3; // 确认收货 → 交易完成
      o.sendTime = o.sendTime || new Date().toISOString();
      await this.orderRepo.save(o);
      await this.logs.add('订单执行', `确认发货/收货 ${orderId}`, 1, '', adminId);
    }
    return '操作成功';
  }

  async remind(body: any, adminId: number) {
    // 审查修复(P1): 假实现(恒返回"已发送(模拟)") → 真实走 ydisks 催收；
    // 引擎/xy 不在线时明确告知失败，不再谎报成功。
    const orderId = String(body.order_id || '');
    try {
      const r: any = await this.pan.callXy('post', '/api/yd/remind_real', { order_id: orderId }, 20_000);
      await this.logs.add('订单执行', `催收货 ${orderId}`, 1, `买家 ${body.nick_id || ''}；引擎返回：${String(r?.message || r?.msg || 'ok').slice(0, 60)}`, adminId);
      return r?.message || r?.msg || '催收货提醒已发送';
    } catch (e: any) {
      await this.logs.add('订单执行', `催收货 ${orderId}`, 0, `发送失败：${String(e?.message || e).slice(0, 80)}`, adminId);
      throw new HttpException('催收货发送失败：' + String(e?.message || e).slice(0, 100), HttpStatus.BAD_REQUEST);
    }
  }

  async refundHandle(body: any, adminId: number) {
    const o = await this.orderRepo.findOne({ where: { orderId: String(body.order_id || '') } });
    if (!o) throw new HttpException('订单不存在', HttpStatus.BAD_REQUEST);
    if (o.orderStatus !== 5) throw new HttpException('该订单不在退款中状态', HttpStatus.BAD_REQUEST);
    o.orderStatus = body.agree ? 6 : 2; // 同意→退款成功 拒绝→回到待收货
    await this.orderRepo.save(o);
    // M4 修复：记录退款决策对已发货内容的处置说明
    if (body.agree) {
      const sent = o.deliveryContent?.cards?.length ? `已发 ${o.deliveryContent.cards.length} 张卡密（虚拟商品不回收，需人工作废）` : '已发网盘内容（不回收）';
      await this.orderLogRepo.save(this.orderLogRepo.create({
        orderId: o.orderId, action: '退款处理', ok: 1,
        detail: `同意退款：${body.reason || '无备注'}；${sent}；商品库存未回滚`,
      }));
    }
    await this.logs.add('订单执行', `退款处理 ${o.orderId}`, 1, `${body.agree ? '同意' : '拒绝'}：${body.reason || ''}`, adminId);
    return body.agree ? '已同意退款' : '已拒绝退款';
  }

  /** 手动发货/补发：重跑发货流程（跳过开关与黑名单）；真实订单走 Mode B shipReal */
  async manualSend(body: any, adminId: number) {
    const orderId = String(body.order_id || '');
    const o0 = await this.orderRepo.findOne({ where: { orderId } });
    const allowResend = body?.allow_resend === true;
    if (o0?.isReal) {
      // 真实订单：Mode B 引擎真实补发（含 live 开关/SIM 守卫）
      const real = await this.engine.shipReal(orderId, { force: true, allowResend });
      await this.logs.add('自动发货', `手动发货(真实) ${orderId}`, real.ok ? 1 : 0, real.drill ? '[演练]' : (real.reason || '成功'), adminId);
      if (!real.ok && !real.drill) throw new HttpException(real.reason || '发货失败', HttpStatus.BAD_REQUEST);
      const o2 = await this.orderRepo.findOne({ where: { orderId } });
      return { order: this.out(o2), delivery_content: o2.deliveryContent, message: real.message, drill: real.drill || false };
    }
    const result = await this.engine.ship(orderId, true, { allowResend });
    await this.logs.add('自动发货', `手动发货 ${orderId}`, result.ok ? 1 : 0, result.reason || '成功', adminId);
    if (!result.ok) throw new HttpException(result.reason || '发货失败', HttpStatus.BAD_REQUEST);
    const o = await this.orderRepo.findOne({ where: { orderId } });
    return { order: this.out(o), delivery_content: o.deliveryContent, message: result.message };
  }
}

@Controller()
export class OrderController {
  constructor(private svc: OrderService) {}

  @Get('home/xianyu_list')
  list(@Query() q: any) { return this.svc.list(q); }

  @Get('home/xy_info/:orderId')
  detail(@Param('orderId') id: string) { return this.svc.detail(id); }

  @Post('home/order/beizu')
  beizu(@Body() b: any, @Req() req: any) { return this.svc.beizu(b, req.adminId); }

  @Post('home/order/confirm/:orderId')
  confirm(@Param('orderId') id: string, @Req() req: any) { return this.svc.confirm(id, req.adminId); }

  @Post('home/remind_receive')
  remind(@Body() b: any, @Req() req: any) { return this.svc.remind(b, req.adminId); }

  @Post('home/order/refund_handle')
  refund(@Body() b: any, @Req() req: any) { return this.svc.refundHandle(b, req.adminId); }

  @Post('home/order/manual_send')
  manualSend(@Body() b: any, @Req() req: any) { return this.svc.manualSend(b, req.adminId); }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([XyOrder, OrderLog, Product]),
    EngineModule, LogModule, PanModule,
  ],
  controllers: [OrderController],
  providers: [OrderService],
  exports: [OrderService],
})
export class OrderModule {}
