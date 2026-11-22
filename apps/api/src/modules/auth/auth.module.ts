import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthGuard } from './auth.guard';
import { AuthBootstrap } from './auth.bootstrap';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';

/**
 * 认证模块。
 *
 * AuthGuard 用 APP_GUARD 全局注册：任何控制器都不需要自己加 @UseGuards，
 * 也不会因为漏加而出现无保护的接口。
 */
@Module({
  controllers: [AuthController],
  providers: [
    PasswordService,
    SessionService,
    AuthService,
    AuthBootstrap,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [AuthService, PasswordService, SessionService, AuthBootstrap],
})
export class AuthModule {}
