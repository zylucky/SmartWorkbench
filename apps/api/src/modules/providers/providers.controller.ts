import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import {
  capabilitySchema,
  type Capability,
  type CapabilityRoute,
  type ProviderConfig,
  type ProviderConfigView,
  type ProviderDescriptor,
} from '@shuzi/contracts';
import { ProviderRegistry } from '../../providers/provider.registry';
import { SecretStore } from '../../providers/secret.store';

/**
 * 服务商配置管理 API。
 *
 * 硬性约束：
 * - 前端永远拿不到密钥明文。GET 只回掩码，PUT 才写。
 * - PUT 时 secrets 留空 = 保持原密钥不变（支持原地轮换，不重建配置）。
 */
@Controller('api/v1/providers')
export class ProvidersController {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly secrets: SecretStore,
  ) {}

  /** 所有可配置的 Provider 及其配置表单 schema（前端据此动态渲染表单） */
  @Get('catalog')
  catalog(): ProviderDescriptor[] {
    return this.registry.listDescriptors();
  }

  /** 已配置的实例列表（密钥已掩码） */
  @Get('configs')
  listConfigs(): ProviderConfigView[] {
    return this.registry.listConfigs().map((c) => this.toView(c));
  }

  /** 新建或更新一个配置实例 */
  @Put('configs/:id')
  async upsertConfig(
    @Param('id') id: string,
    @Body()
    body: {
      providerId: string;
      name: string;
      options?: Record<string, unknown>;
      secrets?: Record<string, string>;
      enabledCapabilities?: Capability[];
      priority?: number;
      enabled?: boolean;
    },
  ): Promise<ProviderConfigView> {
    const existing = this.registry.getConfig(id);

    // 已存在的配置：secrets 为空表示「保持原密钥不变」
    const secretsToStore =
      body.secrets && Object.keys(body.secrets).length > 0
        ? body.secrets
        : this.decryptIfAny(existing);

    const config: ProviderConfig = {
      id,
      providerId: body.providerId,
      name: body.name,
      encryptedSecrets: this.secrets.encrypt(secretsToStore),
      options: { ...(existing?.options ?? {}), ...(body.options ?? {}) },
      enabledCapabilities:
        body.enabledCapabilities ?? existing?.enabledCapabilities ?? [],
      priority: body.priority ?? existing?.priority ?? 100,
      enabled: body.enabled ?? existing?.enabled ?? true,
      health: existing?.health,
      updatedAt: new Date().toISOString(),
    };

    await this.registry.upsertConfig(config);
    return this.toView(config);
  }

  /** 连通性测试：立即用这份配置打一次上游 */
  @Post('configs/:id/health-check')
  async healthCheck(@Param('id') id: string): Promise<unknown> {
    const config = this.registry.getConfig(id);
    if (!config) return { ok: false, detail: '配置不存在' };

    const impl = this.registry.getProvider(config.providerId);
    if (!impl) {
      return { ok: false, detail: `Provider ${config.providerId} 未注册` };
    }

    const descriptor = impl.descriptor;
    const capability = config.enabledCapabilities[0];
    if (!capability) {
      return { ok: false, detail: '该配置未启用任何能力，无法测试' };
    }
    const operation = descriptor.operations[capability]?.[0] ?? '';

    try {
      const secrets = this.secrets.decrypt(config.encryptedSecrets);
      const merged: ProviderConfig = {
        ...config,
        options: { ...config.options, ...secrets },
      };
      return await impl.healthCheck(operation, {
        requestId: `hc-${Date.now()}`,
        userId: 'system',
        config: merged,
      });
    } catch (e) {
      return {
        ok: false,
        detail: e instanceof Error ? e.message : String(e),
      };
    }
  }

  @Delete('configs/:id')
  async deleteConfig(@Param('id') id: string): Promise<{ ok: boolean }> {
    await this.registry.removeConfig(id);
    return { ok: true };
  }

  /** 能力路由配置：某能力走哪条链路 */
  @Get('routes')
  listRoutes(): CapabilityRoute[] {
    return this.registry.listRoutes();
  }

  @Put('routes/:capability')
  async setRoute(
    @Param('capability') capability: string,
    @Body() body: { chain?: string[]; failoverEnabled?: boolean },
  ): Promise<CapabilityRoute> {
    const parsed = capabilitySchema.safeParse(capability);
    if (!parsed.success) {
      throw new Error(`未知能力: ${capability}`);
    }
    const route: CapabilityRoute = {
      capability: parsed.data,
      chain: body.chain ?? [],
      failoverEnabled: body.failoverEnabled ?? true,
    };
    await this.registry.setRoute(route);
    return route;
  }

  /** 查询某能力当前的候选服务商（配置页的路由链编辑器用） */
  @Get('capabilities/:capability/candidates')
  candidates(@Param('capability') capability: string): {
    providerId: string;
    label: string;
    configIds: string[];
  }[] {
    const parsed = capabilitySchema.safeParse(capability);
    if (!parsed.success) return [];

    return this.registry.providersFor(parsed.data).map((providerId) => ({
      providerId,
      label: this.registry.getDescriptor(providerId)?.label ?? providerId,
      configIds: this.registry
        .listConfigs(providerId)
        .filter((c) => c.enabledCapabilities.includes(parsed.data))
        .map((c) => c.id),
    }));
  }

  private decryptIfAny(existing?: ProviderConfig): Record<string, string> {
    if (!existing) return {};
    try {
      return this.secrets.decrypt(existing.encryptedSecrets);
    } catch {
      return {};
    }
  }

  /** 领域对象 → 对外视图（去掉密文，加掩码） */
  private toView(config: ProviderConfig): ProviderConfigView {
    const { encryptedSecrets: _omit, ...rest } = config;
    const secretMask: Record<string, string> = {};
    let secretKeys: string[] = [];
    try {
      const raw = this.secrets.decrypt(config.encryptedSecrets);
      secretKeys = Object.keys(raw);
      for (const [k, v] of Object.entries(raw)) {
        secretMask[k] = SecretStore.mask(v);
      }
    } catch {
      // 密文解不开时不返回掩码，但也不能因此让整个列表 500
    }
    return { ...rest, secretMask, secretKeys };
  }
}
