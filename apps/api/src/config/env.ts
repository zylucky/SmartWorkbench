import { z } from 'zod';

/**
 * 环境变量校验。
 *
 * 原则：**启动即失败**。缺少必需配置时进程直接退出，
 * 而不是等到第一次调用上游才报错 —— 这在 8 人协作里能省掉大量排查时间。
 *
 * 必填项只有三类：
 *   1. 连不上的基础设施（数据库、Redis）
 *   2. 加解密主密钥
 *   3. 明确标注 required 的外部服务
 *
 * 其余外部服务（LLM / TTS / 视频 / 红狐）一律走「服务配置」页面，
 * 环境变量只提供本地开发默认值，缺失不阻塞启动。
 */

const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  API_PREFIX: z.string().default('/api/v1'),

  // —— 基础设施 ——
  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL 不能为空（数据库连接串）')
    .default('postgresql://shuzi:shuzi_dev_password@localhost:5432/shuzi'),
  REDIS_URL: z
    .string()
    .min(1)
    .default('redis://:shuzi_redis_pass@localhost:6379'),

  /**
   * 数据库是否必须可用。
   * 开发环境设为 false：数据库没起时后端照常启动（前端能看界面）。
   * 生产环境保持 true：数据库挂了直接退出，交给编排系统重启。
   */
  DB_REQUIRED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  /**
   * Redis 是否必须可用。
   * 默认 false：Redis 只承载渲染队列与热榜缓存，
   * 挂掉后队列降级、缓存直连上游，核心链路仍可用。
   */
  REDIS_REQUIRED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // —— 密钥主密钥 ——
  PROVIDER_MASTER_KEY: z
    .string()
    .min(1, 'PROVIDER_MASTER_KEY 不能为空（用于 AES-256-GCM 加密服务商用��）')
    .default('ZGV2LW9ubHktb25seS1rZXktMzItYnl0ZXMtMDAwMDA='),

  // —— 对象存储 ——
  STORAGE_ENDPOINT: z.string().default('http://localhost:9000'),
  STORAGE_BUCKET: z.string().default('shuzi'),
  STORAGE_ACCESS_KEY: z.string().default('shuzi'),
  STORAGE_SECRET_KEY: z.string().default('shuzi_minio_pass'),
  STORAGE_REGION: z.string().default('shuzi-local'),

  // —— 本地开发默认值（生产环境一律走配置页）——
  LLM_BASE_URL: z.string().default('https://api.deepseek.com/v1'),
  LLM_API_KEY: z.string().default(''),
  /** deepseek-chat 已于 2026-07-24 下线，现行别名是 deepseek-flash */
  LLM_MODEL: z.string().default('deepseek-flash'),

  TTS_BASE_URL: z
    .string()
    .default('https://nls-gateway-cn-shanghai.aliyuncs.com'),
  TTS_API_KEY: z.string().default(''),
  TTS_APPID: z.string().default(''),
  TTS_DEFAULT_VOICE: z.string().default('xiaoyun'),

  VIDEO_BASE_URL: z.string().default(''),
  VIDEO_API_KEY: z.string().default(''),
  VIDEO_MODEL: z.string().default('doubao-seedance-2-0-mini-260615'),
  VIDEO_RESOLUTION: z.string().default('1080p'),
  VIDEO_DEFAULT_DURATION: z.coerce.number().int().default(5),

  REDFOX_API_KEY: z.string().default(''),

  // —— 队列 ——
  RENDER_QUEUE_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  RENDER_QUEUE_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),

  // —— 本地合成（FFmpeg）——
  /**
   * ffmpeg 可执行文件路径。留空表示自动探测
   * （npm 静态包 → 系统 PATH → 常见安装目录）。
   * 这里不能给 'ffmpeg' 默认值 —— 那会跳过探测逻辑，
   * 在没配 PATH 的机器上必然找不到。
   */
  FFMPEG_PATH: z.string().default(''),
  FFPROBE_PATH: z.string().default(''),
  /** 成片工作目录（中间文件 + 产物） */
  COMPOSE_WORK_DIR: z.string().default(''),
  /** 视频编码器 */
  VIDEO_CODEC: z.string().default('libx264'),
  /** 本地素材库根目录 */
  MATERIAL_ROOT: z.string().default(''),
  /** 素材最低分辨率（宽高都要满足） */
  MATERIAL_MIN_RESOLUTION: z.coerce.number().int().default(480),

  // —— 管理端鉴权 ——
  /**
   * 初始超管账号。仅用于「库里还没有任何超管」时创建，
   * 创建后以页面配置为准，改这两个变量不会重置密码。
   * 生产环境缺失会直接启动失败（避免默认弱口令）。
   */
  SUPER_ADMIN_USERNAME: z.string().default(''),
  SUPER_ADMIN_PASSWORD: z.string().default(''),
  /** 会话空闲超时（分钟） */
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).default(120),
  /** 会话绝对有效期（小时） */
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).default(12),
  /**
   * 仅测试用：NODE_ENV=test 时守卫默认放行，
   * 置为 true 可强制走真实鉴权（鉴权自身的用例使用）。
   */
  AUTH_ENFORCE_IN_TEST: z.enum(['true', 'false']).default('false'),

  // —— CORS ——
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173,http://127.0.0.1:5173'),
});

export type Env = z.infer<typeof envSchema>;

/** 解析并校验环境变量，失败时抛出可读错误 */
export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  · ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`环境变量校验失败：\n${issues}`);
  }
  return parsed.data;
}

/** 供 ConfigModule 使用的校验函数 */
export function validateEnv(config: Record<string, unknown>): Env {
  return parseEnv(config as NodeJS.ProcessEnv);
}
