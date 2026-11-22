import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { EnvProviderBootstrap } from './modules/providers/env-provider.bootstrap';
import { AuthBootstrap } from './modules/auth/auth.bootstrap';

/**
 * 应用入口。
 *
 * 启动顺序：
 * 1. 加载 ConfigModule 并校验环境变量（失败即退出，不带着坏配置跑）
 * 2. 创建 Nest 应用，关闭框架自带的日志前缀干扰
 * 3. 挂全局管道与 CORS
 * 4. 监听端口
 * 5. 环境变量兜底配置（在所有模块就绪后执行）
 */
async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log'],
    bufferLogs: false,
  });

  const config = app.get(ConfigService);
  const port = config.get<number>('PORT') ?? 3000;

  // 全局参数校验管道（DTO 层校验，与 Zod 契约并行）
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
    }),
  );

  // CORS：开发期放开，生产按环境变量白名单
  const origins = (config.get<string>('CORS_ORIGINS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({
    origin: origins.length > 0 ? origins : true,
    credentials: true,
  });

  app.enableShutdownHooks();

  await app.listen(port, '0.0.0.0');

  // 环境变量兜底配置 —— 必须在 listen 之后，
  // 这样 ProviderRegistry 的 hydrate() 已经跑完，配置能正确写进内存
  const envBootstrap = app.get(EnvProviderBootstrap);
  await envBootstrap.bootstrap();

  // 认证体系初始化：同步菜单与内置角色、按需创建超管账号。
  // 放在服务商配置之后，两者互不依赖，但都要求模块完全就绪。
  const authBootstrap = app.get(AuthBootstrap);
  await authBootstrap.bootstrap();

  logger.log(`智能工作台后端已启动 → http://localhost:${port}/api/v1`);
  logger.log(`健康检查 → http://localhost:${port}/api/v1/health`);
}

bootstrap().catch((err) => {
  console.error('启动失败：', err);
  process.exit(1);
});
