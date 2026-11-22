import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InvokeContext, ProviderConfig } from '@shuzi/contracts';
import { RedFoxProvider } from '../src/modules/hotspot/redfox.provider';

/**
 * 红狐错误分类的回归测试。
 *
 * ## 背景：降级链曾经在真实故障中完全失效
 *
 * 红狐**上游自己挂掉时也返回业务错误码**（HTTP 200 + `code≠2000`），
 * 而早期代码把「业务失败」一律标成 `retryable=false`。
 * 结果是整个故障期间降级链一次都没走 ——
 * 实测 133 次主源失败只触发了 1 次降级，用户看到的就是「降级机制形同虚设」。
 *
 * 这两个用例锁住修复后的行为：故障类错误必须可重试（能降级），
 * 参数类错误仍不可重试（重试没意义，白等）。
 */

function makeCtx(): InvokeContext & { config: ProviderConfig } {
  return {
    requestId: 'test-req',
    userId: 'test-user',
    config: {
      id: 'cfg-redfox',
      providerId: 'redfox',
      name: '测试',
      encryptedSecrets: '',
      options: { baseUrl: 'https://redfox.example', apiKey: 'test-key' },
      enabledCapabilities: ['hotspot.ranking'],
      priority: 10,
      enabled: true,
      updatedAt: new Date().toISOString(),
    },
  };
}

/** 让 fetch 返回指定 JSON body（HTTP 200） */
function stubJson(body: unknown): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RedFoxProvider 错误分类', () => {
  it('上游故障表现的业务错误 → retryable=true（能触发降级）', async () => {
    // 这是红狐真实返回的样子：HTTP 200，body 里说「请求异常」
    stubJson({
      code: 4001,
      msg: '请求异常，请仔细检查填写的参数是否有误',
    });

    const provider = new RedFoxProvider();
    await expect(
      provider.invoke('dyDailyHot', { type: '全部' }, makeCtx()),
    ).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
      retryable: true,
    });
  });

  it('明确的参数类错误 → retryable=false（重试没意义）', async () => {
    stubJson({ code: 4002, msg: '参数 track 不合法' });

    const provider = new RedFoxProvider();
    await expect(
      provider.invoke('dyDailyHot', { type: '不存在的赛道' }, makeCtx()),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      retryable: false,
    });
  });

  it('积分不足 → QUOTA_EXHAUSTED 且可重试（走降级源）', async () => {
    // 红狐的「积分不足」码是 3210 / 3201（见 redfox-normalize.ts）
    stubJson({ code: 3210, msg: '积分不足', data: { cashierUrl: '' } });

    const provider = new RedFoxProvider();
    await expect(
      provider.invoke('dyDailyHot', { type: '全部' }, makeCtx()),
    ).rejects.toMatchObject({
      code: 'QUOTA_EXHAUSTED',
      retryable: true,
    });
  });

  it('HTTP 5xx → UPSTREAM_ERROR 且可重试', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Bad Gateway', { status: 502 })),
    );

    const provider = new RedFoxProvider();
    await expect(
      provider.invoke('dyDailyHot', { type: '全部' }, makeCtx()),
    ).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
      retryable: true,
    });
  });
});
