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
 * 当前模块尚未接入真实授权，仅保留接口形状并明确标记 simulated/disabled：
 * 不推进授权状态、不创建店铺、不联网、不影响真实店铺。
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

  /** 生成演示票据（模拟模块已禁用，二维码不可用于真实授权） */
  async newQr(shopName: string) {
    const ticket = 'qr_' + randomId();
    this.tickets.set(ticket, { ticket, shopName: shopName || '新店铺', createdAt: Date.now() });
    return {
      ticket, qr: this.qrSvg(ticket), state: 0,
      state_name: '模拟模块已禁用：未接入真实闲鱼扫码授权，不会创建店铺',
      simulated: true, disabled: true,
    };
  }

  /** 轮询扫码状态（禁用模拟，不会创建假在线店铺） */
  async status(ticket: string) {
    const t = this.tickets.get(ticket);
    if (!t) throw new HttpException('票据不存在或已过期', HttpStatus.BAD_REQUEST);
    return {
      ticket, state: 0,
      state_name: '模拟模块已禁用：未接入真实闲鱼扫码授权，不会创建店铺',
      shop: null, simulated: true, disabled: true,
    };
  }

  /** 各店铺连接健康（无真实会话数据时明确返回 unknown/null） */
  async health() {
    const shops = await this.shopRepo.find();
    return shops.map((s) => ({
      id: s.id, name: s.name, zhanghu: s.zhanghu,
      online: s.online,
      online_verified: false,
      cookie_remain_min: null,
      token_remain_min: null,
      ws_alive: null,
      cookie_status: 'unknown',
      token_status: 'unknown',
      last_heart_at: s.lastHeartAt || null,
      simulated: true,
      disabled: true,
    }));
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
