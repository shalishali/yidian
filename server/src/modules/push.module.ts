import {
  Controller, Get, Post, Body, Injectable, Module,
  HttpException, HttpStatus,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import axios from 'axios';
import { BasicConfig } from '../database/entities';
import { LogService, LogModule } from './log.service';

/**
 * 微信推送（#4 差距补齐）—— PushPlus / Server酱 / WxPusher 三选一，真推到微信
 *
 * 配置（basic_config KV `push_channel`）：
 *   { provider: 'pushplus' | 'serverchan' | 'wxpusher', token: 'xxx', enabled: 1 }
 * PushPlus:  https://www.pushplus.plus/ 微信扫码取 token（免费 200 条/天，需实名）
 * Server酱:  https://sct.ftqq.com/ 微信扫码取 SendKey（免费 5 条/天，无需实名）
 * WxPusher:  https://wxpusher.zjiecode.com/ App 扫码即得 SPT（永久免费 2000 条/天，无需注册）
 *
 * 事件埋点：新真实订单 / 卡密库存预警 / 店铺离线 / Mode B 发货失败
 */
@Injectable()
export class PushService {
  private http = axios.create({ timeout: 10_000 });

  constructor(
    @InjectRepository(BasicConfig) private basicRepo: Repository<BasicConfig>,
    private logs: LogService,
  ) {}

  private async conf(): Promise<{ provider: string; token: string; enabled: number }> {
    const row = await this.basicRepo.findOne({ where: { key: 'push_channel' } });
    let parsed: any = { provider: '', token: '', enabled: 0 };
    try { parsed = row ? { ...parsed, ...JSON.parse(row.value) } : parsed; } catch { /* ignore */ }
    return parsed;
  }

  async getConf() {
    const c = await this.conf();
    return { provider: c.provider, token: c.token ? '******' : '', enabled: Number(c.enabled) ? 1 : 0, has_token: !!c.token };
  }

  async saveConf(body: any) {
    const cur = await this.conf();
    const merged = {
      provider: ['pushplus', 'serverchan', 'wxpusher'].includes(body.provider) ? body.provider : cur.provider,
      token: body.token === undefined || body.token === '******' ? cur.token : String(body.token || ''),
      enabled: body.enabled !== undefined ? Number(body.enabled ? 1 : 0) : Number(cur.enabled),
    };
    await this.basicRepo.save(this.basicRepo.create({ key: 'push_channel', value: JSON.stringify(merged) }));
    return this.getConf();
  }

  /** 发送（fire-and-forget 安全：失败只记日志） */
  async send(title: string, content: string) {
    const c = await this.conf();
    if (!c.enabled || !c.token || !c.provider) return { sent: false, reason: '未启用或未配置 token' };
    try {
      if (c.provider === 'pushplus') {
        const r = await this.http.post('https://www.pushplus.plus/send', {
          token: c.token, title, content, template: 'txt',
        });
        const ok = r.data?.code === 200;
        if (!ok) await this.logs.add('系统', `推送失败(pushplus)：${String(r.data?.msg || '').slice(0, 60)}`, 0);
        return { sent: ok };
      }
      if (c.provider === 'wxpusher') {
        // 极简推送(SPT)：token 形如 SPT_xxx，App 扫码即得；消息经 App / 微信服务号到达
        const r = await this.http.post('https://wxpusher.zjiecode.com/api/send/message/SPT', {
          content: `**${title}**\n\n${content}`, summary: title.slice(0, 99), contentType: 3, spt: c.token,
        });
        const ok = r.data?.success === true || r.data?.code === 1000;
        if (!ok) await this.logs.add('系统', `推送失败(wxpusher)：${String(r.data?.msg || '').slice(0, 60)}`, 0);
        return { sent: ok };
      }
      // serverchan
      const r = await this.http.post(`https://sctapi.ftqq.com/${encodeURIComponent(c.token)}.send`,
        `title=${encodeURIComponent(title)}&desp=${encodeURIComponent(content)}`,
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      const ok = r.data?.code === 0;
      if (!ok) await this.logs.add('系统', `推送失败(serverchan)：${String(r.data?.message || '').slice(0, 60)}`, 0);
      return { sent: ok };
    } catch (e: any) {
      await this.logs.add('系统', `推送异常：${String(e?.message || e).slice(0, 80)}`, 0);
      return { sent: false, reason: String(e?.message || e).slice(0, 80) };
    }
  }

  /** 测试推送 */
  async test() {
    const r = await this.send('易店工作台 · 测试推送', '配置成功！新订单/卡密预警/店铺离线/发货失败会推到这里。');
    if (r.sent) await this.logs.add('系统', '测试推送已发送到微信', 1);
    return r;
  }
}

@Controller()
export class PushController {
  constructor(private svc: PushService) {}

  @Get('push/config') getConf() { return this.svc.getConf(); }
  @Post('push/config') saveConf(@Body() b: any) { return this.svc.saveConf(b); }
  @Post('push/test') test() { return this.svc.test(); }
  @Post('push/send')
  send(@Body() b: any) { return this.svc.send(String(b?.title || '通知'), String(b?.content || '')); }
}

@Module({
  imports: [TypeOrmModule.forFeature([BasicConfig]), LogModule],
  controllers: [PushController],
  providers: [PushService],
  exports: [PushService],
})
export class PushModule {}
