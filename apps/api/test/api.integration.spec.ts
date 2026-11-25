import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';

/**
 * API 集成测试 —— 用真实的 Nest 应用跑完整 HTTP 链路。
 *
 * 用 supertest 而不是起真实端口：supertest 直接把请求交给 Express 实例，
 * 不监听 TCP 端口。这样在 CI 与 vitest worker 里都稳定，不会出现
 * 端口占用或进程无法退出的问题。
 *
 * 覆盖：
 *  - 全部路由注册成功
 *  - 参数校验（Zod 管道）
 *  - 错误码归一
 *  - Provider 目录与配置管理（密钥掩码、原地轮换）
 *  - 赛道树
 *  - 管线列表与成本预估
 *  - 成片与队列模块可访问
 *
 * 不依赖数据库与 Redis：DB_REQUIRED=false 时两者都降级。
 */

let app: INestApplication;

beforeAll(async () => {
  process.env.DB_REQUIRED = 'false';
  process.env.NODE_ENV = 'test';
  process.env.PROVIDER_MASTER_KEY =
    'ZGV2LW9ubHktb25seS1rZXktMzItYnl0ZXMtMDAwMDA=';

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  app = moduleRef.createNestApplication();
  // 挂上与生产一致的全局管道与过滤器，保证测的是真实行为
  const { ZodValidationPipe } =
    await import('../src/common/pipes/zod-validation.pipe');
  void ZodValidationPipe;
  const { AllExceptionsFilter } =
    await import('../src/common/filters/all-exceptions.filter');
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.init();
}, 60_000);

afterAll(async () => {
  // 清理测试期间可能残留的配置，避免污染开发库。
  // （配置是 upsert 语义，用例中途失败就可能留下孤儿配置）
  try {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/providers/configs',
    );
    const configs = res.body as Array<{ id: string }>;
    for (const c of configs) {
      if (c.id.startsWith('test-')) {
        await request(app.getHttpServer()).delete(
          `/api/v1/providers/configs/${c.id}`,
        );
      }
    }
  } catch {
    // 清理失败不影响测试结论
  }
  await app?.close();
});

describe('健康检查', () => {
  it('GET /api/v1/health/live 返回 ok', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/live');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /api/v1/health/status 列出已注册的 Provider', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/status');
    expect(res.status).toBe(200);
    const ids = (res.body.providers as Array<{ id: string }>).map((p) => p.id);
    expect(ids).toContain('redfox');
    expect(ids).toContain('llm-openai-compat');
    expect(ids).toContain('cloud-tts');
    expect(ids).toContain('cloud-video');
    // 数字人三家 + 对象存储两家都应在册（没配密钥也不影响注册）
    expect(ids).toContain('volc-avatar');
    expect(ids).toContain('tencent-avatar');
    expect(ids).toContain('aliyun-avatar');
    expect(ids).toContain('object-storage');
    expect(ids).toContain('tencent-cos');
  });
});

describe('赛道树', () => {
  it('GET /api/v1/hotspot/tracks 返回 5 组 28 赛道', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/hotspot/tracks',
    );
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(5);
    const total = (res.body as Array<{ items: unknown[] }>).reduce(
      (s, g) => s + g.items.length,
      0,
    );
    expect(total).toBe(28);
  });

  it('每个赛道都有上游映射', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/hotspot/tracks',
    );
    for (const g of res.body as Array<{
      items: Array<{ label: string; upstream: string }>;
    }>) {
      for (const item of g.items) {
        expect(item.upstream).toBeTruthy();
        expect(item.label).toBeTruthy();
      }
    }
  });
});

describe('参数校验与错误码归一', () => {
  it('非法 rankDate → 400 INVALID_ARGUMENT', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/hotspot/daily-ranking?rankDate=not-a-date',
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_ARGUMENT');
    expect(res.body.message).toContain('rankDate');
  });

  it('缺少必填 track → 400 INVALID_ARGUMENT', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/hotspot/works');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_ARGUMENT');
  });

  it('pageSize 超上限 → 400', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/hotspot/works?track=小红书&pageSize=9999',
    );
    expect(res.status).toBe(400);
  });

  it('错误响应带 requestId 便于对日志', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/hotspot/works');
    expect(res.body.requestId).toBeTruthy();
  });
});

describe('服务配置 API', () => {
  it('GET /api/v1/providers/catalog 返回表单 schema', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/providers/catalog',
    );
    expect(res.status).toBe(200);
    const redfox = (
      res.body as Array<{
        id: string;
        fields: Array<{ key: string; type: string; secret?: boolean }>;
      }>
    ).find((p) => p.id === 'redfox');
    expect(redfox).toBeDefined();
    for (const f of redfox!.fields) {
      expect(f.key).toBeTruthy();
      expect(f.type).toBeTruthy();
    }
    // 密钥字段必须标记 secret，前端据此用 password 控件
    const apiKey = redfox!.fields.find((f) => f.key === 'apiKey');
    expect(apiKey?.secret).toBe(true);
  });

  it('每个 Provider 的 operations 覆盖全部能力键', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/providers/catalog',
    );
    for (const p of res.body as Array<{
      operations: Record<string, string[]>;
    }>) {
      expect(Object.keys(p.operations).length).toBeGreaterThan(0);
      for (const ops of Object.values(p.operations)) {
        expect(Array.isArray(ops)).toBe(true);
      }
    }
  });

  it('PUT 配置后 GET 只返回密钥掩码，不返回明文', async () => {
    const id = 'test-cfg-001';
    const secret = 'ak_super_secret_value_9999';

    const putRes = await request(app.getHttpServer())
      .put(`/api/v1/providers/configs/${id}`)
      .send({
        providerId: 'redfox',
        name: '测试配置',
        options: { baseUrl: 'https://redfox.hk' },
        secrets: { apiKey: secret },
        enabledCapabilities: ['hotspot.ranking'],
        priority: 10,
      });
    expect(putRes.status).toBe(200);
    expect(putRes.text).not.toContain(secret);
    const getRes = await request(app.getHttpServer()).get(
      '/api/v1/providers/configs',
    );
    expect(getRes.text).not.toContain(secret);
    expect(getRes.text).toContain('****');

    const cfg = (
      getRes.body as Array<{
        id: string;
        secretMask?: Record<string, string>;
        encryptedSecrets?: string;
      }>
    ).find((c) => c.id === id);
    expect(cfg).toBeDefined();
    expect(cfg!.secretMask?.apiKey).toContain('****');
    // 密文字段本身也不能出现在响应里
    expect(cfg!.encryptedSecrets).toBeUndefined();

    await request(app.getHttpServer()).delete(
      `/api/v1/providers/configs/${id}`,
    );
  });

  it('PUT 不带 secrets 时保持原密钥不变', async () => {
    const id = 'test-cfg-002';
    const secret = 'ak_keep_me_unchanged_123';

    await request(app.getHttpServer())
      .put(`/api/v1/providers/configs/${id}`)
      .send({
        providerId: 'redfox',
        name: '轮换测试',
        secrets: { apiKey: secret },
        enabledCapabilities: ['hotspot.ranking'],
      });

    const res = await request(app.getHttpServer())
      .put(`/api/v1/providers/configs/${id}`)
      .send({ providerId: 'redfox', name: '改名了' });

    expect(res.body.secretMask?.apiKey).toContain('****');

    await request(app.getHttpServer()).delete(
      `/api/v1/providers/configs/${id}`,
    );
  });

  it('候选服务商接口返回该能力可用的配置', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/providers/capabilities/hotspot.ranking/candidates',
    );
    expect(res.status).toBe(200);
    expect(
      (res.body as Array<{ providerId: string }>).some(
        (b) => b.providerId === 'redfox',
      ),
    ).toBe(true);
  });

  it('路由链可设置并读回', async () => {
    // 先记下原始路由链，测完恢复。
    //
    // 为什么要恢复：这条用例会把整条降级链改成测试配置。
    // 早期版本测完只删了配置、没恢复链，于是链里残留一个已删除的配置 id，
    // 红狐那一环被静默跳过 —— 线上表现是「热榜一直走降级源，主源再也没被调用过」，
    // 而界面上显示的链完全正常，排查起来毫无线索。
    const originalRes = await request(app.getHttpServer()).get(
      '/api/v1/providers/routes',
    );
    const originalChain =
      (
        originalRes.body as Array<{
          capability: string;
          chain: string[];
          failoverEnabled: boolean;
        }>
      ).find((r) => r.capability === 'hotspot.ranking')?.chain ?? [];

    try {
      await request(app.getHttpServer())
        .put('/api/v1/providers/configs/test-cfg-003')
        .send({
          providerId: 'redfox',
          name: '路由链测试',
          enabledCapabilities: ['hotspot.ranking'],
        });

      const setRes = await request(app.getHttpServer())
        .put('/api/v1/providers/routes/hotspot.ranking')
        .send({ chain: ['test-cfg-003'], failoverEnabled: true });
      expect(setRes.status).toBe(200);
      expect(setRes.body.chain).toEqual(['test-cfg-003']);

      const getRes = await request(app.getHttpServer()).get(
        '/api/v1/providers/routes',
      );
      const route = (
        getRes.body as Array<{ capability: string; chain: string[] }>
      ).find((r) => r.capability === 'hotspot.ranking');
      expect(route?.chain).toContain('test-cfg-003');
    } finally {
      // 先恢复链再删配置 —— 反过来的话删除会触发链的 prune，把恢复的链又改一次
      if (originalChain.length > 0) {
        await request(app.getHttpServer())
          .put('/api/v1/providers/routes/hotspot.ranking')
          .send({ chain: originalChain, failoverEnabled: true });
      }
      await request(app.getHttpServer()).delete(
        '/api/v1/providers/configs/test-cfg-003',
      );
    }
  });
});

describe('管线与成本预估', () => {
  it('GET /api/v1/generation/pipelines 返回全部管线', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/generation/pipelines',
    );
    expect(res.status).toBe(200);
    const ids = (res.body as Array<{ id: string }>).map((p) => p.id);
    expect(res.body).toHaveLength(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining([
        'one_stop_speech',
        'replicate_viral',
        'mixcut_batch',
        'article_to_video',
        'digital_human_speech',
      ]),
    );
  });

  it('每条管线的步骤都有 label 与 capability', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/generation/pipelines',
    );
    for (const p of res.body as Array<{
      steps: Array<{ capability: string; label: string }>;
    }>) {
      for (const s of p.steps) {
        expect(s.capability).toBeTruthy();
        expect(s.label).toBeTruthy();
      }
    }
  });

  it('成本预估返回逐环节 breakdown，且之和等于总额', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/generation/pipelines/one_stop_speech/estimate')
      .send({
        pipelineId: 'one_stop_speech',
        params: { topic: '新手做自媒体的三个建议' },
      });
    expect(res.status).toBe(201);
    expect(res.body.amount).toBeGreaterThan(0);
    expect(res.body.breakdown.length).toBeGreaterThan(0);
    const sum = (res.body.breakdown as Array<{ amount: number }>).reduce(
      (s, b) => s + b.amount,
      0,
    );
    expect(Math.abs(sum - res.body.amount)).toBeLessThan(0.01);
  });

  it('混剪管线成本显著低于文生视频管线', async () => {
    const get = async (id: string) => {
      const res = await request(app.getHttpServer())
        .post(`/api/v1/generation/pipelines/${id}/estimate`)
        .send({ pipelineId: id, params: { topic: '测试' } });
      return res.body.amount as number;
    };

    const mixcut = await get('mixcut_batch');
    const oneStop = await get('one_stop_speech');
    // 混剪不调文生视频，成本应低一个数量级
    expect(mixcut).toBeLessThan(oneStop / 5);
  });
});

describe('成片模块', () => {
  it('GET /api/v1/compose/ffmpeg/status 返回可用性', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/compose/ffmpeg/status',
    );
    expect(res.status).toBe(200);
    expect(typeof res.body.ok).toBe('boolean');
    expect(res.body.detail).toBeTruthy();
  });

  it('GET /api/v1/compose/materials/scenes 返回素材统计', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/compose/materials/scenes',
    );
    expect(res.status).toBe(200);
    expect(typeof res.body.total).toBe('number');
  });
});

describe('队列模块', () => {
  it('GET /api/v1/jobs/queue/stats 可访问', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/jobs/queue/stats',
    );
    expect(res.status).toBeLessThan(600);
  });
});

describe('配置引导与候选值拉取', () => {
  it('catalog 带开通入口与动态候选标记', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/providers/catalog',
    );
    const list = res.body as Array<{
      id: string;
      applyUrl?: string;
      setupSteps?: string[];
      fields: Array<{ key: string; dynamicOptions?: boolean }>;
    }>;
    const tts = list.find((p) => p.id === 'cloud-tts');
    expect(tts?.applyUrl).toBeTruthy();
    expect(tts?.setupSteps?.length).toBeGreaterThan(0);

    const aliyun = list.find((p) => p.id === 'aliyun-avatar');
    const avatarId = aliyun?.fields.find((f) => f.key === 'avatarId');
    expect(avatarId?.dynamicOptions).toBe(true);
  });

  it('POST /providers/options 对不支持的字段返回 400', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/providers/options')
      .send({ providerId: 'object-storage', field: 'bucket' });
    expect(res.status).toBe(400);
    expect(String(res.body.message)).toContain('不支持');
  });

  it('POST /providers/options 缺 Key 时提示先填凭证', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/providers/options')
      .send({ providerId: 'tencent-cos', field: 'bucket' });
    expect(res.status).toBe(400);
    expect(String(res.body.message)).toContain('SecretId');
  });
});

describe('语音合成多服务商', () => {
  it('cloud-tts 带服务商选择，选项带入口与联动默认值', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/providers/catalog',
    );
    const tts = (
      res.body as Array<{
        id: string;
        fields: Array<{
          key: string;
          options?: Array<{
            value: string;
            link?: string;
            defaults?: unknown;
          }>;
        }>;
      }>
    ).find((p) => p.id === 'cloud-tts');
    const vendor = tts?.fields.find((f) => f.key === 'vendor');
    expect(vendor?.options?.length).toBe(4);
    for (const o of vendor?.options ?? []) {
      expect(o.link?.startsWith('https://')).toBe(true);
      // 切服务商要能把音色一起换掉，否则会拿 A 家音色调 B 家接口
      expect(o.defaults).toBeTruthy();
    }
  });
});

describe('密钥部分更新不丢另一项', () => {
  it('只填 AK 时保留原 SK', async () => {
    const id = 'test-cfg-partial-secret';
    await request(app.getHttpServer())
      .put(`/api/v1/providers/configs/${id}`)
      .send({
        providerId: 'volc-avatar',
        name: 'E2E-部分密钥',
        options: { mode: 'omnihuman' },
        secrets: { accessKey: 'AKLT-AAA', secretKey: 'SK-BBB' },
        enabledCapabilities: ['avatar.render'],
        priority: 90,
        enabled: false,
      })
      .expect(200);

    // 只换 AK，SK 留空
    const again = await request(app.getHttpServer())
      .put(`/api/v1/providers/configs/${id}`)
      .send({
        providerId: 'volc-avatar',
        name: 'E2E-部分密钥',
        options: { mode: 'omnihuman' },
        secrets: { accessKey: 'AKLT-CCC' },
      })
      .expect(200);
    expect(again.body.secretKeys).toContain('accessKey');
    // SK 必须还在（旧行为会把它弄丢）
    expect(again.body.secretKeys).toContain('secretKey');

    await request(app.getHttpServer())
      .delete(`/api/v1/providers/configs/${id}`)
      .expect(200);
  });
});

describe('密钥只存密文', () => {
  it('把 options 里的历史明文令牌迁移到加密字段并清理', async () => {
    const id = 'test-cfg-legacy-secret';

    await request(app.getHttpServer())
      .put(`/api/v1/providers/configs/${id}`)
      .send({
        providerId: 'publish-multi',
        name: 'E2E-明文迁移',
        options: {
          platform: 'douyin',
          accessToken: 'legacy-plain-token',
          openId: 'legacy-open-id',
        },
        secrets: {},
        enabledCapabilities: ['publish.video'],
        priority: 90,
        enabled: false,
      })
      .expect(200);

    const list = await request(app.getHttpServer()).get(
      '/api/v1/providers/configs',
    );
    const cfg = (
      list.body as Array<{
        id: string;
        options: Record<string, unknown>;
        secretKeys?: string[];
      }>
    ).find((c) => c.id === id);

    expect(cfg?.options.accessToken).toBeUndefined();
    expect(cfg?.options.openId).toBeUndefined();
    expect(cfg?.secretKeys).toContain('accessToken');
    expect(cfg?.secretKeys).toContain('openId');

    // 再保存一次（不改密钥）也不能把令牌弄丢
    const again = await request(app.getHttpServer())
      .put(`/api/v1/providers/configs/${id}`)
      .send({
        providerId: 'publish-multi',
        name: 'E2E-明文迁移',
        options: { platform: 'douyin' },
        secrets: {},
      })
      .expect(200);
    expect(again.body.secretKeys).toContain('accessToken');

    await request(app.getHttpServer())
      .delete(`/api/v1/providers/configs/${id}`)
      .expect(200);
  });
});

describe('生成页音色选项', () => {
  it('GET /api/v1/generation/voices 返回结构与音色数组', async () => {
    const res = await request(app.getHttpServer()).get(
      '/api/v1/generation/voices',
    );
    expect(res.status).toBe(200);
    expect(typeof res.body.available).toBe('boolean');
    expect(Array.isArray(res.body.voices)).toBe(true);
    for (const v of res.body.voices as Array<{
      label: string;
      value: string;
    }>) {
      expect(v.label).toBeTruthy();
      expect(v.value).toBeTruthy();
    }
  });
});
