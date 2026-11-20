import {
  Controller, Get, Post, Query, Body, Injectable, Module,
  HttpException, HttpStatus,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import axios, { AxiosInstance } from 'axios';
import { BasicConfig, DeliveryConfig } from '../database/entities';
import { LogService, LogModule } from './log.service';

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
  private sessionCookie = '';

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
    const merged = {
      base_url: String(body.base_url ?? cur.base_url),
      // 密码打码值（******）回传时不覆盖真实密码
      password: body.password === undefined || body.password === '******' ? cur.password : String(body.password),
      expire_days: body.expire_days !== undefined ? Number(body.expire_days) : cur.expire_days,
      passcode: body.passcode !== undefined ? String(body.passcode) : cur.passcode,
    };
    await this.basicRepo.save(this.basicRepo.create({ key: 'pan_connector', value: JSON.stringify(merged) }));
    return this.getConf();
  }

  async getConf() {
    const c = await this.fullConf();
    return { base_url: c.base_url, password: c.password ? '******' : '', expire_days: c.expire_days, passcode: c.passcode };
  }

  /** 密码模式登录换 cookie（本地免密时跳过） */
  private async ensureSession(baseUrl: string, password: string) {
    if (!password || this.sessionCookie) return;
    const r = await this.http.post(`${baseUrl}/api/login`, { password }, { timeout: 5000 });
    const setCookie: string[] = (r.headers as any)['set-cookie'] || [];
    const hit = setCookie.find((s) => s.startsWith('xy_session='));
    if (hit) this.sessionCookie = hit.split(';')[0];
  }

  /** 公共入口：供 ydisks 同步等模块复用（走同一 xy 会话/密码/重登逻辑） */
  async callXy(method: 'get' | 'post' | 'delete' | 'put', path: string, data?: any, timeout = 10_000) {
    return this.call(method, path, data, timeout);
  }

  private async call(method: 'get' | 'post' | 'delete' | 'put', path: string, data?: any, timeout = 10_000) {
    const { baseUrl, password } = await this.conf();
    try {
      await this.ensureSession(baseUrl, password);
      const headers = this.sessionCookie ? { Cookie: this.sessionCookie } : {};
      let r: any;
        r = await this.http.request({ method, url: `${baseUrl}${path}`, data, headers, timeout });
      return r.data;
    } catch (e: any) {
      const status = e?.response?.status;
      if (status === 401 && this.sessionCookie) {
        // session 过期 → 重登一次
        this.sessionCookie = '';
        try {
          await this.ensureSession(baseUrl, password);
          const headers2 = this.sessionCookie ? { Cookie: this.sessionCookie } : {};
          const r2 = await this.http.request({ method, url: `${baseUrl}${path}`, data, headers: headers2, timeout });
          return r2.data;
        } catch (e2: any) {
          throw this.wrapErr(e2);
        }
      }
      throw this.wrapErr(e);
    }
  }

  private wrapErr(e: any): HttpException {
    if (e?.code === 'ECONNREFUSED' || e?.code === 'ETIMEDOUT' || e?.code === 'ENOTFOUND' || !e?.response) {
      return new HttpException('网盘连接器离线——请先启动 xy 控制台（网页控制台.bat）', HttpStatus.BAD_REQUEST);
    }
    // xy 的错误体 {error: 机器码, detail: 人话}——detail 优先，避免用户只看到 "duplicate_name" 这种码
    const d = e?.response?.data;
    let msg = d?.detail || d?.error || e?.message || '网盘连接器请求失败';
    if (d?.error === 'duplicate_name') {
      const n = Object.keys(d?.duplicates || {}).length;
      msg = `有 ${n} 件商品7天内已发布过（自动跳过重复，其余继续）。如确要重发请勾选「强制发布」`;
    }
    return new HttpException(String(msg).slice(0, 200), e?.response?.status === 409 ? 409 : HttpStatus.BAD_REQUEST);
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
  constructor(private svc: PanService) {}

  @Get('pan/status') status() { return this.svc.status(); }

  /* ============ 上架中心（网盘选文件 → AI 检测/文案 → xy 上架流水线） ============ */

  /** 上架前置自检（三件套：引擎进程 / 闲鱼平台会话 / 夸克），透传 xy /api/logins */
  @Get('publish/preflight')
  publishPreflight() { return this.svc.callXy('get', '/api/logins?force=1', undefined, 40_000); }

  @Post('collect/ai_chat')
  aiChat(@Body() b: any) { return this.svc.callXy('post', '/api/ai/chat', b, 90_000); }

  /** 风控间隔配置（xy config.json → batch.interval_min/max） */
  @Get('publish/interval')
  async getInterval() {
    const d: any = await this.svc.callXy('get', '/api/config', undefined, 15_000).catch(() => null);
    const batch = d?.batch || {};
    return { min: Number(batch.interval_min) || 30, max: Number(batch.interval_max) || 40 };
  }

  @Post('publish/interval')
  async setInterval(@Body() b: any) {
    // xy 没有单独改 batch 的端点——直接更新 config
    const cfg: any = await this.svc.callXy('get', '/api/config', undefined, 15_000).catch(() => null);
    if (!cfg) return { ok: false, reason: 'xy 配置读取失败' };
    cfg.batch = { ...(cfg.batch || {}), interval_min: Math.max(5, Number(b.min) || 30), interval_max: Math.max(5, Number(b.max) || 40) };
    const r = await this.svc.callXy('post', '/api/config', cfg, 15_000).catch(() => null);
    return { ok: !!r, min: cfg.batch.interval_min, max: cfg.batch.interval_max };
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

  @Post('publish/submit')
  publishSubmit(@Body() b: any) { return this.svc.callXy('post', '/api/publish', b, 30_000); }

  @Get('publish/task')
  publishTask() { return this.svc.callXy('get', '/api/task', undefined, 15_000); }
  @Post('pan/qrcode') qrcode() { return this.svc.qrcode(); }
  @Get('pan/files') files(@Query('parent') parent: string) { return this.svc.files(parent); }
  @Get('pan/folder_stats') folderStats(@Query('parent') parent: string) { return this.svc.folderStats(parent); }
  @Post('pan/share') share(@Body() b: any) { return this.svc.share(b); }
  @Get('pan/shares') shares(@Query('page') p: string, @Query('size') s: string) { return this.svc.shares(Number(p || 1), Number(s || 50)); }
  @Get('pan/config') getConf() { return this.svc.getConf(); }
  @Post('pan/config') saveConf(@Body() b: any) { return this.svc.saveConf(b); }
}

@Module({
  imports: [TypeOrmModule.forFeature([BasicConfig, DeliveryConfig]), LogModule],
  controllers: [PanController],
  providers: [PanService],
  exports: [PanService],
})
export class PanModule {}
