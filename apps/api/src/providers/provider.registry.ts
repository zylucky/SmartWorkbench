import { Injectable, Logger } from '@nestjs/common';
import {
  CAPABILITY_META,
  type BaseProvider,
  type Capability,
  type CapabilityRoute,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  ProviderError,
  type ProviderHealth,
  toProviderError,
} from '@shuzi/contracts';
import { SecretStore } from './secret.store';
import { ProviderConfigStore } from './provider-config.store';
import { CallAuditService } from './call-audit.service';

/**
 * Provider 注册表 —— 全平台唯一的「能力调用入口」。
 *
 * 业务代码只依赖能力名，不依赖厂商：
 *   registry.invoke('llm.chat', 'generateScript', {...})
 *
 * 路由链自动降级：
 *   [配置A(priority=10)] → [配置B(priority=20)] → ...
 *
 * 降级规则：**只对可重试错误降级**。
 *   可重试 = 401/403 认证失败、402 额度耗尽、429 限流、5xx、超时
 *   不可重试 = 参数错误、配置缺失 → 直接抛给用户，重试无意义
 */
@Injectable()
export class ProviderRegistry {
  private readonly logger = new Logger(ProviderRegistry.name);
  private readonly providers = new Map<string, BaseProvider>();
  /** providerId -> 该 provider 的全部配置记录 */
  private readonly configs = new Map<string, ProviderConfig[]>();
  /** capability -> 路由 */
  private readonly routes = new Map<Capability, CapabilityRoute>();

  constructor(
    private readonly secrets: SecretStore,
    private readonly store: ProviderConfigStore,
    private readonly audit: CallAuditService,
  ) {}

  // ============ Provider 实例注册 ============

  register(provider: BaseProvider): void {
    const id = provider.descriptor.id;
    if (this.providers.has(id)) {
      throw new Error(`Provider 重复注册: ${id}`);
    }
    this.providers.set(id, provider);
    this.logger.log(
      `已注册 Provider: ${id} (${provider.descriptor.capabilities.join(', ')})`,
    );
  }

  getDescriptor(providerId: string): ProviderDescriptor | undefined {
    return this.providers.get(providerId)?.descriptor;
  }

  getProvider(providerId: string): BaseProvider | undefined {
    return this.providers.get(providerId);
  }

  listDescriptors(): ProviderDescriptor[] {
    return [...this.providers.values()].map((p) => p.descriptor);
  }

  providersFor(capability: Capability): string[] {
    return [...this.providers.values()]
      .filter((p) => p.descriptor.capabilities.includes(capability))
      .map((p) => p.descriptor.id);
  }

  // ============ 配置管理 ============

  /** 配置落库（Prisma），内存同步一份做快速读取 */
  async upsertConfig(config: ProviderConfig): Promise<void> {
    const list = this.configs.get(config.providerId) ?? [];
    const idx = list.findIndex((c) => c.id === config.id);
    const isNew = idx < 0;
    if (idx >= 0) list[idx] = config;
    else list.push(config);
    this.configs.set(config.providerId, list);

    try {
      await this.store.save(config);
    } catch (e) {
      // 数据库不可用时降级为「仅内存态」：本次会话内配置仍生效，
      // 但重启后会丢失。开发环境可接受，生产环境 DB_REQUIRED=true 会先崩在启动阶段。
      this.logger.warn(
        `保存服务配置到数据库失败，仅保留在内存中: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }

    // 新建配置自动并入既有路由链（追加到末尾=备用位）——
    // 用户配好 Key 就该生效，不该再去路由链里手动拖一次。
    // 更新已有配置不动链，避免覆盖用户手工调整的降级顺序。
    if (isNew) await this.attachToRoutes(config);
  }

  /**
   * 把新配置挂到它声明能力的路由链末尾。
   *
   * 追加而不是插队：后配的默认当备用（符合「现有红狐为主、新增做备」的心智）；
   * 想调主备顺序去「能力路由链」里拖。没有路由记录的能力走默认按优先级排序。
   */
  private async attachToRoutes(config: ProviderConfig): Promise<void> {
    for (const capability of config.enabledCapabilities) {
      const route = this.routes.get(capability);
      if (!route || route.chain.includes(config.id)) continue;

      // 按优先级归位：默认追加到末尾（备用位），
      // 但如果新配置的 priority 比当前队首更小（更优先），插到最前面。
      // 典型场景：启用对象存储后应立刻接管 storage.upload，而不是排在本地兜底之后。
      const headId = route.chain[0];
      const headPriority = headId
        ? (this.getConfig(headId)?.priority ?? Number.MAX_SAFE_INTEGER)
        : Number.MAX_SAFE_INTEGER;
      const chain =
        config.priority < headPriority
          ? [config.id, ...route.chain]
          : [...route.chain, config.id];

      const next: CapabilityRoute = {
        ...route,
        chain,
      };
      this.routes.set(capability, next);
      try {
        await this.store.saveRoute(next);
      } catch (e) {
        this.logger.warn(
          `保存能力路由失败（内存中已更新）: ${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      }
      this.logger.log(
        `新配置 ${config.id} 已加入能力 ${capability} 的路由链（${
          chain[0] === config.id ? '按优先级置顶' : '末尾备用位'
        }）`,
      );
    }
  }

  async removeConfig(configId: string): Promise<void> {
    for (const [providerId, list] of this.configs) {
      const idx = list.findIndex((c) => c.id === configId);
      if (idx >= 0) {
        list.splice(idx, 1);
        this.configs.set(providerId, list);
        try {
          await this.store.delete(configId);
        } catch (e) {
          this.logger.warn(
            `删除服务配置记录失败（内存中已删除）: ${
              e instanceof Error ? e.message : String(e)
            }`,
          );
        }
        // 同步清理路由链 ——
        // 链里留着已删除的配置 id 是很隐蔽的坑：
        // invoke 遍历时 getConfig 返回 undefined 就跳过，
        // 那一环被静默跳过，整条链的实际行为与界面显示的不一致。
        await this.pruneRoutes(configId);
        return;
      }
    }
  }

  /**
   * 从所有路由链里移除一个已删除的配置 id。
   *
   * 移除后如果链空了，按 priority 重新组装一条可用链 ——
   * 删掉主源配置时，至少还能自动挂上还在的备用源。
   */
  private async pruneRoutes(configId: string): Promise<void> {
    for (const [capability, route] of this.routes) {
      if (!route.chain.includes(configId)) continue;

      const remaining = route.chain.filter((id) => id !== configId);
      const next: CapabilityRoute = { ...route, chain: remaining };

      if (remaining.length === 0) {
        // 链空了 → 用还活着且支持该能力的配置按 priority 重组
        const fallback = this.listConfigs()
          .filter(
            (c) => c.enabled && c.enabledCapabilities.includes(capability),
          )
          .sort((a, b) => a.priority - b.priority)
          .map((c) => c.id);
        if (fallback.length === 0) {
          this.routes.delete(capability);
          await this.store.deleteRoute(capability);
          this.logger.warn(`能力 ${capability} 的路由链已无可用服务商，已清空`);
          continue;
        }
        next.chain = fallback;
        this.logger.log(
          `能力 ${capability} 的路由链已重建：${fallback.join(' → ')}`,
        );
      } else {
        this.logger.log(
          `已从能力 ${capability} 的路由链中移除配置 ${configId}`,
        );
      }

      this.routes.set(capability, next);
      try {
        await this.store.saveRoute(next);
      } catch (e) {
        this.logger.warn(
          `保存路由链失败（内存中已更新）: ${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      }
    }
  }

  /** 配置是否真的可用：启用 + 必填密钥齐全（能解密） */
  private isConfigReady(config: ProviderConfig): boolean {
    const descriptor = this.getDescriptor(config.providerId);
    if (!descriptor) return false;
    const required = descriptor.fields.filter((f) => f.secret && f.required);
    if (required.length === 0) return true;
    let secrets: Record<string, string> = {};
    try {
      secrets = this.secrets.decrypt(config.encryptedSecrets);
    } catch {
      return false;
    }
    return required.every((f) => Boolean(secrets[f.key]));
  }

  /**
   * 每项能力的当前可用性。
   *
   * 「有配置记录」不等于「能用」—— 配置可能没填 Key、被禁用或密钥解不开。
   * 生成页在点「开始生成」前用这个做前置检查，避免跑一半才报 CONFIG_MISSING。
   */
  capabilityStatus(): Array<{
    capability: Capability;
    available: boolean;
    providers: string[];
  }> {
    const all = new Set<Capability>();
    for (const provider of this.providers.values()) {
      for (const cap of provider.descriptor.capabilities) all.add(cap);
    }
    return [...all].map((capability) => {
      const ready = this.listConfigs().filter(
        (c) =>
          c.enabled &&
          c.enabledCapabilities.includes(capability) &&
          this.isConfigReady(c),
      );
      return {
        capability,
        available: ready.length > 0,
        providers: ready.map((c) => c.name),
      };
    });
  }

  listConfigs(providerId?: string): ProviderConfig[] {
    if (providerId) return this.configs.get(providerId) ?? [];
    return [...this.configs.values()].flat();
  }

  getConfig(configId: string): ProviderConfig | undefined {
    for (const list of this.configs.values()) {
      const hit = list.find((c) => c.id === configId);
      if (hit) return hit;
    }
    return undefined;
  }

  async setRoute(route: CapabilityRoute): Promise<void> {
    this.routes.set(route.capability, route);
    try {
      await this.store.saveRoute(route);
    } catch (e) {
      // 数据库不可用时降级为「仅内存态」，理由同 upsertConfig
      this.logger.warn(
        `保存能力路由到数据库失败，仅保留在内存中: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }

  getRoute(capability: Capability): CapabilityRoute | undefined {
    return this.routes.get(capability);
  }

  listRoutes(): CapabilityRoute[] {
    return [...this.routes.values()];
  }

  /**
   * 从数据库加载全部配置与路由（应用启动时调用一次）。
   *
   * 数据库不可用时（开发环境 DB_REQUIRED=false）不阻断启动 ——
   * 只是没有历史配置，用户可以在「服务配置」页新建。
   */
  async hydrate(): Promise<void> {
    let configs: ProviderConfig[] = [];
    let routes: CapabilityRoute[] = [];

    try {
      [configs, routes] = await Promise.all([
        this.store.loadAll(),
        this.store.loadRoutes(),
      ]);
    } catch (e) {
      this.logger.warn(
        `加载服务配置失败，已跳过（数据库不可用时允许降级启动）: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      return;
    }

    this.configs.clear();
    for (const cfg of configs) {
      const list = this.configs.get(cfg.providerId) ?? [];
      list.push(cfg);
      this.configs.set(cfg.providerId, list);
    }

    this.routes.clear();
    for (const r of routes) this.routes.set(r.capability, r);

    this.logger.log(
      `已加载 ${configs.length} 条服务配置、${routes.length} 条能力路由`,
    );
  }

  // ============ 调用 ============

  /**
   * 统一调用入口。按路由链依次尝试，失败自动降级。
   */
  async invoke(
    capability: Capability,
    operation: string,
    input: unknown,
    ctx: InvokeContext,
  ): Promise<unknown> {
    const chain = this.resolveChain(capability, ctx.providerConfigId);

    if (chain.length === 0) {
      throw new ProviderError(
        'CONFIG_MISSING',
        `「${CAPABILITY_META[capability]?.label ?? capability}」能力尚未配置服务商，请到「服务配置」里配置后再试`,
        undefined,
        capability,
      );
    }

    let lastError: ProviderError | undefined;

    for (const configId of chain) {
      const config = this.getConfig(configId);
      if (!config) {
        // 链里引用了不存在的配置 —— 多半是那条配置被删了但链没同步。
        // 必须告警：静默跳过会让「界面显示的降级顺序」和「实际调用行为」不一致，
        // 排查时完全看不出这一环被吃掉了。
        this.logger.warn(
          `路由链中的配置 ${configId} 不存在，已跳过（该能力: ${capability}）`,
        );
        continue;
      }
      if (!config.enabled) continue;

      const provider = this.providers.get(config.providerId);
      if (!provider) continue;
      if (!config.enabledCapabilities.includes(capability)) continue;

      const startedMs = Date.now();
      try {
        const result = await this.invokeOne(
          provider,
          config,
          capability,
          operation,
          input,
          ctx,
        );
        await this.markHealthy(config.id);

        // 审计是旁路，不阻塞、不抛错（见 CallAuditService 的注释）
        const estimate = provider.estimateCost?.(operation, input);
        this.audit.record({
          userId: ctx.userId,
          capability,
          providerId: provider.descriptor.id,
          providerConfigId: config.id,
          operation,
          requestId: ctx.requestId,
          durationMs: Date.now() - startedMs,
          ok: true,
          costAmount: estimate?.amount,
          rawCost: estimate,
        });

        return result;
      } catch (e) {
        const err = toProviderError(e, {
          providerId: provider.descriptor.id,
          capability,
        });
        lastError = err;
        await this.markUnhealthy(config.id, err);
        this.logger.warn(
          `Provider ${provider.descriptor.id}/${operation} 失败: ${err.code} ${err.message}`,
        );

        // 失败也记审计 —— 排查「到底是哪一环挂了、挂了几次」全靠这张表
        this.audit.record({
          userId: ctx.userId,
          capability,
          providerId: provider.descriptor.id,
          providerConfigId: config.id,
          operation,
          requestId: ctx.requestId,
          durationMs: Date.now() - startedMs,
          ok: false,
          errorCode: err.code,
        });

        // 不可重试的错误直接抛给用户，继续降级只是浪费时间
        if (!err.retryable) throw err;
      }
    }

    throw (
      lastError ??
      new ProviderError(
        'UNKNOWN',
        `能力 ${capability} 无可用服务商`,
        undefined,
        capability,
      )
    );
  }

  /**
   * 解析调用链。
   * 优先用显式指定；否则用路由链；路由链为空则回退到「所有支持该能力的启用配置，按优先级排序」。
   */
  private resolveChain(capability: Capability, explicit?: string): string[] {
    if (explicit) return [explicit];

    const route = this.routes.get(capability);
    if (route && route.chain.length > 0) {
      return route.failoverEnabled ? route.chain : [route.chain[0] as string];
    }

    return this.listConfigs()
      .filter((c) => c.enabled && c.enabledCapabilities.includes(capability))
      .sort((a, b) => a.priority - b.priority)
      .map((c) => c.id);
  }

  private async invokeOne(
    provider: BaseProvider,
    config: ProviderConfig,
    capability: Capability,
    operation: string,
    input: unknown,
    ctx: InvokeContext,
  ): Promise<unknown> {
    const timeoutMs = ctx.timeoutMs ?? 30_000;
    const secret = this.resolveSecrets(config);
    const merged: ProviderConfig = {
      ...config,
      options: { ...config.options, ...secret },
    };
    const p = provider.invoke(operation, input, { ...ctx, config: merged });
    return withTimeout(p, timeoutMs, provider.descriptor.id, capability);
  }

  /** 解密凭据。主密钥不出进程，失败说明密文与主密钥不匹配。 */
  private resolveSecrets(config: ProviderConfig): Record<string, string> {
    try {
      return this.secrets.decrypt(config.encryptedSecrets);
    } catch (e) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '凭据解密失败，请重新保存该配置',
        config.providerId,
        undefined,
        false,
        e,
      );
    }
  }

  /**
   * 手工健康检查结果落库（服务配置页「连通性测试」调用）。
   *
   * 不落库的话，页面上的「配置完成度」和运行看板都看不到这次失败，
   * 会出现「明明测过不通，完成度还是绿点」的错觉。
   */
  async recordHealth(
    configId: string,
    ok: boolean,
    detail?: string,
  ): Promise<void> {
    const config = this.getConfig(configId);
    if (!config) return;
    const health: ProviderHealth = {
      ok,
      checkedAt: new Date().toISOString(),
      detail,
      consecutiveFailures: ok
        ? 0
        : (config.health?.consecutiveFailures ?? 0) + 1,
    };
    await this.upsertConfig({ ...config, health });
  }

  private async markHealthy(configId: string): Promise<void> {
    const c = this.getConfig(configId);
    if (!c) return;
    const health: ProviderHealth = {
      ok: true,
      checkedAt: new Date().toISOString(),
      consecutiveFailures: 0,
    };
    await this.upsertConfig({ ...c, health });
  }

  private async markUnhealthy(
    configId: string,
    err: ProviderError,
  ): Promise<void> {
    const c = this.getConfig(configId);
    if (!c) return;
    const prev = c.health?.consecutiveFailures ?? 0;
    await this.upsertConfig({
      ...c,
      health: {
        ok: false,
        checkedAt: new Date().toISOString(),
        detail: err.message,
        consecutiveFailures: prev + 1,
      },
    });
  }
}

/** 给 Promise 加超时包装 */
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  providerId?: string,
  capability?: Capability,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new ProviderError(
          'TIMEOUT',
          `调用超时 (${ms}ms)`,
          providerId,
          capability,
          true,
        ),
      );
    }, ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
  });
}
