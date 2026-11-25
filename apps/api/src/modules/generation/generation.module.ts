import { Module } from '@nestjs/common';
import { GenerationController } from './generation.controller';
import { OrchestratorService } from './orchestrator.service';
import { OpenAICompatProvider } from './providers/llm.provider';
import { CloudTtsProvider } from './providers/tts.provider';
import { CloudVideoProvider } from './providers/cloud-video.provider';
import { VolcAvatarProvider } from './providers/volc-avatar.provider';
import { TencentAvatarProvider } from './providers/tencent-avatar.provider';
import { AliyunAvatarProvider } from './providers/aliyun-avatar.provider';
import { ProviderRegistry } from '../../providers/provider.registry';

/**
 * 一站式生成模块。
 *
 * 云端 Provider 在 onModuleInit 时注册到全局 Registry：
 * 大模型 / 语音合成 / 视频生成 / 数字人（火山、腾讯、阿里三家）。
 *
 * 数字人的三家实现共用 `avatar.render` 能力，谁排在路由链前面就用谁，
 * 配置页可以照常做降级顺序。
 */
@Module({
  controllers: [GenerationController],
  providers: [
    OrchestratorService,
    OpenAICompatProvider,
    CloudTtsProvider,
    CloudVideoProvider,
    VolcAvatarProvider,
    TencentAvatarProvider,
    AliyunAvatarProvider,
  ],
  exports: [OrchestratorService],
})
export class GenerationModule {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly llm: OpenAICompatProvider,
    private readonly tts: CloudTtsProvider,
    private readonly video: CloudVideoProvider,
    private readonly avatar: VolcAvatarProvider,
    private readonly tencentAvatar: TencentAvatarProvider,
    private readonly aliyunAvatar: AliyunAvatarProvider,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.llm);
    this.registry.register(this.tts);
    this.registry.register(this.video);
    this.registry.register(this.avatar);
    this.registry.register(this.tencentAvatar);
    this.registry.register(this.aliyunAvatar);
  }
}
