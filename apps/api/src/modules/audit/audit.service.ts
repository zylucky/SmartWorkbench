import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

export interface AuditEntry {
  actorId?: string;
  actorName?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  ip?: string;
  userAgent?: string;
  detail?: unknown;
}

/**
 * 操作审计。
 *
 * 两条硬性约束：
 * 1. **绝不阻塞业务** —— 审计写失败只能是日志告警，不能让登录或保存配置失败；
 * 2. 不信任调用方传进来的敏感字段，detail 里禁止放密码与密钥
 *    （由调用方负责，这里只做长度兜底）。
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 异步落库，不 await —— 调用方无需关心审计是否成功 */
  record(entry: AuditEntry): void {
    void this.prisma.auditLog
      .create({
        data: {
          actorId: entry.actorId ?? null,
          actorName: entry.actorName ?? '',
          action: entry.action,
          targetType: entry.targetType ?? '',
          targetId: entry.targetId ?? '',
          ip: (entry.ip ?? '').slice(0, 64),
          userAgent: (entry.userAgent ?? '').slice(0, 200),
          detail:
            entry.detail === undefined ? undefined : safeJson(entry.detail),
        },
      })
      .catch((e: unknown) => {
        this.logger.warn(
          `审计写入失败（不影响业务）: action=${entry.action} ${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      });
  }

  async list(params: {
    page: number;
    pageSize: number;
    action?: string;
    actor?: string;
  }) {
    const where = {
      ...(params.action ? { action: { contains: params.action } } : {}),
      ...(params.actor
        ? {
            OR: [
              { actorName: { contains: params.actor } },
              { actorId: { contains: params.actor } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      items: rows.map((r) => ({
        id: r.id,
        actorId: r.actorId ?? undefined,
        actorName: r.actorName,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        ip: r.ip,
        detail: r.detail ?? undefined,
        createdAt: r.createdAt.toISOString(),
      })),
      pagination: { page: params.page, pageSize: params.pageSize, total },
    };
  }
}

/**
 * detail 兜底：去掉 undefined / 循环引用风险。
 * JSON.stringify 会抛错的对象（BigInt、循环）直接降级成字符串。
 */
function safeJson(value: unknown): object {
  try {
    return JSON.parse(JSON.stringify(value)) as object;
  } catch {
    return { raw: String(value) };
  }
}
