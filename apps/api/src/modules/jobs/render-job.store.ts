import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { ComposeJob, StepProgress } from '@shuzi/contracts';

/**
 * 成片任务的持久化。
 *
 * ## 为什么单独抽一个 Store
 *
 * `RenderQueueService` 负责队列调度，`ComposeController` 负责查询展示，
 * 两边都需要读写 `render_jobs`。直接在各处拼 Prisma 查询会导致：
 * 同一个字段的映射规则（Json 拆解、时间格式化）散落多份，改一处忘另一处。
 *
 * ## 降级策略
 *
 * 数据库不可用（`DB_REQUIRED=false` 的开发模式）时，**所有写入只告警不抛错**。
 * 理由：队列任务本身能跑完、SSE 进度能推送，只是历史记录存不下来 ——
 * 不该因为「记不了账」就让任务失败。查询接口则正常抛错（让用户知道要看数据得先起库）。
 *
 * ## 字段映射
 *
 * 表结构保持精简（`input` / `output` 两个 Json 列），展示字段从 Json 里拆：
 * - `title` / `pipelineId` / `script` ← input
 * - `videoUrl` / `durationSec` / `coverUrl` / `steps` / `cost` ← output
 *
 * 好处：以后加一个「封面色」「字幕样式」之类的展示字段，不用改表结构。
 */
@Injectable()
export class RenderJobStore {
  private readonly logger = new Logger(RenderJobStore.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 整条管线任务的 capability 标记（区别于单能力任务） */
  private static readonly PIPELINE_CAPABILITY = 'pipeline.run';

  /**
   * 入队时建记录（status = pending）。
   *
   * id 直接用 runId —— 这样 SSE 的 runId、任务列表的 id、详情接口的 id 是同一个值，
   * 前端不用维护映射表。
   */
  async create(payload: {
    runId: string;
    userId: string;
    pipelineId: string;
    pipelineLabel: string;
    params: Record<string, unknown>;
  }): Promise<void> {
    const title =
      str(payload.params['topic']) ||
      str(payload.params['title']) ||
      `${payload.pipelineLabel}`;

    await this.safeWrite('create', () =>
      this.prisma.renderJob.create({
        data: {
          id: payload.runId,
          userId: payload.userId,
          capability: RenderJobStore.PIPELINE_CAPABILITY,
          status: 'pending',
          // params 是外部传入的任意对象，Prisma 的 Json 类型不接受 unknown，
          // 这里显式断言 —— 能进到这里的数据已经过 Zod 校验（record(string, unknown)）
          input: {
            pipelineId: payload.pipelineId,
            pipelineLabel: payload.pipelineLabel,
            title,
            params: payload.params as Prisma.InputJsonValue,
          },
        },
      }),
    );
  }

  /** 任务开始执行 */
  async markRunning(runId: string, attempts = 0): Promise<void> {
    await this.safeWrite('markRunning', () =>
      this.prisma.renderJob.update({
        where: { id: runId },
        data: {
          status: 'running',
          startedAt: new Date(),
          attempts,
        },
      }),
    );
  }

  /** 任务成功 */
  async markSucceeded(
    runId: string,
    result: {
      outputPath?: string;
      coverPath?: string;
      durationSec?: number;
      script?: string;
      cost?: number;
      steps: StepProgress[];
      durationMs: number;
    },
  ): Promise<void> {
    await this.safeWrite('markSucceeded', () =>
      this.prisma.renderJob.update({
        where: { id: runId },
        data: {
          status: 'success',
          finishedAt: new Date(),
          output: {
            videoUrl: result.outputPath,
            coverUrl: result.coverPath,
            durationSec: result.durationSec,
            script: result.script,
            cost: result.cost,
            steps: result.steps,
            durationMs: result.durationMs,
          },
          error: undefined,
        },
      }),
    );
  }

  /** 任务失败 */
  async markFailed(
    runId: string,
    err: { message: string; code?: string; steps?: StepProgress[] },
  ): Promise<void> {
    await this.safeWrite('markFailed', () =>
      this.prisma.renderJob.update({
        where: { id: runId },
        data: {
          status: 'failed',
          finishedAt: new Date(),
          error: { code: err.code ?? 'UPSTREAM_ERROR', message: err.message },
          // 失败时也保留已跑完的步骤，方便用户看出卡在哪一步
          ...(err.steps
            ? {
                output: { steps: err.steps },
              }
            : {}),
        },
      }),
    );
  }

  /** 分页查询列表，按创建时间倒序 */
  async list(query: {
    status?: string;
    page: number;
    pageSize: number;
  }): Promise<{
    items: ComposeJob[];
    pagination: { page: number; pageSize: number; total: number };
  }> {
    const where =
      query.status && query.status !== 'all'
        ? {
            capability: RenderJobStore.PIPELINE_CAPABILITY,
            status: query.status,
          }
        : { capability: RenderJobStore.PIPELINE_CAPABILITY };

    const [rows, total] = await Promise.all([
      this.prisma.renderJob.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.renderJob.count({ where }),
    ]);

    return {
      items: rows.map((r) => toComposeJob(r)),
      pagination: { page: query.page, pageSize: query.pageSize, total },
    };
  }

  /** 详情 */
  async findById(id: string): Promise<ComposeJob | null> {
    const row = await this.prisma.renderJob.findUnique({ where: { id } });
    return row ? toComposeJob(row) : null;
  }

  /**
   * 启动时清理「孤儿任务」。
   *
   * ## 为什么必须有这一步
   *
   * 任务状态存在数据库里，执行者却是进程内的 BullMQ Worker。
   * 进程重启（发布、OOM、手动重启）时，正在跑的任务就没人推进了 ——
   * 数据库里永远停在 running，前端一直转圈，用户唯一能做的就是删库。
   *
   * 队列里的 job 也会因重启而重试，但那些重试产生的是新进程的执行，
   * 而这条 running 记录没有任何人会再更新它。
   *
   * ## 单实例假设
   *
   * 当前 MVP 是单实例部署，启动时把所有 pending/running 判为失败是安全的。
   * 多实例时必须改：只清理「本实例负责的任务」，
   * 或者用 Redis 里的实例心跳来判断任务归属。
   *
   * @returns 被清理的任务数
   */
  async failOrphanJobs(): Promise<number> {
    if (!this.prisma.isConnected) return 0;

    try {
      const result = await this.prisma.renderJob.updateMany({
        where: { status: { in: ['pending', 'running'] } },
        data: {
          status: 'failed',
          finishedAt: new Date(),
          error: {
            code: 'UNKNOWN',
            message: '服务重启导致任务中断，请重新提交',
          },
        },
      });
      if (result.count > 0) {
        this.logger.warn(
          `已把 ${result.count} 条中断的任务标记为失败（服务重启）`,
        );
      }
      return result.count;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`清理孤儿任务失败: ${msg.slice(0, 200)}`);
      return 0;
    }
  }

  /**
   * 写入包装：数据库不可用时只告警。
   *
   * 不抛错是刻意的 —— 见类注释的「降级策略」。
   */
  private async safeWrite(
    action: string,
    fn: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await fn();
    } catch (e) {
      // Prisma 的校验错误 message 是多行的（源码 frame + 原因），
      // 直接打会被日志系统按行拆散，排查时只看到源码看不到原因。
      // 这里压成一行，并保留原因部分（最后一个空行之后）。
      const raw = e instanceof Error ? e.message : String(e);
      const reason = raw.split(/\n{2,}/).pop() ?? raw;
      const name = e instanceof Error ? e.name : 'Error';
      this.logger.warn(
        `成片任务记录写入失败（${action}）[${name}]: ` +
          reason.replace(/\s*\n\s*/g, ' | ').slice(0, 300),
      );
    }
  }
}

/* ────────────────────────── 映射与工具 ────────────────────────── */

/** Prisma 行 → 对外的 ComposeJob */
function toComposeJob(row: {
  id: string;
  status: string;
  input: unknown;
  output: unknown;
  error: unknown;
  attempts: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
}): ComposeJob {
  const input = asRecord(row.input);
  const output = asRecord(row.output);
  const error = asRecord(row.error);

  const params = asRecord(input['params']);
  const startedAt = row.startedAt?.toISOString();
  const finishedAt = row.finishedAt?.toISOString();

  // 优先用 output 里记的耗时；没有就用起止时间算
  const durationMs =
    num(output['durationMs']) ??
    (row.startedAt && row.finishedAt
      ? row.finishedAt.getTime() - row.startedAt.getTime()
      : undefined);

  return {
    id: row.id,
    title:
      str(input['title']) ||
      str(params['topic']) ||
      str(input['pipelineLabel']) ||
      '未命名任务',
    status: (row.status as ComposeJob['status']) ?? 'pending',
    durationSec: num(output['durationSec']),
    coverUrl: str(output['coverUrl']) || undefined,
    videoUrl: str(output['videoUrl']) || undefined,
    cost: num(output['cost']),
    pipelineId: str(input['pipelineId']) || undefined,
    script: str(output['script']) || undefined,
    errorMessage: str(error['message']) || undefined,
    errorCode: str(error['code']) || undefined,
    steps: Array.isArray(output['steps'])
      ? (output['steps'] as StepProgress[])
      : [],
    attempts: row.attempts,
    startedAt,
    finishedAt,
    durationMs,
    createdAt: row.createdAt.toISOString(),
  };
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}
