import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { CostBucket, CostReport } from '@shuzi/contracts';

/**
 * 调用审计与成本统计（PRD 的 D7 / D8）。
 *
 * ## 写入是 fire-and-forget
 *
 * `record()` 不返回 Promise，内部自己吞掉异常。理由：
 * 审计是**旁路**，不能因为它慢或失败就拖垮业务调用。
 * 想象一下「LLM 已经返回了结果，却因为写审计表超时导致整个请求失败」——
 * 这是本末倒置。
 *
 * ## 为什么成本要单独一列
 *
 * 原始计费信息放 `cost`（Json，各家结构不同，保留原样便于排查）；
 * 归一化后的金额放 `costAmount`（Float）。
 * 统计必须能在 SQL 里 SUM/GROUP BY —— Json 做不到，全量读内存算在数据一多时必然出问题。
 *
 * ## 数据库不可用时
 *
 * 写入只告警；查询返回空结果集而不是抛错，
 * 让服务配置页在「数据库没起」的开发场景下仍能打开（只是看板上没有数据）。
 */
@Injectable()
export class CallAuditService {
  private readonly logger = new Logger(CallAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 记录一次能力调用（不阻塞调用方） */
  record(entry: {
    userId: string;
    capability: string;
    providerId: string;
    providerConfigId?: string;
    operation: string;
    requestId: string;
    durationMs: number;
    ok: boolean;
    errorCode?: string;
    /** 归一化金额（元） */
    costAmount?: number;
    /** 上游原始计费信息 */
    rawCost?: unknown;
  }): void {
    void this.write(entry);
  }

  private async write(entry: {
    userId: string;
    capability: string;
    providerId: string;
    providerConfigId?: string;
    operation: string;
    requestId: string;
    durationMs: number;
    ok: boolean;
    errorCode?: string;
    costAmount?: number;
    rawCost?: unknown;
  }): Promise<void> {
    try {
      await this.prisma.providerCallLog.create({
        data: {
          userId: entry.userId,
          capability: entry.capability,
          providerId: entry.providerId,
          providerConfigId: entry.providerConfigId,
          operation: entry.operation,
          requestId: entry.requestId,
          durationMs: entry.durationMs,
          ok: entry.ok,
          errorCode: entry.errorCode,
          costAmount: entry.costAmount ?? 0,
          // rawCost 可能是任意结构，Prisma 的 Json 类型不接受 unknown
          cost:
            entry.rawCost === undefined || entry.rawCost === null
              ? undefined
              : (entry.rawCost as object),
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`调用审计写入失败: ${msg.slice(0, 160)}`);
    }
  }

  /**
   * 各配置实例最近 24 小时的调用统计。
   *
   * 用一条聚合 SQL 拿全量，而不是按配置逐个查（N+1）或多次 groupBy。
   * 加权平均这类计算交给数据库比自己拼更不容易错。
   */
  async aggregate24h(): Promise<
    Map<
      string,
      { total: number; ok: number; failed: number; avgDurationMs: number }
    >
  > {
    const result = new Map<
      string,
      { total: number; ok: number; failed: number; avgDurationMs: number }
    >();
    if (!this.prisma.isConnected) return result;

    try {
      const since = new Date(Date.now() - 24 * 3600 * 1000);
      const rows = await this.prisma.$queryRaw<
        Array<{
          providerConfigId: string;
          total: bigint;
          ok: bigint;
          failed: bigint;
          avgDurationMs: number;
        }>
      >`
        SELECT "providerConfigId",
               COUNT(*)::bigint                              AS total,
               COUNT(*) FILTER (WHERE ok)::bigint            AS ok,
               COUNT(*) FILTER (WHERE NOT ok)::bigint        AS failed,
               COALESCE(AVG("durationMs"), 0)::float8        AS "avgDurationMs"
        FROM provider_call_logs
        WHERE "createdAt" >= ${since} AND "providerConfigId" IS NOT NULL
        GROUP BY 1
      `;

      for (const row of rows) {
        result.set(row.providerConfigId, {
          total: Number(row.total),
          ok: Number(row.ok),
          failed: Number(row.failed),
          avgDurationMs: Math.round(Number(row.avgDurationMs)),
        });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`24 小时调用统计失败: ${msg.slice(0, 160)}`);
    }
    return result;
  }

  /**
   * 每个配置实例最近一次调用。
   *
   * 用 Postgres 的 DISTINCT ON 一次查完 —— 按配置逐个查会变成 N+1。
   */
  async lastCallPerConfig(): Promise<
    Map<
      string,
      {
        at: string;
        ok: boolean;
        durationMs: number;
        errorCode?: string;
      }
    >
  > {
    const result = new Map<
      string,
      {
        at: string;
        ok: boolean;
        durationMs: number;
        errorCode?: string;
      }
    >();
    if (!this.prisma.isConnected) return result;

    try {
      const rows = await this.prisma.$queryRaw<
        Array<{
          providerConfigId: string;
          createdAt: Date;
          ok: boolean;
          durationMs: number;
          errorCode: string | null;
        }>
      >`
        SELECT DISTINCT ON ("providerConfigId")
          "providerConfigId", "createdAt", ok, "durationMs", "errorCode"
        FROM provider_call_logs
        WHERE "providerConfigId" IS NOT NULL
        ORDER BY "providerConfigId", "createdAt" DESC
      `;

      for (const row of rows) {
        result.set(row.providerConfigId, {
          at: row.createdAt.toISOString(),
          ok: row.ok,
          durationMs: row.durationMs,
          errorCode: row.errorCode ?? undefined,
        });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`最近调用查询失败: ${msg.slice(0, 160)}`);
    }
    return result;
  }

  /**
   * 成本统计报告。
   *
   * 三个维度一次给全（按服务商 / 按能力 / 按天），前端切 Tab 不用重复请求。
   *
   * 全部用 SQL 聚合，不用 Prisma 的 groupBy：
   * 后者在这个场景下类型推断不可靠（`_count` / `_sum` 都是可选联合类型），
   * 而且「某维度里有几次失败」还得再查一遍才能拼出来。
   */
  async costReport(days: number): Promise<CostReport> {
    const since = new Date(Date.now() - days * 24 * 3600 * 1000);
    const empty: CostReport = {
      range: {
        from: since.toISOString(),
        to: new Date().toISOString(),
        days,
      },
      total: { amount: 0, calls: 0, failed: 0 },
      byProvider: [],
      byCapability: [],
      byDay: [],
    };
    if (!this.prisma.isConnected) return empty;

    try {
      type Row = {
        key: string;
        amount: number;
        calls: bigint;
        failed: bigint;
      };

      const byProviderRows = await this.prisma.$queryRaw<Row[]>`
        SELECT "providerId" AS key,
               COALESCE(SUM("costAmount"), 0)::float8        AS amount,
               COUNT(*)::bigint                             AS calls,
               COUNT(*) FILTER (WHERE NOT ok)::bigint       AS failed
        FROM provider_call_logs
        WHERE "createdAt" >= ${since}
        GROUP BY 1
        ORDER BY 2 DESC
      `;

      const byCapabilityRows = await this.prisma.$queryRaw<Row[]>`
        SELECT capability AS key,
               COALESCE(SUM("costAmount"), 0)::float8        AS amount,
               COUNT(*)::bigint                             AS calls,
               COUNT(*) FILTER (WHERE NOT ok)::bigint       AS failed
        FROM provider_call_logs
        WHERE "createdAt" >= ${since}
        GROUP BY 1
        ORDER BY 2 DESC
      `;

      const byDayRows = await this.prisma.$queryRaw<Row[]>`
        SELECT to_char("createdAt", 'YYYY-MM-DD') AS key,
               COALESCE(SUM("costAmount"), 0)::float8        AS amount,
               COUNT(*)::bigint                             AS calls,
               COUNT(*) FILTER (WHERE NOT ok)::bigint       AS failed
        FROM provider_call_logs
        WHERE "createdAt" >= ${since}
        GROUP BY 1
        ORDER BY 1
      `;

      const toBuckets = (rows: Row[]): CostBucket[] =>
        rows.map((r) => ({
          key: r.key,
          label: r.key,
          amount: round2(Number(r.amount)),
          calls: Number(r.calls),
          failed: Number(r.failed),
        }));

      const byProvider = toBuckets(byProviderRows);
      const byCapability = toBuckets(byCapabilityRows);
      const byDay = toBuckets(byDayRows);

      return {
        ...empty,
        total: {
          amount: round2(byProvider.reduce((s, r) => s + r.amount, 0)),
          calls: byProvider.reduce((s, r) => s + r.calls, 0),
          failed: byProvider.reduce((s, r) => s + r.failed, 0),
        },
        byProvider,
        byCapability,
        byDay,
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`成本统计查询失败: ${msg.slice(0, 160)}`);
      return empty;
    }
  }
}

/** 金额保留两位，避免浮点累积误差让界面显示 0.30000000000000004 */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
