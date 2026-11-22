import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import net from 'node:net';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * 基础设施探活。
 *
 * 设计要点：
 * 1. **区分「必需」与「可选」依赖。**
 *    数据库在生产是必需（DB_REQUIRED=true），Redis 可选（渲染队列降级后仍可同步出片）。
 *    只有必需依赖挂掉才算整体不健康；可选依赖挂掉只标记 degraded。
 *    这一点很关键 —— 早期版本用 nestjs/terminus，任何一项 down 就整体 503，
 *    开发期 Redis 还没起就被判定「服务不健康」，排查方向被带偏。
 * 2. **探测要轻量。** Redis 用 RESP 的 `PING` 而不是新建 ioredis 连接，
 *    避免每次健康检查都产生一条长连接。
 */
export interface DependencyStatus {
  /** 依赖名，如 database / redis */
  name: string;
  status: 'up' | 'down';
  /** 是否为必需依赖。必需依赖 down 会让整体健康检查返回 503 */
  required: boolean;
  /** 探测耗时（毫秒） */
  latencyMs?: number;
  /** 失败原因 / 降级说明 */
  message?: string;
}

@Injectable()
export class InfraHealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** 并行探测所有依赖 */
  async checkAll(): Promise<DependencyStatus[]> {
    const [database, redis] = await Promise.all([
      this.checkDatabase(),
      this.checkRedis(),
    ]);
    return [database, redis];
  }

  /**
   * 数据库探活。
   * Prisma 连接失败时 $queryRaw 会走内部重试，可能阻塞十几秒，
   * 这里用 3 秒超时兜底，避免健康检查接口被拖死。
   */
  private async checkDatabase(): Promise<DependencyStatus> {
    const required = this.isRequired('DB_REQUIRED');

    if (!this.prisma.isConnected) {
      return {
        name: 'database',
        status: 'down',
        required,
        message: '数据库未连接（开发模式允许降级，相关接口暂不可用）',
      };
    }

    const started = Date.now();
    try {
      // 超时给到 8 秒：冷启动时 Prisma 首次建连 + 连接池初始化可能要好几秒，
      // 3 秒会在「数据库其实完全正常」时误报 down。
      await withTimeout(this.prisma.$queryRaw`SELECT 1`, 8000);
      return {
        name: 'database',
        status: 'up',
        required,
        latencyMs: Date.now() - started,
      };
    } catch (e) {
      return {
        name: 'database',
        status: 'down',
        required,
        latencyMs: Date.now() - started,
        message: `数据库探活失败: ${errorMessage(e)}`,
      };
    }
  }

  /**
   * Redis 探活。
   * 用 TCP + RESP `PING` 探测，不新建 ioredis 长连接。
   * - 连不上 → down
   * - 连上但鉴权失败 → down（队列用不了）
   */
  private async checkRedis(): Promise<DependencyStatus> {
    const required = this.isRequired('REDIS_REQUIRED');
    const url = this.config.get<string>('REDIS_URL') ?? '';
    const { host, port, password } = parseRedisEndpoint(url);

    const probe = await probeRedisPing(host, port, password, 2000);
    if (!probe.ok) {
      return {
        name: 'redis',
        status: 'down',
        required,
        latencyMs: probe.latencyMs,
        message: probe.message ?? 'Redis 未连接（渲染队列与缓存暂不可用）',
      };
    }
    return {
      name: 'redis',
      status: 'up',
      required,
      latencyMs: probe.latencyMs,
    };
  }

  /**
   * 读取布尔型环境变量。
   * ConfigModule 校验后可能是 boolean，也可能是原始字符串（取决于来源），两种都处理。
   */
  private isRequired(key: string): boolean {
    const raw = this.config.get<unknown>(key);
    return raw === true || raw === 'true' || raw === '1' || raw === 1;
  }
}

/** 解析 redis://[:password@]host:port */
export function parseRedisEndpoint(url: string): {
  host: string;
  port: number;
  password: string;
} {
  try {
    const u = new URL(url);
    return {
      host: u.hostname || '127.0.0.1',
      port: Number(u.port || 6379),
      password: decodeURIComponent(u.password || ''),
    };
  } catch {
    return { host: '127.0.0.1', port: 6379, password: '' };
  }
}

/**
 * RESP PING 探测。
 *
 * 手写最小实现，避免为了探活而建立 ioredis 长连接。
 *
 * 关键点：**Redis 开了 requirepass 时必须先 AUTH 再 PING**。
 * 少了 AUTH 这一步，服务端回 `-NOAUTH Authentication required.`，
 * 会被误判成「Redis 不可用」—— 而实际上队列正跑得好好的。
 */
function probeRedisPing(
  host: string,
  port: number,
  password: string,
  timeoutMs: number,
): Promise<{ ok: boolean; latencyMs: number; message?: string }> {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    /** 已认证（无需密码或 AUTH 已成功） */
    let authenticated = !password;

    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs);

    const finish = (ok: boolean, message?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, latencyMs: Date.now() - started, message });
    };

    /** 发送一条 RESP 数组命令 */
    const send = (...args: string[]) => {
      const parts = args.map(
        (a) => `$${Buffer.byteLength(a, 'utf8')}\r\n${a}\r\n`,
      );
      socket.write(`*${args.length}\r\n${parts.join('')}`);
    };

    socket.on('connect', () => {
      if (password) send('AUTH', password);
      else send('PING');
    });

    socket.on('data', (buf: Buffer) => {
      const text = buf.toString('utf8');
      const reply = text.split('\r\n')[0] ?? '';

      if (!authenticated) {
        if (reply.startsWith('+OK')) {
          authenticated = true;
          send('PING');
        } else if (reply.startsWith('-')) {
          // 鉴权失败 —— 服务在，但配置里的密码不对
          finish(false, `Redis 鉴权失败: ${reply.replace(/^-/, '')}`);
        }
        return;
      }

      if (reply.startsWith('+PONG')) {
        finish(true);
      } else if (reply.startsWith('-')) {
        finish(false, `Redis 命令失败: ${reply.replace(/^-/, '')}`);
      }
    });

    socket.on('timeout', () => {
      finish(false, `Redis 连接超时 (${timeoutMs}ms)`);
    });
    socket.on('error', (e: Error) => {
      finish(false, `Redis 连接失败: ${e.message}`);
    });
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`操作超时 (${ms}ms)`));
    }, ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
  });
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
