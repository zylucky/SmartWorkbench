import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProviderRegistry } from '../../providers/provider.registry';
import { SecretStore } from '../../providers/secret.store';
import type { Capability } from '@shuzi/contracts';

/**
 * 环境变量兜底配置。
 *
 * 目的：让「改 Key 只需改 .env 重启」成为可能，不必每次都去页面点一遍。
 *
 * 规则：
 * 1. 只有当环境变量有值、且内存里**没有**已启用的对应配置时才注入
 *    （不覆盖用户在页面上改过的配置）
 * 2. 注入的配置名里标注「环境变量」，页面上能看出来源
 * 3. 环境变量为空则完全跳过
 *
 * 执行时机：应用级 Bootstrap（所有模块就绪后），
 * 保证在 ProviderRegistry.hydrate() 之后执行。
 */
@Injectable()
export class EnvProviderBootstrap {
  private readonly logger = new Logger(EnvProviderBootstrap.name);

  constructor(
    private readonly config: ConfigService,
    private readonly registry: ProviderRegistry,
    private readonly secrets: SecretStore,
  ) {}

  async bootstrap(): Promise<void> {
    // 免 Key 的降级源先建 —— 不依赖任何环境变量，保证热榜永远有第二条链
    await this.bootstrapPublicHotList();
    // 内置的本地合成也要自动建一份配置 ——
    // 否则 video.compose / storage.upload 这两个能力会因为「没有任何配置记录」
    // 而直接报 CONFIG_MISSING，连本地零配置出片都做不到。
    await this.bootstrapLocalCompose();
    await this.bootstrapRedFox();

    // 其余付费服务商：环境变量有值就自动建一份配置。
    // 这样「改 .env 重启」和「页面配置」两种习惯都能用，
    // 而且页面配置优先（下面每项都先检查是否已有页面配置）。
    await this.bootstrapFromEnv({
      providerId: 'llm-openai-compat',
      envKey: 'LLM_API_KEY',
      name: '大模型-默认（环境变量）',
      capabilities: ['llm.chat', 'content.rewrite'],
      options: {
        baseUrl: this.config.get<string>('LLM_BASE_URL'),
        model: this.config.get<string>('LLM_MODEL'),
      },
    });
    await this.bootstrapFromEnv({
      providerId: 'cloud-tts',
      envKey: 'TTS_API_KEY',
      name: '语音合成-默认（环境变量）',
      capabilities: ['tts.synthesize', 'tts.clone'],
      options: {
        baseUrl: this.config.get<string>('TTS_BASE_URL'),
        appId: this.config.get<string>('TTS_APPID'),
        defaultVoice: this.config.get<string>('TTS_DEFAULT_VOICE'),
      },
    });
    await this.bootstrapFromEnv({
      providerId: 'cloud-video',
      envKey: 'VIDEO_API_KEY',
      name: '云端视频-默认（环境变量）',
      capabilities: ['video.generate'],
      options: {
        baseUrl: this.config.get<string>('VIDEO_BASE_URL'),
        model: this.config.get<string>('VIDEO_MODEL'),
        resolution: this.config.get<string>('VIDEO_RESOLUTION'),
        defaultDuration: Number(
          this.config.get<string>('VIDEO_DEFAULT_DURATION') ?? 5,
        ),
      },
    });

    await this.ensureHotspotRoute();
  }

  /**
   * 通用环境变量兜底配置。
   *
   * 规则与红狐一致：
   * 1. 环境变量没有值 → 完全跳过（该能力就是「未配置」状态）
   * 2. 已经有该服务商的页面配置 → **不覆盖**（页面优先）
   * 3. 否则创建一份，并建立对应能力的路由链
   */
  private async bootstrapFromEnv(spec: {
    providerId: string;
    envKey: string;
    name: string;
    capabilities: Capability[];
    options: Record<string, unknown>;
  }): Promise<void> {
    const apiKey = this.config.get<string>(spec.envKey);
    if (!apiKey) {
      this.logger.log(`未配置 ${spec.envKey}，跳过${spec.name}`);
      return;
    }

    const existing = this.registry
      .listConfigs(spec.providerId)
      .find((c) => c.enabled && c.enabledCapabilities.length > 0);
    if (existing) {
      this.logger.log(
        `已存在${spec.providerId}配置「${existing.name}」，跳过环境变量注入`,
      );
      return;
    }

    // 过滤掉空字符串 / undefined 的选项，避免覆盖 Provider 侧的默认值
    const options: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(spec.options)) {
      if (v === undefined || v === null || v === '') continue;
      options[k] = v;
    }

    const config = {
      id: `${spec.providerId}-env-default`,
      providerId: spec.providerId,
      name: spec.name,
      encryptedSecrets: this.secrets.encrypt({ apiKey }),
      options,
      enabledCapabilities: spec.capabilities,
      priority: 10,
      enabled: true,
      updatedAt: new Date().toISOString(),
    };

    await this.registry.upsertConfig(config);
    this.logger.log(
      `已从 ${spec.envKey} 自动创建配置「${config.name}」` +
        `（能力：${spec.capabilities.join(', ')}）`,
    );

    for (const capability of spec.capabilities) {
      const route = this.registry.getRoute(capability);
      if (route && route.chain.length > 0) continue;
      await this.registry.setRoute({
        capability,
        chain: [config.id],
        failoverEnabled: true,
      });
    }
  }

  /**
   * 建立公开热榜降级配置。
   *
   * 与红狐不同：它**不需要 Key**，所以无条件创建。
   * 优先级 20 —— 排在红狐（10）后面，路由链按 priority 升序，
   * 主源正常时永远先走主源，只有主源失败才切到这里。
   */
  private async bootstrapPublicHotList(): Promise<void> {
    const existing = this.registry
      .listConfigs('public-hotlist')
      .find((c) => c.enabled && c.enabledCapabilities.length > 0);
    if (existing) {
      this.logger.log(`已存在公开热榜配置「${existing.name}」，跳过自动创建`);
      return;
    }

    const config = {
      id: 'public-hotlist-default',
      providerId: 'public-hotlist',
      name: '公开热榜-降级源（免费）',
      encryptedSecrets: '',
      options: {},
      enabledCapabilities: ['hotspot.ranking'] as Capability[],
      priority: 20,
      enabled: true,
      updatedAt: new Date().toISOString(),
    };

    await this.registry.upsertConfig(config);
    this.logger.log('已创建公开热榜降级配置（免 Key，优先级 20）');
  }

  /**
   * 为内置的「本地合成（FFmpeg）」Provider 自动建一份配置。
   *
   * ## 为什么需要
   *
   * Provider 中枢的路由链是从**配置记录**里解析的（`resolveChain` → `listConfigs`），
   * 哪怕这个 Provider 是代码里内置的、根本不需要 Key —— 没有配置记录就等于
   * 「该能力没有服务商」，调用直接抛 CONFIG_MISSING。
   *
   * 这个坑的表现很隐蔽：配置页里能看到「本地合成」这个服务商，
   * 但 `video.compose` 能力却报「尚未配置任何服务商」。
   *
   * 公开热榜（public-hotlist）当初也是踩了同样的坑，已经补上；
   * 这里把本地合成一起补齐 —— 两者都是「零配置就应该能用」的内置能力。
   */
  private async bootstrapLocalCompose(): Promise<void> {
    const existing = this.registry
      .listConfigs('local-compose')
      .find((c) => c.enabled && c.enabledCapabilities.length > 0);
    if (existing) {
      this.logger.log(`已存在本地合成配置「${existing.name}」，跳过自动创建`);
      return;
    }

    const config = {
      id: 'local-compose-default',
      providerId: 'local-compose',
      name: '本地合成-默认（FFmpeg）',
      encryptedSecrets: '',
      options: {},
      enabledCapabilities: ['video.compose', 'storage.upload'] as Capability[],
      priority: 10,
      enabled: true,
      updatedAt: new Date().toISOString(),
    };

    await this.registry.upsertConfig(config);
    this.logger.log('已创建本地合成默认配置（内置 FFmpeg，优先级 10）');
  }

  /**
   * 组装热点热榜的路由链。
   *
   * 规则：
   * 1. 用户在页面上手动配过路由链 → 不覆盖，只在链尾补一个降级源
   * 2. 没配过 → 按 priority 升序把所有启用的热榜配置串成链
   *
   * 第 1 条很重要：用户手动指定「只用某一家」是明确意图，
   * 但链尾补降级源不影响主路径（只在主源报错时才会走到）。
   */
  private async ensureHotspotRoute(): Promise<void> {
    const capability: Capability = 'hotspot.ranking';
    const existing = this.registry.getRoute(capability);

    if (existing && existing.chain.length > 0) {
      const hasFallback = existing.chain.some(
        (id) => this.registry.getConfig(id)?.providerId === 'public-hotlist',
      );
      if (hasFallback) return;

      const fallback = this.registry
        .listConfigs('public-hotlist')
        .find((c) => c.enabled);
      if (!fallback) return;

      await this.registry.setRoute({
        ...existing,
        chain: [...existing.chain, fallback.id],
      });
      this.logger.log(
        `已在热榜路由链末尾追加降级源「${fallback.name}」（主源失败时自动切换）`,
      );
      return;
    }

    const chain = this.registry
      .listConfigs()
      .filter((c) => c.enabled && c.enabledCapabilities.includes(capability))
      .sort((a, b) => a.priority - b.priority)
      .map((c) => c.id);

    if (chain.length === 0) return;

    await this.registry.setRoute({
      capability,
      chain,
      failoverEnabled: true,
    });
    this.logger.log(
      `已建立热榜路由链（${chain.length} 个服务商，按优先级排序）`,
    );
  }

  private async bootstrapRedFox(): Promise<void> {
    const apiKey = this.config.get<string>('REDFOX_API_KEY');
    if (!apiKey) {
      this.logger.log('未配置 REDFOX_API_KEY，跳过红狐自动配置');
      return;
    }

    // 已有用户配置就不覆盖
    const existing = this.registry
      .listConfigs('redfox')
      .find((c) => c.enabled && c.enabledCapabilities.length > 0);
    if (existing) {
      this.logger.log(`已存在红狐配置「${existing.name}」，跳过环境变量注入`);
      return;
    }

    const baseUrl =
      this.config.get<string>('REDFOX_BASE_URL') ?? 'https://redfox.hk';
    const capabilities: Capability[] = [
      'hotspot.ranking',
      'hotspot.works',
      'content.extract',
    ];

    const config = {
      id: 'redfox-env-default',
      providerId: 'redfox',
      name: '红狐-默认（环境变量）',
      encryptedSecrets: this.secrets.encrypt({ apiKey }),
      options: { baseUrl },
      enabledCapabilities: capabilities,
      priority: 10,
      enabled: true,
      updatedAt: new Date().toISOString(),
    };

    await this.registry.upsertConfig(config);
    this.logger.log(
      `已从 REDFOX_API_KEY 自动创建红狐配置「${config.name}」` +
        `（能力：${capabilities.join(', ')}）`,
    );

    // 同时建立能力路由链 ——
    // 否则调用时会走「按 priority 排序的 fallback」，
    // 界面上路由链显示「未配置」，用户看不出实际走的是哪条链。
    for (const capability of capabilities) {
      // 热榜链要带上降级源，由 ensureHotspotRoute 统一组装
      if (capability === 'hotspot.ranking') continue;
      const existing = this.registry.getRoute(capability);
      if (existing && existing.chain.length > 0) continue;
      await this.registry.setRoute({
        capability,
        chain: [config.id],
        failoverEnabled: true,
      });
    }
    this.logger.log(`已建立 ${capabilities.length - 1} 条能力路由链`);
  }
}
