import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  createRoleInputSchema,
  updateRoleInputSchema,
  type CreateRoleInput,
  type UpdateRoleInput,
} from '@shuzi/contracts';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { CurrentUser, RequirePermission } from '../auth/auth.decorators';
import {
  clientIp,
  truncateUa,
  type AuthedRequest,
  type RequestUser,
} from '../auth/auth.types';
import { RolesService } from './roles.service';

/** 角色与权限分配 —— 仅 system:role 可访问 */
@Controller('api/v1/roles')
@RequirePermission('system:role')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  list() {
    return this.roles.list();
  }

  @Post()
  create(
    @Body(new ZodValidationPipe(createRoleInputSchema)) body: CreateRoleInput,
    @CurrentUser() actor: RequestUser,
    @Req() req: AuthedRequest,
  ) {
    return this.roles.create(body, actor, {
      ip: clientIp(req),
      userAgent: truncateUa(req.headers['user-agent']),
    });
  }

  @Put(':id')
  update(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateRoleInputSchema)) body: UpdateRoleInput,
    @CurrentUser() actor: RequestUser,
    @Req() req: AuthedRequest,
  ) {
    return this.roles.update(id, body, actor, {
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
    await this.roles.remove(id, actor, {
      ip: clientIp(req),
      userAgent: truncateUa(req.headers['user-agent']),
    });
    return { ok: true };
  }
}

/**
 * 菜单树查询。
 *
 * 放在角色模块下是因为它只服务于「角色授权」这一个场景；
 * 普通用户的导航菜单来自 /auth/me，不需要额外查询。
 */
@Controller('api/v1/menus')
@RequirePermission('system:role')
export class MenusController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  tree() {
    return this.roles.menuTree();
  }
}
