import { Body, Controller, Get, Post } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { runPipelineRequestSchema } from '@shuzi/contracts';
import { RequirePermission } from '../auth/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RenderQueueService } from './render-queue.service';
import type { RunPipelineRequest } from '@shuzi/contracts';

/**
 * 渲染队列 API。
 *
 * 与 `/generation/pipelines/:id/run`（同步执行）的区别：
 * 队列版立即返回 runId，前端连 SSE 订阅进度。
 * 适合耗时长的任务（成片）。
 */
@Controller('api/v1/jobs')
@RequirePermission('compose:view')
export class JobsController {
  constructor(private readonly queue: RenderQueueService) {}

  /** 提交渲染任务 */
  @Post('render')
  @RequirePermission('compose:run')
  async enqueue(
    @Body(new ZodValidationPipe(runPipelineRequestSchema))
    body: RunPipelineRequest,
  ): Promise<unknown> {
    const runId = `run-${randomUUID()}`;
    const { jobId } = await this.queue.enqueue({
      runId,
      pipelineId: body.pipelineId,
      params: body.params,
      userId: 'demo',
    });
    return {
      runId,
      jobId,
      // 前端拿这个地址订阅 SSE
      eventsUrl: `/api/v1/events/runs/${runId}`,
    };
  }

  /** 队列状态 */
  @Get('queue/stats')
  stats(): Promise<unknown> {
    return this.queue.stats();
  }

  /** 取消任务 */
  @Post('cancel/:runId')
  @RequirePermission('compose:run')
  async cancel(runId: string): Promise<unknown> {
    const ok = await this.queue.cancel(runId);
    return { ok };
  }
}
