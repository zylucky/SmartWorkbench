import { Module } from '@nestjs/common';
import { GenerationController } from './generation.controller';
import { OrchestratorService } from './orchestrator.service';
import { OpenAICompatProvider } from './providers/llm.provider';
import { CloudTtsProvider } from './providers/tts.provider';
import { CloudVideoProvider } from './providers/cloud-video.provider';
import { ProviderRegistry } from '../../providers/provider.registry';

/**
 * 一站式生成模块。
 *
 * 三个云端 Provider 在 onModuleInit 时注册到全局 Registry。
 */
@Module({
  controllers: [GenerationController],
  providers: [
    OrchestratorService,
    OpenAICompatProvider,
    CloudTtsProvider,
    CloudVideoProvider,
  ],
  exports: [OrchestratorService],
})
export class GenerationModule {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly llm: OpenAICompatProvider,
    private readonly tts: CloudTtsProvider,
    private readonly video: CloudVideoProvider,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.llm);
    this.registry.register(this.tts);
    this.registry.register(this.video);
  }
}
