import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import {
  IS_PUBLIC_KEY,
  PERMISSION_KEY,
  SESSION_COOKIE,
  isAuthBypassed,
} from './auth.constants';
import { AuthService } from './auth.service';
import type { AuthedRequest } from './auth.types';

/**
 * 全局鉴权守卫。
 *
 * 默认拒绝：除 @Public() 标记的路由外，一律要求有效会话。
 * 这比「逐个路由加守卫」安全 —— 新加接口忘了加装饰器时，
 * 结果是「访问不了」而不是「裸奔」。
 *
 * 同时承担三件事：
 * 1. 会话校验（谁在访问）
 * 2. 强制改密拦截（初始密码未改时只能改密）
 * 3. 权限码校验（能不能做这件事）
 */
@Injectable()
export class AuthGuard implements CanActivate {
  /** 允许的来源（CORS_ORIGINS），用于反向代理场景下的同源判断 */
  private readonly allowedOrigins: Set<string>;

  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    config: ConfigService,
  ) {
    const raw = config.get<string>('CORS_ORIGINS') ?? '';
    this.allowedOrigins = new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // 测试环境的逃生开关，详见 auth.constants.ts
    if (isAuthBypassed()) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    this.assertSameOrigin(req);

    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    const ctx = await this.auth.resolveContext(token);
    if (!ctx) {
      throw new UnauthorizedException('未登录或登录已过期，请重新登录');
    }

    req.authUser = ctx.user;
    req.sessionId = ctx.sessionId;

    // 初始密码/重置密码后，除了改密相关接口一律拦住
    if (ctx.user.mustChangePassword && !isPasswordChangePath(req.path)) {
      throw new ForbiddenException('请先修改初始密码');
    }

    const required = this.reflector.getAllAndOverride<string>(PERMISSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (required && !ctx.user.permissions.includes(required)) {
      throw new ForbiddenException(`缺少权限：${required}`);
    }

    return true;
  }

  /**
   * CSRF 兜底校验。
   *
   * Cookie 认证天然带 CSRF 风险，主防线是 SameSite=Lax；
   * 这里再校验 Origin —— 浏览器发起的跨站写请求一定带 Origin 且对不上。
   * 没有 Origin 的请求（curl、服务间调用、同源 XHR 的部分场景）放行，
   * 否则会把正常的命令行调试也挡掉。
   */
  private assertSameOrigin(req: Request): void {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;

    const origin = req.headers.origin;
    if (!origin) return;

    try {
      const originHost = new URL(origin).host;

      /**
       * 为什么不能只比 Host 头：
       * 开发环境经 Vite 代理（changeOrigin: true）转发时，Host 被改写成
       * localhost:3000，而 Origin 仍是 localhost:5173 —— 两者必然不同，
       * 只比 Host 会把所有正常的 POST 全部判成跨站。
       *
       * 所以放行条件有两个：Origin 在白名单里，或与 Host 完全一致
       * （生产 Nginx 同源部署走的就是后一条）。
       */
      if (this.allowedOrigins.has(origin)) return;

      const host = req.headers.host;
      const forwardedHost = req.headers['x-forwarded-host'];
      const effectiveHost =
        typeof forwardedHost === 'string' && forwardedHost
          ? forwardedHost
          : host;

      if (effectiveHost && originHost !== effectiveHost) {
        throw new ForbiddenException('请求来源校验失败');
      }
    } catch (e) {
      if (e instanceof ForbiddenException) throw e;
      throw new ForbiddenException('请求来源不合法');
    }
  }
}

/** 从 Cookie 头里取指定值（不引入 cookie-parser，少一个依赖） */
export function readCookie(header: string | undefined, name: string): string {
  if (!header) return '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return '';
}

/** 强制改密期间允许访问的路径 */
function isPasswordChangePath(path: string): boolean {
  return /\/auth\/(me|password|logout|sessions)(\/|$)/.test(path);
}
