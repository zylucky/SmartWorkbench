import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HotspotController } from './hotspot.controller';
import { HotspotService } from './hotspot.service';
import { ScriptAnalysisService } from './script-analysis.service';
import { RedFoxProvider } from './redfox.provider';
import { PublicHotListProvider } from './public-hotlist.provider';
import { TikHubProvider } from './tikhub.provider';
import { ProviderRegistry } from '../../providers/provider.registry';

/**
 * 热点追踪模块。
 *
 * Provider 在 onModuleInit 时注册到全局 Registry —— 这样「能力调用走 Registry」
 * 在架构层面就成立，业务模块不需要也不能绕过。
 *
 * 热点追踪注册三个数据源：
 *   - RedFoxProvider        主源，按赛道细分（抖音/小红书/视频号 28 赛道）
 *   - TikHubProvider        备用源，视频号/抖音作品与热榜（Key 未配置时自动跳过）
 *   - PublicHotListProvider 降级源，免 Key 的全网通用热榜
 * 主源故障时由 Provider 中枢按路由链自动切换。
 */
@Module({
  imports: [ConfigModule],
  controllers: [HotspotController],
  providers: [
    HotspotService,
    ScriptAnalysisService,
    RedFoxProvider,
    TikHubProvider,
    PublicHotListProvider,
  ],
})
export class HotspotModule {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly redfox: RedFoxProvider,
    private readonly tikhub: TikHubProvider,
    private readonly publicHotList: PublicHotListProvider,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.redfox);
    this.registry.register(this.tikhub);
    this.registry.register(this.publicHotList);
  }
}
