import { describe, expect, it } from 'vitest';
import {
  BaseProvider,
  ProviderError,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
} from '@shuzi/contracts';
import { ProviderRegistry } from '../src/providers/provider.registry';
import { type SecretStore } from '../src/providers/secret.store';

/**
 * Provider Registry 路由降级测试。
 *
 * 这是全平台最关键的逻辑：
 *   - 路由链要按优先级顺序尝试
 *   - 只有可重试错误才降级
 *   - 参数/配置类错误必须直接抛给用户（无意义重试只会烧额度）
 */

// —— 测试替身 ——

class FakeSecretStore {
  decrypt(): Record<string, string> {
    return {};
  }
  encrypt(s: Record<string, string>): string {
    return JSON.stringify(s);
  }
}

class TestProvider extends BaseProvider {
  readonly descriptor: ProviderDescriptor = {
    id: 'test',
    label: '测试',
    vendor: 'test',
    capabilities: ['llm.chat'],
    operations: {
      'hotspot.ranking': [],
      'hotspot.works': [],
      'hotspot.categories': [],
      'content.extract': [],
      'content.rewrite': [],
      'llm.chat': ['gen'],
      'tts.synthesize': [],
      'tts.clone': [],
      'asr.transcribe': [],
      'image.generate': [],
      'video.generate': [],
      'avatar.render': [],
      'video.compose': [],
      'publish.video': [],
      'storage.upload': [],
    },
    fields: [],
  };

  /** 按调用次序返回预置结果；抛错则表示调用失败 */
  constructor(
    private readonly behaviors: Array<
      { ok: true; value: unknown } | { ok: false; error: unknown }
    >,
  ) {
    super();
  }

  private cursor = 0;

  async invoke(
    _operation: string,
    _input: unknown,
    _ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    const b = this.behaviors[this.cursor];
    this.cursor += 1;
    if (!b) throw new Error('没有预置行为');
    if (b.ok) return b.value;
    throw b.error;
  }
}

function makeRegistry(): {
  registry: ProviderRegistry;
  secrets: FakeSecretStore;
} {
  const secrets = new FakeSecretStore();
  const store = {
    loadAll: async () => [],
    loadRoutes: async () => [],
    save: async () => undefined,
    delete: async () => undefined,
    saveRoute: async () => undefined,
  };
  // 审计是旁路（fire-and-forget），测试里给个空实现即可 ——
  // 路由与降级的断言不依赖它
  const audit = {
    record: () => undefined,
    aggregate24h: async () => new Map(),
    lastCallPerConfig: async () => new Map(),
    costReport: async () => ({
      range: { from: '', to: '', days: 7 },
      total: { amount: 0, calls: 0, failed: 0 },
      byProvider: [],
      byCapability: [],
      byDay: [],
    }),
  };

  const registry = new ProviderRegistry(
    secrets as unknown as SecretStore,
    store as never,
    audit as never,
  );
  return { registry, secrets };
}

const ctx: InvokeContext = { requestId: 'test', userId: 'tester' };

function cfg(
  id: string,
  overrides: Partial<ProviderConfig> = {},
): ProviderConfig {
  return {
    id,
    providerId: 'test',
    name: id,
    encryptedSecrets: '{}',
    options: {},
    enabledCapabilities: ['llm.chat'],
    priority: 100,
    enabled: true,
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

// —— 测试 ——

describe('ProviderRegistry 路由降级', () => {
  it('未配置任何服务商时抛 CONFIG_MISSING', async () => {
    const { registry } = makeRegistry();
    await expect(
      registry.invoke('llm.chat', 'gen', {}, ctx),
      // 文案里带能力中文名，方便用户直接看懂缺什么
    ).rejects.toThrowError(/「通用生成」能力尚未配置服务商/);
  });

  it('命中路由链的第一个可用配置', async () => {
    const { registry } = makeRegistry();
    registry.register(new TestProvider([{ ok: true, value: 'A' }]));
    await registry.upsertConfig(cfg('c1', { priority: 10 }));
    await registry.upsertConfig(cfg('c2', { priority: 20 }));
    await registry.setRoute({
      capability: 'llm.chat',
      chain: ['c1', 'c2'],
      failoverEnabled: true,
    });

    const res = await registry.invoke('llm.chat', 'gen', {}, ctx);
    expect(res).toBe('A');
  });

  it('可重试错误（429）自动降级到链上的下一个', async () => {
    const { registry } = makeRegistry();
    registry.register(
      new TestProvider([
        { ok: false, error: { status: 429, message: '限流' } },
        { ok: true, value: '备用成功' },
      ]),
    );
    await registry.upsertConfig(cfg('c1'));
    await registry.upsertConfig(cfg('c2'));
    await registry.setRoute({
      capability: 'llm.chat',
      chain: ['c1', 'c2'],
      failoverEnabled: true,
    });

    const res = await registry.invoke('llm.chat', 'gen', {}, ctx);
    expect(res).toBe('备用成功');
  });

  it('不可重试错误（400 参数错）直接抛出，不降级', async () => {
    const { registry } = makeRegistry();
    const provider = new TestProvider([
      { ok: false, error: { status: 400, message: '参数错误' } },
      { ok: true, value: '不应被调用' },
    ]);
    registry.register(provider);
    await registry.upsertConfig(cfg('c1'));
    await registry.upsertConfig(cfg('c2'));
    await registry.setRoute({
      capability: 'llm.chat',
      chain: ['c1', 'c2'],
      failoverEnabled: true,
    });

    await expect(
      registry.invoke('llm.chat', 'gen', {}, ctx),
    ).rejects.toThrowError(/参数错误/);

    // 第二个配置不应被调用
    expect(provider['cursor' as keyof typeof provider]).toBe(1);
  });

  it('显式指定 providerConfigId 时只走那一个', async () => {
    const { registry } = makeRegistry();
    registry.register(
      new TestProvider([
        { ok: false, error: { status: 429, message: '限流' } },
        { ok: true, value: '不应被调用' },
      ]),
    );
    await registry.upsertConfig(cfg('c1'));
    await registry.upsertConfig(cfg('c2'));
    await registry.setRoute({
      capability: 'llm.chat',
      chain: ['c1', 'c2'],
      failoverEnabled: true,
    });

    await expect(
      registry.invoke(
        'llm.chat',
        'gen',
        {},
        { ...ctx, providerConfigId: 'c1' },
      ),
    ).rejects.toThrowError(/限流/);
  });

  it('未配路由链时回退到按优先级排序的启用配置', async () => {
    const { registry } = makeRegistry();
    registry.register(new TestProvider([{ ok: true, value: '优先的' }]));
    await registry.upsertConfig(cfg('low', { priority: 50 }));
    await registry.upsertConfig(cfg('high', { priority: 10 }));

    const res = await registry.invoke('llm.chat', 'gen', {}, ctx);
    expect(res).toBe('优先的');
  });

  it('调用成功后把该配置标记为健康', async () => {
    const { registry } = makeRegistry();
    registry.register(new TestProvider([{ ok: true, value: 'ok' }]));
    await registry.upsertConfig(cfg('c1'));

    await registry.invoke('llm.chat', 'gen', {}, ctx);

    const conf = registry.getConfig('c1');
    expect(conf?.health?.ok).toBe(true);
    expect(conf?.health?.consecutiveFailures).toBe(0);
  });

  it('调用失败后累计连续失败次数', async () => {
    const { registry } = makeRegistry();
    registry.register(
      new TestProvider([
        { ok: false, error: { status: 500, message: '崩了' } },
        { ok: false, error: { status: 500, message: '崩了' } },
      ]),
    );
    await registry.upsertConfig(cfg('c1'));

    await registry.invoke('llm.chat', 'gen', {}, ctx).catch(() => undefined);

    const conf = registry.getConfig('c1');
    expect(conf?.health?.ok).toBe(false);
    expect(conf?.health?.consecutiveFailures).toBe(1);
  });

  it('ProviderError 原样透出，不被二次包装', async () => {
    const { registry } = makeRegistry();
    registry.register(
      new TestProvider([
        {
          ok: false,
          error: new ProviderError(
            'QUOTA_EXHAUSTED',
            '积分不足',
            'test',
            'llm.chat',
            true,
          ),
        },
      ]),
    );
    await registry.upsertConfig(cfg('c1'));

    await expect(
      registry.invoke('llm.chat', 'gen', {}, ctx),
    ).rejects.toThrowError(/积分不足/);
  });
});
