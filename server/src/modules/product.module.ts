import {
  Controller, Get, Post, Put, Delete, Query, Body, Param, HttpException, HttpStatus,
  Injectable, Module, Req,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { randomId } from '../common/index';
import {
  Product, DeliveryConfig, GrouponOrder, Shop, OperationLog,
} from '../database/entities';
import { CATEGORY_TREE, categoryProperties } from '../database/categories';
import { LogService, LogModule } from './log.service';
import { SOURCE_TYPES } from './compliance.module';
import { PanModule, PanService } from './pan.module';

const DISK_TYPES: Record<number, string> = { 1: '夸克网盘', 2: '百度网盘', 3: '阿里云盘', 4: '天翼云盘', 5: '迅雷云盘' };
export { DISK_TYPES };

@Injectable()
export class ProductService {
  constructor(
    @InjectRepository(Product) private productRepo: Repository<Product>,
    @InjectRepository(DeliveryConfig) private cfgRepo: Repository<DeliveryConfig>,
    @InjectRepository(GrouponOrder) private grouponRepo: Repository<GrouponOrder>,
    @InjectRepository(Shop) private shopRepo: Repository<Shop>,
    private logs: LogService,
    private pan: PanService,
  ) {}

  private keyedLocks = new Map<string, Promise<void>>();

  private async withKeyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.keyedLocks.get(key) || Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = prev.then(() => gate);
    this.keyedLocks.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.keyedLocks.get(key) === tail) this.keyedLocks.delete(key);
    }
  }

  /** 完整分页读取；存在分页元数据时校验每页字段与总数，截断或格式异常一律抛错 */
  private async fetchAllEngineRows(
    label: string,
    path: string,
    pageSize: number,
    pick: (r: any) => any[] | null,
  ): Promise<any[]> {
    const rows: any[] = [];
    let expectedTotal: number | null = null;
    let expectedPages: number | null = null;
    for (let page = 1; page <= 10_000; page++) {
      const r: any = await this.pan.callXy('get', `${path}?page=${page}&page_size=${pageSize}`, undefined, 30_000);
      if (r && !Array.isArray(r) && (r.success === false || r.error)) {
        throw new Error(`${label}接口错误：${String(r.error || 'success=false').slice(0, 120)}`);
      }
      const list = pick(r);
      if (!list) throw new Error(`${label}接口响应格式无效`);
      const paged = !!r && !Array.isArray(r) && (r.total !== undefined || r.total_pages !== undefined);
      if (!paged) {
        if (page > 1) throw new Error(`${label}分页响应缺失`);
        return list;
      }
      const cur = Number(r.page);
      const ps = Number(r.page_size);
      const total = Number(r.total);
      const totalPages = r.total_pages !== undefined ? Number(r.total_pages) : Math.ceil(total / ps);
      if (cur !== page || ps !== pageSize || !Number.isSafeInteger(total) || total < 0
        || !Number.isSafeInteger(totalPages) || totalPages < 0 || totalPages > 10_000) {
        throw new Error(`${label}第 ${page} 页分页字段无效`);
      }
      if (expectedTotal === null) { expectedTotal = total; expectedPages = totalPages; }
      else if (total !== expectedTotal || totalPages !== expectedPages) {
        throw new Error(`${label}分页信息前后不一致`);
      }
      const count = Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize));
      if (list.length !== count) throw new Error(`${label}第 ${page} 页条数异常（预期 ${count}，实际 ${list.length}）`);
      rows.push(...list);
      if (page >= totalPages) {
        if (rows.length !== total) throw new Error(`${label}分页结果不完整（${rows.length}/${total}）`);
        return rows;
      }
    }
    throw new Error(`${label}分页超过读取上限`);
  }

  /** 页签统计：1出售中 2已下架 4已售罄 5已配置发货 6未配置发货 7定时上架 */
  async typeHeader(q: any) {
    const products = await this.filterBase(q).getMany();
    const cfgs = await this.cfgRepo.find();
    const configured = new Set(cfgs.map((c) => c.goodsId));
    const executorMap = new Map(cfgs.map((c) => [c.goodsId, c.executor || null] as [string, string | null]));
    const cnt = (fn: (p: Product) => boolean) => products.filter(fn).length;
    return {
      // 2026-11-19 对齐修复：与列表页签判定同规则——虚拟商品不参与 quan 库存语义
      selling: cnt((p) => p.itemStatus === 1 && (p.isVirtual === 1 || p.quan > 0)),
      offshelf: cnt((p) => p.itemStatus === 0),
      soldout: cnt((p) => p.itemStatus === 1 && p.isVirtual === 0 && p.quan <= 0),
      configured: cnt((p) => configured.has(p.goodsId)),
      unconfigured: cnt((p) => !configured.has(p.goodsId)),
      scheduled: cnt((p) => p.dsfabuOpen === 1),
      total: products.length,
    };
  }

  private filterBase(q: any) {
    const qb = this.productRepo.createQueryBuilder('p');
    if (q.store_name) qb.andWhere('p.storeName LIKE :kw', { kw: `%${q.store_name}%` });
    if (q.name) qb.andWhere('p.storeName LIKE :kw2', { kw2: `%${q.name}%` });
    if (q.cate_id) qb.andWhere('p.cateId = :cate', { cate: String(q.cate_id) });
    if (q.nick || q.dianpu) qb.andWhere('p.nickId = :nick', { nick: q.nick || q.dianpu });
    return qb;
  }

  async list(q: any) {
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Number(q.limit || 10));
    const cfgs = await this.cfgRepo.find();
    const configured = new Set(cfgs.map((c) => c.goodsId));
    const executorMap = new Map(cfgs.map((c) => [c.goodsId, c.executor || null] as [string, string | null]));
    const qb = this.filterBase(q);
    const type = Number(q.type || 0);
    // 2026-11-19 对齐修复：虚拟商品（电子资料，可无限卖、引擎不报库存）不参与
    // 「quan 库存语义」的页签划分——否则同步商品 quan=0 会被误判"已售罄/非出售中"，
    // 页签数字与闲鱼真实在售对不上。库存语义仅对实体商品（isVirtual=0）生效。
    if (type === 1) qb.andWhere('p.itemStatus = 1 AND (p.isVirtual = 1 OR p.quan > 0)');
    else if (type === 2) qb.andWhere('p.itemStatus = 0');
    else if (type === 4) qb.andWhere('p.itemStatus = 1 AND p.isVirtual = 0 AND p.quan <= 0');
    else if (type === 5) {
      // S5 修复：参数化 IN，防外部 goodsId 注入
      const ids = [...configured];
      qb.andWhere(ids.length ? 'p.goodsId IN (:...ids)' : '1=0', { ids });
    } else if (type === 6) {
      const all = (await this.productRepo.find()).filter((p) => !configured.has(p.goodsId)).map((p) => p.goodsId);
      qb.andWhere(all.length ? 'p.goodsId IN (:...ids)' : '1=0', { ids: all });
    } else if (type === 7) qb.andWhere('p.dsfabuOpen = 1');
    qb.orderBy('p.updatedAt', 'DESC').skip((page - 1) * limit).take(limit);
    const [list, total] = await qb.getManyAndCount();
    const shops = await this.shopRepo.find();
    const shopMap = new Map(shops.map((s) => [s.zhanghu, s.name]));
    return {
      list: list.map((p) => ({
        goods_id: p.goodsId,
        nick_id: p.nickId,
        dianpu: { zhanghu: p.nickId, name: shopMap.get(p.nickId) || (p.nickId === 'ydisks' ? 'Ydisks 托管' : p.nickId) },
        picUrl: p.picUrl,
        slider_image: p.sliderImage || [],
        store_name: p.storeName,
        store_info: p.storeInfo,
        cate_id: p.cateId,
        price: p.price,
        quan: p.quan,
        freight: p.freight,
        postage: p.postage,
        is_virtual: p.isVirtual,
        ...this.trafficStats(p),
        itemStatus: p.itemStatus, is_show: p.isShow,
        groupon_price: p.grouponPrice,
      publish_time: p.publishTime || null,
        has_config: configured.has(p.goodsId),
        executor: executorMap.get(p.goodsId) || null,
        ydisks_rule: !!p.ydisksRule,
        polishing_open: p.polishingOpen, polishing_time: p.polishingTime,
        dsfabu_open: p.dsfabuOpen, dsfabu_time: p.dsfabuTime,
        presale: p.presale, presale_day: p.presaleDay,
        is_limit: p.isLimit, limit_type: p.limitType, limit_num: p.limitNum,
        command_word: p.commandWord,
        source_type: p.sourceType || null,
        created_at: p.createdAt,
      })),
      count: total,
    };
  }

  async detail(goodsId: string) {
    const p = await this.productRepo.findOne({ where: { goodsId } });
    if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
    const cfg = await this.cfgRepo.findOne({ where: { goodsId } });
    return { product: this.toDetail(p), delivery_config: cfg ? this.cfgOut(cfg) : null };
  }

  private trafficStats(p: Product) {
    return {
      exposureNum: p.exposureCollectedAt ? p.exposure : null, // 官方数据罗盘 showPv 口径（近1天）
      browseCount: p.browseCollectedAt ? p.browse : null,
      exposureCollectedAt: p.exposureCollectedAt ?? null,
      browseCollectedAt: p.browseCollectedAt ?? null,
      // P2.1 罗盘成交指标（compassCollectedAt 为准，缺采集时间不展示）
      chatUv: p.compassCollectedAt ? p.chatUv ?? null : null,
      payByrCnt: p.compassCollectedAt ? p.payByrCnt ?? null : null,
      payOrdCnt: p.compassCollectedAt ? p.payOrdCnt ?? null : null,
      payAmt: p.compassCollectedAt ? p.payAmt ?? null : null,
      payUcvr: p.compassCollectedAt ? p.payUcvr ?? null : null,
      rfdOrdCnt: p.compassCollectedAt ? p.rfdOrdCnt ?? null : null,
      rfdAmt: p.compassCollectedAt ? p.rfdAmt ?? null : null,
      daysOnShelf: p.compassCollectedAt ? p.daysOnShelf ?? null : null,
      chnlCate: p.compassCollectedAt ? p.chnlCate ?? null : null,
      compassCollectedAt: p.compassCollectedAt ?? null,
    };
  }

  private toDetail(p: Product) {
    return {
      goods_id: p.goodsId, nick_id: p.nickId, picUrl: p.picUrl, slider_image: p.sliderImage || [],
      store_name: p.storeName, store_info: p.storeInfo, cate_id: p.cateId, address: p.address || [],
      price: p.price, activityPriceOrDiscount: p.activityPrice, fansPriceMinString: p.fansPriceMin,
      quan: p.quan, freight: p.freight, postage: p.postage,
      is_virtual: p.isVirtual, virtual_type: p.virtualType,
      ...this.trafficStats(p),
      itemStatus: p.itemStatus, is_show: p.isShow, groupon_price: p.grouponPrice,
      polishing_open: !!p.polishingOpen, polishing_time: p.polishingTime,
      dsfabu_open: p.dsfabuOpen, dsfabu_time: p.dsfabuTime,
      presale: !!p.presale, presale_day: p.presaleDay,
      is_limit: !!p.isLimit, limit_type: p.limitType, limit_num: p.limitNum,
      command_word: p.commandWord, min_qty: p.minQty, ficti: p.ficti,
    };
  }

  /** 编辑页回填 */
  async editInfo(goodsId: string) {
    const p = await this.productRepo.findOne({ where: { goodsId } });
    if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
    return {
      ...this.toDetail(p),
      nick: [p.nickId],
      info: { store_name: p.storeName, store_info: p.storeInfo },
    };
  }

  /** 新建发布 / 编辑重发布。nick[] 多店铺 → 每店一条商品记录 */
  async savePublish(body: any, id: string) {
    const nicks: string[] = Array.isArray(body.nick) && body.nick.length ? body.nick : [''];
    const images: string[] = Array.isArray(body.slider_image) ? body.slider_image.filter(Boolean) : [];
    const base = {
      picUrl: images[0] || '',
      sliderImage: images,
      storeName: String(body.store_name || '').trim(),
      storeInfo: String(body.store_info || ''),
      cateId: Array.isArray(body.cate_id) ? String(body.cate_id[body.cate_id.length - 1]) : String(body.cate_id || ''),
      address: Array.isArray(body.address) ? body.address : [],
      price: Number(body.price || 0),
      activityPrice: Number(body.activityPriceOrDiscount || 0),
      quan: Number(body.quan ?? body.quans ?? 1),
      freight: Number(body.freight || 0),
      postage: Number(body.postage || 0),
      isVirtual: Number(body.is_virtual || 0),
      virtualType: Number(body.virtual_type || 0),
      polishingOpen: body.polishing_open ? 1 : 0,
      polishingTime: String(body.polishing_time || '00:00'),
      dsfabuOpen: Number(body.dsfabu_open || 0),
      dsfabuTime: String(body.dsfabu_time || ''),
      presale: body.presale ? 1 : 0,
      presaleDay: Number(body.presale_day || 1),
      isLimit: body.is_limit ? 1 : 0,
      limitType: Number(body.limit_type || 0),
      limitNum: Number(body.limit_num || 0),
      commandWord: String(body.command_word || ''),
      minQty: Number(body.min_qty || 1),
      ficti: Number(body.ficti || 0),
      isShow: Number(body.is_show ?? 1),
    };
    if (!base.storeName) throw new HttpException('商品标题不能为空', HttpStatus.BAD_REQUEST);
    if (!base.picUrl) throw new HttpException('至少上传一张商品图', HttpStatus.BAD_REQUEST);

    if (id && id !== '0') {
      const p = await this.productRepo.findOne({ where: { goodsId: id } });
      if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
      Object.assign(p, base, { nickId: nicks[0] });
      await this.productRepo.save(p);
      await this.logs.add('商品', `编辑重发布「${base.storeName}」`, 1, `goods_id=${p.goodsId}`);
      return { goods_id: p.goodsId };
    }
    const created: string[] = [];
    for (const nick of nicks) {
      const goodsId = 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6).toUpperCase();
      const p = this.productRepo.create({ ...base, goodsId, nickId: nick, itemStatus: 1 });
      await this.productRepo.save(p);
      created.push(goodsId);
    }
    await this.logs.add('商品', `发布「${base.storeName}」×${created.length} 店铺`, 1, created.join(','));
    return { goods_id: created[0], goods_ids: created };
  }

  async delete(goodsId: string, adminId: number) {
    const p = await this.productRepo.findOne({ where: { goodsId } });
    if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
    await this.productRepo.delete(goodsId);
    await this.cfgRepo.delete({ goodsId });
    await this.logs.add('商品', `删除「${p.storeName}」`, 1, `goods_id=${goodsId}`, adminId);
    return '删除成功';
  }

  /* ---------- 发货配置 ---------- */
  private cfgOut(c: DeliveryConfig) {
    return {
      id: c.id, nick_id: c.nickId, goods_id: c.goodsId,
      disk_type: c.diskType, wp_txt: c.wpTxt, cdk_txt: c.cdkTxt,
      xm_cdkname: c.xmCdkname, cdk_type_id: c.cdkTypeId, cdk_send_num: c.cdkSendNum,
      purchase_limit: JSON.stringify(c.purchaseLimit || {}),
      shipping_evidence: JSON.stringify(c.shippingEvidence || {}),
      good_comment_gift: JSON.stringify(c.goodCommentGift || {}),
      card_header_config: JSON.stringify(c.cardHeaderConfig || {}),
      senior_open: c.seniorOpen, senior_state: !!c.seniorState,
      addendum_state: !!c.addendumState, addendum_txt: c.addendumTxt,
      auto_offshelf: c.autoOffshelf,
      close_pending_update: !!c.closePendingUpdate,
      spec: c.spec, spec_type: c.specType, kktemplate: c.kktemplate,
      custom_form: c.customForm || [], ids: c.ids, is_show: c.isShow,
      wp_start_name: c.wpStartName, cdk_start_name: c.cdkStartName, cdkChange: !!c.cdkChange,
      pan_fid: c.panFid || "", share_url: c.shareUrl || "", executor: c.executor || null,
    };
  }

  private parseMaybeJson(v: any, dft: any) {
    if (v === undefined || v === null || v === '') return dft;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch { return dft; }
  }

  /** 发货文案同步到引擎卡（Mode A 真实发货内容 = 引擎卡，非本表 wpTxt）。
   *  保存发货配置时自动调用：查该商品规则 → send_card card_id → PUT 全量卡。
   *  引擎 PUT /api/v1/cards/{id} 是全量语义（必须带 name+type），文本一字不改跟随预设（含用户手动保留的百度链）。 */
  private async syncEngineCardText(goodsId: string, wpTxt: string) {
    const text = String(wpTxt ?? '');
    let rules: any[];
    try {
      rules = await this.fetchAllEngineRows('引擎规则', '/api/yd/automation-rules', 100,
        (r) => Array.isArray(r) ? r : (Array.isArray(r?.data) ? r.data : (Array.isArray(r?.rules) ? r.rules : null)));
    } catch (e: any) {
      return { ok: false, reason: `规则读取失败：${String(e?.message || e).slice(0, 160)}` };
    }
    const cardIds = new Set<number>();
    for (const ru of rules) {
      if (String(ru?.item_id || '') !== String(goodsId)) continue;
      for (const a of (ru.actions || [])) {
        if (a?.action_type === 'send_card' && a?.card_id) {
          const cid = Number(a.card_id);
          if (Number.isSafeInteger(cid) && cid > 0) cardIds.add(cid);
        }
      }
    }
    if (!cardIds.size) return { ok: false, reason: '该商品无引擎规则（人工/Mode B/未上架）' };
    const done: number[] = [];
    const failed: number[] = [];
    const missing: number[] = [];
    const errors: string[] = [];
    for (const cid of cardIds) {
      try {
        const exists = await this.withKeyLock(`engine-card:${cid}`, async () => {
          const cards = await this.fetchAllEngineRows('引擎卡', '/api/yd/cards', 100,
            (r) => Array.isArray(r) ? r : (Array.isArray(r?.cards) ? r.cards : (Array.isArray(r?.data) ? r.data : null)));
          const card = cards.find((c: any) => Number(c?.id) === cid);
          if (!card) return false;
          await this.pan.callXy('put', `/api/yd/cards/${cid}`, { ...card, text_content: text }, 20_000);
          return true;
        });
        if (exists) done.push(cid);
        else { missing.push(cid); errors.push(`卡 #${cid} 不存在`); }
      } catch (e: any) {
        failed.push(cid);
        errors.push(`卡 #${cid} 写入失败：${String(e?.message || e).slice(0, 120)}`);
      }
    }
    if (errors.length) {
      return { ok: false, reason: errors.join('；').slice(0, 300), card_ids: done, failed_card_ids: failed, missing_card_ids: missing };
    }
    return { ok: true, card_ids: done };
  }

  async saveDelivery(body: any) {
    const goodsId = String(body.goods_id || '');
    return this.withKeyLock(`delivery:${goodsId}`, () => this.saveDeliveryLocked(goodsId, body));
  }

  private async saveDeliveryLocked(goodsId: string, body: any) {
    const p = await this.productRepo.findOne({ where: { goodsId } });
    if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
    let cfg = await this.cfgRepo.findOne({ where: { goodsId } });
    if (!cfg) cfg = this.cfgRepo.create({ goodsId, nickId: p.nickId });
    // M5 修复：未提交的字段保留原值（keepIf），部分提交不再清空已有配置
    const keep = (v: any, old: any) => (v === undefined || v === null ? old : v);
    const keepStr = (v: any, old: string) => String(keep(v, old ?? ''));
    cfg.nickId = String(body.nick_id || p.nickId);
    cfg.diskType = Number(keep(body.disk_type, cfg.diskType ?? 0));
    cfg.wpTxt = keepStr(body.wp_txt, cfg.wpTxt);
    cfg.cdkTxt = keepStr(body.cdk_txt, cfg.cdkTxt);
    cfg.xmCdkname = keepStr(body.xm_cdkname, cfg.xmCdkname);
    cfg.cdkTypeId = body.cdk_type_id != null ? Number(body.cdk_type_id) : cfg.cdkTypeId;
    cfg.cdkSendNum = Number(keep(body.cdk_send_num, cfg.cdkSendNum ?? 1));
    cfg.purchaseLimit = this.parseMaybeJson(body.purchase_limit, cfg.purchaseLimit || { quantity: 0, time_limit: 0, auto_close: 0 });
    cfg.shippingEvidence = this.parseMaybeJson(body.shipping_evidence, cfg.shippingEvidence || { open: 0, txt: '', images: [] });
    cfg.goodCommentGift = this.parseMaybeJson(body.good_comment_gift, cfg.goodCommentGift || { open: 0, disk_type: 1, wp_txt: '', cdk_txt: '', cdk_name: '', cdk_send_num: 1 });
    cfg.cardHeaderConfig = this.parseMaybeJson(body.card_header_config, cfg.cardHeaderConfig || { open: 0, card_mode: 'password_only', card_header: '', password_header: '' });
    cfg.seniorOpen = body.senior_open !== undefined ? Number(body.senior_open) : Number(cfg.seniorOpen || 0);
    cfg.seniorState = body.senior_state !== undefined ? (body.senior_state ? 1 : 0) : Number(cfg.seniorState || 0);
    cfg.addendumState = body.addendum_state !== undefined ? (body.addendum_state ? 1 : 0) : Number(cfg.addendumState || 0);
    cfg.addendumTxt = keepStr(body.addendum_txt, cfg.addendumTxt);
    cfg.autoOffshelf = body.auto_offshelf !== undefined ? Number(body.auto_offshelf) : Number(cfg.autoOffshelf || 0);
    cfg.closePendingUpdate = body.close_pending_update !== undefined ? (body.close_pending_update ? 1 : 0) : Number(cfg.closePendingUpdate || 0);
    cfg.spec = keepStr(body.spec, cfg.spec);
    cfg.specType = Number(keep(body.spec_type, cfg.specType ?? 0));
    cfg.kktemplate = keepStr(body.kktemplate, cfg.kktemplate);
    cfg.customForm = body.custom_form !== undefined
      ? (Array.isArray(body.custom_form) ? body.custom_form : this.parseMaybeJson(body.custom_form, []))
      : (cfg.customForm || []);
    cfg.ids = keepStr(body.ids, cfg.ids);
    cfg.isShow = Number(keep(body.is_show, cfg.isShow ?? 0));
    cfg.wpStartName = keepStr(body.wp_start_name, cfg.wpStartName);
    cfg.cdkStartName = keepStr(body.cdk_start_name, cfg.cdkStartName);
    cfg.cdkChange = body.cdkChange !== undefined ? (body.cdkChange ? 1 : 0) : Number(cfg.cdkChange || 0);
    // xy 流水线元数据（网盘直选发货来源）
    if (body.pan_fid !== undefined) cfg.panFid = String(body.pan_fid || '');
    if (body.share_url !== undefined) cfg.shareUrl = String(body.share_url || '');
    await this.cfgRepo.save(cfg);
    // 发货文案同步到引擎卡（Mode A 实际发货内容）：必须等待并返回真实结果。
    let cardSync: any;
    try {
      cardSync = await this.syncEngineCardText(goodsId, cfg.wpTxt);
    } catch (e: any) {
      cardSync = { ok: false, reason: `引擎卡同步异常：${String(e?.message || e).slice(0, 160)}` };
    }
    await this.logs.add('商品', `引擎卡同步「${p.storeName}」`, cardSync.ok ? 1 : 0,
      cardSync.ok
        ? `goods_id=${goodsId} 引擎卡已同步 #${(cardSync.card_ids || []).join(',')}`
        : `goods_id=${goodsId} 未同步：${String(cardSync.reason || '未知原因').slice(0, 160)}`);
    await this.logs.add('商品', `保存发货配置「${p.storeName}」`, 1,
      `goods_id=${goodsId} 通道=${cfg.diskType > 0 ? '网盘' + DISK_TYPES[cfg.diskType] : '卡卷'}；引擎卡同步${cardSync.ok ? '成功' : '失败'}`);
    return { ...this.cfgOut(cfg), card_sync: cardSync };
  }

  /* ---------- 免拼/小刀 ---------- */
  async setGroupon(goodsId: string, nick: string, price: number) {
    const p = await this.productRepo.findOne({ where: { goodsId } });
    if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
    p.grouponPrice = price == null ? null : Number(price);
    await this.productRepo.save(p);
    await this.logs.add('商品', `设置免拼价「${p.storeName}」= ${price ?? '取消'}`, 1, `goods_id=${goodsId}`);
    return { goods_id: goodsId, groupon_price: p.grouponPrice };
  }

  async grouponList(q: any) {
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Number(q.limit || 10));
    const where: any = {};
    if (q.groupon_status !== undefined && q.groupon_status !== '' && q.groupon_status !== 'ALL') {
      where.grouponStatus = Number(q.groupon_status);
    }
    const [list, count] = await this.grouponRepo.findAndCount({
      where, order: { createdAt: 'DESC' }, skip: (page - 1) * limit, take: limit,
    });
    return {
      list: list.map((g) => ({
        id: g.id, goods_id: g.goodsId, goods_name: g.goodsName, nick: g.nick,
        price: g.price, buyer_nick: g.buyerNick,
        groupon_status: g.grouponStatus,
        groupon_status_name: ['待刀成', '已达成', '已失败'][g.grouponStatus] || '未知',
        order_id: g.orderId, created_at: g.createdAt,
      })),
      count,
    };
  }

  /* ---------- 擦亮 / 上下架 ---------- */
  async polishing(goodsId: string) {
    const p = await this.productRepo.findOne({ where: { goodsId } });
    if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
    // 真实擦亮（mtop.taobao.idle.item.polish，与每日自动擦亮同通道）
    let ret = '';
    try {
      const r: any = await this.pan.callXy('post', '/api/mtop/call', {
        api: 'mtop.taobao.idle.item.polish', data: { itemId: goodsId }, version: '1.0',
      }, 30_000);
      ret = String((r?.ret || [])[0] || r?.error || '');
    } catch (e: any) { ret = String(e?.message || e); }
    const ok = ret.includes('SUCCESS') || ret.includes('ALREADY');
    p.lastPolishDate = new Date().toISOString().slice(0, 10);
    p.updatedAt = new Date();
    await this.productRepo.save(p);
    await this.logs.add('商品', `手动擦亮「${p.storeName}」${ok ? '（真实）' : '失败：' + ret.slice(0, 60)}`, ok ? 1 : 0, `goods_id=${goodsId}`);
    if (!ok) throw new HttpException(ret.includes('NOT_LOGIN') || ret.includes('SESSION') ? 'mtop 通道离线——请到「店铺管理」页扫码后再擦亮' : `擦亮失败：${ret.slice(0, 80)}`, HttpStatus.BAD_REQUEST);
    return '擦亮成功，商品已置顶（真实）';
  }

  async toggleShelf(goodsId: string, on: boolean) {
    const p = await this.productRepo.findOne({ where: { goodsId } });
    if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
    // 真实上下架（mtop 页面内编辑库存）: 下架=库存 0(售罄式, 买家立即无法购买, 可逆); 上架=恢复库存
    const qty = on ? (p.quan > 0 ? p.quan : 999) : 0;
    const edit = await this.mtopEdit([goodsId], { quantity: qty });
    const e = edit?.edits?.[0];
    if (!e?.ok) throw new HttpException(this.mtopEditErr(edit, on), HttpStatus.BAD_REQUEST);
    p.itemStatus = on ? 1 : 0;
    p.isShow = on ? 1 : 0;
    p.quan = qty;
    await this.productRepo.save(p);
    await this.logs.add('商品', `${on ? '上架' : '下架'}「${p.storeName}」（真实：库存→${qty}）`, 1,
      `goods_id=${goodsId} mtop_ret=${String(e.ret || '').slice(0, 60)}`);
    return { ok: true, real: true, quantity: qty, note: on ? '已在闲鱼恢复可购' : '已在闲鱼售罄下架（买家无法购买）' };
  }

  /** 原地真实改价/改库存（mtop 页面内 editDetail→edit; 价格按现值自校准只动价格字段） */
  async realEdit(goodsId: string, quantity: any, price: any) {
    const p = await this.productRepo.findOne({ where: { goodsId } });
    if (!p) throw new HttpException('商品不存在', HttpStatus.BAD_REQUEST);
    if (quantity == null && price == null) throw new HttpException('请提供要修改的价格或库存', HttpStatus.BAD_REQUEST);
    const patch: any = {};
    if (quantity != null) {
      const q = Number(quantity);
      if (!Number.isInteger(q) || q < 0 || q > 99999) throw new HttpException('库存需为 0-99999 的整数', HttpStatus.BAD_REQUEST);
      patch.quantity = q;
    }
    if (price != null) {
      const v = Number(price);
      if (!(v > 0) || v > 100000) throw new HttpException('价格需为大于 0 的数值', HttpStatus.BAD_REQUEST);
      if (!(p.price > 0)) throw new HttpException('本地无现价记录，无法安全改价（现价用于字段自校准）', HttpStatus.BAD_REQUEST);
      patch.price_yuan = Math.round(v * 100) / 100;
      patch.cur_price_yuan = p.price;
    }
    const edit = await this.mtopEdit([goodsId], patch);
    const e = edit?.edits?.[0];
    if (!e?.ok) throw new HttpException(this.mtopEditErr(edit, true), HttpStatus.BAD_REQUEST);
    if (quantity != null) p.quan = Number(quantity);
    if (price != null) p.price = Number(price);
    p.updatedAt = new Date();
    await this.productRepo.save(p);
    await this.logs.add('商品', `原地改价/库存「${p.storeName}」`, 1,
      `goods_id=${goodsId} 库存→${quantity == null ? '不变' : quantity} 价格→${price == null ? '不变' : '¥' + patch.price_yuan} price_fields=${e.price_fields || 0}`);
    return { ok: true, real: true, quantity: quantity == null ? p.quan : Number(quantity), price: patch.price_yuan, price_fields: e.price_fields || 0, price_paths: e.price_paths || [] };
  }

  /** mtop 页面内批量编辑的统一出口（经 xy 代理到 agent /pagejob_edit） */
  private async mtopEdit(items: string[], patch: any) {
    try {
      return await this.pan.callXy('post', '/api/mtop/pagejob_edit', { items, ...patch }, 120_000);
    } catch (e: any) {
      return { error: String(e?.message || e).slice(0, 160) };
    }
  }

  private mtopEditErr(edit: any, on: boolean): string {
    if (edit?.error && /ECONNREFUSED|timed? ?out|timeout|ETIMEDOUT|offline|fetch failed|502|503/i.test(String(edit.error))) {
      return 'mtop 通道离线——请到「店铺管理」页扫码登录 mtop 后再操作真实上下架';
    }
    if (edit?.error) return `mtop 通道异常：${String(edit.error).slice(0, 110)}`;
    const errs: string[] = edit?.errors || [];
    const ret: string = String(edit?.edits?.[0]?.ret || errs.join(';') || '未知错误');
    if (/SESSION_EXPIRED|NOT_LOGIN|FAIL_SYS_USER_VALIDATE|RGV587/i.test(ret)) {
      return `mtop 登录态失效/被风控（${ret.slice(0, 50)}）——请到「店铺管理」页重新扫码`;
    }
    if (/ERR:\[/i.test(ret) || /editDetail:ERR/i.test(errs.join(';'))) {
      return 'mtop 页面会话已失效（token 在但页面 cookie 过期）——请到「店铺管理」页重新扫码后再试';
    }
    if (/editDetail/i.test(ret) && !on) {
      return '该商品在闲鱼已不可编辑（可能已下架/被平台移除）——平台侧无需下架；如需重新上架请用「编辑重发布」';
    }
    if (/editDetail/i.test(ret) && on) {
      return '该商品已不在闲鱼（可能被平台移除/删除）——请用「编辑重发布」重新上架';
    }
    return `平台操作失败：${ret.slice(0, 90)}`;
  }

  /** P0.4 批量标注库存来源（白名单外来源在发布/重发布时被 gate 拦截） */
  async setSource(goodsIds: string[], sourceType: string, adminId: number) {
    if (!Array.isArray(goodsIds) || !goodsIds.length) throw new HttpException('请选择商品', HttpStatus.BAD_REQUEST);
    if (!SOURCE_TYPES[sourceType]) throw new HttpException(`未知来源类型：${sourceType}`, HttpStatus.BAD_REQUEST);
    const res = await this.productRepo.update({ goodsId: In(goodsIds) }, { sourceType });
    await this.logs.add('商品', `批量标注来源「${SOURCE_TYPES[sourceType]}」×${goodsIds.length}`, 1, `affected=${res.affected}`, adminId);
    return { affected: res.affected };
  }
}

@Controller()
export class ProductController {
  constructor(private svc: ProductService) {}

  /* 列表相关（注意：静态段路由要在动态段之前声明） */
  @Get('product/product/type_header')
  typeHeader(@Query() q: any) { return this.svc.typeHeader(q); }

  @Get('product/product')
  list(@Query() q: any) { return this.svc.list(q); }

  @Post('product/product/0')
  saveDelivery(@Body() b: any) { return this.svc.saveDelivery(b); }

  @Get('product/product/get_rule')
  getRule() {
    return [
      { id: 1, rule_name: '服装尺码', rule_value: [{ value: '尺码', detail: ['S', 'M', 'L', 'XL', 'XXL'] }], attr_name: '', attr_value: [] },
      { id: 2, rule_name: '会员时长', rule_value: [{ value: '时长', detail: ['周卡', '月卡', '季卡', '年卡'] }], attr_name: '', attr_value: [] },
      { id: 3, rule_name: '容量规格', rule_value: [{ value: '容量', detail: ['64G', '128G', '256G', '512G', '1T'] }], attr_name: '', attr_value: [] },
    ];
  }

  @Get('product/product/get_template')
  getTemplate() {
    return {
      store_name: '', store_info: '', slider_image: [], cate_id: [], address: [],
      price: 0, quan: 1, freight: 1, postage: 0, is_virtual: 0,
      polishing_open: false, polishing_time: '00:00', dsfabu_open: 0, dsfabu_time: '',
      presale: false, presale_day: 1, is_limit: false, limit_type: 0, limit_num: 0,
      command_word: '', min_qty: 1, nick: [],
    };
  }

  @Post('product/product/polishing/:goodsId')
  polishing(@Param('goodsId') id: string) { return this.svc.polishing(id); }

  @Post('product/product/on_shelf/:goodsId')
  onShelf(@Param('goodsId') id: string) { return this.svc.toggleShelf(id, true); }

  @Post('product/product/off_shelf/:goodsId')
  offShelf(@Param('goodsId') id: string) { return this.svc.toggleShelf(id, false); }

  @Post('product/product/real_edit')
  realEdit(@Body() b: any) { return this.svc.realEdit(String(b?.goods_id || ''), b?.quantity ?? null, b?.price ?? null); }

  @Get('product/productedit/:goodsId')
  editInfo(@Param('goodsId') id: string) { return this.svc.editInfo(id); }

  @Get('product/product/:goodsId')
  detail(@Param('goodsId') id: string) { return this.svc.detail(id); }

  @Post('product/product_goods/:id')
  publish(@Body() b: any, @Param('id') id: string) { return this.svc.savePublish(b, id); }

  @Delete('product/product/delete/:goodsId/delete')
  remove(@Param('goodsId') id: string, @Req() req: any) { return this.svc.delete(id, req.adminId); }

  /** P0.4 批量标注库存来源 */
  @Post('product/product/source')
  setSource(@Body() b: any, @Req() req: any) {
    return this.svc.setSource(Array.isArray(b?.goods_ids) ? b.goods_ids.map(String) : [], String(b?.source_type || ''), req.adminId);
  }

  @Put('product/product/set_groupon/:goodsId/:nick')
  setGroupon(@Param('goodsId') id: string, @Param('nick') nick: string, @Query('price') price: string) {
    return this.svc.setGroupon(id, nick, price === undefined || price === '' ? null : Number(price));
  }

  @Get('product/groupon/list')
  grouponList(@Query() q: any) { return this.svc.grouponList(q); }

  @Get('product/category/cascader/1')
  categoryTree() { return CATEGORY_TREE; }

  @Get('product/getcategoryproperties')
  categoryProps(@Query('title') title: string) { return categoryProperties(title); }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([Product, DeliveryConfig, GrouponOrder, Shop, OperationLog]),
    LogModule,
    PanModule,
  ],
  controllers: [ProductController],
  providers: [ProductService],
  exports: [ProductService],
})
export class ProductModule {}
