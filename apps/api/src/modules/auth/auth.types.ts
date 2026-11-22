import type { Request } from 'express';
import type { RoleBrief } from '@shuzi/contracts';

/**
 * 挂在 req 上的登录人信息。
 *
 * 刻意不复用 AuthUser（契约层带 mustChangePassword / lastLoginAt 等展示字段）：
 * 守卫每次请求都要算一遍权限，字段越少越省。
 */
export interface RequestUser {
  id: string;
  username: string;
  displayName: string;
  roles: RoleBrief[];
  permissions: string[];
  mustChangePassword: boolean;
}

export interface AuthedRequest extends Request {
  authUser?: RequestUser;
  sessionId?: string;
}

/** 从 express 请求里取客户端 IP（兼容反向代理） */
export function clientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return (forwarded.split(',')[0] ?? '').trim();
  }
  return req.ip ?? req.socket?.remoteAddress ?? '';
}

/** 截断 User-Agent，避免超长字符串撑爆审计表 */
export function truncateUa(ua: string | undefined): string {
  return (ua ?? '').slice(0, 200);
}
