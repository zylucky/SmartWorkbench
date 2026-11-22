import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { DEFAULT_IDLE_MINUTES, DEFAULT_TTL_HOURS } from './auth.constants';

/**
 * 服务端会话。
 *
 * 为什么不用 JWT：
 * - 管理端要求「改密/禁用/踢下线立即生效」，无状态令牌做不到；
 * - 会话表顺带就是在线设备列表，省一套额外实现；
 * - 会话落库，多实例部署天然共享（不依赖可选的 Redis）。
 *
 * 安全性：
 * - Cookie 里是 32 字节随机串（base64url），库里只存 SHA-256；
 *   即使数据库泄漏，也拿不到可用的 Cookie。
 * - 只存哈希意味着无法「回显」令牌 —— 登录响应也只下发 Cookie，不返回 token，
 *   避免前端把令牌写进 localStorage 被 XSS 捞走。
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);
  private readonly idleMs: number;
  private readonly ttlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.idleMs =
      this.numberConfig(config, 'SESSION_IDLE_MINUTES', DEFAULT_IDLE_MINUTES) *
      60_000;
    this.ttlMs =
      this.numberConfig(config, 'SESSION_TTL_HOURS', DEFAULT_TTL_HOURS) *
      3_600_000;
  }

  private numberConfig(
    config: ConfigService,
    key: string,
    fallback: number,
  ): number {
    const raw = config.get<string>(key);
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  /** 生成并持久化一个新会话，返回明文令牌（只在这里出现一次） */
  async create(input: {
    userId: string;
    ip: string;
    userAgent: string;
  }): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAt = new Date(now + this.ttlMs);

    const session = await this.prisma.session.create({
      data: {
        userId: input.userId,
        tokenHash: hashToken(token),
        ip: input.ip,
        userAgent: input.userAgent,
        lastSeenAt: new Date(now),
        expiresAt,
      },
    });

    return { token, sessionId: session.id, expiresAt };
  }

  /**
   * 只做令牌 → 会话行的解析，不判断空闲超时。
   * 空闲判断放在 AuthService，因为那里才拿得到完整上下文。
   */
  async findByToken(token: string) {
    if (!token) return null;
    return this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
    });
  }

  /**
   * 刷新活跃时间。
   *
   * 每个请求都写库太浪费 —— 5 分钟内的重复请求直接跳过。
   * 代价是空闲超时最多晚 5 分钟生效，对管理端完全可以接受。
   */
  async touch(sessionId: string, lastSeenAt: Date): Promise<void> {
    if (Date.now() - lastSeenAt.getTime() < 5 * 60_000) return;
    try {
      await this.prisma.session.update({
        where: { id: sessionId },
        data: { lastSeenAt: new Date() },
      });
    } catch {
      // 会话刚被别处删除时 update 会失败，不影响本次请求
    }
  }

  async revoke(sessionId: string): Promise<void> {
    await this.prisma.session
      .update({
        where: { id: sessionId },
        data: { revokedAt: new Date() },
      })
      .catch(() => undefined);
  }

  /** 吊销某人的全部会话；exceptSessionId 用于「改密后保留当前设备」 */
  async revokeAllForUser(
    userId: string,
    exceptSessionId?: string,
  ): Promise<number> {
    const res = await this.prisma.session.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
      },
      data: { revokedAt: new Date() },
    });
    return res.count;
  }

  async listForUser(userId: string, currentSessionId?: string) {
    const rows = await this.prisma.session.findMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { lastSeenAt: 'desc' },
    });
    return rows.map((s) => ({
      id: s.id,
      ip: s.ip,
      userAgent: s.userAgent,
      lastSeenAt: s.lastSeenAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      current: s.id === currentSessionId,
    }));
  }

  /** 定时清理过期会话，避免表无限增长（每天 04:30） */
  @Cron('0 30 4 * * *')
  async purgeExpired(): Promise<number> {
    const res = await this.prisma.session.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    if (res.count > 0) {
      this.logger.log(`已清理 ${res.count} 条过期会话`);
    }
    return res.count;
  }

  get idleTimeoutMs(): number {
    return this.idleMs;
  }
}

/** 令牌哈希：库里不落明文，查库用等值匹配 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
