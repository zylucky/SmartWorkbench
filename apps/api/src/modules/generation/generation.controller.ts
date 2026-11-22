import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  estimateRequestSchema,
  runPipelineRequestSchema,
  type EstimateRequest,
  type RunPipelineRequest,
} from '@shuzi/contracts';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { OrchestratorService } from './orchestrator.service';
import { RequirePermission } from '../auth/auth.decorators';
import { BUILTIN_PIPELINES, getPipeline } from './pipelines';

@Controller('api/v1/generation')
@RequirePermission('generation:run')
export class GenerationController {
  constructor(private readonly orchestrator: OrchestratorService) {}

  /** 可用管线列表 */
  @Get('pipelines')
  listPipelines() {
    return BUILTIN_PIPELINES.map((p) => ({
      id: p.id,
      label: p.label,
      description: p.description,
      costRange: p.costRange,
      params: p.params,
      steps: p.steps.map((s) => ({
        id: s.id,
        label: s.label,
        capability: s.capability,
        operation: s.operation,
        depends: s.depends ?? [],
        segmented: !!s.segment,
        optional: !!s.optional,
      })),
    }));
  }

  /** 执行一条管线 */
  @Post('pipelines/:id/run')
  async run(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(runPipelineRequestSchema))
    body: RunPipelineRequest,
  ): Promise<unknown> {
    const pipeline = getPipeline(id);
    if (!pipeline) {
      throw new Error(`未知管线: ${id}`);
    }
    return this.orchestrator.run(pipeline, body.params, {
      requestId: `gen-${randomUUID()}`,
      userId: 'demo',
      timeoutMs: 600_000,
    });
  }

  /**
   * 成本预估：跑一次管线前先算大概要花多少钱。
   * 前端在提交前调用，避免用户点了才发现余额不足。
   */
  @Post('pipelines/:id/estimate')
  estimate(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(estimateRequestSchema)) body: EstimateRequest,
  ): unknown {
    const pipeline = getPipeline(id);
    if (!pipeline) throw new Error(`未知管线: ${id}`);

    // 单环节基准价（元）。真实成本以上游计费为准，这里给量级参考。
    const unitCost: Record<string, number> = {
      'llm.chat': 0.01,
      'tts.synthesize': 0.06,
      'asr.transcribe': 0.005,
      'image.generate': 0.12,
      // 文生视频按「每段 5 秒」计费。主流模型 ¥0.6~1.5/段，
      // 取中间值 ¥0.9。混剪管线不经过这个环节。
      'video.generate': 0.9,
      'content.extract': 0.01,
      'content.rewrite': 0.01,
      'video.compose': 0.02,
    };

    const breakdown = pipeline.steps.map((s) => {
      const segments = s.segment ? estimateSegments(body.params) : 1;
      const unit = unitCost[s.capability] ?? 0.05;
      return {
        stepId: s.id,
        label: s.label,
        amount: Number((unit * segments).toFixed(4)),
        note: s.segment
          ? `按句分段 ×${segments}，成本随文案长度线性增长`
          : '固定成本',
      };
    });

    const amount = Number(
      breakdown.reduce((sum, b) => sum + b.amount, 0).toFixed(4),
    );

    return {
      pipelineId: id,
      amount,
      // 粗估耗时：写稿 3s + 配音 2s + 画面分段 ×8s + 合成 10s
      durationSec: estimateDuration(pipeline.steps.length),
      breakdown,
      note: '实际以服务商计费为准',
    };
  }
}

/**
 * 估算文生视频的���段数。
 *
 * 关键：**不能按选题长度估**。
 * 选题（topic）只有十几个字，但生成的成片是按目标时长走的 ——
 * 60 秒口播稿约 270 字（中文约 4.5 字/秒），按句切约 15-20 段。
 * 早前用 topic.length 估算，导致预估成本只有实际的 1/15。
 */
function estimateSegments(params: Record<string, unknown>): number {
  const durationSec = Number(params.durationSec ?? 60) || 60;
  // 中文口播约 4.5 字/秒
  const scriptChars = durationSec * 4.5;
  // 按句切，平均每句约 18 字
  const avgSentenceChars = 18;
  return Math.max(1, Math.ceil(scriptChars / avgSentenceChars));
}

function estimateDuration(stepCount: number): number {
  return Math.round(15 + stepCount * 8);
}
