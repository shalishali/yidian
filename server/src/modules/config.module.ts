import {
  Controller, Get, Post, Query, Body, Param, Injectable, Module, Req,
  HttpException, HttpStatus,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BasicConfig, Blacklist, NotifyConfig } from '../database/entities';
import { LogService, LogModule } from './log.service';

@Injectable()
export class ConfigService {
  constructor(
    @InjectRepository(BasicConfig) private basicRepo: Repository<BasicConfig>,
    @InjectRepository(Blacklist) private blackRepo: Repository<Blacklist>,
    @InjectRepository(NotifyConfig) private notifyRepo: Repository<NotifyConfig>,
    private logs: LogService,
  ) {}

  private async getJson(key: string, dft: any) {
    const row = await this.basicRepo.findOne({ where: { key } });
    if (!row) return dft;
    try { return JSON.parse(row.value); } catch { return dft; }
  }

  private async setJson(key: string, value: any) {
    let row = await this.basicRepo.findOne({ where: { key } });
    if (!row) row = this.basicRepo.create({ key });
    row.value = JSON.stringify(value);
    await this.basicRepo.save(row);
  }

  /** 配置页三 Tab：0=基础开关 1=发货声明 2=其他 */
  async editBasics(tab: string) {
    const t = Number(tab || 0);
    if (t === 0) {
      const b = await this.getJson('basics', { automatic_shipping: 1, free_reply: 1, seeking_flowers: 1, type: '0' });
      // 修复：历史数据可能被旧版前端写入布尔值，读出时统一归一为 0/1
      for (const k of ['automatic_shipping', 'free_reply', 'seeking_flowers']) {
        b[k] = Number(b[k] ? 1 : 0);
      }
      return b;
    }
    if (t === 1) {
      const decl = await this.getJson('shipping_declaration', { template: '' });
      // P0.3 发货话术安全化：拆两条配置（问候语 / 链接包装语）
      const split = await this.getJson('ship_split_cfg', {
        enabled: 1,
        thanks: '感谢购买《{书名}》～您的资料已经备好，这就为您安排发送😊',
        wrap: '【资料已备好，请点此保存】',
      });
      return {
        ...decl,
        ship_split: { enabled: Number(split.enabled ? 1 : 0), thanks: String(split.thanks || ''), wrap: String(split.wrap || '') },
        placeholders: ['{订单编号}', '{用户名称}', '{发货声明链接}'],
        ship_placeholders: ['{书名}', '{用户名称}', '{订单编号}'],
      };
    }
    const shield = await this.getJson('shield', { enabled: 0, auto_close_order: 0 });
    return { shield, auto_close_pending: await this.getJson('auto_close_pending', { enabled: 0, minutes: 30 }) };
  }

  async saveBasics(body: any, adminId: number) {
    const type = String(body.type ?? '0');
    if (type === '0') {
      const cur = await this.getJson('basics', {});
      const merged = { ...cur, ...body };
      // 修复：写入前归一为 0/1，杜绝布尔值入库
      for (const k of ['automatic_shipping', 'free_reply', 'seeking_flowers']) {
        merged[k] = Number(merged[k] ? 1 : 0);
      }
      await this.setJson('basics', merged);
    } else if (type === '1') {
      await this.setJson('shipping_declaration', { template: String(body.template || '') });
      if (body.ship_split !== undefined) {
        const cur = await this.getJson('ship_split_cfg', {});
        const s = { ...cur, ...body.ship_split };
        await this.setJson('ship_split_cfg', {
          enabled: Number(s.enabled ? 1 : 0),
          thanks: String(s.thanks || '').slice(0, 300),
          wrap: String(s.wrap || '').slice(0, 100),
        });
      }
    } else {
      if (body.shield !== undefined) await this.setJson('shield', body.shield);
      if (body.auto_close_pending !== undefined) await this.setJson('auto_close_pending', body.auto_close_pending);
    }
    await this.logs.add('系统', '保存基础配置', 1, `type=${type}`, adminId);
    return '保存成功';
  }

  async shield() { return this.getJson('shield', { enabled: 0, auto_close_order: 0 }); }
  async saveShield(body: any) {
    await this.setJson('shield', {
      enabled: Number(body.enabled || 0),
      auto_close_order: Number(body.auto_close_order || 0),
    });
    return '保存成功';
  }

  /* ---------- AI 智能回复（易店同款移植；LLM 走 xy GLM 通道，无需自配 Key） ---------- */
  async aiReplyConfig() {
    const row = await this.basicRepo.findOne({ where: { key: 'ai_reply' } });
    const dft = { enabled: 0, maxLen: 300,
      prompt: '你是一个专业的电商客服助手，请友好、专业、简洁地回答客户的问题。',
      phrases: [], whitelist: [], blacklist: [] };
    if (!row) return dft;
    try { return { ...dft, ...JSON.parse(row.value) }; } catch { return dft; }
  }

  async saveAiReplyConfig(body: any) {
    let row = await this.basicRepo.findOne({ where: { key: 'ai_reply' } });
    if (!row) row = this.basicRepo.create({ key: 'ai_reply' });
    row.value = JSON.stringify({
      enabled: Number(body.enabled) ? 1 : 0,
      maxLen: Math.min(1000, Number(body.maxLen) || 300),
      prompt: String(body.prompt || '').slice(0, 1500),
      phrases: (Array.isArray(body.phrases) ? body.phrases : String(body.phrases || '').split(/\n/))
        .map((x: any) => String(x).trim()).filter(Boolean).slice(0, 100),
      whitelist: (Array.isArray(body.whitelist) ? body.whitelist : String(body.whitelist || '').split(/[\n,]/))
        .map((x: any) => String(x).trim()).filter(Boolean).slice(0, 100),
      blacklist: (Array.isArray(body.blacklist) ? body.blacklist : String(body.blacklist || '').split(/[\n,]/))
        .map((x: any) => String(x).trim()).filter(Boolean).slice(0, 100),
    });
    await this.basicRepo.save(row);
    return '保存成功';
  }

  /* ---------- 黑名单 ---------- */
  async blacklist(q: any) {
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Number(q.limit || 10));
    const [list, count] = await this.blackRepo.findAndCount({
      order: { id: 'DESC' }, skip: (page - 1) * limit, take: limit,
    });
    return {
      list: list.map((b) => ({
        id: b.id, buyer_uid: b.buyerUid, nick: b.nick, reason: b.reason,
        auto_close: b.autoClose, created_at: b.createdAt,
      })),
      count,
    };
  }

  async saveBlacklist(body: any, adminId: number) {
    const uid = String(body.buyer_uid || '').trim();
    if (!uid) throw new HttpException('买家ID不能为空', HttpStatus.BAD_REQUEST);
    if (body.id) {
      const b = await this.blackRepo.findOne({ where: { id: Number(body.id) } });
      if (!b) throw new HttpException('记录不存在', HttpStatus.BAD_REQUEST);
      Object.assign(b, {
        buyerUid: uid, nick: String(body.nick || ''), reason: String(body.reason || ''),
        autoClose: body.auto_close === undefined ? b.autoClose : Number(body.auto_close ? 1 : 0),
      });
      return this.blackRepo.save(b);
    }
    const exists = await this.blackRepo.findOne({ where: { buyerUid: uid } });
    if (exists) throw new HttpException('该买家已在黑名单', HttpStatus.BAD_REQUEST);
    const b = await this.blackRepo.save(this.blackRepo.create({
      buyerUid: uid, nick: String(body.nick || ''), reason: String(body.reason || ''),
      autoClose: Number(body.auto_close ? 1 : 0),
    }));
    await this.logs.add('系统', `拉黑买家 ${uid}`, 1, body.reason || '', adminId);
    return b;
  }

  async deleteBlacklist(id: number) {
    await this.blackRepo.delete(id);
    return '移除成功';
  }

  /* ---------- 微信通知 ---------- */
  async notifyBind() {
    let n = await this.notifyRepo.findOne({ where: { id: 1 } });
    if (!n) n = await this.notifyRepo.save(this.notifyRepo.create({
      id: 1, binded: 0, bindName: '', bindOpenid: '',
      switches: { shop_offline: 1, deliver_error: 1, buy_vip: 0, vip_expire: 1, cdk_low: 1, platform: 1 },
    }));
    return { binded: !!n.binded, bind_name: n.bindName, qrcode: 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="140" height="140"><rect width="140" height="140" fill="#f5f6fa"/><text x="70" y="75" text-anchor="middle" font-size="12" fill="#888">扫码绑定(模拟)</text></svg>').toString('base64') };
  }

  async notifyList() {
    let n = await this.notifyRepo.findOne({ where: { id: 1 } });
    if (!n) n = await this.notifyRepo.save(this.notifyRepo.create({
      id: 1, switches: { shop_offline: 1, deliver_error: 1, buy_vip: 0, vip_expire: 1, cdk_low: 1, platform: 1 },
    }));
    return {
      binded: !!n.binded, bind_name: n.bindName,
      switches: {
        shop_offline: { name: '店铺离线提醒', on: n.switches?.shop_offline ?? 1 },
        deliver_error: { name: '发货异常提醒', on: n.switches?.deliver_error ?? 1 },
        buy_vip: { name: '权益购买通知', on: n.switches?.buy_vip ?? 0 },
        vip_expire: { name: '权益到期提醒', on: n.switches?.vip_expire ?? 1 },
        cdk_low: { name: '卡卷不足预警', on: n.switches?.cdk_low ?? 1 },
        platform: { name: '平台通知', on: n.switches?.platform ?? 1 },
      },
    };
  }

  async saveNotify(body: any) {
    let n = await this.notifyRepo.findOne({ where: { id: 1 } });
    if (!n) n = this.notifyRepo.create({ id: 1, switches: {} });
    if (body.bind_name !== undefined) { n.binded = 1; n.bindName = String(body.bind_name); }
    if (body.switches && typeof body.switches === 'object') {
      n.switches = { ...(n.switches || {}), ...body.switches };
    }
    await this.notifyRepo.save(n);
    return '保存成功';
  }
}

@Controller()
export class ConfigController {
  constructor(private svc: ConfigService, private opLogService: LogService) {}

  @Get('home/yudian_config/edit_basics/:tab')
  editBasics(@Param('tab') tab: string) { return this.svc.editBasics(tab); }

  @Post('home/config/save_basics')
  saveBasics(@Body() b: any, @Req() req: any) { return this.svc.saveBasics(b, req.adminId); }

  @Get('home/shield_config')
  shield() { return this.svc.shield(); }

  @Post('home/shield_config')
  saveShield(@Body() b: any) { return this.svc.saveShield(b); }

  @Get('home/ai_reply/config')
  getAiReply() { return this.svc.aiReplyConfig(); }

  @Post('home/ai_reply/config')
  saveAiReply(@Body() b: any, @Req() req: any) {
    return this.svc.saveAiReplyConfig(b).then(async (r) => {
      return r;
    });
  }

  @Get('home/Blacklist/list')
  blacklist(@Query() q: any) { return this.svc.blacklist(q); }

  @Post('home/Blacklist/save')
  saveBlack(@Body() b: any, @Req() req: any) { return this.svc.saveBlacklist(b, req.adminId); }

  @Post('home/Blacklist/delete/:id')
  delBlack(@Param('id') id: string) { return this.svc.deleteBlacklist(Number(id)); }

  @Get('home/NotifyConfig/bind_info')
  notifyBind() { return this.svc.notifyBind(); }

  @Get('home/NotifyConfig/notify_list')
  notifyList() { return this.svc.notifyList(); }

  @Post('home/NotifyConfig/notify_list')
  saveNotify(@Body() b: any) { return this.svc.saveNotify(b); }

  @Get('home/Operationlog/list')
  opLogs(@Query() q: any) { return this.opLogService.list(q); }
}

@Module({
  imports: [TypeOrmModule.forFeature([BasicConfig, Blacklist, NotifyConfig]), LogModule],
  controllers: [ConfigController],
  providers: [ConfigService],
  exports: [ConfigService],
})
export class ConfigModule {}
