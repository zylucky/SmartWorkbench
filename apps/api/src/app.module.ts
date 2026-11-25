import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { resolve } from 'node:path';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { TraceInterceptor } from './common/interceptors/trace.interceptor';
import { validateEnv } from './config/env';
import { PrismaModule } from './prisma/prisma.module';
import { ProviderModule } from './providers/provider.module';
import { HotspotModule } from './modules/hotspot/hotspot.module';
import { GenerationModule } from './modules/generation/generation.module';
import { EventsModule } from './modules/events/events.module';
import { ProvidersModule } from './modules/providers/providers.module';
import { EnvProviderBootstrap } from './modules/providers/env-provider.bootstrap';
import { HealthModule } from './modules/health/health.module';
import { ComposeModule } from './modules/compose/compose.module';
import { PublishModule } from './modules/publish/publish.module';
import { StorageModule } from './modules/storage/storage.module';
import { TopicsModule } from './modules/topics/topics.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { RolesModule } from './modules/roles/roles.module';
import { AuditModule } from './modules/audit/audit.module';

/**
 * 应用根模块。
 *
 * 装配顺序：
 *   1. ConfigModule（全局，env 校验失败即启动失败）
 *   2. PrismaModule（全局，数据库连接）
 *   3. ProviderModule（全局，能力调用中枢）
 *   4. 业务模块（各自注册自己的 Provider）
 *
 * 横切关注点用 APP_FILTER / APP_INTERCEPTOR 全局挂载，
 * 避免每个模块重复 @UseFilters 注解。
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
      // 用绝对路径找 .env。
      // 相对路径是相对进程 cwd 的，而 cwd 取决于从哪个目录启动
      // （pnpm dev 从 apps/api 跑，node dist/main.js 也从 apps/api 跑），
      // 但 .env 在仓库根 —— 相对路径会读不到，
      // 导致 REDFOX_API_KEY 这类「无默认值」的变量静默丢失。
      envFilePath: [
        resolve(__dirname, '..', '..', '..', '.env.local'),
        resolve(__dirname, '..', '..', '..', '.env'),
        resolve(process.cwd(), '.env'),
      ],
    }),
    ScheduleModule.forRoot(),
    PrismaModule,
    ProviderModule,
    // 审计是全局模块，必须在业务模块之前注册，供其它模块注入 AuditService
    AuditModule,
    // AuthModule 里的 AuthGuard 通过 APP_GUARD 全局生效 —— 默认所有接口都要登录
    AuthModule,
    HealthModule,
    HotspotModule,
    GenerationModule,
    EventsModule,
    ProvidersModule,
    ComposeModule,
    PublishModule,

    StorageModule,
    TopicsModule,
    JobsModule,
    UsersModule,
    RolesModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: TraceInterceptor },
    // 环境变量兜底配置，由 main.ts 在启动后显式调用
    EnvProviderBootstrap,
  ],
})
export class AppModule {}
