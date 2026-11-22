import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  CreateRoleInput,
  MenuNode,
  RoleView,
  UpdateRoleInput,
} from '@shuzi/contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { RequestUser } from '../auth/auth.types';

/**
 * 角色与权限分配。
 *
 * 权限是「角色 → 菜单/动作」的多对多；
 * 用户可以有多个角色，最终权限取并集（在 AuthService 里计算）。
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<RoleView[]> {
    const roles = await this.prisma.role.findMany({
      orderBy: { createdAt: 'asc' },
      include: {
        menus: { include: { menu: true } },
        _count: { select: { users: true } },
      },
    });

    return roles.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      description: r.description,
      isBuiltin: r.isBuiltin,
      userCount: r._count.users,
      menuCodes: r.menus.map((m) => m.menu.code).sort(),
    }));
  }

  async create(
    input: CreateRoleInput,
    actor: RequestUser,
    meta: { ip: string; userAgent: string },
  ): Promise<RoleView> {
    const exists = await this.prisma.role.findUnique({
      where: { code: input.code },
    });
    if (exists) throw new ConflictException('角色标识已存在');

    const menuIds = await this.resolveMenuIds(input.menuCodes);

    const role = await this.prisma.role.create({
      data: {
        code: input.code,
        name: input.name,
        description: input.description,
        isBuiltin: false,
        menus: { create: menuIds.map((menuId) => ({ menuId })) },
      },
      include: { menus: { include: { menu: true } } },
    });

    this.audit.record({
      actorId: actor.id,
      actorName: actor.username,
      action: 'role.create',
      targetType: 'role',
      targetId: role.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: { code: role.code, menuCodes: input.menuCodes },
    });

    return {
      id: role.id,
      code: role.code,
      name: role.name,
      description: role.description,
      isBuiltin: role.isBuiltin,
      userCount: 0,
      menuCodes: role.menus.map((m) => m.menu.code).sort(),
    };
  }

  async update(
    id: string,
    input: UpdateRoleInput,
    actor: RequestUser,
    meta: { ip: string; userAgent: string },
  ): Promise<RoleView> {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new NotFoundException('角色不存在');

    if (role.code === 'super_admin' && input.menuCodes) {
      throw new BadRequestException('超级管理员权限固定为全部，不可修改');
    }

    const menuIds = input.menuCodes
      ? await this.resolveMenuIds(input.menuCodes)
      : null;

    await this.prisma.$transaction(async (tx) => {
      await tx.role.update({
        where: { id },
        data: {
          ...(input.name ? { name: input.name } : {}),
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
        },
      });

      if (menuIds) {
        await tx.roleMenu.deleteMany({ where: { roleId: id } });
        await tx.roleMenu.createMany({
          data: menuIds.map((menuId) => ({ roleId: id, menuId })),
          skipDuplicates: true,
        });
      }
    });

    const updated = await this.prisma.role.findUniqueOrThrow({
      where: { id },
      include: {
        menus: { include: { menu: true } },
        _count: { select: { users: true } },
      },
    });

    this.audit.record({
      actorId: actor.id,
      actorName: actor.username,
      action: 'role.update',
      targetType: 'role',
      targetId: id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: {
        code: role.code,
        ...(input.menuCodes ? { menuCodes: input.menuCodes } : {}),
      },
    });

    return {
      id: updated.id,
      code: updated.code,
      name: updated.name,
      description: updated.description,
      isBuiltin: updated.isBuiltin,
      userCount: updated._count.users,
      menuCodes: updated.menus.map((m) => m.menu.code).sort(),
    };
  }

  async remove(
    id: string,
    actor: RequestUser,
    meta: { ip: string; userAgent: string },
  ): Promise<void> {
    const role = await this.prisma.role.findUnique({
      where: { id },
      include: { _count: { select: { users: true } } },
    });
    if (!role) throw new NotFoundException('角色不存在');
    if (role.isBuiltin) {
      throw new BadRequestException('内置角色不可删除');
    }
    if (role._count.users > 0) {
      throw new BadRequestException(
        `该角色下还有 ${role._count.users} 个账号，请先调整账号角色`,
      );
    }

    await this.prisma.role.delete({ where: { id } });

    this.audit.record({
      actorId: actor.id,
      actorName: actor.username,
      action: 'role.delete',
      targetType: 'role',
      targetId: id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: { code: role.code },
    });
  }

  /** 完整菜单树（含动作节点），供角色授权页勾选 */
  async menuTree(): Promise<MenuNode[]> {
    const rows = await this.prisma.menu.findMany({
      orderBy: { sort: 'asc' },
    });
    type Row = (typeof rows)[number];
    const byParent = new Map<string | null, Row[]>();
    for (const r of rows) {
      const key = r.parentId ?? null;
      const list = byParent.get(key) ?? [];
      list.push(r);
      byParent.set(key, list);
    }

    const build = (parentId: string | null): MenuNode[] =>
      (byParent.get(parentId) ?? []).map((r) => {
        const children = build(r.id);
        return {
          id: r.id,
          code: r.code,
          name: r.name,
          path: r.path,
          icon: r.icon,
          sort: r.sort,
          type: r.type as 'menu' | 'action',
          ...(children.length > 0 ? { children } : {}),
        };
      });

    return build(null);
  }

  private async resolveMenuIds(codes: string[]): Promise<string[]> {
    if (codes.length === 0) return [];
    const menus = await this.prisma.menu.findMany({
      where: { code: { in: codes } },
      select: { id: true, code: true },
    });
    if (menus.length !== codes.length) {
      const found = new Set(menus.map((m) => m.code));
      const missing = codes.filter((c) => !found.has(c));
      throw new BadRequestException(`存在无效的权限项：${missing.join(', ')}`);
    }
    return menus.map((m) => m.id);
  }
}
