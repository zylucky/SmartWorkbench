import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  createTopicRequestSchema,
  updateTopicRequestSchema,
  type CreateTopicRequest,
  type Topic,
  type UpdateTopicRequest,
} from '@shuzi/contracts';
import { RequirePermission } from '../auth/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { TopicsService } from './topics.service';

/**
 * 选题池 API（PRD 的 A7）。
 *
 * 从热点作品一键收藏 → 状态流转（草稿 / 待做 / 已用 / 归档）→ 交给生成模块。
 */
@Controller('api/v1/topics')
@RequirePermission('generation:run')
export class TopicsController {
  constructor(private readonly topics: TopicsService) {}

  @Post()
  async create(
    @Body(new ZodValidationPipe(createTopicRequestSchema))
    body: CreateTopicRequest,
  ): Promise<Topic> {
    return this.topics.create(body);
  }

  @Get()
  async list(
    @Query('status') status = 'all',
    @Query('keyword') keyword = '',
    @Query('page') page = '1',
    @Query('pageSize') pageSize = '20',
  ): Promise<unknown> {
    const pageNum = Math.max(1, Number(page) || 1);
    const size = Math.min(100, Math.max(1, Number(pageSize) || 20));
    return this.topics.list({
      status,
      keyword,
      page: pageNum,
      pageSize: size,
    });
  }

  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateTopicRequestSchema))
    body: UpdateTopicRequest,
  ): Promise<Topic> {
    return this.topics.update(id, body);
  }

  @Delete(':id')
  async remove(@Param('id') id: string): Promise<{ ok: boolean }> {
    return this.topics.remove(id);
  }
}
