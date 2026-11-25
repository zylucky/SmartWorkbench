import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  estimateRequestSchema,
  runPipelineRequestSchema,
  type EstimateRequest,
  type RunPipelineRequest,
} from '@shuzi/contracts';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { OrchestratorService, type RunResult } from './orchestrator.service';
import { ProviderRegistry } from '../../providers/provider.registry';
import { RequirePermission } from '../auth/auth.decorators';
import { BUILTIN_PIPELINES, getPipeline } from './pipelines';

@Controller('api/v1/generation')
@RequirePermission('generation:run')
export class GenerationController {
  constructor(
    private readonly orchestrator: OrchestratorService,
    private readonly registry: ProviderRegistry,
  ) {}

  /**
   * 各能力的可用性（是否有「启用且密钥齐全」的配置）。
   *
   * 生成页用它做前置检查：缺 TTS Key 时提前告知，而不是跑一半才失败。
   */
  @Get('capabilities')
  capabilities(): {
    items: Array<{
      capability: string;
      available: boolean;
      providers: string[];
    }>;
  } {
    return { items: this.registry.capabilityStatus() };
  }

  /**
   * 生成页「音色」下拉的数据源。
   *
   * 生成页只是「临时覆盖」，真正的兜底音色在服务配置里：这里把当前
   * TTS 路由会用到的那份配置、它的服务商与音色清单一起返回，前端据此
   * 渲染下拉 —— 避免让用户手抄一个可能属于别家厂商的音色 ID。
   */
  @Get('voices')
  voices(): {
    available: boolean;
    configName?: string;
    vendor?: string;
    defaultVoice?: string;
    voices: Array<{ label: string; value: string }>;
  } {
    const chain = this.registry.getRoute('tts.synthesize')?.chain ?? [];
    const enabled = this.registry
      .listConfigs()
      .filter(
        (c) => c.enabled && c.enabledCapabilities.includes('tts.synthesize'),
      );
    const ordered = [
      ...chain
        .map((id) => this.registry.getConfig(id))
        .filter((c): c is NonNullable<typeof c> => Boolean(c)),
      ...enabled.filter((c) => !chain.includes(c.id)),
    ];
    const config = ordered[0];
    if (!config) return { available: false, voices: [] };

    const impl = this.registry.getProvider(config.providerId);
    const field = impl?.descriptor.fields.find((f) => f.key === 'defaultVoice');
    const inferred = impl?.inferOptions?.(config.options) ?? {};
    const vendor = String(
      inferred.vendor ?? config.options.vendor ?? '',
    ).trim();
    const voices = (field?.options ?? [])
      .filter((o) => !o.when || o.when.values.includes(vendor))
      .map((o) => ({ label: o.label, value: o.value }));

    return {
      available: voices.length > 0,
      configName: config.name,
      vendor: vendor || impl?.descriptor.label,
      defaultVoice: String(config.options.defaultVoice ?? ''),
      voices,
    };
  }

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
    const startedAt = new Date();
    const result = await this.orchestrator.run(pipeline, body.params, {
      requestId: `gen-${randomUUID()}`,
      userId: 'demo',
      timeoutMs: 600_000,
    });
    return toRunView(result, pipeline.steps, startedAt);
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

/* ────────────────────── 结果映射 ────────────────────── */

/** 把编排结果映射成契约 Run 形态：前端按 id/label/status 直接渲染 */
function toRunView(
  result: RunResult,
  steps: Array<{ id: string; label: string; optional?: boolean }>,
  startedAt: Date,
): Record<string, unknown> {
  const byId = new Map(result.steps.map((s) => [s.stepId, s]));
  // 中断位置：status=failed 时第一个没有结果的必选步骤就是失败点
  const abortedAt =
    result.status === 'failed'
      ? steps.find((s) => !byId.has(s.id))?.id
      : undefined;

  return {
    runId: result.requestId,
    pipelineId: result.pipelineId,
    status: result.status,
    steps: steps.map((s) => {
      const r = byId.get(s.id);
      if (r) {
        return {
          id: s.id,
          label: s.label,
          // 可选步骤失败 → 该步 failed，但整体是 partial（前端会提示「部分降级」）
          status: r.status,
          detail: r.error,
        };
      }
      if (s.id === abortedAt) {
        return {
          id: s.id,
          label: s.label,
          status: 'failed',
          detail: result.error,
        };
      }
      return { id: s.id, label: s.label, status: 'pending' };
    }),
    outputUrl: findUrl(result.output),
    error: result.error ? splitError(result.error) : undefined,
    cost: result.totalEstimatedCost?.amount,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
  };
}

/** "[CONFIG_MISSING] xxx" → { code, message }；无前缀则归为 UNKNOWN */
function splitError(raw: string): { code: string; message: string } {
  const m = /^\[([A-Z_]+)\]\s*([\s\S]*)$/.exec(raw);
  if (!m) return { code: 'UNKNOWN', message: raw };
  return { code: m[1] as string, message: (m[2] as string).trim() || raw };
}

/** 在产物里找第一个可用的视频/音频地址 */
function findUrl(value: unknown, depth = 0): string | undefined {
  if (depth > 4 || value === null || value === undefined) return undefined;
  if (typeof value === 'string') {
    return /^https?:\/\//.test(value) || value.startsWith('/')
      ? value
      : undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findUrl(item, depth + 1);
      if (hit) return hit;
    }
    return undefined;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of ['url', 'videoUrl', 'audioUrl', 'fileUrl', 'path']) {
      const hit = findUrl(obj[key], depth + 1);
      if (hit) return hit;
    }
    for (const v of Object.values(obj)) {
      const hit = findUrl(v, depth + 1);
      if (hit) return hit;
    }
  }
  return undefined;
}
