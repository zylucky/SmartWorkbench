import { Module } from '@nestjs/common';
import { TopicsController } from './topics.controller';
import { TopicsService } from './topics.service';

/**
 * 选题池模块。
 *
 * 只依赖全局的 PrismaModule，没有外部服务商依赖 ——
 * 所以数据库一起就能用，不占用任何付费额度。
 */
@Module({
  controllers: [TopicsController],
  providers: [TopicsService],
  exports: [TopicsService],
})
export class TopicsModule {}
