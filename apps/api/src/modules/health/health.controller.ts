import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public, RequirePermission } from '../auth/auth.decorators';
import { ProviderRegistry } from '../../providers/provider.registry';
import {
  InfraHealthService,
  type DependencyStatus,
} from './infra-health.service';

/**
 * 健康检查。
 *
 * 除了探活，还返回平台自身的状态快照，方便开发期一眼看出问题：
 * 注册了几个 Provider、配了多少条服务配置、哪些能力还没有服务商。
 *
 * 语义约定（重要）：
 * - `ok`       —— 全部依赖正常
 * - `degraded` —— 有可选依赖不可用，但核心链路仍可用（HTTP 200）
 * - `error`    —— 有**必需**依赖不可用（HTTP 503）
 *
 * 早期版本用 @nestjs/terminus，任何一项 down 直接整体 503，
 * 导致开发期「Redis 还没起」被误判成「服务坏了」。现在自己实现，
 * 区分必需 / 可选依赖，排查方向不再被带偏。
 */
@Controller('api/v1/health')
export class HealthController {
  constructor(
    private readonly infra: InfraHealthService,
    private readonly registry: ProviderRegistry,
  ) {}

  /** 探活与依赖状态：必须公开，负载均衡不会带 Cookie */
  @Public()
  @Get()
  async check(@Res({ passthrough: true }) res: Response) {
    const checks = await this.infra.checkAll();

    const hasRequiredDown = checks.some(
      (c: DependencyStatus) => c.required && c.status === 'down',
    );
    const hasAnyDown = checks.some(
      (c: DependencyStatus) => c.status === 'down',
    );

    const status = hasRequiredDown ? 'error' : hasAnyDown ? 'degraded' : 'ok';

    // 必需依赖挂掉返回 503，交给编排系统重启；可选依赖挂掉仍是 200
    res.status(status === 'error' ? 503 : 200);

    return {
      status,
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      checks,
    };
  }

  /** 轻量探活：不查数据库，供负载均衡高频调用 */
  @Public()
  @Get('live')
  live() {
    return { status: 'ok', uptime: process.uptime() };
  }

  /** 平台状态快照：Provider / 配置 / 能力覆盖 */
  @RequirePermission('settings:view')
  @Get('status')
  status() {
    const descriptors = this.registry.listDescriptors();
    const configs = this.registry.listConfigs();

    const capabilities = new Set<string>();
    for (const d of descriptors) {
      for (const c of d.capabilities) capabilities.add(c);
    }

    const covered = new Set<string>();
    for (const c of configs) {
      if (!c.enabled) continue;
      for (const cap of c.enabledCapabilities) covered.add(cap);
    }

    const uncovered = [...capabilities].filter((c) => !covered.has(c));

    return {
      providers: descriptors.map((d) => ({
        id: d.id,
        label: d.label,
        vendor: d.vendor,
        capabilities: d.capabilities,
        requiresPaidKey: d.requiresPaidKey ?? false,
      })),
      configCount: configs.length,
      enabledConfigCount: configs.filter((c) => c.enabled).length,
      routes: this.registry.listRoutes(),
      uncoveredCapabilities: uncovered,
    };
  }
}
