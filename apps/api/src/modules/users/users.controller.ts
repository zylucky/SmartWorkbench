import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  createUserInputSchema,
  resetPasswordInputSchema,
  updateUserInputSchema,
  type CreateUserInput,
  type ResetPasswordInput,
  type UpdateUserInput,
} from '@shuzi/contracts';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { CurrentUser, RequirePermission } from '../auth/auth.decorators';
import {
  clientIp,
  truncateUa,
  type AuthedRequest,
  type RequestUser,
} from '../auth/auth.types';
import { UsersService } from './users.service';

/**
 * 账号管理接口 —— 仅超管（system:user）可访问。
 * 没有注册接口：新账号只能从这里创建。
 */
@Controller('api/v1/users')
@RequirePermission('system:user')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list(
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.users.list({
      keyword: keyword?.trim() || undefined,
      page: Math.max(1, Number(page) || 1),
      pageSize: Math.min(100, Math.max(1, Number(pageSize) || 20)),
    });
  }

  @Post()
  create(
    @Body(new ZodValidationPipe(createUserInputSchema)) body: CreateUserInput,
    @CurrentUser() actor: RequestUser,
    @Req() req: AuthedRequest,
  ) {
    return this.users.create(body, actor, {
      ip: clientIp(req),
      userAgent: truncateUa(req.headers['user-agent']),
    });
  }

  @Put(':id')
  update(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateUserInputSchema)) body: UpdateUserInput,
    @CurrentUser() actor: RequestUser,
    @Req() req: AuthedRequest,
  ) {
    return this.users.update(id, body, actor, {
      ip: clientIp(req),
      userAgent: truncateUa(req.headers['user-agent']),
    });
  }

  @Delete(':id')
  async remove(
    @Param('id') id: string,
    @CurrentUser() actor: RequestUser,
    @Req() req: AuthedRequest,
  ): Promise<{ ok: true }> {
    await this.users.remove(id, actor, {
      ip: clientIp(req),
      userAgent: truncateUa(req.headers['user-agent']),
    });
    return { ok: true };
  }

  @Post(':id/reset-password')
  async resetPassword(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(resetPasswordInputSchema))
    body: ResetPasswordInput,
    @CurrentUser() actor: RequestUser,
    @Req() req: AuthedRequest,
  ): Promise<{ ok: true }> {
    await this.users.resetPassword(id, body.newPassword, actor, {
      ip: clientIp(req),
      userAgent: truncateUa(req.headers['user-agent']),
    });
    return { ok: true };
  }
}
