import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** 跳过统一包络的原始响应（文件流等） */
export class Raw<T = any> {
  constructor(public payload: T) {}
}

export function randomId(prefix = ''): string {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return prefix + t + r;
}

/** 统一响应包络 helper（拦截器默认已包，此函数供特殊场景手动使用） */
export function ok(data: any = null, msg = 'success') {
  return { status: 200, msg, data };
}

export function fail(msg: string, status = 400) {
  return { status, msg };
}
