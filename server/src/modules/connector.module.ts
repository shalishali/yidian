import {
  Controller, Get, Post, Query, Body, Injectable, Module,
  HttpException, HttpStatus,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Shop } from '../database/entities';
import { randomId } from '../common/index';
import { LogService, LogModule } from './log.service';

/**
 * 闲鱼连接层 · 授权服务（M3）
 *
 * 说明：真实闲鱼扫码授权需要 mtop 协议实现（参考 XianYuAssistant）。
 * 当前为「模拟模式」：生成二维码票据后按时间轴推进状态——
 *   0~15s 待扫码 → 15~45s 已扫码待确认 → 45s 后授权成功入库店铺。
 * 接口契约与真实实现一致，后续替换内部实现即可。
 */
interface QrTicket {
  ticket: string;
  shopName: string;
  createdAt: number;
  shop?: { id: number; zhanghu: string; name: string };
}

@Injectable()
export class ConnectorService {
  private tickets = new Map<string, QrTicket>();

  constructor(
    @InjectRepository(Shop) private shopRepo: Repository<Shop>,
    private logs: LogService,
  ) {
    // M7 修复：票据池定期清理（>10 分钟过期移除，防缓慢泄漏）
    setInterval(() => {
      const now = Date.now();
      for (const [k, t] of this.tickets) {
        if (now - t.createdAt > 10 * 60_000) this.tickets.delete(k);
      }
    }, 5 * 60_000).unref();
  }

  private qrSvg(text: string): string {
    // 模拟二维码（非真实编码）：棋盘格图案 + 票据文字
    let cells = '';
    const n = 21;
    let seed = 0;
    for (let i = 0; i < text.length; i++) seed = (seed * 31 + text.charCodeAt(i)) >>> 0;
    const rand = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 0xffffffff; };
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const corner = (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
        if (corner || rand() > 0.52) cells += `<rect x="${x * 8}" y="${y * 8}" width="8" height="8" fill="#1d1f2b"/>`;
      }
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220" viewBox="0 0 ${n * 8} ${n * 8}"><rect width="100%" height="100%" fill="#fff"/>${cells}</svg>`;
    return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  }

  /** 生成扫码授权二维码 */
  async newQr(shopName: string) {
    const ticket = 'qr_' + randomId();
    this.tickets.set(ticket, { ticket, shopName: shopName || '新店铺', createdAt: Date.now() });
    return { ticket, qr: this.qrSvg(ticket), state: 0, state_name: '待扫码' };
  }

  /** 轮询扫码状态（时间轴模拟） */
  async status(ticket: string) {
    const t = this.tickets.get(ticket);
    if (!t) throw new HttpException('票据不存在或已过期', HttpStatus.BAD_REQUEST);
    const elapsed = Date.now() - t.createdAt;
    let state = 0, stateName = '待扫码';
    if (t.shop) { state = 2; stateName = '授权成功'; }
    else if (elapsed >= 45_000) {
      // 授权成功 → 建店入池
      const zhanghu = 'xy_' + randomId().slice(0, 10);
      const shop = await this.shopRepo.save(this.shopRepo.create({
        name: t.shopName, zhanghu, status: 1, online: 1,
        cookieJson: JSON.stringify({ simulated: true, issuedAt: new Date().toISOString() }),
        tokenJson: JSON.stringify({ _m_h5_tk: 'sim_' + randomId(), ws_token: 'sim_' + randomId() }),
        expiredAt: new Date(Date.now() + 30 * 60000).toISOString(),
        lastHeartAt: new Date().toISOString(),
      }));
      t.shop = { id: shop.id, zhanghu: shop.zhanghu, name: shop.name };
      state = 2; stateName = '授权成功';
      await this.logs.add('系统', `店铺「${shop.name}」扫码授权成功（模拟）`, 1, shop.zhanghu);
    } else if (elapsed >= 15_000) { state = 1; stateName = '已扫码，等待确认'; }
    return { ticket, state, state_name: stateName, shop: t.shop || null };
  }

  /** 各店铺连接健康 */
  async health() {
    const shops = await this.shopRepo.find();
    return shops.map((s, i) => {
      const base = 12 + ((s.id * 7 + i * 13) % 18); // 12~29 分钟
      return {
        id: s.id, name: s.name, zhanghu: s.zhanghu,
        online: s.online,
        cookie_remain_min: s.online ? base : 0,
        token_remain_min: s.online ? 60 + base * 4 : 0,
        ws_alive: !!s.online,
        last_heart_at: s.lastHeartAt,
      };
    });
  }
}

@Controller()
export class ConnectorController {
  constructor(private svc: ConnectorService) {}

  @Get('connector/qr/new')
  newQr(@Query('shop_name') name: string) { return this.svc.newQr(name); }

  @Get('connector/qr/status')
  status(@Query('ticket') t: string) { return this.svc.status(t); }

  @Get('connector/shops/status')
  health() { return this.svc.health(); }
}

@Module({
  imports: [TypeOrmModule.forFeature([Shop]), LogModule],
  controllers: [ConnectorController],
  providers: [ConnectorService],
  exports: [ConnectorService],
})
export class ConnectorModule {}
