import { defineConfig, env } from 'prisma/config';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * Prisma 配置（Prisma 6.19+ 推荐方式，取代 package.json#prisma 字段）。
 *
 * seed 命令在这里声明，不再写在 package.json 里 ——
 * package.json#prisma 会在 Prisma 7 被移除。
 *
 * ## 为什么这里要手动加载 .env
 *
 * Prisma 6 起不再自动读取 .env（Prisma 7 会彻底移除该行为），
 * 而本项目的 .env 在**仓库根**，命令却从 apps/api 执行 ——
 * 直接 `env('DATABASE_URL')` 会报「Missing required environment variable」。
 *
 * 这里显式向上查找仓库根的 .env 并加载，
 * 保证从任意目录执行 pnpm db:migrate 都能连上同一个库。
 */

/** 从当前目录向上找 .env（最多 5 层） */
function findEnvFile(): string | undefined {
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    const candidate = resolve(dir, '.env');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

const envFile = findEnvFile();
if (envFile) {
  // Node 20.12+ 提供 process.loadEnvFile。
  // 已存在的环境变量不会被覆盖（命令行传入的优先级更高）。
  process.loadEnvFile(envFile);
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
