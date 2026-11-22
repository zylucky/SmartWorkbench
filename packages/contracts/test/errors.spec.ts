import { describe, expect, it } from 'vitest';
import {
  ProviderError,
  toProviderError,
  mapHttpStatus,
} from '@shuzi/contracts';

/**
 * 契约包的错误映射测试。
 *
 * 这是 CI 里最先跑的一批测试 —— 它验证了「上游 HTTP 状态码 → 统一错误码」
 * 这条链路，而这条链路决定了前端能不能只按 code 分支。
 */
describe('mapHttpStatus', () => {
  it('401/403 → AUTH_FAILED', () => {
    expect(mapHttpStatus(401)).toBe('AUTH_FAILED');
    expect(mapHttpStatus(403)).toBe('AUTH_FAILED');
  });

  it('402 → QUOTA_EXHAUSTED（可降级）', () => {
    expect(mapHttpStatus(402)).toBe('QUOTA_EXHAUSTED');
  });

  it('429 → RATE_LIMITED（可降级）', () => {
    expect(mapHttpStatus(429)).toBe('RATE_LIMITED');
  });

  it('5xx → UPSTREAM_ERROR', () => {
    expect(mapHttpStatus(500)).toBe('UPSTREAM_ERROR');
    expect(mapHttpStatus(503)).toBe('UPSTREAM_ERROR');
  });

  it('404 → NOT_FOUND', () => {
    expect(mapHttpStatus(404)).toBe('NOT_FOUND');
  });

  it('400 → INVALID_ARGUMENT', () => {
    expect(mapHttpStatus(400)).toBe('INVALID_ARGUMENT');
  });
});

describe('toProviderError', () => {
  it('已是 ProviderError 时原样返回', () => {
    const orig = new ProviderError(
      'TIMEOUT',
      '超时',
      'redfox',
      'llm.chat',
      true,
    );
    expect(toProviderError(orig, {})).toBe(orig);
  });

  it('401 转为 AUTH_FAILED 且不可重试', () => {
    const err = toProviderError({ status: 401, message: 'bad key' }, {});
    expect(err.code).toBe('AUTH_FAILED');
    expect(err.retryable).toBe(false);
  });

  it('429 转为 RATE_LIMITED 且可重试（触发降级）', () => {
    const err = toProviderError({ status: 429, message: 'too many' }, {});
    expect(err.code).toBe('RATE_LIMITED');
    expect(err.retryable).toBe(true);
  });

  it('500 转为 UPSTREAM_ERROR 且可重试', () => {
    const err = toProviderError({ status: 500, message: 'oops' }, {});
    expect(err.code).toBe('UPSTREAM_ERROR');
    expect(err.retryable).toBe(true);
  });

  it('超时错误被识别', () => {
    const err = toProviderError(
      { code: 'ECONNABORTED', message: 'timeout of 5000ms' },
      {},
    );
    expect(err.code).toBe('TIMEOUT');
    expect(err.retryable).toBe(true);
  });

  it('400 转为 INVALID_ARGUMENT 且不可重试', () => {
    const err = toProviderError({ status: 400, message: 'bad param' }, {});
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.retryable).toBe(false);
  });
});

/**
 * 网络层错误的降级语义。
 *
 * 这组用例来自一次真实故障：主数据源域名解析失败时，
 * fetch 抛 `TypeError: fetch failed`（cause 里是 ENOTFOUND），
 * 早期版本把它归为 UNKNOWN 且不可重试 —— 降级链当场断掉，
 * 「Provider 中枢可自动切换服务商」的能力形同虚设。
 */
describe('toProviderError —— 网络层错误', () => {
  it('DNS 解析失败（cause 里是 ENOTFOUND）可重试', () => {
    const err = new TypeError('fetch failed');
    (err as { cause?: unknown }).cause = {
      code: 'ENOTFOUND',
      message: 'getaddrinfo ENOTFOUND redfox.hk',
    };
    const mapped = toProviderError(err, {});
    expect(mapped.code).toBe('UPSTREAM_ERROR');
    expect(mapped.retryable).toBe(true);
  });

  it('连接被拒（ECONNREFUSED）可重试', () => {
    const err = toProviderError(
      { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:5432' },
      {},
    );
    expect(err.code).toBe('UPSTREAM_ERROR');
    expect(err.retryable).toBe(true);
  });

  it('连接重置（ECONNRESET）可重试', () => {
    const err = toProviderError(
      { code: 'ECONNRESET', message: 'socket hang up' },
      {},
    );
    expect(err.code).toBe('UPSTREAM_ERROR');
    expect(err.retryable).toBe(true);
  });

  it('裸 fetch failed 也按可重试处理', () => {
    const err = toProviderError(new TypeError('fetch failed'), {});
    expect(err.code).toBe('UPSTREAM_ERROR');
    expect(err.retryable).toBe(true);
  });

  it('未知业务错误仍不可重试', () => {
    const err = toProviderError({ message: '字段缺失' }, {});
    expect(err.code).toBe('UNKNOWN');
    expect(err.retryable).toBe(false);
  });
});
