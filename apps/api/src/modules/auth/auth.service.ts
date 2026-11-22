import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type {
  AuthUser,
  MenuNode,
  RoleBrief,
  SessionView,
} from '@shuzi/contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from './password.service';
import { hashToken, SessionService } from './session.service';
import type { RequestUser } from './auth.types';

/** 登录时一次取全权限所需的数据，避免守卫里再查一轮 */
const USER_WITH_PERMISSIONS = {
  roles: {
    include: {
      role: {
        include: {
          menus: { include: { menu: true } },
        },
      },
    },
  },
} satisfies Prisma.UserInclude;

type UserWithPermissions = Prisma.UserGetPayload<{
  include: typeof USER_WITH_PERMISSIONS;
}>;

/** 连续失败达到该次数即锁定 */
const MAX_FAILED_ATTEMPTS = 5;
/** 锁定时长（分钟） */
const LOCK_MINUTES = 15;

/**
 * 认证业务。
 *
 * 关键设计：
 * - 权限在**登录后的每次请求**都从库里算（角色可能被实时调整），
 *   管理员收回权限后无需用户重新登录即可生效；
 * - 会话过期、被吊销、账号被禁用都统一返回 401，前端只处理「去登录」一种情况；
 * - 所有失败原因对外只给一句「账号或密码错误」，避免枚举账号。
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  /**
   * 登录限流：IP → 最近尝试时间戳。
   *
   * 进程内内存实现，够单实例管理端使用；
   * 多实例部署时限流会按实例各算一份（粗略但仍有保护作用），
   * 如果要精确，后续换成 Redis 计数即可，接口不用变。
   */
  private readonly ipHits = new Map<string, number[]>();
  private static readonly IP_WINDOW_MS = 15 * 60_000;
  private static readonly IP_MAX_HITS = 20;

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  /* ────────────────────────── 登录 / 登出 ────────────────────────── */

  async login(input: {
    username: string;
    password: string;
    ip: string;
    userAgent: string;
  }): Promise<{
    token: string;
    expiresAt: Date;
    user: AuthUser;
    menus: MenuNode[];
  }> {
    this.assertIpAllowed(input.ip);

    const user = await this.prisma.user.findUnique({
      where: { username: input.username },
      include: USER_WITH_PERMISSIONS,
    });

    // 账号不存在也走一次哈希校验，避免用响应时间探测账号是否存在
    if (!user) {
      await this.passwords.hash(input.password);
      this.audit.record({
        action: 'login.failed',
        actorName: input.username,
        ip: input.ip,
        userAgent: input.userAgent,
        detail: { reason: 'user_not_found' },
      });
      throw new UnauthorizedException('账号或密码错误');
    }

    const ok = await this.passwords.verify(input.password, user.passwordHash);
    if (!ok) {
      await this.onFailedAttempt(user.id, input);
      throw new UnauthorizedException('账号或密码错误');
    }

    // 密码正确后再判断锁定与禁用 —— 这样错误提示不会泄露账号是否存在
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      throw new UnauthorizedException(
        `账号已锁定，请 ${Math.ceil(
          (user.lockedUntil.getTime() - Date.now()) / 60_000,
        )} 分钟后重试`,
      );
    }
    if (user.status !== 'active') {
      throw new UnauthorizedException('账号已被禁用，请联系超级管理员');
    }

    const { token, expiresAt } = await this.sessions.create({
      userId: user.id,
      ip: input.ip,
      userAgent: input.userAgent,
    });

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        failedAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
        lastLoginIp: input.ip,
      },
    });

    this.audit.record({
      actorId: user.id,
      actorName: user.username,
      action: 'login',
      targetType: 'user',
      targetId: user.id,
      ip: input.ip,
      userAgent: input.userAgent,
    });

    const permissions = this.permissionsOf(user);
    return {
      token,
      expiresAt,
      user: this.toAuthUser(user, permissions),
      menus: await this.navMenus(permissions),
    };
  }

  /** 同一 IP 15 分钟内最多 20 次登录尝试 */
  private assertIpAllowed(ip: string): void {
    const now = Date.now();
    const key = ip || 'unknown';
    const hits = (this.ipHits.get(key) ?? []).filter(
      (t) => now - t < AuthService.IP_WINDOW_MS,
    );
    if (hits.length >= AuthService.IP_MAX_HITS) {
      throw new HttpException('登录尝试过于频繁，请稍后再试', 429);
    }
    hits.push(now);
    this.ipHits.set(key, hits);

    // 简单防膨胀：条目超过 5000 时清掉过期的
    if (this.ipHits.size > 5000) {
      for (const [k, v] of this.ipHits) {
        const last = v[v.length - 1] ?? 0;
        if (now - last > AuthService.IP_WINDOW_MS) this.ipHits.delete(k);
      }
    }
  }

  private async onFailedAttempt(
    userId: string,
    input: { username: string; ip: string; userAgent: string },
  ): Promise<void> {
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { failedAttempts: { increment: 1 } },
      select: { failedAttempts: true },
    });

    if (updated.failedAttempts >= MAX_FAILED_ATTEMPTS) {
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000),
          failedAttempts: 0,
        },
      });
      this.logger.warn(
        `账号 ${input.username} 连续失败 ${MAX_FAILED_ATTEMPTS} 次，锁定 ${LOCK_MINUTES} 分钟`,
      );
    }

    this.audit.record({
      action: 'login.failed',
      actorName: input.username,
      ip: input.ip,
      userAgent: input.userAgent,
      detail: { reason: 'bad_password' },
    });
  }

  async logout(sessionId: string, user: RequestUser): Promise<void> {
    await this.sessions.revoke(sessionId);
    this.audit.record({
      actorId: user.id,
      actorName: user.username,
      action: 'logout',
      targetType: 'session',
      targetId: sessionId,
    });
  }

  /* ────────────────────────── 会话解析（守卫用） ────────────────────────── */

  /**
   * 令牌 → 登录上下文。
   *
   * 只返回 null 表示「未登录」，由守卫统一抛 401；
   * 这里不抛异常是为了让守卫只做一处响应处理。
   */
  async resolveContext(
    token: string,
  ): Promise<{ sessionId: string; user: RequestUser } | null> {
    if (!token) return null;

    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        user: { include: USER_WITH_PERMISSIONS },
      },
    });
    if (!session) return null;
    if (session.revokedAt) return null;
    if (session.expiresAt.getTime() <= Date.now()) return null;
    if (session.user.status !== 'active') return null;

    // 空闲超时：最后一次活跃超过阈值即失效
    if (
      Date.now() - session.lastSeenAt.getTime() >
      this.sessions.idleTimeoutMs
    ) {
      await this.sessions.revoke(session.id);
      return null;
    }

    void this.sessions.touch(session.id, session.lastSeenAt);

    const permissions = this.permissionsOf(session.user);
    return {
      sessionId: session.id,
      user: {
        id: session.user.id,
        username: session.user.username,
        displayName: session.user.displayName,
        roles: this.rolesOf(session.user),
        permissions,
        mustChangePassword: session.user.mustChangePassword,
      },
    };
  }

  /* ────────────────────────── 当前用户 ────────────────────────── */

  async me(userId: string): Promise<{ user: AuthUser; menus: MenuNode[] }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: USER_WITH_PERMISSIONS,
    });
    if (!user) throw new UnauthorizedException('登录状态已失效');

    const permissions = this.permissionsOf(user);
    return {
      user: this.toAuthUser(user, permissions),
      menus: await this.navMenus(permissions),
    };
  }

  async changePassword(input: {
    userId: string;
    sessionId: string;
    oldPassword: string;
    newPassword: string;
    ip: string;
    userAgent: string;
  }): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: input.userId },
    });
    if (!user) throw new UnauthorizedException('登录状态已失效');

    const ok = await this.passwords.verify(
      input.oldPassword,
      user.passwordHash,
    );
    if (!ok) throw new BadRequestException('原密码不正确');

    if (input.oldPassword === input.newPassword) {
      throw new BadRequestException('新密码不能与原密码相同');
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await this.passwords.hash(input.newPassword),
        mustChangePassword: false,
      },
    });

    // 改密后踢掉其他设备，当前设备保留，避免刚改完就被登出
    const revoked = await this.sessions.revokeAllForUser(
      user.id,
      input.sessionId,
    );

    this.audit.record({
      actorId: user.id,
      actorName: user.username,
      action: 'password.change',
      targetType: 'user',
      targetId: user.id,
      ip: input.ip,
      userAgent: input.userAgent,
      detail: { revokedSessions: revoked },
    });
  }

  /* ────────────────────────── 会话管理 ────────────────────────── */

  async listSessions(
    userId: string,
    currentSessionId?: string,
  ): Promise<SessionView[]> {
    return this.sessions.listForUser(userId, currentSessionId);
  }

  async revokeSession(input: {
    actor: RequestUser;
    currentSessionId: string;
    sessionId: string;
  }): Promise<void> {
    const canManageOthers = input.actor.permissions.includes('system:user');
    const session = await this.prisma.session.findUnique({
      where: { id: input.sessionId },
    });
    if (!session) throw new NotFoundException('会话不存在');

    const belongsToActor = session.userId === input.actor.id;
    if (!belongsToActor && !canManageOthers) {
      throw new ForbiddenException('只能管理自己的登录设备');
    }
    if (belongsToActor && session.id === input.currentSessionId) {
      throw new BadRequestException('不能踢掉当前所在设备，请直接退出登录');
    }

    await this.sessions.revoke(session.id);
    this.audit.record({
      actorId: input.actor.id,
      actorName: input.actor.username,
      action: 'session.revoke',
      targetType: 'session',
      targetId: session.id,
      detail: { targetUserId: session.userId },
    });
  }

  /** 踢掉某账号的全部在线设备（禁用、删除、超管强制下线时用） */
  async revokeUserSessions(
    actor: RequestUser,
    userId: string,
  ): Promise<number> {
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true },
    });
    if (!target) throw new NotFoundException('账号不存在');

    const count = await this.sessions.revokeAllForUser(userId);
    this.audit.record({
      actorId: actor.id,
      actorName: actor.username,
      action: 'session.revoke_user',
      targetType: 'user',
      targetId: userId,
      detail: { username: target.username, count },
    });
    return count;
  }

  /* ────────────────────────── 权限与菜单 ────────────────────────── */

  /** 多角色权限取并集 */
  private permissionsOf(user: UserWithPermissions): string[] {
    const set = new Set<string>();
    for (const ur of user.roles) {
      if (!ur.role) continue;
      for (const rm of ur.role.menus) {
        if (rm.menu) set.add(rm.menu.code);
      }
    }
    return [...set].sort();
  }

  private rolesOf(user: UserWithPermissions): RoleBrief[] {
    return user.roles
      .filter((ur) => Boolean(ur.role))
      .map((ur) => ({
        id: ur.role.id,
        code: ur.role.code,
        name: ur.role.name,
      }));
  }

  private toAuthUser(
    user: UserWithPermissions,
    permissions: string[],
  ): AuthUser {
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      mustChangePassword: user.mustChangePassword,
      roles: this.rolesOf(user),
      permissions,
      ...(user.lastLoginAt
        ? { lastLoginAt: user.lastLoginAt.toISOString() }
        : {}),
    };
  }

  /**
   * 导航菜单：只保留页面节点（type=menu），并按权限裁剪。
   *
   * 父节点 code 可能不在权限里（如 system 分组），
   * 只要有一个子节点可见就保留父节点，否则前端会出现「孤儿子页」。
   */
  private async navMenus(permissions: string[]): Promise<MenuNode[]> {
    const rows = await this.prisma.menu.findMany({
      where: { type: 'menu' },
      orderBy: { sort: 'asc' },
    });
    const perms = new Set(permissions);

    type Row = (typeof rows)[number];
    const byParent = new Map<string | null, Row[]>();
    for (const r of rows) {
      const key = r.parentId ?? null;
      const list = byParent.get(key) ?? [];
      list.push(r);
      byParent.set(key, list);
    }

    const build = (parentId: string | null): MenuNode[] => {
      const out: MenuNode[] = [];
      for (const r of byParent.get(parentId) ?? []) {
        const children = build(r.id);
        const selfAllowed = perms.has(r.code);
        if (!selfAllowed && children.length === 0) continue;
        out.push({
          id: r.id,
          code: r.code,
          name: r.name,
          path: r.path,
          icon: r.icon,
          sort: r.sort,
          type: 'menu',
          ...(children.length > 0 ? { children } : {}),
        });
      }
      return out;
    };

    return build(null);
  }

  /* ────────────────────────── 初始化 ────────────────────────── */

  /** 仅供启动引导使用：读超管初始账号配置 */
  superAdminSeed(): { username: string; password: string } | null {
    const username = (
      this.config.get<string>('SUPER_ADMIN_USERNAME') ?? ''
    ).trim();
    const password = this.config.get<string>('SUPER_ADMIN_PASSWORD') ?? '';
    if (!username || !password) return null;
    return { username, password };
  }
}
