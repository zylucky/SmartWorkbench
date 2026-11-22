import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JobsController } from './jobs.controller';
import { RenderQueueService } from './render-queue.service';
import { RenderJobStore } from './render-job.store';
import { EventsModule } from '../events/events.module';
import { GenerationModule } from '../generation/generation.module';

/**
 * 渲染队列模块。
 *
 * Worker 与 HTTP 服务同进程（MVP 简化）。
 * 生产环境应把 Worker 拆成独立进程 —— 在 app.module 里用条件判断即可。
 *
 * `RenderJobStore` 对外导出：成片模块的查询/下载接口也要读同一份任务记录，
 * 不能各自拼 Prisma 查询（字段映射规则会分叉）。
 */
@Module({
  imports: [ConfigModule, EventsModule, GenerationModule],
  controllers: [JobsController],
  providers: [RenderQueueService, RenderJobStore],
  exports: [RenderQueueService, RenderJobStore],
})
export class JobsModule {}
