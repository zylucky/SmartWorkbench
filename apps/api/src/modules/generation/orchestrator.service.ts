import { Injectable, Logger } from '@nestjs/common';
import type { Capability, InvokeContext, Pipeline } from '@shuzi/contracts';
import { ProviderRegistry } from '../../providers/provider.registry';

/**
 * YAML 声明式编排引擎。
 *
 * 一个管线 = 一组 step，每个 step 声明「我要什么能力」，
 * 具体走哪个服务商由 Provider Registry 的路由链决定。
 *
 * 设计取舍：只支持**线性依赖 + 分段拼接**两种形态，不做通用 DAG。
 * 理由：自媒体生产流本质是流水线，通用 DAG 会带来调度复杂度但用不上。
 * 需要并行时（如同时生成 3 段 B-roll），用 fanOut 字段表达。
 */

/** 单步执行结果 */
export interface StepResult {
  stepId: string;
  capability: Capability;
  operation: string;
  output: unknown;
  /** 分段执行时的每段输出 */
  segments?: unknown[];
  /** 本步结局：可选步骤失败时为 failed（管线整体可能是 partial） */
  status: 'success' | 'failed';
  error?: string;
  durationMs: number;
  /** 本步消耗的预估费用 */
  estimatedCost?: { amount: number; unit: string };
}

/** 一次管线执行的整体结果 */
export interface RunResult {
  pipelineId: string;
  requestId: string;
  status: 'success' | 'partial' | 'failed';
  steps: StepResult[];
  /** 最终产物（通常是最后一个 step 的 output） */
  output: unknown;
  error?: string;
  totalDurationMs: number;
  totalEstimatedCost: { amount: number; unit: string };
}

/**
 * 模板取值（纯函数，便于单测）。
 *
 * 约定：`{{steps.<步骤id>.output[.字段]}}` 取步骤产出，
 * `{{ctx.<参数>}}` 取本次运行入参。
 * 路径是相对**步骤结果对象**（含 output 等字段）解析的，
 * 所以 `{{steps.script.output}}` = 步骤 output 本体（字符串文案），
 * `{{steps.voice.output.url}}` = 步骤 output 里的 url 字段。
 */
export function resolveTemplateValue(
  template: string,
  results: Map<string, StepResult>,
  ctxInput: Record<string, unknown>,
): unknown {
  const m = template.match(/^\{\{(.+)\}\}$/);
  if (!m) return template;
  const path = (m[1] ?? '').trim();

  if (path.startsWith('ctx.')) {
    return getByPath(ctxInput, path.slice(4));
  }
  if (path.startsWith('steps.')) {
    const rest = path.slice(6);
    const dot = rest.indexOf('.');
    const stepId = dot >= 0 ? rest.slice(0, dot) : rest;
    const sub = dot >= 0 ? rest.slice(dot + 1) : '';
    const step = results.get(stepId);
    if (!step) return undefined;
    // 子路径相对步骤结果解析：'output' → 产出本体，'output.url' → 产出的 url 字段
    return sub ? getByPath(step, sub) : step.output;
  }
  return template;
}

function getByPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object') {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

@Injectable()
export class OrchestratorService {
  private readonly logger = new Logger(OrchestratorService.name);

  constructor(private readonly registry: ProviderRegistry) {}

  /**
   * 执行一个管线。
   *
   * 失败语义：
   *   必选步骤失败 → 整条管线失败，返回 status='failed'
   *   可选步骤失败 → 记 warning 继续，返回 status='partial'
   */
  async run(
    pipeline: Pipeline,
    ctxInput: Record<string, unknown>,
    ctx: InvokeContext,
  ): Promise<RunResult> {
    const started = Date.now();
    const results = new Map<string, StepResult>();
    const totalCost = 0;
    let hasOptionalFailure = false;

    for (const step of pipeline.steps) {
      // 依赖检查：依赖的步骤必须已完成
      const depends = step.depends ?? [];
      for (const dep of depends) {
        if (!results.has(dep)) {
          throw new Error(
            `管线 ${pipeline.id} 的步骤 ${step.id} 依赖未完成的 ${dep}`,
          );
        }
      }

      const stepStart = Date.now();
      try {
        const resolvedInput = this.resolveInput(
          step.input ?? {},
          results,
          ctxInput,
        );

        let output: unknown;
        let segments: unknown[] | undefined;
        const operation = step.operation;

        if (step.segment) {
          // 分段执行：切文本 → 逐段调用 → 收集
          const source = this.resolveValue(
            step.segment.from,
            results,
            ctxInput,
          );
          const chunks = this.splitText(String(source ?? ''), step.segment);
          segments = [];
          for (const chunk of chunks) {
            const segOut = await this.registry.invoke(
              step.capability,
              step.segment.operation ?? operation,
              { ...resolvedInput, ...chunk },
              ctx,
            );
            segments.push(segOut);
          }
          output = segments;
        } else {
          output = await this.registry.invoke(
            step.capability,
            operation,
            resolvedInput,
            ctx,
          );
        }

        results.set(step.id, {
          stepId: step.id,
          capability: step.capability,
          operation,
          output,
          segments,
          status: 'success',
          durationMs: Date.now() - stepStart,
        });
      } catch (e) {
        if (step.optional) {
          hasOptionalFailure = true;
          this.logger.warn(
            `步骤 ${step.id} 失败但标记为可选，继续: ${
              e instanceof Error ? e.message : String(e)
            }`,
          );
          results.set(step.id, {
            stepId: step.id,
            capability: step.capability,
            operation: step.operation,
            output: null,
            status: 'failed',
            error: describeError(e),
            durationMs: Date.now() - stepStart,
          });
          continue;
        }
        return {
          pipelineId: pipeline.id,
          requestId: ctx.requestId,
          status: 'failed',
          steps: [...results.values()],
          output: null,
          error: describeError(e),
          totalDurationMs: Date.now() - started,
          totalEstimatedCost: { amount: totalCost, unit: 'CNY' },
        };
      }
    }

    const last = pipeline.steps[pipeline.steps.length - 1];
    return {
      pipelineId: pipeline.id,
      requestId: ctx.requestId,
      status: hasOptionalFailure ? 'partial' : 'success',
      steps: [...results.values()],
      output: results.get(last?.id ?? '')?.output ?? null,
      totalDurationMs: Date.now() - started,
      totalEstimatedCost: { amount: totalCost, unit: 'CNY' },
    };
  }

  /** 解析 {{steps.xxx.output.yyy}} 与 {{ctx.zzz}} 占位符 */
  private resolveInput(
    input: Record<string, unknown>,
    results: Map<string, StepResult>,
    ctxInput: Record<string, unknown>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input)) {
      out[k] =
        typeof v === 'string' ? this.resolveValue(v, results, ctxInput) : v;
    }
    return out;
  }

  private resolveValue(
    template: string,
    results: Map<string, StepResult>,
    ctxInput: Record<string, unknown>,
  ): unknown {
    return resolveTemplateValue(template, results, ctxInput);
  }

  /** 切分文本用于分段生成 */
  private splitText(
    text: string,
    spec: { splitBy: 'sentence' | 'char'; maxChars?: number },
  ): Array<Record<string, unknown>> {
    if (spec.splitBy === 'char') {
      const size = spec.maxChars ?? 120;
      const chunks: string[] = [];
      for (let i = 0; i < text.length; i += size) {
        chunks.push(text.slice(i, i + size));
      }
      return chunks.map((c) => ({ prompt: c }));
    }
    const sentences = text.split(/(?<=[。！？!?])/).filter((s) => s.trim());
    return sentences.map((s) => ({ prompt: s.trim() }));
  }
}

/**
 * 把异常描述成带错误码的字符串。
 *
 * 为什么带上错误码：队列层要靠它区分「该重试」和「不该重试」。
 * 比如没配 Key（CONFIG_MISSING）重试 3 次纯属浪费，
 * 而网络抖动（UPSTREAM_ERROR）重试是有意义的。
 */
export function describeError(e: unknown): string {
  const err = e as { code?: unknown; message?: unknown };
  const message =
    e instanceof Error
      ? e.message
      : typeof err?.message === 'string'
        ? err.message
        : String(e);
  const code = typeof err?.code === 'string' ? err.code : '';
  return code ? `[${code}] ${message}` : message;
}
