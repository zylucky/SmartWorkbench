import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ProvidersController } from './providers.controller';

/**
 * 服务配置模块：Provider 目录、配置实例、能力路由链。
 *
 * 环境变量兜底配置（EnvProviderBootstrap）放在 AppModule 里注册，
 * 不放这里 —— 因为它必须在 ProviderRegistry.hydrate() 之后执行，
 * 而模块间的 onApplicationBootstrap 顺序无法保证。
 */
@Module({
  imports: [ConfigModule],
  controllers: [ProvidersController],
})
export class ProvidersModule {}
