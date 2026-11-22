import { describe, expect, it, beforeEach } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ConfigService } from '@nestjs/config';
import { HealthController } from '../src/modules/health/health.controller';
import {
  InfraHealthService,
  parseRedisEndpoint,
} from '../src/modules/health/infra-health.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { ProviderRegistry } from '../src/providers/provider.registry';

/**
 * 健康检查降级语义测试。
 *
 * 背景：早期版本用 @nestjs/terminus，任何一个依赖 down 就整体 503。
 * 开发期 Redis 容器还没起就被判定「服务不健康」，排查方向被带偏。
 * 现在语义改为：
 *   - 可选依赖挂 → 200 + degraded
 *   - 必需依赖挂 → 503 + error
 *
 * 这组用例锁死该语义，避免以后回退。
 */

/** 指向一个几乎不可能监听的端口，保证 Redis 探测必然失败 */
const UNREACHABLE_REDIS = 'redis://:pass@127.0.0.1:1';

interface EnvMap {
  [key: string]: string | boolean;
}

async function buildApp(env: EnvMap, dbConnected = false) {
  const moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [
      InfraHealthService,
      {
        provide: PrismaService,
        useValue: {
          isConnected: dbConnected,
          $queryRaw: async () => [{ ok: 1 }],
        },
      },
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) => env[key],
        },
      },
      {
        provide: ProviderRegistry,
        useValue: {
          listDescriptors: () => [],
          listConfigs: () => [],
          listRoutes: () => [],
        },
      },
    ],
  }).compile();

  const app: INestApplication = moduleRef.createNestApplication();
  await app.init();
  return app;
}

describe('parseRedisEndpoint', () => {
  it('解析带密码的 redis:// URL', () => {
    expect(parseRedisEndpoint('redis://:secret@127.0.0.1:6379')).toEqual({
      host: '127.0.0.1',
      port: 6379,
      password: 'secret',
    });
  });

  it('端口缺省时回落到 6379', () => {
    expect(parseRedisEndpoint('redis://localhost')).toEqual({
      host: 'localhost',
      port: 6379,
      password: '',
    });
  });

  it('非法 URL 不抛异常，回落到本地默认', () => {
    expect(parseRedisEndpoint('not-a-url')).toEqual({
      host: '127.0.0.1',
      port: 6379,
      password: '',
    });
  });
});

describe('健康检查降级语义', () => {
  let app: INestApplication;

  beforeEach(async () => {
    app = await buildApp({
      DB_REQUIRED: false,
      REDIS_REQUIRED: false,
      REDIS_URL: UNREACHABLE_REDIS,
    });
  });

  it('可选依赖全部不可用时返回 200 且 status=degraded', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('degraded');

    const checks = res.body.checks as Array<{
      name: string;
      status: string;
      required: boolean;
      message?: string;
    }>;

    const db = checks.find((c) => c.name === 'database');
    const redis = checks.find((c) => c.name === 'redis');

    expect(db?.status).toBe('down');
    expect(db?.required).toBe(false);
    expect(db?.message).toBeTruthy();

    expect(redis?.status).toBe('down');
    expect(redis?.required).toBe(false);
    expect(redis?.message).toBeTruthy();
  });

  it('健康检查不会因为可选依赖挂掉而抛 UPSTREAM_ERROR', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.body.code).toBeUndefined();
    expect(res.body.status).toBeDefined();
  });

  it('依赖全可用时 status=ok', async () => {
    const okApp = await buildApp(
      {
        DB_REQUIRED: false,
        REDIS_REQUIRED: false,
        REDIS_URL: 'redis://127.0.0.1:6379',
      },
      true,
    );
    const res = await request(okApp.getHttpServer()).get('/api/v1/health');
    // 数据库 up；Redis 取决于本机是否真在跑 6379，
    // 但无论哪种情况都不该是 error（必需依赖均未配置为 required）
    expect(res.status).toBe(200);
    expect(['ok', 'degraded']).toContain(res.body.status);

    const db = (
      res.body.checks as Array<{ name: string; status: string }>
    ).find((c) => c.name === 'database');
    expect(db?.status).toBe('up');
    await okApp.close();
  });
});

describe('必需依赖不可用', () => {
  it('DB_REQUIRED=true 且数据库不可用 → 503', async () => {
    const app = await buildApp({
      DB_REQUIRED: true,
      REDIS_REQUIRED: false,
      REDIS_URL: UNREACHABLE_REDIS,
    });

    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('error');

    const db = (
      res.body.checks as Array<{ name: string; required: boolean }>
    ).find((c) => c.name === 'database');
    expect(db?.required).toBe(true);

    await app.close();
  });
});
