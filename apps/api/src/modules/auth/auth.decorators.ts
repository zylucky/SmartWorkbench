import {
  createParamDecorator,
  SetMetadata,
  type ExecutionContext,
} from '@nestjs/common';
import { IS_PUBLIC_KEY, PERMISSION_KEY } from './auth.constants';
import type { AuthedRequest, RequestUser } from './auth.types';

/**
 * 标记无需登录即可访问的路由（健康检查、登录）。
 * 未标记的路由默认都要登录 —— 默认拒绝，避免新增接口时忘记加保护。
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * 声明访问该路由所需的权限码。
 *
 * 可以放在方法上，也可以放在控制器类上：
 * - 类上：该控制器所有路由的最低要求
 * - 方法上：覆盖类上的声明
 *
 * 例：
 *   @RequirePermission('settings:view')
 *   @Controller('api/v1/providers')
 *   class ProvidersController {
 *     @RequirePermission('settings:write')
 *     @Put('configs/:id') ...
 *   }
 */
export const RequirePermission = (permission: string) =>
  SetMetadata(PERMISSION_KEY, permission);

/** 取当前登录人（守卫已注入） */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestUser => {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    if (!req.authUser) {
      // 理论上守卫已经拦住了，这里只是防御性断言
      throw new Error('CurrentUser 只能在已鉴权的路由中使用');
    }
    return req.authUser;
  },
);
