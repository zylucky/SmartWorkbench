import { describe, expect, it, vi } from 'vitest';
import {
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { AuthGuard } from '../src/modules/auth/auth.guard';
import {
  IS_PUBLIC_KEY,
  PERMISSION_KEY,
} from '../src/modules/auth/auth.constants';
import type { AuthService } from '../src/modules/auth/auth.service';
import type { RequestUser } from '../src/modules/auth/auth.types';

/**
 * 守卫行为测试。
 *
 * 不启 Nest 容器：直接构造 guard + 假上下文，
 * 这样能精确覆盖「默认拒绝、公开放行、权限不足、强制改密」四条分支。
 */

/**
 * vitest 默认 NODE_ENV=test，守卫会走「测试放行」分支。
 * 这里必须显式打开强制鉴权，否则测的是空壳。
 */
process.env.AUTH_ENFORCE_IN_TEST = 'true';

const SUPER: RequestUser = {
  id: 'u1',
  username: 'admin',
  displayName: '超级管理员',
  roles: [{ id: 'r1', code: 'super_admin', name: '超级管理员' }],
  permissions: ['settings:view', 'settings:write'],
  mustChangePassword: false,
};

function makeContext(input: {
  method?: string;
  path?: string;
  cookie?: string;
  origin?: string;
  host?: string;
}): ExecutionContext {
  const req = {
    method: input.method ?? 'GET',
    path: input.path ?? '/api/v1/providers/configs',
    headers: {
      cookie: input.cookie,
      origin: input.origin,
      host: input.host ?? 'localhost:3000',
    },
  };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => () => undefined,
    getClass: () => class {},
  } as unknown as ExecutionContext;
}

function makeGuard(opts: {
  publicRoute?: boolean;
  permission?: string;
  user?: RequestUser | null;
  userPermissions?: string[];
}): AuthGuard {
  const reflector = {
    getAllAndOverride: (key: string) => {
      if (key === IS_PUBLIC_KEY) return opts.publicRoute ?? false;
      if (key === PERMISSION_KEY) return opts.permission;
      return undefined;
    },
  } as unknown as Reflector;

  const user =
    opts.user === undefined
      ? { ...SUPER, permissions: opts.userPermissions ?? SUPER.permissions }
      : opts.user;

  const auth = {
    resolveContext: vi.fn(async () => {
      if (!user) return null;
      return { sessionId: 's1', user };
    }),
  } as unknown as AuthService;

  const config = { get: () => '' };

  return new AuthGuard(reflector, auth, config as never);
}

describe('AuthGuard', () => {
  it('没有会话时抛 401', async () => {
    const guard = makeGuard({ user: null });
    await expect(guard.canActivate(makeContext({}))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('公开路由不校验会话', async () => {
    const guard = makeGuard({ publicRoute: true, user: null });
    await expect(guard.canActivate(makeContext({}))).resolves.toBe(true);
  });

  it('有会话且权限足够时放行', async () => {
    const guard = makeGuard({ permission: 'settings:write' });
    await expect(
      guard.canActivate(makeContext({ cookie: 'sw_session=abc' })),
    ).resolves.toBe(true);
  });

  it('权限不足时抛 403', async () => {
    const guard = makeGuard({
      permission: 'settings:write',
      userPermissions: ['settings:view'],
    });
    await expect(
      guard.canActivate(makeContext({ cookie: 'sw_session=abc' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('初始密码未修改时，除改密相关路径外一律拦截', async () => {
    const guard = makeGuard({ user: { ...SUPER, mustChangePassword: true } });
    await expect(
      guard.canActivate(
        makeContext({
          cookie: 'sw_session=abc',
          path: '/api/v1/hotspot/works',
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      guard.canActivate(
        makeContext({
          cookie: 'sw_session=abc',
          path: '/api/v1/auth/password',
        }),
      ),
    ).resolves.toBe(true);
  });

  it('跨站来源的写请求被拒绝', async () => {
    const guard = makeGuard({});
    await expect(
      guard.canActivate(
        makeContext({
          method: 'POST',
          cookie: 'sw_session=abc',
          origin: 'https://evil.example.com',
          host: 'localhost:3000',
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('同源写请求放行', async () => {
    const guard = makeGuard({});
    await expect(
      guard.canActivate(
        makeContext({
          method: 'POST',
          cookie: 'sw_session=abc',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        }),
      ),
    ).resolves.toBe(true);
  });
});
