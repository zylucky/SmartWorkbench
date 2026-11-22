import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma 客户端封装。
 *
 * 降级策略：
 *   开发环境（DB_REQUIRED=false）—— 数据库连不上时**不阻断启动**，
 *   只打警告。理由：本地经常是「先看前端界面，后起数据库」的工作流，
 *   让整个后端因为数据库挂了就起不来，体验很差。
 *   生产环境（DB_REQUIRED=true）—— 数据库连不上直接抛错，
 *   让容器进入 CrashLoop，交给编排系统重启。生产环境必须 fail fast。
 */
@Injectable()
export class PrismaService extends PrismaClient {
  private readonly logger = new Logger(PrismaService.name);
  private connected = false;

  constructor(config: ConfigService) {
    super({
      log:
        process.env.NODE_ENV === 'development'
          ? [
              { emit: 'event', level: 'warn' },
              { emit: 'event', level: 'error' },
            ]
          : [{ emit: 'event', level: 'error' }],
      // 数据库不可达时快速失败，不要卡住请求。
      // Prisma 默认的连接重试会让每个写操作阻塞十几秒，
      // 这里用 connect_timeout 压到 3 秒，配合 DB_REQUIRED 的降级逻辑。
      datasources: {
        db: {
          url: withConnectTimeout(config.get<string>('DATABASE_URL') ?? ''),
        },
      },
    });
    // ConfigModule 的 validate 可能返回 boolean，也可能返回原始字符串
    // （取决于配置是从 process.env 读的还是从 .env 文件读的）。
    // 两种都处理，避免因为类型不一致导致降级逻辑失效。
    const raw = config.get<unknown>('DB_REQUIRED');
    this.dbRequired =
      raw === true || raw === 'true' || raw === '1' || raw === 1;
  }

  private readonly dbRequired: boolean;

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      this.connected = true;
      this.logger.log('数据库已连接');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (this.dbRequired) {
        this.logger.error(`数据库连接失败，服务无法启动: ${msg}`);
        throw e;
      }
      this.connected = false;
      this.logger.warn(
        `数据库连接失败，已降级启动（开发模式）。相关接口会返回错误，直到数据库可用: ${msg}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('数据库连接已关闭');
  }
  /** 当前是否已连上数据库（健康检查用） */
  get isConnected(): boolean {
    return this.connected;
  }

  /** 带连接检查的查询包装：未连接时抛出可读错误 */
  async guarded<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.connected) {
      throw new Error('数据库未连接，请先启动基础设施：pnpm infra:up');
    }
    return fn();
  }
}

/**
 * 给连接串加上 connect_timeout。
 *
 * Postgres 的连接参数通过 URL query 传：`?connect_timeout=3`（单位秒）。
 * 不加的话 Prisma 默认会重试很久，数据库不可达时每个请求都卡十几秒。
 */
function withConnectTimeout(url: string): string {
  if (!url) return url;
  const sep = url.includes('?') ? '&' : '?';
  if (url.includes('connect_timeout=')) return url;
  return `${url}${sep}connect_timeout=3`;
}
