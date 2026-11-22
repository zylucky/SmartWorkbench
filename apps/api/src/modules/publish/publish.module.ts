import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PublishController } from './publish.controller';
import { PublishService } from './publish.service';
import { MultiPublishProvider } from './publish.provider';
import { ProviderRegistry } from '../../providers/provider.registry';
import { JobsModule } from '../jobs/jobs.module';

/**
 * 分发模块。
 *
 * `MultiPublishProvider` 在 onModuleInit 注册到全局 Registry ——
 * 这样它能被「服务配置」页看到、能配多个平台实例、也能被路由链管理。
 */
@Module({
  imports: [ConfigModule, JobsModule],
  controllers: [PublishController],
  providers: [PublishService, MultiPublishProvider],
  exports: [PublishService],
})
export class PublishModule {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly provider: MultiPublishProvider,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.provider);
  }
}
