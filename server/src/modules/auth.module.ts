import {
  Controller, Get, Post, Query, Body, HttpException, HttpStatus, Injectable,
  Module, Req,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as jwt from 'jsonwebtoken';
import * as crypto from 'crypto';
import * as svgCaptcha from 'svg-captcha';
import { Public, randomId } from '../common/index';
import { JWT_SECRET } from '../common/auth.guard';
import { AdminUser } from '../database/entities';

export const LOGO_SVG = 'data:image/svg+xml;base64,' + Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" rx="24" fill="#6C5CE7"/><path d="M30 78 L52 34 L66 60 L74 46 L92 78 Z" fill="#fff" opacity="0.92"/><circle cx="84" cy="38" r="10" fill="#FFD66B"/></svg>`
).toString('base64');

/* ---------------- 菜单权限树（登录时一次性下发） ---------------- */
const MENUS: any[] = [
  { id: 1, pid: 0, path: '/dashboard', title: '数据看板', icon: 'Odometer', header: '', is_header: 0, is_show: 1, auth: [] },
  { id: 2, pid: 0, path: '/statistic/product', title: '商品统计', icon: 'DataAnalysis', header: '', is_header: 0, is_show: 1, auth: [] },
  { id: 10, pid: 0, path: '/product', title: '商品管理', icon: 'Goods', header: '', is_header: 0, is_show: 1, auth: [], children: [
    { id: 101, pid: 10, path: '/product/list', title: '商品列表', icon: 'List', header: '', is_header: 0, is_show: 1, auth: [] },
    { id: 102, pid: 10, path: '/product/groupon', title: '免拼单', icon: 'Discount', header: '', is_header: 0, is_show: 1, auth: [] },
  ]},
  { id: 16, pid: 0, path: '/collect', title: '上架中心', icon: 'Sell', header: '', is_header: 0, is_show: 1, auth: [] },
  { id: 20, pid: 0, path: '/order', title: '订单管理', icon: 'Tickets', header: '', is_header: 0, is_show: 1, auth: [], children: [
    { id: 201, pid: 20, path: '/order/list', title: '订单列表', icon: 'Document', header: '', is_header: 0, is_show: 1, auth: [] },
  ]},
  { id: 15, pid: 0, path: '/pan', title: '网盘管理', icon: 'CloudUpload', header: '', is_header: 0, is_show: 1, auth: [] },
  { id: 30, pid: 0, path: '/cdk', title: '卡卷仓库', icon: 'Box', header: '', is_header: 0, is_show: 1, auth: [], children: [
    { id: 301, pid: 30, path: '/cdk/types', title: '卡卷类型', icon: 'Collection', header: '', is_header: 0, is_show: 1, auth: [] },
    { id: 302, pid: 30, path: '/cdk/cards', title: '卡密列表', icon: 'Key', header: '', is_header: 0, is_show: 1, auth: [] },
  ]},
  { id: 40, pid: 0, path: '/message', title: '消息中心', icon: 'ChatDotRound', header: '', is_header: 0, is_show: 1, auth: [], children: [
    { id: 401, pid: 40, path: '/message/templates', title: '消息模板', icon: 'Message', header: '', is_header: 0, is_show: 1, auth: [] },
    { id: 402, pid: 40, path: '/message/replies', title: '自动回复', icon: 'RefreshRight', header: '', is_header: 0, is_show: 1, auth: [] },
    { id: 403, pid: 40, path: '/message/ai', title: 'AI 智能回复', icon: 'MagicStick', header: '', is_header: 0, is_show: 1, auth: [] },
  ]},
  { id: 50, pid: 0, path: '/rate', title: '评价管理', icon: 'Star', header: '', is_header: 0, is_show: 1, auth: [], children: [
    { id: 501, pid: 50, path: '/rate/config', title: '自动评价', icon: 'Setting', header: '', is_header: 0, is_show: 1, auth: [] },
    { id: 502, pid: 50, path: '/rate/list', title: '评价记录', icon: 'Memo', header: '', is_header: 0, is_show: 1, auth: [] },
    { id: 503, pid: 50, path: '/rate/gifts', title: '送礼卡卷', icon: 'Present', header: '', is_header: 0, is_show: 1, auth: [] },
  ]},
  { id: 60, pid: 0, path: '/shop', title: '店铺管理', icon: 'Shop', header: '', is_header: 0, is_show: 1, auth: [], children: [
    { id: 601, pid: 60, path: '/shop/list', title: '店铺列表', icon: 'OfficeBuilding', header: '', is_header: 0, is_show: 1, auth: [] },
  ]},
  { id: 70, pid: 0, path: '/files', title: '素材库', icon: 'Picture', header: '', is_header: 0, is_show: 1, auth: [] },
  { id: 80, pid: 0, path: '/config', title: '系统设置', icon: 'Tools', header: '', is_header: 0, is_show: 1, auth: [], children: [
    { id: 801, pid: 80, path: '/config/basics', title: '基础配置', icon: 'SwitchButton', header: '', is_header: 0, is_show: 1, auth: [] },
    { id: 802, pid: 80, path: '/config/blacklist', title: '黑名单', icon: 'CircleClose', header: '', is_header: 0, is_show: 1, auth: [] },
    { id: 803, pid: 80, path: '/config/logs', title: '操作日志', icon: 'Notebook', header: '', is_header: 0, is_show: 1, auth: [] },
    { id: 804, pid: 80, path: '/config/devtools', title: '模拟测试', icon: 'Cpu', header: '', is_header: 0, is_show: 1, auth: [] },
  ]},
];

function flattenMenus(list: any[], out: any[] = []): any[] {
  for (const { children, ...rest } of list) {
    out.push(rest);
    if (children?.length) flattenMenus(children, out);
  }
  return out;
}
const FLAT_MENUS = flattenMenus(MENUS);

export function buildMenuTree(): any[] {
  const build = (pid: number): any[] =>
    FLAT_MENUS
      .filter((m) => m.pid === pid)
      .map((m) => {
        const children = build(m.id);
        return { ...m, children: children.length ? children : undefined };
      });
  return build(0);
}

/* ---------------- 验证码内存池（key → 答案，2 分钟一次性） ---------------- */
const captchaPool = new Map<string, { answer: string; expire: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of captchaPool) if (v.expire < now) captchaPool.delete(k);
}, 60_000).unref();

/** 密码哈希（S1 修复）：scrypt 加盐，格式 scrypt$salt$hash；兼容校验旧 sha256 格式并在登录时升级 */
export function hashPwd(pwd: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pwd), salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPwd(pwd: string, stored: string): boolean {
  if (!stored) return false;
  if (stored.startsWith('scrypt$')) {
    const [, salt, hash] = stored.split('$');
    try {
      const calc = crypto.scryptSync(String(pwd), salt, 32);
      return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
    } catch {
      return false;
    }
  }
  // 旧格式（sha256 无盐），仅用于校验后升级
  return crypto.createHash('sha256').update('yidian:' + pwd).digest('hex') === stored;
}

/* 登录失败锁定（S4）：同账号 5 次失败锁 10 分钟；失败表有容量上限与定时过期清理 */
interface LoginFailRecord { fails: number; lockUntil: number; expireAt: number; }
const loginFails = new Map<string, LoginFailRecord>();
const MAX_FAILS = 5;
const LOCK_MS = 10 * 60_000;
const MAX_FAIL_KEYS = 10_000;
const MAX_FAIL_KEY_LEN = 128;

function loginFailKey(account: any): string {
  const raw = String(account ?? '').trim();
  if (!raw) return '_';
  if (raw.length <= MAX_FAIL_KEY_LEN) return raw;
  return 'sha256:' + crypto.createHash('sha256').update(raw).digest('hex');
}

function pruneLoginFails(now = Date.now()) {
  for (const [k, v] of loginFails) {
    if (v.expireAt <= now && v.lockUntil <= now) loginFails.delete(k);
  }
}

function setLoginFail(key: string, rec: LoginFailRecord) {
  if (!loginFails.has(key) && loginFails.size >= MAX_FAIL_KEYS) {
    let oldestKey: string | null = null;
    let oldestAt = Infinity;
    for (const [k, v] of loginFails) {
      if (v.expireAt < oldestAt) { oldestAt = v.expireAt; oldestKey = k; }
    }
    if (oldestKey !== null) loginFails.delete(oldestKey);
  }
  loginFails.set(key, rec);
}

setInterval(() => pruneLoginFails(), 60_000).unref();

@Injectable()
export class AuthService {
  constructor(@InjectRepository(AdminUser) private userRepo: Repository<AdminUser>) {}

  async login(body: any) {
    const { account, pwd } = body || {};
    // 验证码已按需求移除（本地部署）；登录失败锁定(5次/10分钟)仍保留防暴力破解

    const user = await this.userRepo.findOne({ where: { account: String(account || '').trim() } });
    const okPwd = user ? verifyPwd(String(pwd || ''), user.pwdHash) : false;
    if (!user || !okPwd) {
      // 失败计数与锁定
      const key = loginFailKey(account);
      const now = Date.now();
      pruneLoginFails(now);
      const rec = loginFails.get(key) || { fails: 0, lockUntil: 0, expireAt: 0 };
      if (rec.lockUntil > now) {
        const mins = Math.ceil((rec.lockUntil - now) / 60000);
        throw new HttpException(`失败次数过多，账号已锁定，请 ${mins} 分钟后再试`, HttpStatus.BAD_REQUEST);
      }
      rec.fails += 1;
      if (rec.fails >= MAX_FAILS) {
        rec.lockUntil = now + LOCK_MS;
        rec.fails = 0;
        rec.expireAt = rec.lockUntil;
        setLoginFail(key, rec);
        throw new HttpException('失败次数过多，账号已锁定 10 分钟', HttpStatus.BAD_REQUEST);
      }
      rec.expireAt = now + LOCK_MS;
      setLoginFail(key, rec);
      throw new HttpException(`账号或密码错误（连续失败 ${MAX_FAILS} 次将锁定 10 分钟）`, HttpStatus.BAD_REQUEST);
    }
    // 登录成功：清计数；旧格式密码哈希升级为 scrypt
    loginFails.delete(loginFailKey(user.account));
    if (!user.pwdHash.startsWith('scrypt$')) {
      user.pwdHash = hashPwd(String(pwd || ''));
      await this.userRepo.save(user);
    }
    const payload = {
      id: user.id, type: 'admin', tv: user.tokenVersion,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 7 * 86400,
    };
    const token = jwt.sign(payload, JWT_SECRET);
    return {
      token,
      expires_time: 7 * 86400,
      menus: buildMenuTree(),
      userInfo: { id: user.id, account: user.account, nick: user.nick, avatar: user.avatar },
    };
  }

  async info(adminId: number) {
    const u = await this.userRepo.findOne({ where: { id: adminId } });
    if (!u) throw new HttpException('账号不存在', HttpStatus.BAD_REQUEST);
    // 附带最新菜单树：后端新增菜单后已登录会话无需重新登录即可看到
    return { id: u.id, account: u.account, nick: u.nick || u.account, avatar: u.avatar || '', menus: buildMenuTree() };
  }

  async logout(adminId: number) {
    if (!adminId) return;
    await this.userRepo.increment({ id: adminId }, 'tokenVersion', 1);
  }
}

@Controller()
export class AuthController {
  constructor(private auth: AuthService) {}

  @Public()
  @Get('login/info')
  loginInfo() {
    return {
      site_name: '易店 · 自动发货工作台',
      logo: LOGO_SVG,
      slide_captcha: false,
      sms_login: false,   // 短信登录预留位
      xy_direct: false,   // 闲鱼手机号直登预留位
    };
  }

  @Public()
  @Get('captcha_custom')
  captcha() {
    // 验证码已移除：兼容占位（老前端缓存可能仍请求一次）
    return { key: 'disabled', image: '' };
  }

  @Public()
  @Post('yudian')
  yudian(@Body() body: any) {
    return this.auth.login(body);
  }

  @Post('setting/admin/logout')
  async logout(@Req() req: any) {
    // S3 修复：递增 tokenVersion，使该账号所有已签发 JWT 立即失效
    await this.auth.logout(req.adminId);
    return '已退出登录';
  }

  @Get('setting/admin/yudianinfo')
  yudianinfo(@Req() req: any) {
    return this.auth.info(req.adminId);
  }

  @Public()
  @Get('logo')
  logo() {
    return { logo: LOGO_SVG, site_name: '易店' };
  }
}

@Module({
  imports: [TypeOrmModule.forFeature([AdminUser])],
  controllers: [AuthController],
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthModule {}
