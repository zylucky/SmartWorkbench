import { describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  capabilitySchema,
  providerConfigSchema,
  providerConfigViewSchema,
  rankQuerySchema,
  worksQuerySchema,
  pipelineSchema,
  providerErrorCodeSchema,
  apiErrorSchema,
} from '../src/schema';

/**
 * 契约 schema 测试。
 *
 * 这些 schema 是前后端唯一真源 —— 一旦改了定义，两边同时受影响。
 * 所以 schema 本身必须有测试兜底。
 */
describe('capabilitySchema', () => {
  it('接受清单内的能力', () => {
    for (const c of CAPABILITIES) {
      expect(capabilitySchema.safeParse(c).success).toBe(true);
    }
  });

  it('拒绝未知能力', () => {
    expect(capabilitySchema.safeParse('not.a.capability').success).toBe(false);
  });

  it('能力清单不含重复项', () => {
    expect(new Set(CAPABILITIES).size).toBe(CAPABILITIES.length);
  });
});

describe('worksQuerySchema', () => {
  it('默认值正确', () => {
    const r = worksQuerySchema.parse({ track: '小红书' });
    expect(r.platform).toBe('shipinhao');
    expect(r.sort).toBe('comprehensive');
    expect(r.page).toBe(1);
    expect(r.pageSize).toBe(20);
  });

  it('pageSize 超过上限时报错', () => {
    expect(
      worksQuerySchema.safeParse({ track: 'x', pageSize: 999 }).success,
    ).toBe(false);
  });

  it('缺少 track 时报错', () => {
    expect(worksQuerySchema.safeParse({}).success).toBe(false);
  });

  /**
   * 回归：query string 的值永远是字符串。
   * 曾因 pageSize="3"（字符串）导致 Zod 校验全失败，
   * 视频号作品列表一直返回空列表。数字参数必须能自动转换。
   */
  it('接受 query string 形式的数字参数', () => {
    const r = worksQuerySchema.parse({
      track: '小红书',
      page: '2',
      pageSize: '30',
    });
    expect(r.page).toBe(2);
    expect(r.pageSize).toBe(30);
  });

  it('非法的数字字符串走默认值', () => {
    const r = worksQuerySchema.parse({
      track: '小红书',
      page: 'abc',
      pageSize: '',
    });
    expect(r.page).toBe(1);
    expect(r.pageSize).toBe(20);
  });

  it('数字参数仍然受上下限约束', () => {
    expect(
      worksQuerySchema.safeParse({ track: 'x', pageSize: '999' }).success,
    ).toBe(false);
    expect(worksQuerySchema.safeParse({ track: 'x', page: '0' }).success).toBe(
      false,
    );
  });
});

describe('rankQuerySchema', () => {
  it('rankDate 必须是 YYYY-MM-DD', () => {
    expect(rankQuerySchema.safeParse({ rankDate: '2026-11-21' }).success).toBe(
      true,
    );
    expect(rankQuerySchema.safeParse({ rankDate: '2026/11/21' }).success).toBe(
      false,
    );
    expect(rankQuerySchema.safeParse({ rankDate: 'invalid' }).success).toBe(
      false,
    );
  });
});

describe('providerConfigSchema', () => {
  const base = {
    id: 'cfg-1',
    providerId: 'redfox',
    name: '红狐-生产',
    encryptedSecrets: 'cipher',
    options: { baseUrl: 'https://redfox.hk' },
    enabledCapabilities: ['hotspot.ranking' as const],
    updatedAt: new Date().toISOString(),
  };

  it('接受最小合法配置', () => {
    const r = providerConfigSchema.parse(base);
    expect(r.priority).toBe(100);
    expect(r.enabled).toBe(true);
  });

  it('拒绝空的 enabledCapabilities 之外的非法能力', () => {
    expect(
      providerConfigSchema.safeParse({
        ...base,
        enabledCapabilities: ['not.real'],
      }).success,
    ).toBe(false);
  });
});

describe('providerConfigViewSchema', () => {
  it('secretMask 是 Record<string,string> 而非 string', () => {
    const r = providerConfigViewSchema.parse({
      id: 'cfg-1',
      providerId: 'redfox',
      name: '红狐',
      options: {},
      enabledCapabilities: [],
      priority: 100,
      enabled: true,
      updatedAt: new Date().toISOString(),
      secretMask: { apiKey: 'ak_****3f2a' },
      secretKeys: ['apiKey'],
    });
    expect(r.secretMask?.apiKey).toBe('ak_****3f2a');
  });
});

describe('pipelineSchema', () => {
  it('接受含 segment 的管线步骤', () => {
    const r = pipelineSchema.parse({
      id: 'p1',
      label: '测试管线',
      steps: [
        {
          id: 'script',
          capability: 'llm.chat',
          operation: 'generate_script',
          label: '生成文案',
          segment: { from: '{{ctx.topic}}', splitBy: 'sentence' },
        },
      ],
    });
    expect(r.steps[0]?.segment?.splitBy).toBe('sentence');
    expect(r.steps[0]?.depends).toEqual([]);
  });

  it('拒绝空步骤数组', () => {
    expect(
      pipelineSchema.safeParse({ id: 'p', label: 'x', steps: [] }).success,
    ).toBe(false);
  });
});

describe('apiErrorSchema', () => {
  it('接受标准错误体', () => {
    const r = apiErrorSchema.parse({
      code: 'QUOTA_EXHAUSTED',
      message: '额度用尽',
      requestId: 'req-1',
    });
    expect(r.code).toBe('QUOTA_EXHAUSTED');
  });

  it('拒绝未知错误码', () => {
    expect(
      apiErrorSchema.safeParse({ code: 'WHATEVER', message: 'x' }).success,
    ).toBe(false);
  });

  it('错误码清单可枚举', () => {
    // Zod 4 不再暴露 schema.options，改用行为断言：
    // 每个声明的错误码都能通过校验
    for (const code of [
      'CONFIG_MISSING',
      'AUTH_FAILED',
      'QUOTA_EXHAUSTED',
      'RATE_LIMITED',
      'UPSTREAM_ERROR',
      'TIMEOUT',
      'INVALID_ARGUMENT',
      'NOT_FOUND',
      'UNKNOWN',
    ] as const) {
      expect(providerErrorCodeSchema.safeParse(code).success).toBe(true);
    }
  });
});
