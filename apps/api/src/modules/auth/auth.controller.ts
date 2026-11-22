import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  changePasswordInputSchema,
  loginInputSchema,
  type ChangePasswordInput,
  type LoginInput,
  type LoginResult,
  type SessionView,
} from '@shuzi/contracts';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuthService } from './auth.service';
import { SESSION_COOKIE } from './auth.constants';
import { CurrentUser, Public, RequirePermission } from './auth.decorators';
import {
  clientIp,
  truncateUa,
  type AuthedRequest,
  type RequestUser,
} from './auth.types';

/**
 * 认证接口。
 *
 * 令牌只通过 HttpOnly Cookie 下发，响应体里**没有** token 字段 ——
 * 前端即使想存 localStorage 也存不到，XSS 捞不走会话。
 */
@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  async login(
    @Body(new ZodValidationPipe(loginInputSchema)) body: LoginInput,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResult> {
    const result = await this.auth.login({
      username: body.username,
      password: body.password,
      ip: clientIp(req),
      userAgent: truncateUa(req.headers['user-agent']),
    });

    res.cookie(SESSION_COOKIE, result.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: result.expiresAt.getTime() - Date.now(),
    });

    return { user: result.user, menus: result.menus };
  }

  /** 退出当前设备 */
  @Post('logout')
  async logout(
    @CurrentUser() user: RequestUser,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ ok: true }> {
    await this.auth.logout(req.sessionId ?? '', user);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  }

  /** 当前登录人 + 可见菜单 */
  @Get('me')
  me(@CurrentUser() user: RequestUser) {
    return this.auth.me(user.id);
  }

  @Post('password')
  async changePassword(
    @Body(new ZodValidationPipe(changePasswordInputSchema))
    body: ChangePasswordInput,
    @CurrentUser() user: RequestUser,
    @Req() req: AuthedRequest,
  ): Promise<{ ok: true }> {
    await this.auth.changePassword({
      userId: user.id,
      sessionId: req.sessionId ?? '',
      oldPassword: body.oldPassword,
      newPassword: body.newPassword,
      ip: clientIp(req),
      userAgent: truncateUa(req.headers['user-agent']),
    });
    return { ok: true };
  }

  /** 在线设备（本人） */
  @Get('sessions')
  sessions(
    @CurrentUser() user: RequestUser,
    @Req() req: AuthedRequest,
  ): Promise<SessionView[]> {
    return this.auth.listSessions(user.id, req.sessionId);
  }

  @Delete('sessions/:id')
  async revokeSession(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Req() req: AuthedRequest,
  ): Promise<{ ok: true }> {
    await this.auth.revokeSession({
      actor: user,
      currentSessionId: req.sessionId ?? '',
      sessionId: id,
    });
    return { ok: true };
  }

  /**
   * 踢掉指定用户的全部会话（超管用）。
   * 依赖 system:user 权限，放在 /auth 下是因为它本质是会话操作。
   */
  @Post('sessions/revoke-user/:userId')
  @RequirePermission('system:user')
  async revokeUserSessions(
    @Param('userId') userId: string,
    @CurrentUser() user: RequestUser,
  ): Promise<{ ok: true; count: number }> {
    const count = await this.auth.revokeUserSessions(user, userId);
    return { ok: true, count };
  }
}
