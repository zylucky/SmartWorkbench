import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  PUBLISH_PLATFORM_META,
  ProviderError,
  publishPlatformSchema,
  type PublishPlatform,
  type PublishRecord,
  type PublishRequest,
} from '@shuzi/contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { ProviderRegistry } from '../../providers/provider.registry';
import { RenderJobStore } from '../jobs/render-job.store';

/**
 * 分发编排（PRD 的 C4）。
 *
 * ## 为什么是异步
 *
 * 抖音/TikTok 上传一个几十 MB 的视频要几十秒。同步等会让 HTTP 请求悬着，
 * 用户以为界面卡死。所以：**立即返回记录（pending），后台跑，前端轮询**。
 *
 * 没引入 BullMQ 队列：发布是低频操作，且单个任务很短。
 * 用 fire-and-forget + 状态落库已经够用，还能少一层运维负担。
 * 代价是进程重启会中断 —— 由 `failOrphanJobs` 统一兜底（和成片任务一样）。
 *
 * ## 存储
 *
 * 复用 `render_jobs` 表，用 `capability = 'publish.video'` 区分。
 * 同一张表两种语义，映射规则各自维护（见 `toPublishRecord`）——
 * 发布记录有 platform / mode / exportPath 这些成片任务没有的字段，
 * 硬塞进同一个映射函数只会让两边都变形。
 */
@Injectable()
export class PublishService {
  private readonly logger = new Logger(PublishService.name);
  /** 分发任务的 capability 标记 */
  private static readonly CAPABILITY = 'publish.video';

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ProviderRegistry,
    private readonly jobs: RenderJobStore,
  ) {}

  /**
   * 发起发布。
   *
   * 对每个平台：
   * 1. 找到该平台的发布通道配置（`publish-multi` 且 options.platform 匹配）
   * 2. 建一条 pending 记录
   * 3. 后台执行
   *
   * 没配通道的平台不会静默跳过 —— 返回一条失败的记录并说明原因，
   * 否则用户点了三个平台只回来两条，会以为是 bug。
   */
  async publish(
    renderJobId: string,
    req: PublishRequest,
  ): Promise<PublishRecord[]> {
    const job = await this.jobs.findById(renderJobId);
    if (!job) {
      throw new NotFoundException(`成片任务 ${renderJobId} 不存在`);
    }
    if (job.status !== 'success' || !job.videoUrl) {
      throw new NotFoundException('该任务还没有可发布的成片');
    }

    const results: PublishRecord[] = [];
    for (const platform of req.platforms) {
      const config = this.findChannel(platform);
      if (!config) {
        // 用内存对象返回错误记录，不落库 —— 没有配置时连记录都没必要留
        results.push({
          id: `missing-${platform}`,
          renderJobId,
          platform,
          platformLabel: PUBLISH_PLATFORM_META[platform].label,
          mode: PUBLISH_PLATFORM_META[platform].autoPublish ? 'auto' : 'export',
          status: 'failed',
          title: req.title,
          errorMessage:
            `未配置「${PUBLISH_PLATFORM_META[platform].label}」发布通道。` +
            '请到「服务配置」里新增一个「多平台分发」服务商，平台选该项并填好凭证。',
          createdAt: new Date().toISOString(),
        });
        continue;
      }

      const record = await this.createRecord(
        renderJobId,
        platform,
        req,
        config.id,
      );
      results.push(record);

      // 后台执行，不 await
      void this.run(record.id, platform, req, config.id, job.videoUrl);
    }

    return results;
  }

  /** 查某个成片任务的全部发布记录 */
  async listByRenderJob(renderJobId: string): Promise<PublishRecord[]> {
    if (!this.prisma.isConnected) return [];
    const rows = await this.prisma.renderJob.findMany({
      where: {
        capability: PublishService.CAPABILITY,
        input: { path: ['renderJobId'], equals: renderJobId },
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => toPublishRecord(r));
  }

  /* ────────────────────────── 内部 ────────────────────────── */

  /** 找该平台的发布通道配置（按优先级取第一个启用的） */
  private findChannel(platform: PublishPlatform): { id: string } | undefined {
    return this.registry
      .listConfigs('publish-multi')
      .filter(
        (c) =>
          c.enabled &&
          c.enabledCapabilities.includes('publish.video') &&
          (c.options as Record<string, unknown>)['platform'] === platform,
      )
      .sort((a, b) => a.priority - b.priority)[0];
  }

  private async createRecord(
    renderJobId: string,
    platform: PublishPlatform,
    req: PublishRequest,
    configId: string,
  ): Promise<PublishRecord> {
    const id = `pub-${cryptoRandomId()}`;
    const mode = PUBLISH_PLATFORM_META[platform].autoPublish
      ? ('auto' as const)
      : ('export' as const);

    const record: PublishRecord = {
      id,
      renderJobId,
      platform,
      platformLabel: PUBLISH_PLATFORM_META[platform].label,
      mode,
      status: 'pending',
      title: req.title,
      createdAt: new Date().toISOString(),
    };

    try {
      await this.prisma.renderJob.create({
        data: {
          id,
          userId: 'demo',
          capability: PublishService.CAPABILITY,
          providerConfigId: configId,
          status: 'pending',
          input: {
            renderJobId,
            platform,
            mode,
            title: req.title,
            description: req.description,
            tags: req.tags,
          } as Prisma.InputJsonValue,
        },
      });
    } catch (e) {
      // 落库失败不阻断发布 —— 记录丢了但用户仍能看到这次返回的结果
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`发布记录落库失败: ${msg.slice(0, 160)}`);
    }

    return record;
  }

  /** 后台执行一次发布 */
  private async run(
    recordId: string,
    platform: PublishPlatform,
    req: PublishRequest,
    configId: string,
    videoPath: string,
  ): Promise<void> {
    await this.updateStatus(recordId, 'running');

    try {
      const result = (await this.registry.invoke(
        'publish.video',
        'publish',
        {
          videoPath,
          title: req.title,
          description: req.description,
          tags: req.tags,
        },
        {
          requestId: recordId,
          userId: 'demo',
          // 显式指定配置：一个平台一份通道，不需要走路由链降级
          providerConfigId: configId,
          timeoutMs: 10 * 60_000,
        },
      )) as Record<string, unknown>;

      await this.updateStatus(recordId, 'success', {
        platformVideoId:
          typeof result['platformVideoId'] === 'string'
            ? result['platformVideoId']
            : undefined,
        url: typeof result['url'] === 'string' ? result['url'] : undefined,
        exportPath:
          typeof result['exportPath'] === 'string'
            ? result['exportPath']
            : undefined,
        note: typeof result['note'] === 'string' ? result['note'] : undefined,
      });

      this.logger.log(
        `发布完成 ${platform}/${recordId}: ${String(result['mode'] ?? '')}`,
      );
    } catch (e) {
      const err =
        e instanceof ProviderError
          ? e
          : new ProviderError(
              'UNKNOWN',
              e instanceof Error ? e.message : String(e),
            );
      this.logger.warn(`发布失败 ${platform}/${recordId}: ${err.message}`);
      await this.updateStatus(recordId, 'failed', {
        errorMessage: err.message,
      });
    }
  }

  /** 更新记录状态。数据库不可用时静默 —— 发布本身已经完成了 */
  private async updateStatus(
    recordId: string,
    status: 'pending' | 'running' | 'success' | 'failed',
    extra: {
      platformVideoId?: string;
      url?: string;
      exportPath?: string;
      note?: string;
      errorMessage?: string;
    } = {},
  ): Promise<void> {
    try {
      await this.prisma.renderJob.update({
        where: { id: recordId },
        data: {
          status,
          ...(status === 'success' || status === 'failed'
            ? { finishedAt: new Date() }
            : {}),
          ...(status === 'failed'
            ? {
                error: {
                  code: 'UPSTREAM_ERROR',
                  message: extra.errorMessage ?? '发布失败',
                },
              }
            : {}),
          ...(status === 'success'
            ? {
                output: {
                  platformVideoId: extra.platformVideoId,
                  url: extra.url,
                  exportPath: extra.exportPath,
                  note: extra.note,
                } as Prisma.InputJsonValue,
              }
            : {}),
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`发布记录状态更新失败(${status}): ${msg.slice(0, 160)}`);
    }
  }
}

/* ────────────────────────── 映射 ────────────────────────── */

function toPublishRecord(row: {
  id: string;
  status: string;
  input: unknown;
  output: unknown;
  error: unknown;
  createdAt: Date;
  finishedAt: Date | null;
}): PublishRecord {
  const input = asRecord(row.input);
  const output = asRecord(row.output);
  const error = asRecord(row.error);

  const platformRaw = str(input['platform']);
  const parsed = publishPlatformSchema.safeParse(platformRaw);
  const platform: PublishPlatform = parsed.success ? parsed.data : 'douyin';

  return {
    id: row.id,
    renderJobId: str(input['renderJobId']),
    platform,
    platformLabel: PUBLISH_PLATFORM_META[platform].label,
    mode: input['mode'] === 'auto' ? 'auto' : 'export',
    status: (row.status as PublishRecord['status']) ?? 'pending',
    title: str(input['title']) || '未命名',
    platformVideoId: str(output['platformVideoId']) || undefined,
    url: str(output['url']) || undefined,
    exportPath: str(output['exportPath']) || undefined,
    errorMessage: str(error['message']) || undefined,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString(),
  };
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** 简短随机 id，避免与成片任务的 run-xxx 混淆 */
function cryptoRandomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
