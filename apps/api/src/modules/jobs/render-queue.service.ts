import { Injectable, Logger } from '@nestjs/common';
import { Queue, Worker, UnrecoverableError, type Job } from 'bullmq';
import IORedis, { type Redis } from 'ioredis';
import { ConfigService } from '@nestjs/config';
import { OrchestratorService } from '../generation/orchestrator.service';
import { getPipeline } from '../generation/pipelines';
import { EventsService } from '../events/events.service';

/**
 * 渲染队列 —— BullMQ Worker。
 *
 * 为什么必须走队列（不能同步等）：
 * 一条 60 秒成片要跑 LLM 写稿 + TTS 配音 + N 段文生视频 + FFmpeg 合成，
 * 全链路 3-10 分钟。同步等会 HTTP 超时，用户体验极差。
 *
 * 队列设计借鉴 autoclip 的「长视频队列修复」经验：
 * - 单个 Provider 的任务串行，避免打爆同一个 key 的 QPS 限制
 * - 失败自动重试 + 指数退避
 * - 状态机持久化到 RenderJob 表，重启不丢
 *
 * 状态机：pending → running → success / failed
 */

export const RENDER_QUEUE = 'render';
export const PUBLISH_QUEUE = 'publish';

export interface RenderJobPayload {
  runId: string;
  pipelineId: string;
  params: Record<string, unknown>;
  userId: string;
}

@Injectable()
export class RenderQueueService {
  private readonly logger = new Logger(RenderQueueService.name);
  /** 测试环境下为 undefined（不建立 Redis 连接） */
  private redis?: Redis;
  private queue?: Queue<RenderJobPayload>;
  private worker?: Worker<RenderJobPayload>;
  /** Redis / Worker 错误只提示一次，避免刷屏 */
  private redisWarned = false;
  private workerWarned = false;

  constructor(
    config: ConfigService,
    private readonly orchestrator: OrchestratorService,
    private readonly events: EventsService,
  ) {
    const redisUrl = config.get<string>('REDIS_URL') ?? '';
    const concurrency = Number(
      config.get<string>('RENDER_QUEUE_CONCURRENCY') ?? 2,
    );
    const attempts = Number(config.get<string>('RENDER_QUEUE_ATTEMPTS') ?? 3);

    // 测试环境不建立 Redis 连接 —— 长连接会让 vitest 进程无法退出
    // （exit code 134）。测试只验证 API 契约，不需要真正的队列。
    if (process.env.NODE_ENV === 'test') {
      this.logger.warn('测试环境：跳过队列与 Worker 初始化');
      return;
    }

    this.redis = new IORedis(redisUrl, {
      maxRetriesPerRequest: null, // BullMQ 要求
      enableReadyCheck: false,
      // Redis 不可达时不要无限重连 ——
      // 默认行为是每 2 秒重试一次，日志会被刷爆（实测刷了 3 万+ 字符）。
      // 改成指数退避，最多重试 5 次，之后放弃并标记队列不可用。
      retryStrategy: (times) => {
        if (times > 5) return null;
        return Math.min(times * 1000, 10_000);
      },
      // 连接失败时静默，别每 2 秒打一条 error
      lazyConnect: false,
    });

    this.redis.on('error', (err) => {
      // 只在首次失败时提示一次，后续由 retryStrategy 静默处理
      if (!this.redisWarned) {
        this.redisWarned = true;
        this.logger.warn(
          `Redis 连接失败（${err.message}）。渲染队列暂不可用，` +
            '其他功能不受影响。启动 Redis 后重启服务即可恢复：pnpm infra:up',
        );
      }
    });

    this.queue = new Queue<RenderJobPayload>(RENDER_QUEUE, {
      connection: this.redis,
      defaultJobOptions: {
        attempts,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 200 },
      },
    });

    this.worker = new Worker<RenderJobPayload>(
      RENDER_QUEUE,
      (job) => this.process(job),
      {
        connection: this.redis,
        concurrency,
        // 单个任务最长跑 15 分钟
        lockDuration: 15 * 60 * 1000,
      },
    );

    this.worker.on('failed', (job, err) => {
      const isFinalAttempt =
        !job || job.attemptsMade >= (job.opts.attempts ?? 1);
      this.logger.error(
        `任务 ${job?.id} 失败 (第 ${job?.attemptsMade} 次): ${err.message}`,
      );
      // 只在**最后一次**尝试失败时上报终态。
      // 中间失败会重试，提前上报会让前端以为任务已经结束。
      if (job && isFinalAttempt) {
        this.events.publish({
          type: 'run.finished',
          runId: job.data.runId,
          run: {
            runId: job.data.runId,
            pipelineId: job.data.pipelineId,
            status: 'failed',
            steps: [],
            startedAt: new Date().toISOString(),
            error: {
              code: 'UPSTREAM_ERROR',
              message: err.message,
            },
          },
        });
      }
    });

    this.worker.on('error', (err) => {
      // Redis 不可达时 Worker 会持续报错，只提示一次避免刷屏
      if (!this.workerWarned) {
        this.workerWarned = true;
        this.logger.warn(
          `渲染队列 Worker 暂不可用（${err.message || 'Redis 未连接'}），` +
            '队列相关接口会返回不可用状态',
        );
      }
    });

    this.logger.log(
      `渲染队列已启动（并发 ${concurrency}，重试 ${attempts} 次）`,
    );
  }

  /** 提交渲染任务 */
  async enqueue(
    payload: RenderJobPayload,
  ): Promise<{ jobId: string; runId: string }> {
    if (!this.queue) {
      throw new Error('队列未初始化（测试环境或 Redis 不可用）');
    }
    const job = await this.queue.add('render', payload, {
      jobId: `render-${payload.runId}`,
    });
    this.logger.log(`任务已入队: ${job.id} (pipeline=${payload.pipelineId})`);

    this.events.publish({
      type: 'run.started',
      runId: payload.runId,
    });

    return { jobId: job.id ?? '', runId: payload.runId };
  }

  /** 查询队列状态。Redis 不可达时快速降级，不让接口挂住。 */
  async stats(): Promise<unknown> {
    if (!this.queue) {
      return { queue: RENDER_QUEUE, counts: {}, available: false };
    }
    try {
      const counts = await withTimeout(
        this.queue.getJobCounts(
          'waiting',
          'active',
          'completed',
          'failed',
          'delayed',
        ),
        3000,
      );
      return {
        queue: RENDER_QUEUE,
        counts,
        available: true,
        concurrency: this.worker?.concurrency ?? 0,
      };
    } catch {
      // Redis 不可达 —— 队列不可用，但服务本身正常
      return { queue: RENDER_QUEUE, counts: {}, available: false };
    }
  }

  /** 取消任务 */
  async cancel(runId: string): Promise<boolean> {
    if (!this.queue) return false;
    const job = await this.queue.getJob(`render-${runId}`);
    if (!job) return false;
    await job.remove();
    return true;
  }

  /**
   * 处理一个渲染任务。
   *
   * 每一步都通过 SSE 推送进度，前端实时看到步骤条在走。
   */
  private async process(job: Job<RenderJobPayload>): Promise<unknown> {
    const { runId, pipelineId, params, userId } = job.data;
    const pipeline = getPipeline(pipelineId);

    if (!pipeline) {
      throw new Error(`未知管线: ${pipelineId}`);
    }

    const startedAt = new Date().toISOString();
    const stepProgress = pipeline.steps.map((s) => ({
      id: s.id,
      label: s.label,
      status: 'pending' as const,
    }));

    // 推送初始状态
    for (const s of stepProgress) {
      this.events.publish({
        type: 'step.progress',
        runId,
        step: s,
      });
    }

    // 执行编排
    const result = await this.orchestrator.run(pipeline, params, {
      requestId: runId,
      userId,
      timeoutMs: 15 * 60 * 1000,
    });

    // 推送最终状态
    const finalSteps = result.steps.map((r) => ({
      id: r.stepId,
      label: pipeline.steps.find((s) => s.id === r.stepId)?.label ?? r.stepId,
      status: 'success' as const,
      providerLabel: r.capability,
      detail: `${r.durationMs}ms`,
    }));

    // 管线失败时抛出去，让 BullMQ 正确记为 failed。
    //
    // 早期版本直接 return result，于是「必选步骤失败」在队列统计里
    // 显示为 completed —— 用户看到「任务成功」却拿不到成片，
    // 队列的 failed 计数永远是 0，排查时完全没有线索。
    if (result.status === 'failed') {
      const message = result.error ?? '管线执行失败';
      // 配置类错误（没配 Key 等）重试没有意义，直接判定不可恢复
      if (/\[CONFIG_MISSING\]|未配置|凭据/i.test(message)) {
        throw new UnrecoverableError(message);
      }
      throw new Error(message);
    }

    for (const s of finalSteps) {
      this.events.publish({ type: 'step.progress', runId, step: s });
    }

    this.events.publish({
      type: 'run.finished',
      runId,
      run: {
        runId,
        pipelineId,
        status: 'success',
        steps: finalSteps,
        outputUrl:
          typeof result.output === 'string' ? result.output : undefined,
        cost: result.totalEstimatedCost.amount,
        startedAt,
        finishedAt: new Date().toISOString(),
      },
    });

    return result;
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
    await this.redis?.quit();
  }
}

/**
 * 给 Promise 加超时。
 *
 * BullMQ 的 Redis 操作在连接不可达时会一直重试，
 * 不加超时的话接口会挂到客户端超时为止。
 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`操作超时 (${ms}ms)`));
    }, ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
  });
}
