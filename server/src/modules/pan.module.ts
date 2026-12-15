import {
  Controller, Get, Post, Query, Body, Injectable, Module,
  HttpException, HttpStatus, StreamableFile,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import axios, { AxiosInstance } from 'axios';
import * as crypto from 'crypto';
import { BasicConfig, DeliveryConfig } from '../database/entities';
import { LogService, LogModule } from './log.service';
import { ComplianceModule, ComplianceService } from './compliance.module';
import { Public, Raw } from '../common/index';
import { JWT_SECRET } from '../common/auth.guard';

/** xy 本地图片路径 → yidian 图片代理 URL（pipeline webhook 入库时转换用）。
 *  t = HMAC(path) 短令牌：路由 @Public（<img> 标签带不了鉴权头），靠 t 防任意路径探测。 */
export function xyImageUrl(path: string): string {
  const t = crypto.createHash('sha256').update(JWT_SECRET + path).digest('hex').slice(0, 16);
  return `/adminapi/pan/image?path=${encodeURIComponent(path)}&t=${t}`;
}

/**
 * 网盘连接器（xy webui :59190）代理模块 —— Part 1 网盘直选发货
 *
 * 设计（整合方案 3.3）：
 *  - yidian 不持有夸克凭据，只透传 xy；xy 地址/密码存 basic_config KV
 *  - 密码模式：POST /api/login 换 xy_session cookie 并缓存，401 自动重登一次
 *  - xy 不可达 → 抛 400「网盘连接器离线」（包络内），前端弹窗引导启动 xy
 */
const DEFAULT_BASE = 'http://127.0.0.1:59190';

@Injectable()
export class PanService {
  private http: AxiosInstance;
  private session: { baseUrl: string; password: string; cookie: Promise<string> } | null = null;

  constructor(
    @InjectRepository(BasicConfig) private basicRepo: Repository<BasicConfig>,
    @InjectRepository(DeliveryConfig) private cfgRepo: Repository<DeliveryConfig>,
    private logs: LogService,
  ) {
    this.http = axios.create({ timeout: 10_000 });
  }

  /** 完整配置（含分享默认参数） */
  private async fullConf(): Promise<{ base_url: string; password: string; expire_days: number; passcode: string }> {
    const row = await this.basicRepo.findOne({ where: { key: 'pan_connector' } });
    let parsed: any = {};
    try { parsed = row ? JSON.parse(row.value) : {}; } catch { /* ignore */ }
    return {
      base_url: String(parsed.base_url || DEFAULT_BASE).replace(/\/$/, ''),
      password: String(parsed.password || ''),
      expire_days: Number(parsed.expire_days || 0),
      passcode: String(parsed.passcode || ''),
    };
  }

  private async conf(): Promise<{ baseUrl: string; password: string }> {
    const c = await this.fullConf();
    return { baseUrl: c.base_url, password: c.password };
  }

  async saveConf(body: any) {
    const cur = await this.fullConf();
    const baseUrl = String(body.base_url ?? cur.base_url).trim().replace(/\/$/, '');
    let expireDays = cur.expire_days;
    if (body.expire_days !== undefined) {
      expireDays = Number(body.expire_days);
      if (!Number.isFinite(expireDays) || !Number.isInteger(expireDays) || expireDays < 0 || expireDays > 365) {
        throw new HttpException('分享有效期必须为 0–365 天的整数', HttpStatus.BAD_REQUEST);
      }
    }
    if (!/^https?:\/\//i.test(baseUrl)) throw new HttpException('连接地址必须是 http(s) URL', HttpStatus.BAD_REQUEST);
    const merged = {
      base_url: baseUrl,
      // 密码打码值（******）回传时不覆盖真实密码
      password: body.password === undefined || body.password === '******' ? cur.password : String(body.password),
      expire_days: expireDays,
      passcode: body.passcode !== undefined ? String(body.passcode) : cur.passcode,
    };
    await this.basicRepo.save(this.basicRepo.create({ key: 'pan_connector', value: JSON.stringify(merged) }));
    return this.getConf();
  }

  async getConf() {
    const c = await this.fullConf();
    return { base_url: c.base_url, password: c.password ? '******' : '', expire_days: c.expire_days, passcode: c.passcode };
  }

  /** 按连接配置缓存会话；配置变化时重新登录，避免旧 cookie 发往新地址。 */
  private ensureSession(baseUrl: string, password: string): Promise<string> {
    if (!password) { this.session = null; return Promise.resolve(''); }
    if (this.session && (this.session.baseUrl !== baseUrl || this.session.password !== password)) this.session = null;
    if (this.session) return this.session.cookie;
    const cookie = this.http.post(`${baseUrl}/api/login`, { password }, { timeout: 5000 }).then(r => {
      const cookies = r.headers['set-cookie'] || [];
      const value = cookies.find(s => s.startsWith('xy_session='))?.split(';')[0] || '';
      if (!value && this.session?.cookie === cookie) this.session = null;
      return value;
    }).catch(error => {
      if (this.session?.cookie === cookie) this.session = null;
      throw error;
    });
    this.session = { baseUrl, password, cookie };
    return cookie;
  }

  /** 公共入口：供 ydisks 同步等模块复用（走同一 xy 会话/密码/重登逻辑） */
  async callXy(method: 'get' | 'post' | 'delete' | 'put', path: string, data?: any, timeout = 10_000) {
    return this.call(method, path, data, timeout);
  }

  /** 二进制透传（图片代理用）：GET xy 文件字节流，不做 401 重登（图片失败可整页重载） */
  async callXyRaw(path: string, timeout = 10_000): Promise<Buffer> {
    const { baseUrl, password } = await this.conf();
    try {
      const cookie = await this.ensureSession(baseUrl, password);
      const headers = cookie ? { Cookie: cookie } : {};
      const r = await this.http.get(`${baseUrl}${path}`, { headers, timeout, responseType: 'arraybuffer' });
      return Buffer.from(r.data);
    } catch (e: any) {
      throw this.wrapErr(e);
    }
  }

  private async call(method: 'get' | 'post' | 'delete' | 'put', path: string, data?: any, timeout = 10_000) {
    const { baseUrl, password } = await this.conf();
    const request = (cookie: string) => this.http.request({ method, url: `${baseUrl}${path}`,
      data, headers: cookie ? { Cookie: cookie } : {}, timeout });
    const original = this.ensureSession(baseUrl, password);
    let cookie = '';
    try {
      cookie = await original;
    } catch (e: any) {
      throw this.wrapErr(e, false);
    }
    try {
      return (await request(cookie)).data;
    } catch (e: any) {
      if (e?.response?.status !== 401 || !cookie) throw this.wrapErr(e, true);
      // 只失效实际被拒绝的会话；并发 401 不清除已经刷新的会话。
      try {
        const current = await this.conf();
        if (current.baseUrl !== baseUrl || current.password !== password) throw e;
        if (this.session?.cookie === original) this.session = null;
      } catch (retryError: any) {
        if (retryError?.response?.status === 401) throw this.wrapErr(retryError, true);
        throw this.wrapErr(retryError, false);
      }
      let retryCookie = '';
      try { retryCookie = await this.ensureSession(baseUrl, password); }
      catch (loginError: any) { throw this.wrapErr(loginError, false); }
      try { return (await request(retryCookie)).data; }
      catch (retryError: any) { throw this.wrapErr(retryError, true); }
    }
  }

  /** requestPhase=false 表示登录/配置阶段失败，业务请求一定尚未发出。 */
  private wrapErr(e: any, requestPhase = true): HttpException {
    const status = Number(e?.response?.status) || undefined;
    const code = String(e?.code || '');
    // 仅明确的“连接未建立/服务端明确拒绝”视为确定未执行；超时、断连和 5xx 都可能已处理。
    const definitelyNotSent = !requestPhase || (!!status && status < 500 && status !== 408) ||
      ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code);
    const uncertain = requestPhase && !definitelyNotSent;
    if (e?.code === 'ECONNREFUSED' || e?.code === 'ETIMEDOUT' || e?.code === 'ENOTFOUND' || !e?.response) {
      const ex = new HttpException('网盘连接器离线——请先启动 xy 控制台（网页控制台.bat）', HttpStatus.BAD_REQUEST);
      (ex as any).xyError = { uncertain, code: code || 'NO_RESPONSE', status, requestPhase };
      return ex;
    }
    // xy 的错误体 {error: 机器码, detail: 人话}——detail 优先，避免用户只看到 "duplicate_name" 这种码
    const d = e?.response?.data;
    let msg = d?.detail || d?.error || e?.message || '网盘连接器请求失败';
    if (d?.error === 'duplicate_name') {
      const n = Object.keys(d?.duplicates || {}).length;
      msg = `有 ${n} 件商品7天内已发布过（自动跳过重复，其余继续）。如确要重发请勾选「强制发布」`;
    }
    const ex = new HttpException(String(msg).slice(0, 200), e?.response?.status === 409 ? 409 : HttpStatus.BAD_REQUEST);
    (ex as any).xyError = { uncertain, code: code || 'HTTP_ERROR', status, requestPhase };
    return ex;
  }

  /** 合并健康状态：xy 在线 + 夸克登录态 */
  async getListedFids() {
    const rows = await this.cfgRepo.find();
    const fids = {};
    const names = new Set();

    // 1. 从发货文案提取【文件名】和第一行
    const shareToProduct = new Map();  // share_id -> goodsId
    for (const r of rows) {
      if (r.panFid) fids[r.panFid] = r.goodsId;
      const txt = String(r.wpTxt || '');
      const m = txt.match(/【(.+?)】/);
      if (m && m[1] && m[1].length > 2) names.add(m[1].trim());
      const firstLine = txt.split(String.fromCharCode(10))[0].trim();
      if (firstLine && firstLine.length > 3 && firstLine.length < 80) {
        names.add(firstLine.replace(/^【|】$/g, '').trim());
      }
      // 提取分享链接 ID
      const links = txt.match(/pan\.quark\.cn\/s\/([a-f0-9]+)/g) || [];
      for (const link of links) {
        const id = link.replace('pan.quark.cn/s/', '');
        shareToProduct.set(id, r.goodsId);
      }
    }

    // 2. 通过 xy items.json 反查分享链接 -> 原始文件名（最可靠）
    try {
      const d: any = await this.callXy('get', '/api/items?limit=0', undefined, 30_000);
      const arr = Array.isArray(d) ? d : (d?.items || d?.data || []);
      const shareToName = new Map();
      for (const x of arr) {
        const su = String(x.share_url || '');
        const m2 = su.match(/pan\.quark\.cn\/s\/([a-f0-9]+)/);
        if (m2) shareToName.set(m2[1], String(x.name || ''));
      }
      for (const [shareId] of shareToProduct) {
        const name = shareToName.get(shareId);
        if (name && name !== '网盘内容' && name.length > 2) {
          names.add(name.trim());
        }
      }
    } catch { /* xy 不可达时跳过 */ }

    return { fids, names: [...names] };
  }

  async status() {
    const { baseUrl } = await this.conf();
    let xyOnline = false;
    try {
      await this.http.get(`${baseUrl}/healthz`, { timeout: 3000 });
      xyOnline = true;
    } catch { /* offline */ }
    if (!xyOnline) return { xyOnline: false, quarkLoggedIn: false };
    try {
      const d: any = await this.call('get', '/api/quark/login/status');
      // 字段兼容：已登录判定优先看 logged_in，其次 cookies/logged 布尔
      const loggedIn = !!(d?.logged_in ?? d?.logged ?? d?.ok ?? (d?.status && d.status !== 'waiting'));
      return { xyOnline: true, quarkLoggedIn: loggedIn, raw: d };
    } catch {
      return { xyOnline: true, quarkLoggedIn: false };
    }
  }

  /** 发起扫码登录（已登录返回 already） */
  async qrcode() {
    return this.call('post', '/api/quark/login', {});
  }

  /** 列目录（parent=fid，根 0） */
  async files(parent: string) {
    const d: any = await this.call('get', `/api/quark/list?parent=${encodeURIComponent(parent || '0')}`);
    const entries = (d?.entries || []).map((x: any) => ({
      fid: String(x.fid || ''),
      name: String(x.name || ''),
      dir: !!x.dir,
      size_mb: x.size_mb ?? null,
      created_at: x.created_at ?? null,
    }));
    return { parent: d?.parent ?? parent, entries };
  }

  /** 文件夹递归统计（子文件夹数/文件数/总大小，xy 端缓存 24h；首次算大目录较慢，放宽超时） */
  async folderStats(parent: string) {
    return this.callXy('get', `/api/quark/stats?parent=${encodeURIComponent(parent || '0')}`, undefined, 150_000);
  }

  /** 建 share（单 fid） */
  async share(body: any) {
    const conf = await this.getConf();
    const payload = {
      fid: String(body.fid || ''),
      title: String(body.title || ''),
      expire_days: body.expire_days !== undefined && body.expire_days !== null ? Number(body.expire_days) : conf.expire_days,
      passcode: body.passcode !== undefined ? String(body.passcode) : conf.passcode,
    };
    if (!payload.fid) throw new HttpException('缺少网盘文件 fid', HttpStatus.BAD_REQUEST);
    const d: any = await this.call('post', '/api/quark/share', payload, 15_000);
    if (!d?.share_url) throw new HttpException('建分享成功但未解析到链接', HttpStatus.BAD_REQUEST);
    await this.logs.add('系统', `生成网盘分享：${payload.title || payload.fid}`, 1, `${d.share_url} 提取码:${d.passcode || '无'}`);
    return { ok: true, share_url: d.share_url, passcode: d.passcode || '', fid: payload.fid };
  }

  /** 我的分享列表 */
  async shares(page = 1, size = 50) {
    const d: any = await this.call('get', `/api/quark/shares?page=${page}&size=${size}`);
    return { shares: d?.shares || [], count: d?.count ?? (d?.shares || []).length };
  }
}

@Controller()
export class PanController {
  constructor(private svc: PanService, private compliance: ComplianceService) {}

  @Get('pan/status') status() { return this.svc.status(); }

  /** xy 本地图片代理：前端 <img> 直接加载（无鉴权头），t 令牌校验防任意路径探测；
   *  xy 侧 /api/fs/thumb 本身还有扩展名 + SHELF_DIR 双重限制。 */
  @Public()
  @Get('pan/image')
  async image(@Query('path') path: string, @Query('t') t: string) {
    if (!path || !t) throw new HttpException('缺少参数', HttpStatus.BAD_REQUEST);
    const want = crypto.createHash('sha256').update(JWT_SECRET + path).digest('hex').slice(0, 16);
    if (t !== want) throw new HttpException('图片令牌无效', HttpStatus.FORBIDDEN);
    const buf = await this.svc.callXyRaw(`/api/fs/thumb?path=${encodeURIComponent(path)}`);
    const type = /\.png$/i.test(path) ? 'image/png' : /\.webp$/i.test(path) ? 'image/webp' : 'image/jpeg';
    return new Raw(new StreamableFile(buf, { type, disposition: 'inline' }));
  }

  /* ============ 上架中心（网盘选文件 → AI 检测/文案 → xy 上架流水线） ============ */

  /** 上架前置自检（三件套：引擎进程 / 闲鱼平台会话 / 夸克），透传 xy /api/logins */
  @Get('publish/preflight')
  publishPreflight() { return this.svc.callXy('get', '/api/logins?force=1', undefined, 40_000); }

  @Post('collect/ai_chat')
  aiChat(@Body() b: any) { return this.svc.callXy('post', '/api/ai/chat', b, 90_000); }

  /** 风控间隔配置（xy config.json → batch.interval_min/max + 发布窗口 + 每日上限）
   *  单位=秒（xy server.py `random.uniform(lo, hi)` 直用）。默认 1500-2400s（25-40min）：
   *  闲鱼批量上品过快易触发人工审核/隐性限流（ROADMAP P0.1，调研：间隔~30min 一个最稳）。 */
  @Get('publish/interval')
  async getInterval() {
    const d: any = await this.svc.callXy('get', '/api/config', undefined, 15_000).catch(() => null);
    const batch = d?.batch || {};
    return {
      min: Number(batch.interval_min) || 1500,
      max: Number(batch.interval_max) || 2400,
      window_start: batch.window_start ?? 9,
      window_end: batch.window_end ?? 23,
      daily_cap: batch.daily_cap ?? 30,
    };
  }

  @Post('publish/interval')
  async setInterval(@Body() b: any) {
    const finite = (value: unknown, fallback: number) => {
      if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return fallback;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
    };
    const lo = Math.min(86_400, Math.max(30, finite(b?.min, 1500)));
    const hi = Math.min(86_400, Math.max(lo, finite(b?.max, 2400)));
    // XY 在锁内合并配置；只发节奏字段，不把并发更新的词库写回旧值。
    const batch = {
      interval_min: lo,
      interval_max: hi,
      window_start: Math.min(23, Math.max(0, finite(b?.window_start, 9))),
      window_end: Math.min(24, Math.max(1, finite(b?.window_end, 23))),
      daily_cap: Math.min(500, Math.max(0, finite(b?.daily_cap, 30))),
    };
    const r = await this.svc.callXy('post', '/api/config', { batch }, 15_000).catch(() => null);
    if (r?.ok !== true) return { ok: false, reason: 'xy 配置保存失败' };
    const saved = r.batch ?? batch;
    return {
      ok: true,
      min: saved.interval_min, max: saved.interval_max,
      window_start: saved.window_start, window_end: saved.window_end,
      daily_cap: saved.daily_cap,
    };
  }

  /** 违禁词单条预检（ROADMAP P0.2）：title/desc 命中列表，空=通过 */
  @Post('publish/check_text')
  async checkText(@Body() b: any) {
    const hits = await this.compliance.checkText(`${String(b?.title || '')}\n${String(b?.desc || '')}`);
    return { hits, ok: !hits.length };
  }

  /** P0.2: 把词库(banned_words KV)同步到 xy config batch.banned_words ——
   *  xy AI 文案生成后的 _safe_desc_check 用同一份词表扫描重写(前端保存词库后调一次) */
  @Post('publish/words_sync')
  async wordsSync() {
    const words = await this.compliance.getWords();
    if (!words.length) return { ok: false, reason: '词库为空' };
    const r: any = await this.svc.callXy('post', '/api/config', { batch: { banned_words: words } }, 15_000)
      .catch(() => null);
    return { ok: !!r, count: words.length, reason: r ? undefined : 'xy 离线或未配置' };
  }

  /** xy 上架档案的原始文件名列表（繁体/原始命名，与网盘文件名一致——用于"已上架"标记匹配） */
  @Get('publish/listed_names')
  async listedNames() {
    const d: any = await this.svc.callXy('get', '/api/items?limit=0', undefined, 30_000).catch(() => null);
    const arr = Array.isArray(d) ? d : (d?.items || d?.data || []);
    return (arr as any[]).map((x) => String(x.name || '')).filter(Boolean);
  }

  /** 已上架商品的网盘文件 fid 集合（最可靠的「已上架」判定） */
  /** 已上架判定数据：fid 映射 + 从发货文案提取的原始文件名 */
  @Get('publish/listed_fids')
  listedFids() { return this.svc.getListedFids(); }

  /** 提交上架流水线（xy 执行）——提交前违禁词硬 gate（ROADMAP P0.2：命中即阻断，不给 force 通道）+ P0.4 来源白名单 gate */
  @Post('publish/submit')
  async publishSubmit(@Body() b: any) {
    const items: any[] = Array.isArray(b?.batch) ? b.batch : [];
    if (items.length) {
      await this.compliance.gateItems(items);
      this.compliance.gateSources(items.map((it, idx) => ({ idx, title: String(it?.title || it?.name || ''), source: it?.source ?? null })));
    }
    return this.svc.callXy('post', '/api/publish', b, 30_000);
  }

  @Get('publish/task')
  publishTask() { return this.svc.callXy('get', '/api/task', undefined, 15_000); }

  /** P0.5 主图查重报告（xy 全库 pHash 相似组，首次扫描较慢） */
  @Get('pan/phash_report')
  phashReport() { return this.svc.callXy('get', '/api/phash/report', undefined, 180_000); }
  @Post('pan/phash_check')
  phashCheck(@Body() b: any) { return this.svc.callXy('post', '/api/phash/check', b, 60_000); }
  @Post('pan/qrcode') qrcode() { return this.svc.qrcode(); }
  @Get('pan/files') files(@Query('parent') parent: string) { return this.svc.files(parent); }
  @Get('pan/folder_stats') folderStats(@Query('parent') parent: string) { return this.svc.folderStats(parent); }
  @Post('pan/share') share(@Body() b: any) { return this.svc.share(b); }
  @Get('pan/shares') shares(@Query('page') p: string, @Query('size') s: string) { return this.svc.shares(Number(p || 1), Number(s || 50)); }
  @Get('pan/config') getConf() { return this.svc.getConf(); }
  @Post('pan/config') saveConf(@Body() b: any) { return this.svc.saveConf(b); }
}

@Module({
  imports: [TypeOrmModule.forFeature([BasicConfig, DeliveryConfig]), LogModule, ComplianceModule],
  controllers: [PanController],
  providers: [PanService],
  exports: [PanService],
})
export class PanModule {}
