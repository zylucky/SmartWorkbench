import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  CreateUserInput,
  RoleBrief,
  UpdateUserInput,
  UserView,
} from '@shuzi/contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../auth/password.service';
import { SessionService } from '../auth/session.service';
import type { RequestUser } from '../auth/auth.types';

/** 带上角色信息的查询形状 */
const WITH_ROLES = {
  roles: { include: { role: true } },
} as const;

interface ActorMeta {
  ip: string;
  userAgent: string;
}

/**
 * 账号管理。
 *
 * 三条保护规则，都是为了避免「把自己锁在门外」：
 * 1. 不能删除/禁用自己；
 * 2. 系统必须保留至少一个启用状态的超管；
 * 3. 不能把最后一个超管的角色改掉。
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async list(params: {
    keyword?: string;
    page: number;
    pageSize: number;
  }): Promise<{
    items: UserView[];
    pagination: { page: number; pageSize: number; total: number };
  }> {
    const where = params.keyword
      ? {
          OR: [
            { username: { contains: params.keyword } },
            { displayName: { contains: params.keyword } },
          ],
        }
      : {};

    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        include: WITH_ROLES,
        orderBy: { createdAt: 'asc' },
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items: rows.map((u) => this.toView(u)),
      pagination: { page: params.page, pageSize: params.pageSize, total },
    };
  }

  async create(
    input: CreateUserInput,
    actor: RequestUser,
    meta: ActorMeta,
  ): Promise<UserView> {
    const exists = await this.prisma.user.findUnique({
      where: { username: input.username },
    });
    if (exists) throw new ConflictException('账号已存在');

    const roles = await this.prisma.role.findMany({
      where: { id: { in: input.roleIds } },
    });
    if (roles.length !== input.roleIds.length) {
      throw new BadRequestException('存在无效的角色');
    }

    const user = await this.prisma.user.create({
      data: {
        username: input.username,
        displayName: input.displayName,
        passwordHash: await this.passwords.hash(input.password),
        mustChangePassword: input.mustChangePassword,
        status: 'active',
        createdBy: actor.id,
        roles: { create: input.roleIds.map((roleId) => ({ roleId })) },
      },
      include: WITH_ROLES,
    });

    this.audit.record({
      actorId: actor.id,
      actorName: actor.username,
      action: 'user.create',
      targetType: 'user',
      targetId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: {
        username: user.username,
        roles: input.roleIds,
      },
    });

    return this.toView(user);
  }

  async update(
    id: string,
    input: UpdateUserInput,
    actor: RequestUser,
    meta: ActorMeta,
  ): Promise<UserView> {
    const target = await this.prisma.user.findUnique({
      where: { id },
      include: WITH_ROLES,
    });
    if (!target) throw new NotFoundException('账号不存在');

    if (input.status === 'disabled' && id === actor.id) {
      throw new BadRequestException('不能禁用当前登录的账号');
    }

    if (input.status === 'disabled' && this.isSuperAdmin(target)) {
      await this.assertNotLastSuperAdmin(id, '禁用');
    }

    if (input.roleIds) {
      const roles = await this.prisma.role.findMany({
        where: { id: { in: input.roleIds } },
      });
      if (roles.length !== input.roleIds.length) {
        throw new BadRequestException('存在无效的角色');
      }
      const willBeSuper = roles.some((r) => r.code === 'super_admin');
      if (this.isSuperAdmin(target) && !willBeSuper) {
        await this.assertNotLastSuperAdmin(id, '调整角色');
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: {
          ...(input.displayName ? { displayName: input.displayName } : {}),
          ...(input.status ? { status: input.status } : {}),
          // 禁用时顺手解锁，重新启用后不至于还背着上次的锁定
          ...(input.status === 'disabled'
            ? { failedAttempts: 0, lockedUntil: null }
            : {}),
        },
      });

      if (input.roleIds) {
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.createMany({
          data: input.roleIds.map((roleId) => ({ userId: id, roleId })),
          skipDuplicates: true,
        });
      }
    });

    // 禁用立即踢下线，避免已登录会话继续操作
    if (input.status === 'disabled') {
      await this.sessions.revokeAllForUser(id).catch(() => undefined);
    }

    const updated = await this.prisma.user.findUniqueOrThrow({
      where: { id },
      include: WITH_ROLES,
    });

    this.audit.record({
      actorId: actor.id,
      actorName: actor.username,
      action: 'user.update',
      targetType: 'user',
      targetId: id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: {
        username: updated.username,
        changes: {
          displayName: input.displayName,
          status: input.status,
          roleIds: input.roleIds,
        },
      },
    });

    return this.toView(updated);
  }

  async remove(id: string, actor: RequestUser, meta: ActorMeta): Promise<void> {
    if (id === actor.id) {
      throw new BadRequestException('不能删除当前登录的账号');
    }

    const target = await this.prisma.user.findUnique({
      where: { id },
      include: WITH_ROLES,
    });
    if (!target) throw new NotFoundException('账号不存在');

    if (this.isSuperAdmin(target)) {
      await this.assertNotLastSuperAdmin(id, '删除');
    }

    await this.sessions.revokeAllForUser(id).catch(() => undefined);
    await this.prisma.user.delete({ where: { id } });

    this.audit.record({
      actorId: actor.id,
      actorName: actor.username,
      action: 'user.delete',
      targetType: 'user',
      targetId: id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: { username: target.username },
    });
  }

  /** 重置密码：强制下次登录改密，并踢掉所有设备 */
  async resetPassword(
    id: string,
    newPassword: string,
    actor: RequestUser,
    meta: ActorMeta,
  ): Promise<void> {
    const target = await this.prisma.user.findUnique({ where: { id } });
    if (!target) throw new NotFoundException('账号不存在');

    await this.prisma.user.update({
      where: { id },
      data: {
        passwordHash: await this.passwords.hash(newPassword),
        mustChangePassword: true,
        failedAttempts: 0,
        lockedUntil: null,
      },
    });
    await this.sessions.revokeAllForUser(id).catch(() => undefined);

    this.audit.record({
      actorId: actor.id,
      actorName: actor.username,
      action: 'user.reset_password',
      targetType: 'user',
      targetId: id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: { username: target.username },
    });
  }

  /* ────────────────────────── 内部工具 ────────────────────────── */

  private isSuperAdmin(user: {
    roles: Array<{ role: { code: string } }>;
  }): boolean {
    return user.roles.some((r) => r.role.code === 'super_admin');
  }

  /** 除自己之外还有没有别的启用超管 */
  private async assertNotLastSuperAdmin(
    excludeUserId: string,
    action: string,
  ): Promise<void> {
    const others = await this.prisma.user.findMany({
      where: {
        id: { not: excludeUserId },
        status: 'active',
        roles: { some: { role: { code: 'super_admin' } } },
      },
      select: { id: true },
    });
    if (others.length === 0) {
      throw new BadRequestException(
        `系统中必须保留至少一个启用的超级管理员，无法${action}`,
      );
    }
  }

  private toView(user: {
    id: string;
    username: string;
    displayName: string;
    status: string;
    mustChangePassword: boolean;
    lastLoginAt: Date | null;
    lastLoginIp: string | null;
    createdAt: Date;
    roles: Array<{ role: { id: string; code: string; name: string } }>;
  }): UserView {
    const roles: RoleBrief[] = user.roles.map((r) => ({
      id: r.role.id,
      code: r.role.code,
      name: r.role.name,
    }));
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      status: user.status === 'disabled' ? 'disabled' : 'active',
      mustChangePassword: user.mustChangePassword,
      roles,
      ...(user.lastLoginAt
        ? { lastLoginAt: user.lastLoginAt.toISOString() }
        : {}),
      ...(user.lastLoginIp ? { lastLoginIp: user.lastLoginIp } : {}),
      createdAt: user.createdAt.toISOString(),
    };
  }
}
