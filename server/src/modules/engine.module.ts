import {
  Controller, Get, Post, Body, HttpException, HttpStatus, Injectable, Module, Req,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import * as crypto from 'crypto';
import {
  XyOrder, OrderLog, Product, DeliveryConfig, BasicConfig, Blacklist,
  RateConfig, RateRecord, ReplyRule, MessageTemplate, GrouponOrder,
} from '../database/entities';
import { CdkService, CdkModule } from './cdk.module';
import { LogService, LogModule } from './log.service';
import { DISK_TYPES } from './product.module';
import { PanService, PanModule } from './pan.module';

const DISK_NAME = (t: number) => DISK_TYPES[t] || '网盘';

@Injectable()
export class EngineService {
  constructor(
    @InjectRepository(XyOrder) private orderRepo: Repository<XyOrder>,
    @InjectRepository(OrderLog) private orderLogRepo: Repository<OrderLog>,
    @InjectRepository(Product) private productRepo: Repository<Product>,
    @InjectRepository(DeliveryConfig) private cfgRepo: Repository<DeliveryConfig>,
    @InjectRepository(BasicConfig) private basicRepo: Repository<BasicConfig>,
    @InjectRepository(Blacklist) private blackRepo: Repository<Blacklist>,
    @InjectRepository(RateConfig) private rateCfgRepo: Repository<RateConfig>,
    @InjectRepository(RateRecord) private rateRepo: Repository<RateRecord>,
    @InjectRepository(ReplyRule) private ruleRepo: Repository<ReplyRule>,
    @InjectRepository(MessageTemplate) private tplRepo: Repository<MessageTemplate>,
    @InjectRepository(GrouponOrder) private grouponRepo: Repository<GrouponOrder>,
    private cdk: CdkService,
    private logs: LogService,
    private panRef: PanService,
  ) {}

  private async basic(key: string, dft: any) {
    const row = await this.basicRepo.findOne({ where: { key } });
    if (!row) return dft;
    try { return JSON.parse(row.value); } catch { return dft; }
  }

  private async orderLog(orderId: string, action: string, ok: boolean, detail: string) {
    await this.orderLogRepo.save(this.orderLogRepo.create({ orderId, action, ok: ok ? 1 : 0, detail }));
  }

  /** 黑名单匹配（N1 修复）：uid 或昵称任一命中即拦截——真实数据 uid≠昵称，运营常按昵称拉黑 */
  private async findBlacklist(order: XyOrder) {
    return this.blackRepo.findOne({
      where: [
        { buyerUid: order.buyerUid },
        { nick: order.buyerNick },
      ],
    });
  }

  /** N2 修复：回滚本方刚锁的订单（按 sendTime 指纹匹配，只会回滚自己那一次锁单） */
  private async rollbackClaim(orderId: string, prevStatus: number, prevSendTime: any, claimIso: string) {
    await this.orderRepo.createQueryBuilder()
      .update(XyOrder)
      .set({ orderStatus: prevStatus, sendTime: prevSendTime })
      .where('orderId = :id AND orderStatus = 2 AND sendTime = :t', { id: orderId, t: claimIso })
      .execute();
  }

  /** 渲染发货声明占位符 */
  renderDeclaration(tpl: string, order: XyOrder) {
    let out = (tpl || '')
      .replace(/\{订单编号\}/g, order.orderId)
      .replace(/\{用户名称\}/g, order.buyerNick || '买家');
    // 审查修复(P1): 假域名 declaration.local 会以死链形式发给真实买家——
    // 声明页基址读 basic_config.declaration_base；未配置时剔除含占位符的整行（不发货链）
    const base = this.declBaseLoaded ? this.declBase : '';
    if (base) {
      out = out.replace(/\{发货声明链接\}/g, `${base}/d/${order.orderId}.html`);
    } else {
      out = out.split('\n').filter((l) => !l.includes('{发货声明链接}')).join('\n');
    }
    return out;
  }

  /** 声明页基址（懒加载缓存一次；basic_config.declaration_base 配置） */
  private declBase = '';
  private declBaseLoaded = false;
  private async getDeclBase(): Promise<string> {
    if (this.declBaseLoaded) return this.declBase;
    this.declBase = String(await this.basic('declaration_base', '') || '').replace(/\/$/, '');
    this.declBaseLoaded = true;
    return this.declBase;
  }

  /** 消息文本组装：卡密卡片包装 + 追加内容 + 发货声明 */
  private composeMessage(cfg: DeliveryConfig, content: string, order: XyOrder): string {
    const parts: string[] = [];
    const cardCfg = cfg?.cardHeaderConfig || { open: 0, card_mode: 'password_only', card_header: '', password_header: '' };
    if (cfg?.diskType === 0 && cardCfg?.open) {
      parts.push(`【${cardCfg.card_header || '卡号'}】`);
      parts.push(content);
      if (cardCfg.password_header) parts.push(`（${cardCfg.password_header}）`);
    } else {
      parts.push(content);
    }
    if (cfg?.addendumState && cfg.addendumTxt) parts.push(cfg.addendumTxt);
    return parts.join('\n');
  }

  /** P0.3 发货话术安全化：拆两条发送配置（basic_config.ship_split_cfg，配置页 Tab1 维护） */
  private async getSplitCfg(): Promise<{ enabled: number; thanks: string; wrap: string }> {
    const d = await this.basic('ship_split_cfg', {
      enabled: 1,
      thanks: '感谢购买《{书名}》～您的资料已经备好，这就为您安排发送😊',
      wrap: '【资料已备好，请点此保存】',
    });
    return {
      enabled: Number((d as any).enabled ?? 1),
      thanks: String((d as any).thanks || ''),
      wrap: String((d as any).wrap || ''),
    };
  }

  /** 感谢语占位渲染：{书名}{用户名称}{订单编号} */
  private renderThanks(tpl: string, order: XyOrder): string {
    const title = String(order.title || '资料').slice(0, 30);
    return (tpl || '')
      .replace(/\{书名\}/g, title)
      .replace(/\{用户名称\}/g, order.buyerNick || '买家')
      .replace(/\{订单编号\}/g, order.orderId);
  }

  /**
   * 自动发货主流程（02§7）
   * manual=true 表示手动补发（跳过总开关/黑名单/自动评价）
   */
  async ship(orderId: string, manual = false): Promise<{ ok: boolean; reason?: string; message?: string }> {
    const order = await this.orderRepo.findOne({ where: { orderId } });
    if (!order) throw new HttpException('订单不存在', HttpStatus.BAD_REQUEST);

    // 流水线商品隔离（Mode A 防双发）：executor='ydisks' 的商品由 Ydisks 规则发货，
    // 自动/手动一律不介入（yidian 无法向真实买家发消息，手动补发请走 xy/Ydisks 侧）
    {
      const cfg0 = await this.cfgRepo.findOne({ where: { goodsId: order.goodsId } });
      if (cfg0?.executor === 'ydisks') {
        await this.orderLog(orderId, '引擎跳过', true, '该商品由 Ydisks 规则自动发货（流水线托管），yidian 引擎不介入');
        return { ok: false, reason: '该商品由 Ydisks 自动发货（流水线托管），请在 xy 控制台处理补发' };
      }
    }

    if (!manual) {
      // 总开关
      const basics = await this.basic('basics', { automatic_shipping: 1 });
      if (!basics.automatic_shipping) {
        await this.orderLog(orderId, '自动发货', false, '总开关已关闭，跳过');
        return { ok: false, reason: '自动发货总开关已关闭' };
      }
      // 黑名单（H1 修复）：命中一律不发货；autoClose/shield 只决定是否顺带关单
      // N1 修复：uid 或昵称双通道匹配（真实数据 uid≠昵称，按昵称拉黑也要命中）
      const bl = await this.findBlacklist(order);
      if (bl) {
        const shield = await this.basic('shield', { enabled: 0, auto_close_order: 0 });
        if (bl.autoClose || shield.auto_close_order) {
          order.orderStatus = 4; // 交易关闭
          await this.orderRepo.save(order);
        }
        await this.orderLog(orderId, '黑名单拦截', true,
          `买家 ${order.buyerNick}(${order.buyerUid}) 命中黑名单：${bl.reason || '无备注'}${order.orderStatus === 4 ? '，已自动关单' : '，未发货'}`);
        await this.logs.add('自动发货', `订单 ${orderId} 黑名单拦截${order.orderStatus === 4 ? '并关单' : '（未发货）'}`, 1);
        return { ok: false, reason: order.orderStatus === 4 ? '买家命中黑名单，订单已关闭' : '买家命中黑名单，已拦截不发货' };
      }
      if (order.orderStatus !== 1) {
        return { ok: false, reason: `订单状态为「${['待付款','待发货','待收货','交易完成','交易关闭','退款中','退款成功','买家取消','支付超时','交易成功'][order.orderStatus]}」，无需发货` };
      }
    }

    const cfg = await this.cfgRepo.findOne({ where: { goodsId: order.goodsId } });
    const product = await this.productRepo.findOne({ where: { goodsId: order.goodsId } });
    if (!cfg) {
      await this.orderLog(orderId, '自动发货', false, '商品未配置发货，已进入待办');
      await this.logs.add('自动发货', `订单 ${orderId} 未配置发货`, 0, `goods=${order.goodsId}`);
      return { ok: false, reason: '该商品未配置发货' };
    }

    /* ---- 限购检查：时间窗内已购数量 ≥ quantity → 拦截（auto_close 则关单） ---- */
    if (!manual) {
      const pl: any = cfg.purchaseLimit || {};
      if (Number(pl.quantity) > 0) {
        const winHour = Number(pl.time_limit) > 0 ? Number(pl.time_limit) : 24;
        const since = new Date(Date.now() - winHour * 3600_000).toISOString();
        const bought = await this.orderRepo.createQueryBuilder('o')
          .where('o.goodsId = :g', { g: order.goodsId })
          .andWhere('o.buyerUid = :b', { b: order.buyerUid })
          .andWhere('o.orderId != :cur', { cur: order.orderId })
          .andWhere('o.orderStatus IN (:...st)', { st: [1, 2, 3, 9] })
          .andWhere("datetime(o.payTime) >= datetime(:s)", { s: since })
          .getCount();
        if (bought >= Number(pl.quantity)) {
          if (Number(pl.auto_close)) {
            order.orderStatus = 4;
            await this.orderRepo.save(order);
            await this.orderLog(orderId, '限购拦截', true, `${winHour}h 内已购 ${bought} 件 ≥ 限购 ${pl.quantity} 件，订单自动关闭`);
            await this.logs.add('自动发货', `订单 ${orderId} 限购超量自动关单`, 1);
            return { ok: false, reason: `超出限购（${winHour}小时内限 ${pl.quantity} 件），订单已自动关闭` };
          }
          await this.orderLog(orderId, '限购拦截', false, `${winHour}h 内已购 ${bought} 件 ≥ 限购 ${pl.quantity} 件（未开自动关单，跳过发货）`);
          return { ok: false, reason: `超出限购（${winHour}小时内限 ${pl.quantity} 件），已跳过发货` };
        }
      }
    }

    /* ---- N2 修复：先锁单再扣库存 ----
       条件迁移 orderStatus→2 并打 sendTime 指纹；锁不到=已被并发事件处理，直接退出（绝不取卡）。
       取卡/校验失败按指纹回滚，订单回到原状态，卡密零损耗。
       （H2 原条件 UPDATE 语义保留：自动仅 待发货；手动允许 待发货/待收货/交易完成/交易成功 重跑） */
    const allowed = manual ? [1, 2, 3, 9] : [1];
    const nowIso = new Date().toISOString();
    const prevStatus = order.orderStatus;
    const prevSendTime = order.sendTime;
    const claim = await this.orderRepo.createQueryBuilder()
      .update(XyOrder)
      .set({ orderStatus: 2, sendTime: nowIso })
      .where('orderId = :id AND orderStatus IN (:...st)', { id: orderId, st: allowed })
      .execute();
    if (!claim.affected) {
      await this.orderLog(orderId, '发货跳过', false, '订单状态已被并发处理，本次不重复发货');
      return { ok: false, reason: '订单已由其他流程处理，未重复发货' };
    }

    /* ---- 生成发货内容 ---- */
    let content = '';
    let cards: any[] = [];
    if (cfg.diskType > 0) {
      // 网盘通道：模板为空时拦截，防止把占位文本发给买家
      if (!String(cfg.wpTxt || '').trim()) {
        await this.rollbackClaim(orderId, prevStatus, prevSendTime, nowIso);
        await this.orderLog(orderId, '自动发货', false, '网盘通道内容模板为空，已拦截（请在发货配置填写链接或从网盘选取）');
        await this.logs.add('自动发货', `订单 ${orderId} 网盘模板为空已拦截`, 0, `goods=${order.goodsId}`);
        return { ok: false, reason: '网盘内容模板为空，已拦截发货' };
      }
      content = cfg.wpTxt;
      await this.orderLog(orderId, '生成网盘内容', true, DISK_NAME(cfg.diskType));
    } else {
      // 卡卷通道：原子扣减
      if (!cfg.cdkTypeId) {
        await this.rollbackClaim(orderId, prevStatus, prevSendTime, nowIso);
        await this.orderLog(orderId, '自动发货', false, '卡卷通道未绑定卡卷类型');
        return { ok: false, reason: '卡卷通道未绑定卡卷类型' };
      }
      const num = Math.max(1, cfg.cdkSendNum) * order.totalNum;
      const take = await this.cdk.takeCards(cfg.cdkTypeId, num, orderId);
      if (!take.ok) {
        await this.rollbackClaim(orderId, prevStatus, prevSendTime, nowIso);
        await this.orderLog(orderId, '自动发货', false, `卡密库存不足：需要 ${num} 张，剩余 ${take.remain} 张（已触发预警）`);
        await this.logs.add('自动发货', `订单 ${orderId} 卡密不足`, 0, `需${num}剩${take.remain}`);
        return { ok: false, reason: `卡密库存不足（剩余 ${take.remain} 张），已预警` };
      }
      cards = take.cards;
      content = cards.map((c) => (c.cardPwd ? `${c.cardNo}----${c.cardPwd}` : c.cardNo)).join('\n');
      await this.orderLog(orderId, '取卡密', true, `取出 ${cards.length} 张，剩余 ${take.remain}`);
    }

    /* ---- 组装消息 ---- */
    const decl = await this.basic('shipping_declaration', { template: '' });
    let message = this.composeMessage(cfg, content, order);
    if (decl?.template) { await this.getDeclBase(); message += '\n' + this.renderDeclaration(decl.template, order); }
    const evidence = cfg.shippingEvidence || { open: 0, txt: '', images: [] };
    if (evidence.open) {
      message += '\n' + (evidence.txt || '');
    }

    /* ---- 写发货快照（按锁单指纹条件写入；M3：手动补发旧快照追加进 history） ---- */
    const snapshot: any = {
      channel: cfg.diskType > 0 ? 'wp' : 'cdk',
      channel_name: cfg.diskType > 0 ? DISK_NAME(cfg.diskType) : (cfg.xmCdkname || '卡卷'),
      message,
      cards: cards.map((c) => ({ no: c.cardNo })),
      evidence: evidence.open ? evidence : null,
      sent_at: new Date().toISOString(),
      manual,
    };
    if (manual && order.deliveryContent) {
      const prev = order.deliveryContent;
      snapshot.history = [...(prev.history || []), prev];
    }
    const upd = await this.orderRepo.createQueryBuilder()
      .update(XyOrder)
      .set({ deliveryContent: snapshot })
      .where('orderId = :id AND orderStatus = 2 AND sendTime = :t', { id: orderId, t: nowIso })
      .execute();
    if (!upd.affected) {
      // 极小概率：锁单后、写快照前被手动补发接管。内容已生成，落日志供人工核对
      await this.orderLog(orderId, '发货跳过', false, `写入快照时订单已被其他流程接管，已生成内容请人工核对：\n${content.slice(0, 200)}`);
      await this.logs.add('自动发货', `订单 ${orderId} 快照写入被并发接管，需人工核对`, 0);
      return { ok: false, reason: '订单已被其他流程处理，内容去向见订单日志' };
    }
    order.orderStatus = 2;
    order.sendTime = nowIso;
    order.deliveryContent = snapshot;
    await this.orderLog(orderId, manual ? '手动发货' : '发送消息并确认发货', true, message.slice(0, 200));

    /* ---- 扣减商品库存 ---- */
    if (product) {
      product.quan = Math.max(0, product.quan - order.totalNum);
      product.ficti += order.totalNum;
      await this.productRepo.save(product);
      if (cfg.autoOffshelf && product.quan <= 0) {
        product.itemStatus = 0;
        product.isShow = 0;
        await this.productRepo.save(product);
        await this.orderLog(orderId, '售罄自动下架', true, `「${product.storeName}」库存归零已自动下架`);
      }
    }

    /* ---- 自动评价（触发条件 0=发货后立即） ---- */
    if (!manual) {
      const rateCfg = await this.rateCfgRepo.findOne({ where: { id: 1 } });
      if (rateCfg?.autoRate && rateCfg.autoRateTrigger === 0 && this.rateBound(rateCfg, order.goodsId)) {
        await this.autoRate(order, rateCfg);
      }
    }

    await this.logs.add('自动发货', `订单 ${orderId} 发货成功`, 1, `通道=${order.deliveryContent.channel_name}`);
    return { ok: true, message };
  }

  /**
   * ============ Mode B：真实订单发货（yidian 引擎接管，经 xy 代理调 Ydisks） ============
   * 安全守卫：
   *  1) SIM 守卫——orderId 非纯数字≥12位（模拟单）一律拒绝真实发送
   *  2) live 开关——basic_config.mode_b_live=0 时走完整决策但只落 [演练] 日志，不外发
   */
  async shipReal(orderId: string, opts: { force?: boolean } = {}): Promise<{ ok: boolean; reason?: string; message?: string; drill?: boolean; confirmed?: boolean }> {
    const order = await this.orderRepo.findOne({ where: { orderId } });
    if (!order) throw new HttpException('订单不存在', HttpStatus.BAD_REQUEST);

    // SIM 守卫：只允许「同步标记的真实订单」进入真实发送（isReal=1，种子/模拟单恒为 0）
    if (!order.isReal) {
      return { ok: false, reason: '模拟订单不能走真实发货通道（SIM 守卫）' };
    }
    const cfg = await this.cfgRepo.findOne({ where: { goodsId: order.goodsId } });
    if (!cfg) return { ok: false, reason: '该商品未配置发货' };
    if (cfg.executor !== 'yidian') {
      return { ok: false, reason: `该商品由 ${cfg.executor === 'ydisks' ? 'Ydisks 规则' : '本地'}发货，yidian 引擎不介入` };
    }
    if (order.orderStatus !== 1 && !opts.force) {
      return { ok: false, reason: `订单状态非「待发货」，跳过（当前：${['待付款','待发货','待收货','交易完成','交易关闭','退款中','退款成功','买家取消','支付超时','交易成功'][order.orderStatus]}）；手动补发可强制执行` };
    }

    const basics = await this.basic('basics', { automatic_shipping: 1 });
    if (!basics.automatic_shipping) return { ok: false, reason: '自动发货总开关已关闭' };
    const live = await this.basic('mode_b_live', 0);
    const isLive = Number(live) === 1 || live === true;

    // ---- 决策段（与 ship() 同规则）：黑名单（N1：uid/昵称双通道） ----
    const bl = await this.findBlacklist(order);
    if (bl) {
      const shield = await this.basic('shield', { enabled: 0, auto_close_order: 0 });
      if (bl.autoClose || shield.auto_close_order) {
        order.orderStatus = 4;
        await this.orderRepo.save(order);
      }
      await this.orderLog(orderId, '黑名单拦截', true, `买家 ${order.buyerNick} 命中黑名单${order.orderStatus === 4 ? '，订单已关单（注：平台侧关单需到闲鱼 App 处理）' : '，未发货'}`);
      return { ok: false, reason: '买家命中黑名单，已拦截' };
    }

    // ---- 限购 ----
    const pl: any = cfg.purchaseLimit || {};
    if (Number(pl.quantity) > 0) {
      const winHour = Number(pl.time_limit) > 0 ? Number(pl.time_limit) : 24;
      const since = new Date(Date.now() - winHour * 3600_000).toISOString();
      const bought = await this.orderRepo.createQueryBuilder('o')
        .where('o.goodsId = :g', { g: order.goodsId })
        .andWhere('o.buyerUid = :b', { b: order.buyerUid })
        .andWhere('o.orderId != :cur', { cur: order.orderId })
        .andWhere('o.orderStatus IN (:...st)', { st: [1, 2, 3, 9] })
        .andWhere("datetime(o.createTime) >= datetime(:s)", { s: since })
        .getCount();
      if (bought >= Number(pl.quantity)) {
        await this.orderLog(orderId, '限购拦截', true, `${winHour}h 内已购 ${bought} ≥ 限购 ${pl.quantity}`);
        return { ok: false, reason: `超出限购（${winHour}小时内限 ${pl.quantity} 件）` };
      }
    }

    // ---- 演练模式：完整决策（黑名单/限购已过），但短路在取卡之前——
    //     不烧卡、日志不含真实卡密；消息内容用占位预览 ----
    if (!isLive) {
      const previewNum = Math.max(1, cfg.cdkSendNum) * order.totalNum;
      const content = cfg.diskType > 0
        ? cfg.wpTxt
        : `（演练预览：正式发货时此处取出 ${previewNum} 张卡密，内容略）`;
      const decl0 = await this.basic('shipping_declaration', { template: '' });
      let preview = this.composeMessage(cfg, content, order);
      if (decl0?.template) { await this.getDeclBase(); preview += '\n' + this.renderDeclaration(decl0.template, order); }
      const ev0 = cfg.shippingEvidence || { open: 0, txt: '' };
      if (Number(ev0.open)) preview += '\n' + (ev0.txt || '');
      // P0.3：演练预览按真实发送形态展示两条消息
      const split0 = await this.getSplitCfg();
      const thanks0 = this.renderThanks(split0.thanks, order);
      if (split0.enabled && thanks0) {
        preview = `【第一条·问候】\n${thanks0}\n\n【第二条·资料】\n${[split0.wrap, preview].filter(Boolean).join('\n')}`;
      } else if (split0.wrap) {
        preview = `${split0.wrap}\n${preview}`;
      }
      await this.orderLog(orderId, 'Mode B 发货 [演练]', true,
        `live 未开启，未真实发送、未取卡。将发送的消息：\n${preview.slice(0, 400)}`);
      await this.logs.add('自动发货', `真实订单 ${orderId} [演练] 决策完成未外发`, 1);
      return { ok: true, drill: true, message: preview };
    }

    /* ---- N2 修复：先锁单再取卡。条件迁移→待收货 + sendTime 指纹；
       锁不到=已被并发事件处理（10s 同步连发场景），直接退出不烧卡 ---- */
    const claimIso = new Date().toISOString();
    const prevStatus = order.orderStatus;
    const prevSendTime = order.sendTime;
    const claim = await this.orderRepo.createQueryBuilder()
      .update(XyOrder)
      .set({ orderStatus: 2, sendTime: claimIso })
      .where('orderId = :id AND orderStatus IN (:...st)', { id: orderId, st: opts.force ? [1, 2, 3, 9] : [1] })
      .execute();
    if (!claim.affected) {
      await this.orderLog(orderId, 'Mode B 发货跳过', false, '订单状态已被并发处理，本次不重复发货');
      return { ok: false, reason: '订单已由其他流程处理，未重复发货' };
    }

    // ---- 生成发货内容（取卡密原子扣减 / 网盘模板）；失败按指纹回滚锁单 ----
    let content = '';
    let cards: any[] = [];
    if (cfg.diskType > 0) {
      if (!String(cfg.wpTxt || '').trim()) {
        await this.rollbackClaim(orderId, prevStatus, prevSendTime, claimIso);
        await this.orderLog(orderId, 'Mode B 发货', false, '网盘内容模板为空，已拦截');
        return { ok: false, reason: '网盘内容模板为空，已拦截' };
      }
      content = cfg.wpTxt;
    } else {
      if (!cfg.cdkTypeId) {
        await this.rollbackClaim(orderId, prevStatus, prevSendTime, claimIso);
        return { ok: false, reason: '卡卷通道未绑定卡卷类型' };
      }
      const num = Math.max(1, cfg.cdkSendNum) * order.totalNum;
      const take = await this.cdk.takeCards(cfg.cdkTypeId, num, orderId);
      if (!take.ok) {
        await this.rollbackClaim(orderId, prevStatus, prevSendTime, claimIso);
        await this.orderLog(orderId, 'Mode B 发货', false, `卡密不足：需 ${num} 剩 ${take.remain}`);
        await this.logs.add('自动发货', `真实订单 ${orderId} 卡密不足`, 0, `需${num}剩${take.remain}`);
        return { ok: false, reason: `卡密库存不足（剩余 ${take.remain} 张），已预警` };
      }
      cards = take.cards;
      content = take.cards.map((c) => (c.cardPwd ? `${c.cardNo}----${c.cardPwd}` : c.cardNo)).join('\n');
    }

    // ---- 组装消息 ----
    const decl = await this.basic('shipping_declaration', { template: '' });
    let message = this.composeMessage(cfg, content, order);
    if (decl?.template) { await this.getDeclBase(); message += '\n' + this.renderDeclaration(decl.template, order); }
    const evidence = cfg.shippingEvidence || { open: 0, txt: '' };
    if (Number(evidence.open)) message += '\n' + (evidence.txt || '');

    // ---- P0.3 发货话术安全化：拆两条发送 ----
    // 第一条·问候（感谢语，无链接无卡密）：失败只记日志继续——资料消息才是关键路径
    // 第二条·资料（链接包装语 + 完整发货内容）：失败走既有回滚（状态回滚+退卡）
    const split = await this.getSplitCfg();
    const thanks = this.renderThanks(split.thanks, order);
    let sendText = message;
    if (split.enabled && thanks) {
      const t1 = await this.sendRealMessage(order, thanks);
      await this.orderLog(orderId, 'Mode B 发消息①问候', t1.ok,
        t1.ok ? thanks.slice(0, 150) : `发送失败（${t1.reason}），继续发送资料消息`);
      if (split.wrap) sendText = `${split.wrap}\n${message}`;
      // 快照/日志按两段完整形态记录
      message = `【第一条·问候】\n${thanks}\n———\n【第二条·资料】\n${sendText}`;
    } else if (split.wrap) {
      sendText = `${split.wrap}\n${message}`;
      message = sendText;
    }

    // ---- 真实执行：查会话 → 发消息 → 确认发货 ----
    // 审查修复(P0-1/P0-3): 双发链根除——
    //  消息发送失败: 回滚锁单 + 退卡(cdk) + 不扣库存, 订单回待发货可安全重试
    //  消息发送成功但确认失败: 保持状态2(货已发出!), 标记 confirm_pending 并推通知,
    //    绝不回滚状态(曾致"已发货被打回待发货→人工再发=双发"), 人工只需补"确认"动作
    const sent = await this.sendRealMessage(order, sendText);

    if (!sent.ok) {
      await this.rollbackClaim(orderId, prevStatus, prevSendTime, claimIso);
      if (cards.length) {
        const returned = await this.cdk.returnCards(orderId);
        await this.orderLog(orderId, 'Mode B 发货失败', false,
          `消息发送失败（${sent.reason}）；已回滚订单状态并退还 ${returned} 张卡密，未扣库存，可安全重试`);
      } else {
        await this.orderLog(orderId, 'Mode B 发货失败', false, `消息发送失败（${sent.reason}）；已回滚订单状态，未扣库存`);
      }
      await this.logs.add('自动发货', `真实订单 ${orderId} 消息发送失败（已回滚+退卡）`, 0);
      return { ok: false, reason: sent.reason, message };
    }

    // 消息已发出 → 确认发货（status_only）
    let confirmed = false;
    try {
      await this.panRef.callXy('post', '/api/yd/orders/manual-ship', {
        order_ids: [orderId], ship_mode: 'status_only',
      });
      confirmed = true;
    } catch (e: any) {
      await this.orderLog(orderId, '确认发货失败', false,
        `消息已送达但平台确认失败：${String(e?.message || e).slice(0, 120)}——货已发出，请到闲鱼 App 补点确认发货，切勿重新发货`);
    }

    order.deliveryContent = {
      channel: cfg.diskType > 0 ? 'wp' : 'cdk',
      channel_name: cfg.diskType > 0 ? DISK_NAME(cfg.diskType) : (cfg.xmCdkname || '卡卷'),
      message, cards: cards.map((c) => ({ no: c.cardNo })),
      sent_at: new Date().toISOString(), manual: false, mode: 'mode-b-real',
      real_sent: true, confirm: confirmed, confirm_pending: !confirmed,
    };
    order.orderStatus = 2;
    order.sendTime = new Date().toISOString();
    await this.orderRepo.save(order);

    // 库存扣减 + 售罄下架（审查修复 P0-3: 仅消息成功才扣）
    const product = await this.productRepo.findOne({ where: { goodsId: order.goodsId } });
    if (product) {
      product.quan = Math.max(0, product.quan - order.totalNum);
      if (cfg.autoOffshelf && product.quan <= 0) {
        product.itemStatus = 0; product.isShow = 0;
      }
      await this.productRepo.save(product);
    }

    await this.orderLog(orderId, 'Mode B 真实发货', true,
      `消息已发送给买家${confirmed ? '，订单已确认发货' : '；⚠️平台确认失败需人工到闲鱼App补确认（勿重发）'}：\n${message.slice(0, 200)}`);
    await this.logs.add('自动发货', `真实订单 ${orderId} Mode B 发货成功${confirmed ? '' : '（确认待补）'}`, 1);
    if (!confirmed) {
      await this.logs.add('自动发货', `真实订单 ${orderId} ⚠️消息已发出但平台确认失败，请到闲鱼App补点确认（勿重新发货）`, 0);
    }
    return { ok: true, message, confirmed };
  }

  /** 真实发消息：查 chat 会话 → POST chat/messages（sendRealMessagePublic 供催收货等复用） */
  async sendRealMessagePublic(order: XyOrder, text: string): Promise<{ ok: boolean; reason?: string }> {
    return this.sendRealMessage(order, text);
  }

  private async sendRealMessage(order: XyOrder, text: string): Promise<{ ok: boolean; reason?: string }> {
    try {
      // 查该账号会话列表，按买家ID或商品匹配
      const s: any = await this.panRef.callXy('get',
        `/api/yd/chat/sessions?account_id=${encodeURIComponent(order.shopNick)}`);
      const sessions = s?.sessions || s?.data || (Array.isArray(s) ? s : []);
      // 审查修复(P0-2): 删除 item_id 兜底匹配——按商品匹配可能命中"另一买家咨询同商品"的会话，
      // 卡密/网盘链接会发错人。只允许买家ID精确匹配；找不到=失败走回滚+退卡路径。
      const hit = (sessions as any[]).find((x) =>
        String(x.peer_user_id || x.buyer_user_id || x.peer_userId || x.user_id || '') === order.buyerUid);
      const chatId = hit?.chat_id || hit?.sessionId || hit?.session_id;
      if (!chatId) {
        await this.orderLog(order.orderId, '会话定位失败', false,
          `未在账号 ${order.shopNick} 会话列表找到买家 ${order.buyerUid}（可能买家未发起过聊天）`);
        return { ok: false, reason: '未找到买家会话，无法发送消息' };
      }
      await this.panRef.callXy('post', '/api/yd/chat/messages', {
        account_id: order.shopNick,
        chat_id: chatId,
        peer_user_id: order.buyerUid,
        peer_name: order.buyerNick,
        item_id: order.goodsId,
        item_title: order.title,
        text,
      });
      return { ok: true };
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e).slice(0, 120) };
    }
  }

  private rateBound(cfg: RateConfig, goodsId: string): boolean {
    if (!cfg.bindGoodsIds) return true;
    const ids = cfg.bindGoodsIds.split(',').map((s) => s.trim()).filter(Boolean);
    return ids.length === 0 || ids.includes(goodsId);
  }

  /** 自动评价（3 条文案轮换） */
  async autoRate(order: XyOrder, cfg?: RateConfig) {
    const rateCfg = cfg || await this.rateCfgRepo.findOne({ where: { id: 1 } });
    if (!rateCfg?.autoRate) return null;
    const contents = [rateCfg.rateContent1, rateCfg.rateContent2, rateCfg.rateContent3].filter(Boolean);
    if (!contents.length) return null;
    const pick = contents[crypto.randomInt(0, contents.length)];
    const rec = await this.rateRepo.save(this.rateRepo.create({
      shopAccount: order.shopNick, orderId: order.orderId,
      buyerNick: order.buyerNick, score: 5, content: pick,
      isSeller: 1, anonymous: rateCfg.autoRateAnonymous,
    }));
    order.rateStatus = 1;
    await this.orderRepo.save(order);
    await this.orderLog(order.orderId, '自动评价', true, `${rateCfg.autoRateAnonymous ? '[匿名] ' : ''}${pick}`);
    return rec;
  }

  /** 好评事件触发自动评价（触发条件=1 买家好评后） */
  async autoRateOnceIfConfigured(orderId: string) {
    const order = await this.orderRepo.findOne({ where: { orderId } });
    if (!order) throw new HttpException('订单不存在', HttpStatus.BAD_REQUEST);
    const cfg = await this.rateCfgRepo.findOne({ where: { id: 1 } });
    if (!cfg?.autoRate || cfg.autoRateTrigger !== 1 || order.rateStatus === 1) return { done: false };
    const rec = await this.autoRate(order, cfg);
    return { done: !!rec, content: rec?.content || '' };
  }

  /** 好评送礼（买家好评事件 → 补发；M2 修复：幂等，已送礼不重复取卡） */
  async goodCommentGift(orderId: string) {
    const order = await this.orderRepo.findOne({ where: { orderId } });
    if (!order) throw new HttpException('订单不存在', HttpStatus.BAD_REQUEST);
    if (order.deliveryContent?.gift) {
      return { ok: false, reason: '该订单已送过好评礼，不重复发送' };
    }
    const rateCfg = await this.rateCfgRepo.findOne({ where: { id: 1 } });
    if (!rateCfg || !rateCfg.giftType) {
      return { ok: false, reason: '未开启评价送礼' };
    }
    let content = '';
    if (rateCfg.giftType === 2) {
      content = rateCfg.giftWpTxt || '（送礼网盘链接未配置）';
    } else if (rateCfg.giftType === 1) {
      if (!rateCfg.giftCdkTypeId) return { ok: false, reason: '送礼卡卷未绑定类型' };
      const take = await this.cdk.takeCards(rateCfg.giftCdkTypeId, Math.max(1, rateCfg.giftCdkSendNum), orderId + ':gift');
      if (!take.ok) {
        await this.orderLog(orderId, '好评送礼', false, `送礼卡密不足（剩 ${take.remain}）`);
        return { ok: false, reason: `送礼卡密不足（剩余 ${take.remain} 张）` };
      }
      content = take.cards.map((c: any) => (c.cardPwd ? `${c.cardNo}----${c.cardPwd}` : c.cardNo)).join('\n');
    }
    // 真实订单：先真发送，发送成功才落"已送"标记——避免烧卡(卡密已扣但买家永远收不到)
    if (order.isReal) {
      const sent = await this.sendRealMessagePublic(order, `感谢好评～送您一份小礼物：\n${content}`);
      if (!sent.ok) {
        // 发送失败退卡，送礼标记不落 → 下次事件可重试
        if (rateCfg.giftType === 1) await this.cdk.returnCards(orderId + ':gift');
        await this.orderLog(orderId, '好评送礼', false, `发送失败已退卡：${String(sent.reason || '').slice(0, 80)}`);
        return { ok: false, reason: '送礼消息发送失败：' + String(sent.reason || '').slice(0, 80) };
      }
    }
    await this.orderLog(orderId, '好评送礼', true, `追加发送：${content.slice(0, 100)}`);
    await this.logs.add('自动发货', `订单 ${orderId} 好评送礼`, 1, rateCfg.giftType === 2 ? '网盘' : '卡卷');
    if (!order.deliveryContent) order.deliveryContent = {} as any;   // 无发货内容也留送礼快照
    order.deliveryContent.gift = { content, sent_at: new Date().toISOString() };
    await this.orderRepo.save(order);
    return { ok: true, content };
  }

  /** AI 智能回复兜底（易店同款能力移植）：关键词层未命中时走 xy LLM 通道生成回复 */
  private async aiReplyFallback(text: string, goodsId?: string): Promise<string> {
    const ai = await this.basic('ai_reply', null);
    if (!ai || !ai.enabled) return '';
    // 黑名单关键词：命中则不 AI 回复
    const bl = (ai.blacklist || []).filter(Boolean);
    if (bl.some((k: string) => text.includes(k))) return '';
    // 白名单关键词：仅这些词才 AI 回复（配置了才生效）
    const wl = (ai.whitelist || []).filter(Boolean);
    if (wl.length && !wl.some((k: string) => text.includes(k))) return '';
    let product: Product | null = null;
    if (goodsId) product = await this.productRepo.findOne({ where: { goodsId } });
    const phrases = (ai.phrases || []).filter(Boolean);
    const prompt = [
      String(ai.prompt || '你是一个专业的电商客服助手，请友好、专业、简洁地回答客户的问题。'),
      phrases.length ? `
常用短语库（优先使用）：
${phrases.join('\n')}` : '',
      product ? `
当前咨询的商品：《${product.storeName}》 价格 ¥${product.price}` : '',
      `
请直接输出给买家的回复内容（不超过 ${Number(ai.maxLen) || 300} 字，不要任何解释或前缀）。买家的问题：${text}`,
    ].join('');
    try {
      const r: any = await this.panRef.callXy('post', '/api/ai/chat', { prompt, max_tokens: Number(ai.maxLen) || 300 }, 60_000);
      return String(r?.text || '').trim();
    } catch {
      return '';
    }
  }

  /** 自动回复匹配：精确 / 模糊 / 正则（+AI 智能兜底） */
  async matchReply(text: string, goodsId?: string): Promise<{ hit?: boolean; reply?: string; rule?: any; seekingFlowers: boolean }> {
    const basics = await this.basic('basics', { free_reply: 1, seeking_flowers: 1 });
    if (!basics.free_reply) return { hit: false, seekingFlowers: false };
    const rules = await this.ruleRepo.find({ where: { enabled: 1 }, order: { id: 'ASC' } });
    for (const r of rules) {
      if (r.scope === 'goods' && goodsId) {
        const ids = r.goodsIds || [];
        if (ids.length && !ids.includes(goodsId)) continue;
      }
      let hit = false;
      if (r.matchType === 'exact') hit = r.keyword === text;
      else if (r.matchType === 'regex') { try { hit = new RegExp(r.keyword).test(text); } catch { hit = false; } }
      else hit = text.includes(r.keyword);
      if (hit) {
        let reply = r.replyContent || '';
        if (r.replyTemplateId) {
          const tpl = await this.tplRepo.findOne({ where: { id: r.replyTemplateId } });
          if (tpl) reply = tpl.type === 'image' ? tpl.imageUrl : tpl.content;
        }
        await this.logs.add('消息发送', `自动回复命中「${r.keyword}」`, 1, text.slice(0, 50));
  return { hit: true, reply, rule: { id: r.id, keyword: r.keyword, matchType: r.matchType }, seekingFlowers: !!basics.seeking_flowers };
      }
    }
    const aiReply = await this.aiReplyFallback(text, goodsId);
    if (aiReply) return { hit: true, reply: aiReply, rule: { keyword: '(AI)', matchType: 'ai' }, seekingFlowers: !!basics.seeking_flowers };
    return { hit: false, seekingFlowers: !!basics.seeking_flowers };
  }
}

/* ================= 模拟器（M2 验收 / M3 开发联调） ================= */
@Injectable()
export class SimulatorService {
  constructor(
    private engine: EngineService,
    @InjectRepository(XyOrder) private orderRepo: Repository<XyOrder>,
    @InjectRepository(Product) private productRepo: Repository<Product>,
    @InjectRepository(GrouponOrder) private grouponRepo: Repository<GrouponOrder>,
    private logs: LogService,
  ) {}

  /** 模拟买家付款：创建订单并触发自动发货 */
  async simulatePayment(body: any) {
    const goodsId = String(body.goods_id || '');
    const p = await this.productRepo.findOne({ where: { goodsId } });
    if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
    const num = Math.max(1, Number(body.num || 1));
    const orderId = 'SIM' + Date.now().toString() + Math.floor(Math.random() * 90 + 10);
    // N1 修复：uid 由昵称派生保持稳定——同一买家多次下单 uid 不变，黑名单按 uid/昵称均可命中
    const buyerNick = String(body.buyer_nick || '模拟买家' + Math.floor(Math.random() * 99));
    const buyerUid = String(body.buyer_uid
      || 'u_' + crypto.createHash('md5').update(buyerNick).digest('hex').slice(0, 10));
    const order = this.orderRepo.create({
      orderId,
      shopNick: p.nickId,
      goodsId,
      title: p.storeName,
      buyerUid,
      buyerNick,
      money: Number(body.money ?? p.price * num),
      pay: p.price * num,
      totalNum: num,
      orderStatus: 1,
      payTime: new Date().toISOString(),
      createTime: new Date().toISOString(),
      beizu: body.beizu || '',
    });
    await this.orderRepo.save(order);
    await this.logs.add('订单执行', `模拟付款事件 ${orderId}`, 1, `goods=${p.storeName}`);
    const result = await this.engine.ship(orderId, false);
    const fresh = await this.orderRepo.findOne({ where: { orderId } });
    return { order: this.orderOut(fresh), ship_result: result };
  }

  /** 模拟小刀议价：≤免拼价自动接受并转发货 */
  async simulateBargain(body: any) {
    const goodsId = String(body.goods_id || '');
    const p = await this.productRepo.findOne({ where: { goodsId } });
    if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
    const price = Number(body.price || 0);
    const buyer = String(body.buyer_nick || '议价买家');
    const g = await this.grouponRepo.save(this.grouponRepo.create({
      goodsId, goodsName: p.storeName, nick: p.nickId, price, buyerNick: buyer, grouponStatus: 0,
    }));
    if (p.grouponPrice == null || price > p.grouponPrice) {
      await this.logs.add('订单执行', `小刀单挂起（${price} > 免拼价 ${p.grouponPrice ?? '未设置'}）`, 0);
      return { accepted: false, groupon_id: g.id, reason: `议价 ${price} 高于免拼价 ${p.grouponPrice ?? '（未设置）'}，单据挂起待刀成` };
    }
    g.grouponStatus = 1;
    const pay = await this.simulatePayment({ goods_id: goodsId, buyer_nick: buyer, money: price, num: 1 });
    g.orderId = pay.order.order_id;
    await this.grouponRepo.save(g);
    return { accepted: true, groupon_id: g.id, ...pay };
  }

  orderOut(o: XyOrder) {
    return {
      order_id: o.orderId, shop_nick: o.shopNick, goods_id: o.goodsId, title: o.title,
      buyer_nick: o.buyerNick, buyer_id: o.buyerUid,
      money: o.money, pay: o.pay, total_num: o.totalNum,
      order_status: o.orderStatus,
      order_status_name: ['待付款','待发货','待收货','交易完成','交易关闭','退款中','退款成功','买家取消','支付超时','交易成功'][o.orderStatus],
      pay_time: o.payTime, send_time: o.sendTime, beizu: o.beizu,
      delivery_content: o.deliveryContent, rate_status: o.rateStatus,
    };
  }
}

@Controller()
export class EngineController {
  constructor(private sim: SimulatorService, private engine: EngineService) {}

  @Post('engine/simulate_payment')
  payment(@Body() b: any) { return this.sim.simulatePayment(b); }

  @Post('engine/simulate_bargain')
  bargain(@Body() b: any) { return this.sim.simulateBargain(b); }

  @Post('engine/simulate_message')
  async message(@Body() b: any) {
    const r = await this.engine.matchReply(String(b.content || ''), b.goods_id);
    return { hit: !!r.reply, reply: r.reply || '', rule: r.rule || null, seeking_flowers: r.seekingFlowers };
  }

  @Post('engine/simulate_good_comment')
  async goodComment(@Body() b: any) {
    const orderId = String(b.order_id || '');
    const cfg = await this.engine.autoRateOnceIfConfigured(orderId); // 触发条件=好评后
    const gift = await this.engine.goodCommentGift(orderId);
    return { auto_rate: cfg, gift };
  }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([XyOrder, OrderLog, Product, DeliveryConfig, BasicConfig, Blacklist, RateConfig, RateRecord, ReplyRule, MessageTemplate, GrouponOrder]),
    LogModule,
    CdkModule,
    PanModule,
  ],
  controllers: [EngineController],
  providers: [EngineService, SimulatorService],
  exports: [EngineService, SimulatorService],
})
export class EngineModule {}
