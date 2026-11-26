import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  extractRequestSchema,
  rankQuerySchema,
  worksQuerySchema,
  type ExtractRequest,
  type RankQuery,
  type WorksQuery,
} from '@shuzi/contracts';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { HotspotService } from './hotspot.service';
import { tracksByGroup } from './tracks';
import { RequirePermission } from '../auth/auth.decorators';

@Controller('api/v1/hotspot')
@RequirePermission('hotspot:view')
export class HotspotController {
  constructor(private readonly hotspot: HotspotService) {}

  /** 左侧「赛道」导航树 */
  @Get('tracks')
  tracks() {
    return tracksByGroup();
  }

  /**
   * 每日热榜。
   * @param track 平台侧赛道名（中文），内部映射到上游 category
   * @param rankDate 榜单日期 YYYY-MM-DD
   */
  @Get('daily-ranking')
  async dailyRanking(
    @Query(new ZodValidationPipe(rankQuerySchema)) query: RankQuery,
  ): Promise<unknown> {
    return this.hotspot.dailyRanking({
      platform: query.platform,
      track: query.track || '全站热门',
      rankDate: query.rankDate,
      userId: 'demo',
      requestId: randomUUID(),
    });
  }

  /** 某赛道下的作品列表（卡片数据源） */
  @Get('works')
  async works(
    @Query(new ZodValidationPipe(worksQuerySchema)) query: WorksQuery,
  ): Promise<unknown> {
    return this.hotspot.works({
      platform: query.platform,
      track: query.track,
      keyword: query.keyword ?? '',
      sort: query.sort,
      page: query.page,
      pageSize: query.pageSize,
      userId: 'demo',
      requestId: randomUUID(),
    });
  }

  /**
   * 「AI解析生成文案」：结构拆解 + 改写。
   *
   * 前端会带上作品的 description 作为原文（避免再请求一次上游提文案），
   * 没带时才走上游拉取。
   */
  @Post('extract-copy')
  @RequirePermission('hotspot:analyze')
  async extractCopy(
    @Body(new ZodValidationPipe(extractRequestSchema)) body: ExtractRequest,
  ): Promise<unknown> {
    return this.hotspot.extractCopy({
      url: body.workUrl ?? '',
      title: body.title,
      original: body.original,
      userId: 'demo',
      requestId: randomUUID(),
    });
  }
}
