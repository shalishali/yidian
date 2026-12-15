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
import { withDbTransaction } from '../common/tx-lock';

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

  private dbTx<T>(work: (em: any) => Promise<T>): Promise<T> {
    return withDbTransaction(() => this.orderRepo.manager.transaction(work));
  }

  private readonly deliveryLeaseMs = 10 * 60_000;

  private retryDelayMs(retryCount: number): number {
    return 30_000 * Math.pow(2, Math.min(4, Math.max(0, retryCount)));
  }

  /** 单订单发货租约：状态、尝试号、库存预扣在一个事务内原子提交。 */
  private async claimDelivery(orderId: string, opts: { manual: boolean; allowResend?: boolean }): Promise<{ ok: boolean; claim?: any; reason?: string }> {
    const attemptId = crypto.randomUUID();
    const nowMs = Date.now();
    try {
      return await this.dbTx(async (em) => {
        const order = await em.findOne(XyOrder, { where: { orderId } });
        if (!order) return { ok: false, reason: '订单不存在' };
        const isManual = !!opts.manual;
        const allowedStatuses = isManual ? [1, 2, 3, 9] : [1];
        if (!allowedStatuses.includes(order.orderStatus)) return { ok: false, reason: '订单状态不满足发货条件' };
        const state = order.deliveryState || '';
        if (state === 'sending') {
          const active = !!order.deliveryLeaseUntil && Date.parse(order.deliveryLeaseUntil) > nowMs;
          if (active) return { ok: false, reason: '订单正在由另一发货任务处理，请稍后刷新' };
          await em.createQueryBuilder().update(XyOrder)
            .set({ deliveryState: 'send_unknown', deliveryAttemptId: null, deliveryLeaseUntil: null, deliveryLastError: '发货租约已过期，结果不明' })
            .where("orderId = :id AND deliveryState = 'sending'", { id: orderId }).execute();
          return { ok: false, reason: '上次发货超时，结果不明；已阻止自动重发，请核对后再处理' };
        }
        if ((state === 'send_unknown' || state === 'confirm_pending' || state === 'done') && !(isManual && opts.allowResend)) {
          return { ok: false, reason: state === 'confirm_pending'
            ? '消息已发出并等待平台确认，不能重复发货；请到闲鱼App确认，确需重发需明确显式允许'
            : '上次发送结果不明，可能已送达；禁止自动重发，请核对后明确显式允许重发' };
        }
        if (isManual && state && !['', 'retryable', 'done', 'blocked', 'send_unknown', 'confirm_pending'].includes(state)) {
          return { ok: false, reason: '未知发货状态，已拒绝重复发送' };
        }
        if (!isManual && state !== '' && state !== 'retryable') return { ok: false, reason: '订单已处理或已锁定，本次不重复发货' };
        if (!isManual && state === 'retryable') {
          if ((order.deliveryRetryCount || 0) >= 5) return { ok: false, reason: '自动重试已达上限，需人工处理' };
          if (order.deliveryNextRetryAt && Date.parse(order.deliveryNextRetryAt) > nowMs) return { ok: false, reason: '尚未到重试时间' };
        }
        const qty = Math.max(1, Math.floor(Number(order.totalNum) || 1));
        let stockState = Number(order.stockDeducted || 0);
        let reserved = false;
        let stockManaged = false;
        if (stockState === 0) {
          const product = await em.findOne(Product, { where: { goodsId: order.goodsId } });
          if (product) {
            const unlimited = product.isVirtual === 1 && Number(product.quan) <= 0;
            if (unlimited) {
              stockState = 2;
            } else {
              stockManaged = true;
              const upd = await em.createQueryBuilder().update(Product)
                .set({ quan: () => 'quan - ' + qty })
                .where('goodsId = :gid AND quan >= :qty', { gid: order.goodsId, qty }).execute();
              if (!upd.affected) {
                const err = '库存不足，需要 ' + qty + ' 件；未取卡、未发送';
                await em.createQueryBuilder().update(XyOrder)
                  .set({ deliveryState: 'retryable', deliveryNextRetryAt: new Date(Date.now() + 60_000).toISOString(), deliveryLastError: err })
                  .where("orderId = :id AND orderStatus = :st AND COALESCE(deliveryState, '') = :state", { id: orderId, st: order.orderStatus, state })
                  .execute();
                return { ok: false, reason: err };
              }
              reserved = true;
              stockState = 1;
            }
          } else {
            stockState = 2;
          }
        } else if (stockState === 1) {
          stockManaged = true;
        }
        const claimTime = new Date().toISOString();
        const freshLease = new Date(Date.now() + this.deliveryLeaseMs).toISOString();
        const upd = await em.createQueryBuilder().update(XyOrder)
          .set({ orderStatus: 2, sendTime: claimTime, deliveryState: 'sending', deliveryAttemptId: attemptId,
            deliveryLeaseUntil: freshLease, deliveryNextRetryAt: null, deliveryLastError: null, stockDeducted: stockState })
          .where("orderId = :id AND orderStatus = :prevStatus AND COALESCE(deliveryState, '') = :prevState AND COALESCE(deliveryAttemptId, '') = :prevAttempt",
            { id: orderId, prevStatus: order.orderStatus, prevState: state, prevAttempt: order.deliveryAttemptId || '' })
          .execute();
        if (!upd.affected) throw new Error('DELIVERY_CLAIM_RACE');
        const fresh = await em.findOne(XyOrder, { where: { orderId } });
        return { ok: true, claim: { attemptId, prevStatus: order.orderStatus, prevSendTime: order.sendTime,
          prevState: state, prevAttemptId: order.deliveryAttemptId || null, reservedStock: reserved,
          stockState, stockManaged, retryCount: Number(order.deliveryRetryCount || 0), order: fresh } };
      });
    } catch (e: any) {
      if (String(e?.message || '').includes('DELIVERY_CLAIM_RACE')) return { ok: false, reason: '订单已被并发流程处理，未重复发货' };
      throw e;
    }
  }

  /** 仅当状态仍是本次 sending 尝试时才回滚订单与预扣库存。 */
  private async failDeliveryBeforeSend(orderId: string, attemptId: string, kind: 'retryable' | 'blocked', reason: string, claim: any): Promise<boolean> {
    const nextCount = Number(claim?.retryCount || 0) + 1;
    let finalKind = kind;
    if (finalKind === 'retryable' && ['send_unknown', 'confirm_pending', 'done'].includes(claim?.prevState)) finalKind = 'blocked';
    const canRetry = finalKind === 'retryable' && nextCount < 5;
    const nextAt = canRetry ? new Date(Date.now() + this.retryDelayMs(nextCount)).toISOString() : null;
    try {
      return await this.dbTx(async (em) => {
        const upd = await em.createQueryBuilder().update(XyOrder)
          .set({ orderStatus: claim.prevStatus, sendTime: claim.prevSendTime,
            deliveryState: canRetry ? 'retryable' : 'blocked', deliveryAttemptId: null, deliveryLeaseUntil: null,
            deliveryNextRetryAt: nextAt, deliveryLastError: String(reason).slice(0, 500),
            deliveryRetryCount: nextCount, stockDeducted: claim.reservedStock ? 0 : claim.stockState })
          .where("orderId = :id AND deliveryAttemptId = :attempt AND deliveryState = 'sending'", { id: orderId, attempt: attemptId })
          .execute();
        if (!upd.affected) return false;
        if (claim.reservedStock) {
          const qty = Math.max(1, Math.floor(Number(claim?.order?.totalNum) || 1));
          await em.createQueryBuilder().update(Product).set({ quan: () => 'quan + ' + qty })
            .where('goodsId = :gid', { gid: claim.order.goodsId }).execute();
        }
        return true;
      });
    } catch (e: any) {
      try { await this.orderLog(orderId, '发货失败回滚异常', false, String(e?.message || e).slice(0, 180)); } catch { /* 保持未回滚，禁止重复发货 */ }
      return false;
    }
  }

  /** 退卡严格绑定本次 attempt；即便状态回滚失败，确定未发送时也可安全退回此 attempt 的卡。 */
  private async releaseReservedCards(orderId: string, attemptId: string): Promise<number> {
    try {
      return await this.cdk.returnCards(orderId, attemptId);
    } catch (e: any) {
      try { await this.orderLog(orderId, '退卡失败', false, String(e?.message || e).slice(0, 180)); } catch { /* 人工核对 */ }
      return 0;
    }
  }

  private async markDeliveryUnknown(orderId: string, attemptId: string, reason: string): Promise<boolean> {
    try {
      const upd = await this.orderRepo.createQueryBuilder().update(XyOrder)
        .set({ deliveryState: 'send_unknown', deliveryAttemptId: null, deliveryLeaseUntil: null,
          deliveryNextRetryAt: null, deliveryLastError: String(reason).slice(0, 500) })
        .where("orderId = :id AND deliveryAttemptId = :attempt AND deliveryState = 'sending'", { id: orderId, attempt: attemptId })
        .execute();
      return !!upd.affected;
    } catch (e: any) {
      try { await this.orderLog(orderId, '记录发送不明失败', false, String(e?.message || e).slice(0, 180)); } catch { /* 租约到期兜底 */ }
      return false;
    }
  }

  /** 外部发送成功后才落完成态；此后的任何数据库异常都不许退卡/回滚库存。 */
  private async finalizeDelivery(orderId: string, attemptId: string, snapshot: any,
    opts: { confirmed: boolean; modeA: boolean; autoOffshelf: any; claim: any }): Promise<boolean> {
    const nowIso = new Date().toISOString();
    try {
      return await this.dbTx(async (em) => {
        const patch: any = { orderStatus: 2, sendTime: nowIso,
          deliveryState: opts.confirmed ? 'done' : 'confirm_pending', deliveryAttemptId: null, deliveryLeaseUntil: null,
          deliveryNextRetryAt: null, deliveryLastError: null, stockDeducted: 2, deliveryContent: snapshot };
        if (!opts.confirmed) patch.deliveryLastError = '消息已发出但平台确认失败，请人工确认，切勿自动重发';
        const upd = await em.createQueryBuilder().update(XyOrder).set(patch)
          .where("orderId = :id AND deliveryAttemptId = :attempt AND deliveryState = 'sending'", { id: orderId, attempt: attemptId })
          .execute();
        if (!upd.affected) return false;
        const qty = Math.max(1, Math.floor(Number(opts?.claim?.order?.totalNum) || 1));
        const goodsId = opts?.claim?.order?.goodsId;
        if (opts.modeA && opts?.claim?.reservedStock) {
          await em.createQueryBuilder().update(Product).set({ ficti: () => 'ficti + ' + qty })
            .where('goodsId = :gid', { gid: goodsId }).execute();
        }
        if (Number(opts.autoOffshelf) && opts?.claim?.stockManaged) {
          await em.createQueryBuilder().update(Product).set({ itemStatus: 0, isShow: 0 })
            .where('goodsId = :gid AND quan <= 0', { gid: goodsId }).execute();
        }
        return true;
      });
    } catch (e: any) {
      try { await this.orderLog(orderId, '发货落库异常', false, String(e?.message || e).slice(0, 180) + '；外部结果已按实际处理，禁止自动补偿'); } catch { /* 租约兜底 */ }
      return false;
    }
  }

  private async claimGift(orderId: string): Promise<{ ok: boolean; already?: boolean; attemptId?: string; reason?: string }> {
    const attemptId = crypto.randomUUID();
    const nowMs = Date.now();
    try {
      return await this.dbTx(async (em) => {
        const order = await em.findOne(XyOrder, { where: { orderId } });
        if (!order) return { ok: false, reason: '订单不存在' };
        if (order.giftState === 'done' || order.deliveryContent?.gift) {
          return { ok: false, already: true, reason: '该订单已送过好评礼，不重复发送' };
        }
        const state = order.giftState || '';
        if (state === 'sending') {
          const active = !!order.giftLeaseUntil && Date.parse(order.giftLeaseUntil) > nowMs;
          if (active) return { ok: false, reason: '好评礼正在发送中，请稍后' };
          await em.createQueryBuilder().update(XyOrder)
            .set({ giftState: 'send_unknown', giftAttemptId: null, giftLeaseUntil: null })
            .where("orderId = :id AND giftState = 'sending'", { id: orderId }).execute();
          return { ok: false, reason: '上次送礼超时、结果不明，已停止自动重发，请人工核对' };
        }
        if (state === 'send_unknown') return { ok: false, reason: '上次送礼结果不明，可能已送达；已禁止重复发送，请人工核对' };
        if (state && state !== 'retryable') return { ok: false, reason: '送礼状态不允许重试' };
        const upd = await em.createQueryBuilder().update(XyOrder)
          .set({ giftState: 'sending', giftAttemptId: attemptId,
            giftLeaseUntil: new Date(Date.now() + this.deliveryLeaseMs).toISOString() })
          .where("orderId = :id AND COALESCE(giftState, '') = :state AND COALESCE(giftAttemptId, '') = ''", { id: orderId, state })
          .execute();
        if (!upd.affected) throw new Error('GIFT_CLAIM_RACE');
        return { ok: true, attemptId };
      });
    } catch (e: any) {
      if (String(e?.message || '').includes('GIFT_CLAIM_RACE')) return { ok: false, reason: '好评礼已被并发流程处理' };
      throw e;
    }
  }

  private async failGiftBeforeSend(orderId: string, attemptId: string, reason: string): Promise<boolean> {
    try {
      const upd = await this.orderRepo.createQueryBuilder().update(XyOrder)
        .set({ giftState: 'retryable', giftAttemptId: null, giftLeaseUntil: null, giftLastError: String(reason).slice(0, 500) } as any)
        .where("orderId = :id AND giftAttemptId = :attempt AND giftState = 'sending'", { id: orderId, attempt: attemptId })
        .execute();
      return !!upd.affected;
    } catch (e: any) {
      try { await this.orderLog(orderId, '送礼失败回滚异常', false, String(e?.message || e).slice(0, 180)); } catch { /* 禁止重发 */ }
      return false;
    }
  }

  private async releaseGiftCards(orderId: string, attemptId: string): Promise<number> {
    try {
      return await this.cdk.returnCards(orderId + ':gift', attemptId);
    } catch (e: any) {
      try { await this.orderLog(orderId, '送礼退卡失败', false, String(e?.message || e).slice(0, 180)); } catch { /* 人工核对 */ }
      return 0;
    }
  }

  private async markGiftUnknown(orderId: string, attemptId: string, reason: string): Promise<boolean> {
    try {
      const upd = await this.orderRepo.createQueryBuilder().update(XyOrder)
        .set({ giftState: 'send_unknown', giftAttemptId: null, giftLeaseUntil: null, giftLastError: String(reason).slice(0, 500) } as any)
        .where("orderId = :id AND giftAttemptId = :attempt AND giftState = 'sending'", { id: orderId, attempt: attemptId })
        .execute();
      return !!upd.affected;
    } catch { return false; }
  }

  private async finalizeGift(orderId: string, attemptId: string, content: string): Promise<boolean> {
    try {
      return await this.dbTx(async (em) => {
        const order = await em.findOne(XyOrder, { where: { orderId } });
        if (!order) return false;
        const prev: any = order.deliveryContent && typeof order.deliveryContent === 'object' && !Array.isArray(order.deliveryContent)
          ? order.deliveryContent : {};
        const merged = { ...prev, gift: { content, sent_at: new Date().toISOString() } };
        const upd = await em.createQueryBuilder().update(XyOrder)
          .set({ giftState: 'done', giftAttemptId: null, giftLeaseUntil: null, giftLastError: null, deliveryContent: merged } as any)
          .where("orderId = :id AND giftAttemptId = :attempt AND giftState = 'sending'", { id: orderId, attempt: attemptId })
          .execute();
        return !!upd.affected;
      });
    } catch (e: any) {
      try { await this.orderLog(orderId, '送礼落库异常', false, String(e?.message || e).slice(0, 180) + '；禁止自动重发'); } catch { /* 租约兜底 */ }
      return false;
    }
  }

  async sweepDeliveryLeases(): Promise<number> {
    const nowIso = new Date().toISOString();
    let moved = 0;
    try {
      moved += (await this.orderRepo.createQueryBuilder().update(XyOrder)
        .set({ deliveryState: 'send_unknown', deliveryAttemptId: null, deliveryLeaseUntil: null,
          deliveryLastError: '发货租约超时，发送结果不明；禁止自动重发，请人工核对' })
        .where("deliveryState = 'sending' AND (deliveryLeaseUntil IS NULL OR deliveryLeaseUntil <= :now)", { now: nowIso })
        .execute()).affected || 0;
      moved += (await this.orderRepo.createQueryBuilder().update(XyOrder)
        .set({ giftState: 'send_unknown', giftAttemptId: null, giftLeaseUntil: null, giftLastError: '送礼租约超时，发送结果不明；禁止自动重发，请人工核对' } as any)
        .where("giftState = 'sending' AND (giftLeaseUntil IS NULL OR giftLeaseUntil <= :now)", { now: nowIso })
        .execute()).affected || 0;
    } catch (e: any) {
      try { await this.logs.add('自动发货', '清理超时租约失败：' + String(e?.message || e).slice(0, 120), 0); } catch { /* 下轮重试 */ }
    }
    return moved;
  }

  /** 调度器入口：重试已到期的自动发货（仅 Mode B 接管、真实待发货订单）。 */
  async processDueDeliveries(limit = 50): Promise<{ attempted: number; ok: number; failed: number }> {
    const out = { attempted: 0, ok: 0, failed: 0 };
    const basics = await this.basic('basics', { automatic_shipping: 1 });
    if (!basics.automatic_shipping) return out;
    const live = await this.basic('mode_b_live', 0);
    if (!(Number(live) === 1 || live === true)) return out;
    const now = new Date().toISOString();
    const due = await this.orderRepo.createQueryBuilder('o')
      .where("o.deliveryState = 'retryable' AND o.orderStatus = 1 AND o.isReal = 1")
      .andWhere('(o.deliveryNextRetryAt IS NULL OR o.deliveryNextRetryAt <= :now)', { now })
      .orderBy('o.deliveryNextRetryAt', 'ASC')
      .take(Math.max(1, Math.min(200, Math.floor(limit) || 50)))
      .getMany();
    for (const order of due) {
      const cfg = await this.cfgRepo.findOne({ where: { goodsId: order.goodsId } });
      if (cfg?.executor !== 'yidian') continue;
      out.attempted++;
      try {
        const r = await this.shipReal(order.orderId);
        if (r.ok && !r.drill) out.ok++; else out.failed++;
      } catch (e: any) {
        out.failed++;
        await this.orderLog(order.orderId, '自动重试异常', false, String(e?.message || e).slice(0, 180));
      }
    }
    return out;
  }

  /**
   * 自动发货主流程（02§7）
   * manual=true 表示手动补发（跳过总开关/黑名单/自动评价）
   */
  async ship(orderId: string, manual = false, opts: { allowResend?: boolean } = {}): Promise<{ ok: boolean; reason?: string; message?: string }> {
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
          '买家 ' + order.buyerNick + '(' + order.buyerUid + ') 命中黑名单：' + (bl.reason || '无备注') + (order.orderStatus === 4 ? '，已自动关单' : '，未发货'));
        await this.logs.add('自动发货', '订单 ' + orderId + ' 黑名单拦截' + (order.orderStatus === 4 ? '并关单' : '（未发货）'), 1);
        return { ok: false, reason: order.orderStatus === 4 ? '买家命中黑名单，订单已关闭' : '买家命中黑名单，已拦截不发货' };
      }
      if (order.orderStatus !== 1) {
        return { ok: false, reason: '订单状态为「' + ['待付款','待发货','待收货','交易完成','交易关闭','退款中','退款成功','买家取消','支付超时','交易成功'][order.orderStatus] + '」，无需发货' };
      }
    }

    const cfg = await this.cfgRepo.findOne({ where: { goodsId: order.goodsId } });
    if (!cfg) {
      await this.orderLog(orderId, '自动发货', false, '商品未配置发货，已进入待办');
      await this.logs.add('自动发货', '订单 ' + orderId + ' 未配置发货', 0, 'goods=' + order.goodsId);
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
            await this.orderLog(orderId, '限购拦截', true, winHour + 'h 内已购 ' + bought + ' 件 ≥ 限购 ' + pl.quantity + ' 件，订单自动关闭');
            await this.logs.add('自动发货', '订单 ' + orderId + ' 限购超量自动关单', 1);
            return { ok: false, reason: '超出限购（' + winHour + '小时内限 ' + pl.quantity + ' 件），订单已自动关闭' };
          }
          await this.orderLog(orderId, '限购拦截', false, winHour + 'h 内已购 ' + bought + ' 件 ≥ 限购 ' + pl.quantity + ' 件（未开自动关单，跳过发货）');
          return { ok: false, reason: '超出限购（' + winHour + '小时内限 ' + pl.quantity + ' 件），已跳过发货' };
        }
      }
    }

    // 静态内容校验在锁单前完成，避免无意义的库存预扣和状态迁移。
    if (cfg.diskType > 0) {
      if (!String(cfg.wpTxt || '').trim()) {
        await this.orderLog(orderId, '自动发货', false, '网盘通道内容模板为空，已拦截（请在发货配置填写链接或从网盘选取）');
        await this.logs.add('自动发货', '订单 ' + orderId + ' 网盘模板为空已拦截', 0, 'goods=' + order.goodsId);
        return { ok: false, reason: '网盘内容模板为空，已拦截发货' };
      }
    } else if (!cfg.cdkTypeId) {
      await this.orderLog(orderId, '自动发货', false, '卡卷通道未绑定卡卷类型');
      return { ok: false, reason: '卡卷通道未绑定卡卷类型' };
    }

    /* ---- 单订单租约 + 库存预扣 + attempt 绑卡；同一订单自动/手动并发只有一个能进入 ---- */
    const claimRes = await this.claimDelivery(orderId, { manual, allowResend: opts.allowResend === true });
    if (!claimRes.ok) {
      await this.orderLog(orderId, '发货跳过', false, String(claimRes.reason || '订单已被其他流程处理，未重复发货'));
      return { ok: false, reason: claimRes.reason || '订单已由其他流程处理，未重复发货' };
    }
    const claim: any = claimRes.claim;
    const attemptId: string = claim.attemptId;
    const baseOrder: XyOrder = claim.order || order;
    const qty = Math.max(1, Math.floor(Number(baseOrder.totalNum) || 1));

    let content = '';
    let cards: any[] = [];
    let message = '';
    let snapshot: any;
    try {
      if (cfg.diskType > 0) {
        content = cfg.wpTxt;
        await this.orderLog(orderId, '生成网盘内容', true, DISK_NAME(cfg.diskType));
      } else {
        const num = Math.max(1, Number(cfg.cdkSendNum) || 1) * qty;
        const take = await this.cdk.takeCards(cfg.cdkTypeId, num, orderId, attemptId);
        if (!take.ok) {
          const reason = '卡密库存不足（剩余 ' + take.remain + ' 张），已预警';
          await this.failDeliveryBeforeSend(orderId, attemptId, 'retryable', reason, claim);
          await this.orderLog(orderId, '自动发货', false, '卡密库存不足：需要 ' + num + ' 张，剩余 ' + take.remain + ' 张（已触发预警）');
          await this.logs.add('自动发货', '订单 ' + orderId + ' 卡密不足', 0, '需' + num + '剩' + take.remain);
          return { ok: false, reason };
        }
        cards = take.cards;
        content = cards.map((c: any) => (c.cardPwd ? c.cardNo + '----' + c.cardPwd : c.cardNo)).join('\n');
        await this.orderLog(orderId, '取卡密', true, '取出 ' + cards.length + ' 张，剩余 ' + take.remain);
      }

      const decl = await this.basic('shipping_declaration', { template: '' });
      message = this.composeMessage(cfg, content, baseOrder);
      if (decl?.template) { await this.getDeclBase(); message += '\n' + this.renderDeclaration(decl.template, baseOrder); }
      const evidence = cfg.shippingEvidence || { open: 0, txt: '', images: [] };
      if (Number(evidence.open)) message += '\n' + (evidence.txt || '');

      snapshot = {
        channel: cfg.diskType > 0 ? 'wp' : 'cdk',
        channel_name: cfg.diskType > 0 ? DISK_NAME(cfg.diskType) : (cfg.xmCdkname || '卡卷'),
        message,
        cards: cards.map((c: any) => ({ no: c.cardNo })),
        evidence: Number(evidence.open) ? evidence : null,
        sent_at: new Date().toISOString(),
        manual,
      };
      if (manual && baseOrder.deliveryContent) {
        const prev: any = baseOrder.deliveryContent;
        snapshot.history = [...(Array.isArray(prev.history) ? prev.history : []), prev];
      }
    } catch (e: any) {
      const reason = '生成发货内容失败：' + String(e?.message || e).slice(0, 160);
      await this.releaseReservedCards(orderId, attemptId);
      await this.failDeliveryBeforeSend(orderId, attemptId, 'retryable', reason, claim);
      await this.orderLog(orderId, manual ? '手动发货' : '自动发货', false, reason + '；已回滚状态并退卡');
      return { ok: false, reason };
    }

    const saved = await this.finalizeDelivery(orderId, attemptId, snapshot,
      { confirmed: true, modeA: true, autoOffshelf: cfg.autoOffshelf, claim });
    if (!saved) {
      await this.orderLog(orderId, '发货落库未确认', false, '发货内容未能按 attempt 落库；请核对订单，勿自动重发');
      await this.logs.add('自动发货', '订单 ' + orderId + ' 发货落库未确认', 0);
      return { ok: false, reason: '发货状态落库未确认，请刷新核对（已停止自动重复发货）' };
    }
    await this.orderLog(orderId, manual ? '手动发货' : '发送消息并确认发货', true, message.slice(0, 200));
    if (Number(cfg.autoOffshelf) && claim.stockManaged) {
      await this.orderLog(orderId, '售罄自动下架检查', true, '库存归零时已随发货事务自动下架');
    }

    /* ---- 自动评价（触发条件 0=发货后立即）；重新读取避免旧对象覆盖新版发货快照 ---- */
    if (!manual) {
      const rateCfg = await this.rateCfgRepo.findOne({ where: { id: 1 } });
      const freshOrder = await this.orderRepo.findOne({ where: { orderId } });
      if (rateCfg?.autoRate && rateCfg.autoRateTrigger === 0 && freshOrder && this.rateBound(rateCfg, freshOrder.goodsId)) {
        await this.autoRate(freshOrder, rateCfg);
      }
    }

    await this.logs.add('自动发货', '订单 ' + orderId + ' 发货成功', 1, '通道=' + snapshot.channel_name);
    return { ok: true, message };
  }

  /**
   * ============ Mode B：真实订单发货（yidian 引擎接管，经 xy 代理调 Ydisks） ============
   * 安全守卫：
   *  1) SIM 守卫——orderId 非纯数字≥12位（模拟单）一律拒绝真实发送
   *  2) live 开关——basic_config.mode_b_live=0 时走完整决策但只落 [演练] 日志，不外发
   */
  /**
   * ============ Mode B：真实订单发货（yidian 引擎接管，经 xy 代理调 Ydisks） ============
   * 同一订单使用数据库租约与 attempt；结果不明禁止自动重发。
   */
  async shipReal(orderId: string, opts: { force?: boolean; allowResend?: boolean } = {}): Promise<{ ok: boolean; reason?: string; message?: string; drill?: boolean; confirmed?: boolean; warning?: string }> {
    const order = await this.orderRepo.findOne({ where: { orderId } });
    if (!order) throw new HttpException('订单不存在', HttpStatus.BAD_REQUEST);

    // SIM 守卫：只允许「同步标记的真实订单」进入真实发送（isReal=1，种子/模拟单恒为 0）
    if (!order.isReal) {
      return { ok: false, reason: '模拟订单不能走真实发货通道（SIM 守卫）' };
    }
    const cfg = await this.cfgRepo.findOne({ where: { goodsId: order.goodsId } });
    if (!cfg) return { ok: false, reason: '该商品未配置发货' };
    if (cfg.executor !== 'yidian') {
      return { ok: false, reason: '该商品由 ' + (cfg.executor === 'ydisks' ? 'Ydisks 规则' : '本地') + '发货，yidian 引擎不介入' };
    }
    const manual = !!opts.force;
    if (order.orderStatus !== 1 && !manual) {
      return { ok: false, reason: '订单状态非「待发货」，跳过（当前：' + ['待付款','待发货','待收货','交易完成','交易关闭','退款中','退款成功','买家取消','支付超时','交易成功'][order.orderStatus] + '）；手动补发可强制执行' };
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
      await this.orderLog(orderId, '黑名单拦截', true, '买家 ' + order.buyerNick + ' 命中黑名单' + (order.orderStatus === 4 ? '，订单已关单（注：平台侧关单需到闲鱼 App 处理）' : '，未发货'));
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
        await this.orderLog(orderId, '限购拦截', true, winHour + 'h 内已购 ' + bought + ' ≥ 限购 ' + pl.quantity);
        return { ok: false, reason: '超出限购（' + winHour + '小时内限 ' + pl.quantity + ' 件）' };
      }
    }

    // ---- 演练模式：完整决策（黑名单/限购已过），但短路在锁单/取卡之前 ----
    if (!isLive) {
      const previewNum = Math.max(1, Number(cfg.cdkSendNum) || 1) * Math.max(1, Number(order.totalNum) || 1);
      const content = cfg.diskType > 0
        ? cfg.wpTxt
        : '（演练预览：正式发货时此处取出 ' + previewNum + ' 张卡密，内容略）';
      const decl0 = await this.basic('shipping_declaration', { template: '' });
      let preview = this.composeMessage(cfg, content, order);
      if (decl0?.template) { await this.getDeclBase(); preview += '\n' + this.renderDeclaration(decl0.template, order); }
      const ev0 = cfg.shippingEvidence || { open: 0, txt: '' };
      if (Number(ev0.open)) preview += '\n' + (ev0.txt || '');
      // P0.3：演练预览按真实发送形态展示两条消息
      const split0 = await this.getSplitCfg();
      const thanks0 = this.renderThanks(split0.thanks, order);
      if (split0.enabled && thanks0) {
        preview = '【第一条·问候】\n' + thanks0 + '\n\n【第二条·资料】\n' + [split0.wrap, preview].filter(Boolean).join('\n');
      } else if (split0.wrap) {
        preview = split0.wrap + '\n' + preview;
      }
      await this.orderLog(orderId, 'Mode B 发货 [演练]', true,
        'live 未开启，未真实发送、未取卡。将发送的消息：\n' + preview.slice(0, 400));
      await this.logs.add('自动发货', '真实订单 ' + orderId + ' [演练] 决策完成未外发', 1);
      return { ok: true, drill: true, message: preview };
    }

    // 静态配置校验在锁单前完成。
    if (cfg.diskType > 0) {
      if (!String(cfg.wpTxt || '').trim()) {
        await this.orderLog(orderId, 'Mode B 发货', false, '网盘内容模板为空，已拦截');
        return { ok: false, reason: '网盘内容模板为空，已拦截' };
      }
    } else if (!cfg.cdkTypeId) {
      return { ok: false, reason: '卡卷通道未绑定卡卷类型' };
    }

    /* ---- 单订单租约：原子状态迁移 + 预扣库存；send_unknown/confirm_pending 默认绝不自动重发 ---- */
    const claimRes = await this.claimDelivery(orderId, { manual, allowResend: opts.allowResend === true });
    if (!claimRes.ok) {
      await this.orderLog(orderId, 'Mode B 发货跳过', false, String(claimRes.reason || '订单已由其他流程处理，未重复发货'));
      return { ok: false, reason: claimRes.reason || '订单已由其他流程处理，未重复发货' };
    }
    const claim: any = claimRes.claim;
    const attemptId: string = claim.attemptId;
    const baseOrder: XyOrder = claim.order || order;
    const qty = Math.max(1, Math.floor(Number(baseOrder.totalNum) || 1));

    let content = '';
    let cards: any[] = [];
    let message = '';
    let sendText = '';
    let snapshot: any;
    try {
      if (cfg.diskType > 0) {
        content = cfg.wpTxt;
      } else {
        const num = Math.max(1, Number(cfg.cdkSendNum) || 1) * qty;
        const take = await this.cdk.takeCards(cfg.cdkTypeId, num, orderId, attemptId);
        if (!take.ok) {
          const reason = '卡密库存不足（剩余 ' + take.remain + ' 张），已预警';
          await this.failDeliveryBeforeSend(orderId, attemptId, 'retryable', reason, claim);
          await this.orderLog(orderId, 'Mode B 发货', false, '卡密不足：需 ' + num + ' 剩 ' + take.remain);
          await this.logs.add('自动发货', '真实订单 ' + orderId + ' 卡密不足', 0, '需' + num + '剩' + take.remain);
          return { ok: false, reason };
        }
        cards = take.cards;
        content = take.cards.map((c: any) => (c.cardPwd ? c.cardNo + '----' + c.cardPwd : c.cardNo)).join('\n');
      }

      const decl = await this.basic('shipping_declaration', { template: '' });
      message = this.composeMessage(cfg, content, baseOrder);
      if (decl?.template) { await this.getDeclBase(); message += '\n' + this.renderDeclaration(decl.template, baseOrder); }
      const evidence = cfg.shippingEvidence || { open: 0, txt: '' };
      if (Number(evidence.open)) message += '\n' + (evidence.txt || '');
    } catch (e: any) {
      const reason = '生成发货内容失败：' + String(e?.message || e).slice(0, 160);
      await this.releaseReservedCards(orderId, attemptId);
      await this.failDeliveryBeforeSend(orderId, attemptId, 'retryable', reason, claim);
      await this.orderLog(orderId, 'Mode B 发货', false, reason + '；已回滚状态并退卡');
      return { ok: false, reason };
    }

    // ---- P0.3 发货话术安全化：拆两条发送（问候失败不阻止资料，资料是唯一关键路径） ----
    const split = await this.getSplitCfg();
    const thanks = this.renderThanks(split.thanks, baseOrder);
    sendText = message;
    if (split.enabled && thanks) {
      const t1 = await this.sendRealMessage(baseOrder, thanks);
      await this.orderLog(orderId, 'Mode B 发消息①问候', t1.ok,
        t1.ok ? thanks.slice(0, 150) : '发送失败（' + t1.reason + '），继续发送资料消息');
      if (split.wrap) sendText = split.wrap + '\n' + message;
      message = '【第一条·问候】\n' + thanks + '\n———\n【第二条·资料】\n' + sendText;
    } else if (split.wrap) {
      sendText = split.wrap + '\n' + message;
      message = sendText;
    }

    /* ---- 真实执行：发送失败必须区分「确定未发送」与「结果不明」 ---- */
    const sent = await this.sendRealMessage(baseOrder, sendText);
    if (!sent.ok) {
      const reason = String(sent.reason || '发送失败');
      if (sent.uncertain) {
        await this.markDeliveryUnknown(orderId, attemptId, reason);
        await this.orderLog(orderId, 'Mode B 发货结果不明', false,
          '消息发送结果不明（可能已送达）：' + reason + '；保留已取卡密与库存预扣，禁止自动重发，请人工核对会话');
        await this.logs.add('自动发货', '真实订单 ' + orderId + ' 消息结果不明，已停止自动重发', 0);
        return { ok: false, reason: '消息发送结果不明（可能已送达），已停止自动重试，请人工核对；' + reason, message };
      }
      const returned = await this.releaseReservedCards(orderId, attemptId);
      await this.failDeliveryBeforeSend(orderId, attemptId, 'retryable', reason, claim);
      await this.orderLog(orderId, 'Mode B 发货失败', false,
        '消息确定未发送（' + reason + '）；已回滚状态并退还本次 ' + returned + ' 张卡密，可安全重试');
      await this.logs.add('自动发货', '真实订单 ' + orderId + ' 消息发送失败（已回滚+退卡）', 0);
      return { ok: false, reason, message };
    }

    // 消息已发出 → 确认发货（status_only）；确认失败不许回滚/退卡。
    let confirmed = false;
    try {
      const confirmRes: any = await this.panRef.callXy('post', '/api/yd/orders/manual-ship', {
        order_ids: [orderId], ship_mode: 'status_only',
      });
      const rows = Array.isArray(confirmRes?.results) ? confirmRes.results
        : (Array.isArray(confirmRes?.data?.results) ? confirmRes.data.results : []);
      const mine = rows.find((x: any) => String(x?.order_id || x?.orderId || '') === orderId);
      confirmed = mine?.success === true;
      if (!confirmed) {
        const detail = mine ? String(mine.message || mine.error || '该订单未确认成功')
          : '响应未包含本订单的成功结果';
        await this.orderLog(orderId, '确认发货失败', false,
          '消息已送达但平台未确认发货：' + detail.slice(0, 120) + '——货已发出，请到闲鱼 App 补点确认发货，切勿重新发货');
      }
    } catch (e: any) {
      await this.orderLog(orderId, '确认发货失败', false,
        '消息已送达但平台确认失败：' + String(e?.message || e).slice(0, 120) + '——货已发出，请到闲鱼 App 补点确认发货，切勿重新发货');
    }

    snapshot = {
      channel: cfg.diskType > 0 ? 'wp' : 'cdk',
      channel_name: cfg.diskType > 0 ? DISK_NAME(cfg.diskType) : (cfg.xmCdkname || '卡卷'),
      message, cards: cards.map((c: any) => ({ no: c.cardNo })),
      sent_at: new Date().toISOString(), manual, mode: 'mode-b-real',
      real_sent: true, confirm: confirmed, confirm_pending: !confirmed,
    };
    if (manual && baseOrder.deliveryContent) {
      const prev: any = baseOrder.deliveryContent;
      snapshot.history = [...(Array.isArray(prev.history) ? prev.history : []), prev];
    }

    const saved = await this.finalizeDelivery(orderId, attemptId, snapshot,
      { confirmed, modeA: false, autoOffshelf: cfg.autoOffshelf, claim });
    if (!saved) {
      await this.orderLog(orderId, 'Mode B 发货落库未确认', false,
        '消息已经发出，但发货状态未能落库；禁止回滚/退卡/自动重发，请人工核对订单与库存');
      await this.logs.add('自动发货', '真实订单 ' + orderId + ' 消息已发但落库未确认，需人工核对', 0);
      return { ok: true, message, confirmed, warning: '消息已发出，但发货状态落库未确认，请人工核对；切勿重复发货' };
    }

    await this.orderLog(orderId, 'Mode B 真实发货', true,
      '消息已发送给买家' + (confirmed ? '，订单已确认发货' : '；⚠️平台确认失败需人工到闲鱼App补确认（勿重发）') + '：\n' + message.slice(0, 200));
    await this.logs.add('自动发货', '真实订单 ' + orderId + ' Mode B 发货成功' + (confirmed ? '' : '（确认待补）'), 1);
    if (!confirmed) {
      await this.logs.add('自动发货', '真实订单 ' + orderId + ' ⚠️消息已发出但平台确认失败，请到闲鱼App补点确认（勿重新发货）', 0);
    }
    return { ok: true, message, confirmed };
  }

  /** 真实发消息：查 chat 会话 → POST chat/messages（sendRealMessagePublic 供催收货等复用） */
  async sendRealMessagePublic(order: XyOrder, text: string): Promise<{ ok: boolean; reason?: string; uncertain?: boolean }> {
    return this.sendRealMessage(order, text);
  }

  private async sendRealMessage(order: XyOrder, text: string): Promise<{ ok: boolean; reason?: string; uncertain?: boolean }> {
    let sessions: any;
    try {
      // 查该账号会话列表，按买家ID或商品匹配
      const s: any = await this.panRef.callXy('get',
        '/api/yd/chat/sessions?account_id=' + encodeURIComponent(order.shopNick));
      sessions = s?.sessions || s?.data || (Array.isArray(s) ? s : []);
    } catch (e: any) {
      // 会话查询失败发生在 POST 之前：确定没有发出任何消息。
      return { ok: false, reason: String(e?.message || e).slice(0, 120), uncertain: false };
    }
    // 审查修复(P0-2): 删除 item_id 兜底匹配——按商品匹配可能命中"另一买家咨询同商品"的会话，
    // 卡密/网盘链接会发错人。只允许买家ID精确匹配；找不到=失败走回滚+退卡路径。
    const hit = (sessions as any[]).find((x) =>
      String(x.peer_user_id || x.buyer_user_id || x.peer_userId || x.user_id || '') === order.buyerUid);
    const chatId = hit?.chat_id || hit?.sessionId || hit?.session_id;
    if (!chatId) {
      await this.orderLog(order.orderId, '会话定位失败', false,
        '未在账号 ' + order.shopNick + ' 会话列表找到买家 ' + order.buyerUid + '（可能买家未发起过聊天）');
      return { ok: false, reason: '未找到买家会话，无法发送消息', uncertain: false };
    }
    try {
      const sent: any = await this.panRef.callXy('post', '/api/yd/chat/messages', {
        account_id: order.shopNick,
        chat_id: chatId,
        peer_user_id: order.buyerUid,
        peer_name: order.buyerNick,
        item_id: order.goodsId,
        item_title: order.title,
        text,
      });
      // HTTP 200 不代表发送成功：代理会原样透传上游的业务失败结果。
      if (sent === false || sent?.success === false || sent?.ok === false || sent?.error) {
        const reason = String(sent?.error || sent?.message || sent?.msg || '平台明确返回发送失败').slice(0, 120);
        return { ok: false, reason, uncertain: false };
      }
      return { ok: true };
    } catch (e: any) {
      const meta = (e as any)?.xyError;
      // 明确连接未建立/4xx 拒绝才可认定"未发送"；超时、5xx、连接中断及未知错误一律按结果不明。
      const uncertain = meta ? !!meta.uncertain : true;
      return { ok: false, reason: String(e?.message || e).slice(0, 120), uncertain };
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
    await this.orderLog(order.orderId, '自动评价', true, (rateCfg.autoRateAnonymous ? '[匿名] ' : '') + pick);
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

  /** 好评送礼（买家好评事件 → 补发；带独立租约/attempt 幂等，结果不明绝不自动重发） */
  async goodCommentGift(orderId: string) {
    const order = await this.orderRepo.findOne({ where: { orderId } });
    if (!order) throw new HttpException('订单不存在', HttpStatus.BAD_REQUEST);
    if (order.giftState === 'done' || order.deliveryContent?.gift) {
      return { ok: false, reason: '该订单已送过好评礼，不重复发送' };
    }
    const rateCfg = await this.rateCfgRepo.findOne({ where: { id: 1 } });
    if (!rateCfg || !rateCfg.giftType) return { ok: false, reason: '未开启评价送礼' };
    if (rateCfg.giftType !== 1 && rateCfg.giftType !== 2) return { ok: false, reason: '送礼类型配置无效' };
    if (rateCfg.giftType === 1 && !rateCfg.giftCdkTypeId) return { ok: false, reason: '送礼卡卷未绑定类型' };

    const claimRes = await this.claimGift(orderId);
    if (!claimRes.ok) {
      if (!claimRes.already) await this.orderLog(orderId, '好评送礼', false, String(claimRes.reason || '送礼状态已锁定'));
      return { ok: false, reason: claimRes.reason || '好评礼状态已锁定' };
    }
    const attemptId = String(claimRes.attemptId);
    let content = '';
    try {
      if (rateCfg.giftType === 2) {
        content = rateCfg.giftWpTxt || '（送礼网盘链接未配置）';
      } else {
        const take = await this.cdk.takeCards(rateCfg.giftCdkTypeId, Math.max(1, Number(rateCfg.giftCdkSendNum) || 1), orderId + ':gift', attemptId);
        if (!take.ok) {
          const reason = '送礼卡密不足（剩余 ' + take.remain + ' 张）';
          await this.failGiftBeforeSend(orderId, attemptId, reason);
          await this.orderLog(orderId, '好评送礼', false, '送礼卡密不足（剩 ' + take.remain + '）');
          return { ok: false, reason };
        }
        content = take.cards.map((c: any) => (c.cardPwd ? c.cardNo + '----' + c.cardPwd : c.cardNo)).join('\n');
      }
    } catch (e: any) {
      const reason = '生成送礼内容失败：' + String(e?.message || e).slice(0, 140);
      await this.releaseGiftCards(orderId, attemptId);
      await this.failGiftBeforeSend(orderId, attemptId, reason);
      await this.orderLog(orderId, '好评送礼', false, reason + '；已退卡');
      return { ok: false, reason };
    }

    if (order.isReal) {
      const sent = await this.sendRealMessagePublic(order, '感谢好评～送您一份小礼物：\n' + content);
      if (!sent.ok) {
        const reason = String(sent.reason || '发送失败').slice(0, 120);
        if (sent.uncertain) {
          await this.markGiftUnknown(orderId, attemptId, reason);
          await this.orderLog(orderId, '好评送礼结果不明', false,
            '送礼消息发送结果不明（可能已送达）：' + reason + '；已保留用卡并锁定，禁止自动重复发送');
          await this.logs.add('自动发货', '订单 ' + orderId + ' 好评送礼结果不明，已停止自动重发', 0);
          return { ok: false, reason: '送礼消息发送结果不明（可能已送达），已停止自动重发，请人工核对' };
        }
        const returned = await this.releaseGiftCards(orderId, attemptId);
        await this.failGiftBeforeSend(orderId, attemptId, reason);
        await this.orderLog(orderId, '好评送礼', false, '送礼发送确定失败已退还本次 ' + returned + ' 张卡：' + reason.slice(0, 80));
        return { ok: false, reason: '送礼消息发送失败：' + reason };
      }
    }

    const saved = await this.finalizeGift(orderId, attemptId, content);
    if (!saved) {
      await this.orderLog(orderId, '好评送礼落库未确认', false,
        '送礼消息已处理，但“已送礼”标记未能落库；禁止自动重复发送，请人工核对');
      return { ok: true, content, warning: '送礼已发送但状态落库未确认，请勿重复发送' };
    }
    await this.orderLog(orderId, '好评送礼', true, '追加发送：' + content.slice(0, 100));
    await this.logs.add('自动发货', '订单 ' + orderId + ' 好评送礼', 1, rateCfg.giftType === 2 ? '网盘' : '卡卷');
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
