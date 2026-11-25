/**
 * 契约包入口。
 *
 * 结构：
 *   schema.ts  → Zod schema（运行时校验 + 类型推导的唯一真源）
 *   本文件      → Provider 基类与错误类型（需要运行时类的部分）
 *
 * 消费方式：
 *   后端  import { xxxSchema, BaseProvider } from '@shuzi/contracts'
 *   前端  import type { Work } from '@shuzi/contracts'
 */

export * from './schema';

/* ────────────────────────── 错误类型 ────────────────────────── */

import type { Capability, ProviderErrorCode } from './schema';

/**
 * Provider 统一异常。上游异常一律翻译成本类型，
 * 前端只需按 code 分支，不解析文案。
 */
export class ProviderError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string,
    public readonly providerId?: string,
    public readonly capability?: Capability,
    /** 是否可重试/可降级。参数错误、配置错误一律 false */
    public readonly retryable = false,
    public readonly upstreamDetail?: unknown,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/* ────────────────────────── Provider 抽象基类 ────────────────────────── */

import type {
  InvokeContext,
  ProviderConfig,
  ProviderDescriptor,
  ProviderOption,
} from './schema';

/**
 * Provider 抽象基类。
 *
 * 实现约定：
 * 1. 构造函数只做「本地可校验」的检查，不发网络请求。
 * 2. key 校验放在 healthCheck()，由配置保存流程触发。
 * 3. 网络调用统一走 withProviderErrors() 包装，把上游异常翻译成 ProviderError。
 */
export abstract class BaseProvider {
  abstract readonly descriptor: ProviderDescriptor;

  /**
   * 执行一次调用。
   * @param operation 该能力下的具体操作名
   * @param input 业务载荷
   * @param ctx 上下文（含解密后的配置）
   */
  abstract invoke(
    operation: string,
    input: unknown,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown>;

  /**
   * 实时拉取某个字段的候选值。
   *
   * 用于「能查就别让人手填」的场景：阿里云数字人形象 / 发音人、COS 桶列表等。
   * 默认不支持 —— 不支持时前端只展示「填写」入口，不报错。
   *
   * 注意：这个方法会在**配置保存前**被调用（用户填了 Key 就想看列表），
   * 因此入参直接带表单里的 options + secrets，不必先落库。
   */
  async listOptions(
    _field: string,
    _input: {
      options: Record<string, unknown>;
      secrets: Record<string, string>;
    },
  ): Promise<ProviderOption[]> {
    throw new ProviderError(
      'NOT_FOUND',
      '该服务商没有可实时拉取的候选值，请直接填写',
    );
  }

  /**
   * 老配置补全。
   *
   * 新增字段（如「服务商」）在旧配置里没有值，直接套默认值可能张冠李戴
   * （比如旧配置其实连的是阿里云，默认值却改成了火山）。
   * 实现方可按已保存的参数推断，返回的键只用于展示/编辑，不落库。
   */
  inferOptions?(_saved: Record<string, unknown>): Record<string, unknown>;

  /** 连通性与凭据健康检查。配置保存后由后端调用一次。 */
  async healthCheck(
    _operation: string,
    _ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{
    ok: boolean;
    detail?: string;
    balance?: string;
    /** 失败时可直接点进去处理（开通服务、创建 Key、领取音色） */
    actions?: Array<{ label: string; url: string }>;
  }> {
    return { ok: true };
  }

  /** 估算本次调用的成本。无法估算时返回 undefined，不阻塞调用。 */
  estimateCost?(
    _operation: string,
    _input: unknown,
  ): { amount: number; unit: string } | undefined;

  /** 释放资源（如长连接、浏览器实例） */
  async dispose(): Promise<void> {}
}

/** 上游 HTTP 状态码 → 统一错误码 */
export function mapHttpStatus(status: number): ProviderErrorCode {
  if (status === 401 || status === 403) return 'AUTH_FAILED';
  if (status === 402) return 'QUOTA_EXHAUSTED';
  if (status === 404) return 'NOT_FOUND';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 500) return 'UPSTREAM_ERROR';
  if (status === 400) return 'INVALID_ARGUMENT';
  return 'UNKNOWN';
}

/**
 * 网络层错误码。
 *
 * 这些错误（DNS 解析失败、连接被拒、连接重置…）都是**可重试**的：
 * 换一个服务商往往就能成功，所以 Provider 中枢必须继续走降级链，
 * 而不是把错误直接抛给用户。
 */
const NETWORK_ERROR_CODES = [
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEDOUT',
  'EHOSTDOWN',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
];

/**
 * 收集错误链上的所有错误码/消息。
 *
 * Node 18+ 的 fetch 抛的是 `TypeError: fetch failed`，
 * 真正的原因（ENOTFOUND 等）在 `cause` 里 —— 不往下挖就识别不出来，
 * 降级链会在最需要的时候断掉。
 */
function collectErrorChain(err: unknown): string[] {
  const out: string[] = [];
  let cur: unknown = err;
  let depth = 0;
  while (cur && depth < 6) {
    const e = cur as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof e.code === 'string') out.push(e.code);
    else if (typeof e.message === 'string') out.push(e.message);
    cur = e.cause;
    depth += 1;
  }
  return out;
}

/** 把上游异常翻译成 ProviderError 的辅助函数 */
export function toProviderError(
  err: unknown,
  ctx: { providerId?: string; capability?: Capability },
): ProviderError {
  if (err instanceof ProviderError) return err;

  const anyErr = err as {
    status?: number;
    statusCode?: number;
    message?: string;
    code?: string;
    response?: { data?: unknown };
  };
  const status = anyErr?.status ?? anyErr?.statusCode;
  const msg = anyErr?.message ?? String(err);

  let code: ProviderErrorCode = 'UNKNOWN';
  let retryable = false;

  const chain = collectErrorChain(err);
  const networkCode = chain.find((c) => NETWORK_ERROR_CODES.includes(c));

  if (status === 401 || status === 403) {
    code = 'AUTH_FAILED';
  } else if (status === 402) {
    code = 'QUOTA_EXHAUSTED';
    retryable = true;
  } else if (status === 429) {
    code = 'RATE_LIMITED';
    retryable = true;
  } else if (typeof status === 'number' && status >= 500) {
    code = 'UPSTREAM_ERROR';
    retryable = true;
  } else if (anyErr?.code === 'ECONNABORTED' || /timeout/i.test(msg)) {
    code = 'TIMEOUT';
    retryable = true;
  } else if (typeof status === 'number' && status >= 400) {
    code = 'INVALID_ARGUMENT';
  } else if (networkCode) {
    // DNS 失败 / 连接被拒 / 连接重置 —— 换服务商通常能成，必须继续降级
    code = 'UPSTREAM_ERROR';
    retryable = true;
  } else if (/fetch failed/i.test(msg)) {
    // fetch 的兜底错误，cause 里没拿到具体码时也按可重试处理
    code = 'UPSTREAM_ERROR';
    retryable = true;
  }

  return new ProviderError(
    code,
    msg,
    ctx.providerId,
    ctx.capability,
    retryable,
    anyErr?.response?.data ?? networkCode,
  );
}
