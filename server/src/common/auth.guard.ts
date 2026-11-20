import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import * as jwt from 'jsonwebtoken';
import * as fs from 'fs';
import * as crypto from 'crypto';
import * as path from 'path';
import { IS_PUBLIC_KEY } from './index';
import { DATA_DIR } from './paths';

/**
 * JWT 密钥（S2 修复）：
 * 优先环境变量 YIDIAN_JWT_SECRET；否则首次启动生成随机密钥落盘 data/.jwt_secret，
 * 每个部署唯一，杜绝默认密钥伪造 token。
 */
function loadJwtSecret(): string {
  if (process.env.YIDIAN_JWT_SECRET) return process.env.YIDIAN_JWT_SECRET;
  const file = path.join(DATA_DIR, '.jwt_secret');
  try {
    const s = fs.readFileSync(file, 'utf8').trim();
    if (s.length >= 32) return s;
  } catch { /* not exists */ }
  const s = crypto.randomBytes(48).toString('hex');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(file, s, { encoding: 'utf8' });
  return s;
}
export const JWT_SECRET = loadJwtSecret();

export interface JwtPayload {
  id: number;
  type: string;
  tv: number;      // tokenVersion：登出/改密后 +1 使旧 token 失效
  iat: number;
  exp: number;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private dataSource: DataSource) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest();
    // 原型同款鉴权头：Authori-zation: Bearer <JWT>
    const auth = req.headers['authori-zation'] || req.headers['authorization'] || '';
    const token = String(auth).replace(/^Bearer\s+/i, '').trim();
    if (!token) throw new UnauthorizedException('未登录或令牌缺失');
    let payload: JwtPayload;
    try {
      payload = jwt.verify(token, JWT_SECRET) as JwtPayload;
      if (payload.type !== 'admin') throw new Error('bad type');
    } catch (e) {
      throw new UnauthorizedException('登录已过期，请重新登录');
    }
    // S3 修复：校验 tokenVersion，登出/改密后旧 token 立即失效
    try {
      const row: any = await this.dataSource.query(
        'SELECT tokenVersion FROM admin_user WHERE id = ? LIMIT 1', [payload.id],
      );
      if (!row?.length || Number(row[0].tokenVersion) !== Number(payload.tv)) {
        throw new UnauthorizedException('登录已失效，请重新登录');
      }
    } catch (e) {
      if (e instanceof UnauthorizedException) throw e;
      throw new UnauthorizedException('登录校验失败，请重新登录');
    }
    req.adminId = payload.id;
    return true;
  }
}
