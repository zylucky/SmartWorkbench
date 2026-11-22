import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import {
  PUBLISH_PLATFORMS,
  PUBLISH_PLATFORM_META,
  publishRequestSchema,
  type PublishPlatform,
  type PublishRecord,
  type PublishRequest,
} from '@shuzi/contracts';
import { RequirePermission } from '../auth/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PublishService } from './publish.service';

/**
 * 分发 API（PRD 的 C4）。
 *
 * 路径挂在 `/compose` 下 —— 发布的对象是成片任务，
 * 放在一起前端不用记两套前缀，语义也更连贯。
 */
@Controller('api/v1/compose')
@RequirePermission('compose:view')
export class PublishController {
  constructor(private readonly publishService: PublishService) {}

  /**
   * 平台能力矩阵。
   *
   * 前端据此决定展示「立即发布」还是「生成发布包」，
   * 以及配置页里的凭证提示。
   */
  @Get('publish/platforms')
  platforms(): Array<{
    platform: PublishPlatform;
    label: string;
    autoPublish: boolean;
    credentialHint: string;
    manualUrl?: string;
  }> {
    return PUBLISH_PLATFORMS.map((p) => ({
      platform: p,
      label: PUBLISH_PLATFORM_META[p].label,
      autoPublish: PUBLISH_PLATFORM_META[p].autoPublish,
      credentialHint: PUBLISH_PLATFORM_META[p].credentialHint,
      manualUrl: PUBLISH_PLATFORM_META[p].manualUrl,
    }));
  }

  /**
   * 发起发布。
   *
   * 立即返回记录（pending），实际发布在后台跑 ——
   * 抖音/TikTok 上传几十 MB 视频要几十秒，同步等会让请求悬着。
   * 前端拿返回的 id 轮询 `GET /compose/jobs/:id/publishes`。
   */
  @Post('jobs/:id/publish')
  @RequirePermission('compose:run')
  async publish(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(publishRequestSchema))
    body: PublishRequest,
  ): Promise<{ records: PublishRecord[] }> {
    const records = await this.publishService.publish(id, body);
    return { records };
  }

  /** 查某个成片任务的发布记录 */
  @Get('jobs/:id/publishes')
  async list(@Param('id') id: string): Promise<{ items: PublishRecord[] }> {
    return { items: await this.publishService.listByRenderJob(id) };
  }
}
