import { Global, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ProviderRegistry } from './provider.registry';
import { SecretStore } from './secret.store';
import { ProviderConfigStore } from './provider-config.store';
import { CallAuditService } from './call-audit.service';

/**
 * Provider 抽象层 —— 全平台唯一的能力调用入口。
 *
 * 全局模块：任何业务模块都能注入 ProviderRegistry，
 * 从而保证「所有能力调用都走 Registry」这条硬规范在架构上成立，
 * 而不是靠 code review 去保证。
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    ProviderRegistry,
    SecretStore,
    ProviderConfigStore,
    CallAuditService,
  ],
  exports: [
    ProviderRegistry,
    SecretStore,
    ProviderConfigStore,
    CallAuditService,
  ],
})
export class ProviderModule implements OnApplicationBootstrap {
  constructor(private readonly registry: ProviderRegistry) {}

  /**
   * 把数据库里的配置加载进内存。
   *
   * 用 onApplicationBootstrap（而不是 onModuleInit）：
   * 它在所有模块都完成实例化之后才跑，
   * 保证 Provider 已全部注册到 Registry，
   * 其他模块的 onApplicationBootstrap 读配置时数据已就绪。
   */
  async onApplicationBootstrap(): Promise<void> {
    await this.registry.hydrate();
  }
}
