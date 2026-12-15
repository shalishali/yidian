import {
  Controller, Get, Post, Query, Body, Param, Injectable, Module, Req,
  HttpException, HttpStatus,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Shop, Product } from '../database/entities';
import { LogService, LogModule } from './log.service';
import { ConnectorService, ConnectorModule } from './connector.module';
import { PanService, PanModule } from './pan.module';

@Injectable()
export class ShopService {
  constructor(
    @InjectRepository(Shop) private shopRepo: Repository<Shop>,
    @InjectRepository(Product) private productRepo: Repository<Product>,
    private logs: LogService,
    private connector: ConnectorService,
    private pan: PanService,
  ) {}

  async list() {
    const shops = await this.shopRepo.find({ order: { id: 'ASC' } });
    const out = [];
    for (const s of shops) {
      const products = await this.productRepo.count({ where: { nickId: s.zhanghu } });
      out.push({
        id: s.id, name: s.name, zhanghu: s.zhanghu,
        status: s.status, online: s.online,
        product_count: products,
        expired_at: s.expiredAt,
        last_heart_at: s.lastHeartAt,
        created_at: s.createdAt,
      });
    }
    return out;
  }

  async bind(shopName: string) {
    return this.connector.newQr(shopName);
  }

  async unbind(id: number, adminId: number) {
    const s = await this.shopRepo.findOne({ where: { id } });
    if (!s) throw new HttpException('店铺不存在', HttpStatus.BAD_REQUEST);
    await this.shopRepo.delete(id);
    // M6 修复：该店铺商品一并下架，避免孤儿商品继续"出售中"
    const orphans = await this.productRepo.find({ where: { nickId: s.zhanghu } });
    let offCount = 0;
    for (const p of orphans) {
      if (p.itemStatus === 1) {
        p.itemStatus = 0;
        p.isShow = 0;
        await this.productRepo.save(p);
        offCount++;
      }
    }
    await this.logs.add('系统', `解绑店铺「${s.name}」`, 1, `${s.zhanghu}；关联商品已下架 ${offCount} 件`, adminId);
    return { msg: '解绑成功', off_shelf: offCount };
  }

  async reconnect(id: number, adminId: number) {
    const s = await this.shopRepo.findOne({ where: { id } });
    if (!s) throw new HttpException('店铺不存在', HttpStatus.BAD_REQUEST);
    const probedAt = new Date().toISOString();
    let itemCount: number | null = null;
    let failure = '';
    try {
      const accRaw: any = await this.pan.callXy('get', '/api/yd/accounts', undefined, 15_000);
      if (accRaw && !Array.isArray(accRaw) && (accRaw.success === false || accRaw.error)) {
        failure = `账号接口错误：${String(accRaw.error || 'success=false').slice(0, 100)}`;
      } else {
        const rows = Array.isArray(accRaw?.data) ? accRaw.data : (Array.isArray(accRaw) ? accRaw : null);
        const ids = (rows || []).map((a: any) => String(
          (a && typeof a === 'object') ? (a.cookie_id ?? a.id ?? a.account_id ?? '') : (a ?? '')
        )).filter(Boolean);
        const cid = ids.find((id: string) => id === String(s.zhanghu));
        if (!rows) failure = '账号接口返回格式无效';
        else if (!cid) failure = `引擎账号列表中未找到该店铺账号（${s.zhanghu}）`;
        else {
          // 仅用该店铺自己的账号刷新在售表：真正消耗该账号会话并要求引擎返回成功，
          // 不用全局 /api/yd/items 的结果推断某个店铺在线。
          const probe: any = await this.pan.callXy('post', '/api/yd/items/get-all-from-account',
            { cookie_id: cid }, 125_000);
          if (probe?.success === true) itemCount = Number(probe.total_count) || 0;
          else failure = `账号会话刷新失败：${String(probe?.error || probe?.msg || 'success!=true').slice(0, 100)}`;
        }
      }
    } catch (e: any) {
      failure = String(e?.message || e).slice(0, 160) || '会话探测请求失败';
    }
    if (itemCount === null) {
      s.online = 0;
      await this.shopRepo.save(s);
      await this.logs.add('系统', `重连店铺「${s.name}」失败`, 0,
        `按店铺账号会话探测失败：${failure}`, adminId);
      throw new HttpException(`重连失败：${failure}`, HttpStatus.BAD_REQUEST);
    }
    s.online = 1;
    s.lastHeartAt = probedAt;
    await this.shopRepo.save(s);
    await this.logs.add('系统', `重连店铺「${s.name}」`, 1,
      `按店铺账号会话探测成功：在售 ${itemCount} 条`, adminId);
    return { online: 1, probed_at: probedAt, source: '/api/yd/items/get-all-from-account', item_count: itemCount };
  }

  /** 鱼小铺监控（真实数据：Ydisks analytics，经 xy 代理；引擎离线回退占位） */
  async yushop() {
    const shops = await this.shopRepo.find();
    let dash: any = null;
    try {
      dash = await this.pan.callXy('get', '/api/yd/analytics/dashboard');
    } catch { dash = null; }
    const d = dash?.data ?? dash ?? {};
    return shops.map((s) => ({
      id: s.id, name: s.name, zhanghu: s.zhanghu,
      status: s.online ? '在线' : '离线',
      // 引擎 dashboard 真实字段：账号/订单/卡组/卡库存（等级/评分平台不提供）
      total_orders: d?.total_orders ?? null,
      total_cards: d?.total_cards ?? null,
      card_stock: d?.available_card_stock ?? null,
      active_cookies: d?.active_cookies ?? null,
      violation: [],
      totalPointPunish: 0,
      source: dash ? 'Ydisks 真实数据' : '引擎离线（占位）',
    }));
  }
}

@Controller()
export class ShopController {
  constructor(private svc: ShopService) {}

  @Get('home/getdianpu')
  list() { return this.svc.list(); }

  @Post('home/shop/bind')
  bind(@Body() b: any) { return this.svc.bind(String(b?.shop_name || '')); }

  @Post('home/shop/unbind/:id')
  unbind(@Param('id') id: string, @Req() req: any) { return this.svc.unbind(Number(id), req.adminId); }

  @Post('home/shop/reconnect/:id')
  reconnect(@Param('id') id: string, @Req() req: any) { return this.svc.reconnect(Number(id), req.adminId); }

  @Get('home/Yushop/list')
  yushop() { return this.svc.yushop(); }

  /* ---- 首页杂项（静态） ---- */
  @Get('home/banner')
  banner() {
    const svg = (t: string, c1: string) => 'data:image/svg+xml;base64,' + Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="160"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="#6C5CE7"/></linearGradient></defs><rect width="600" height="160" rx="12" fill="url(#g)"/><text x="30" y="88" font-size="26" fill="#fff" font-weight="bold">${t}</text></svg>`
    ).toString('base64');
    return [
      { image: svg('自动发货，躺着把钱赚了', '#0FA36B'), url: '' },
      { image: svg('绑定店铺，开启托管', '#E8734A'), url: '' },
    ];
  }

  @Get('home/notification')
  notification() {
    return [
      { id: 1, title: '欢迎使用易店复刻版', content: '本系统为自建版本，闲鱼连接层当前运行在模拟模式。', time: new Date().toISOString() },
      { id: 2, title: '卡卷预警说明', content: '卡密库存低于阈值时会在操作日志中出现预警记录。', time: new Date().toISOString() },
    ];
  }

  @Get('home/auth')
  auth() { return { api_auth: 1, rate_auth: 1, msg_auth: 1 }; }

  @Get('home/vipbenefitsapi/:id')
  vip() {
    return {
      free: ['商品管理', '订单管理', '自动发货', '卡卷系统', '商品发布'],
      paid: ['自动回复', '自动评价', '定时发布', '自动免拼', '多店管理', '发货消息', '自动求花'],
      current: '本地部署 · 全功能',
    };
  }

  @Get('system/popup_content')
  popup() { return { content: '', show: 0 }; }

  @Get('system/contact_info')
  contact() { return { wechat: 'local-deploy', qq: '无', email: 'admin@local' }; }

  @Get('community/square/category')
  communityCategory() {
    return [
      { id: 1, name: '资源广场' }, { id: 2, name: '卡卷货源' },
      { id: 3, name: '货源求购' }, { id: 4, name: '资源出售' },
    ];
  }

  @Get('community/square/posts')
  communityPosts() { return { list: [], count: 0 }; }

  @Get('community/square/recommend')
  communityRecommend() { return []; }

  @Get('community/square/notice_unread')
  communityUnread() { return 0; }
}

@Module({
  imports: [TypeOrmModule.forFeature([Shop, Product]), LogModule, ConnectorModule, PanModule],
  controllers: [ShopController],
  providers: [ShopService],
  exports: [ShopService],
})
export class ShopModule {}
