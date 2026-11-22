import { Injectable } from '@nestjs/common';
import type {
  Capability,
  CapabilityRoute,
  ProviderConfig,
} from '@shuzi/contracts';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Provider 配置持久化。
 *
 * 与 Registry 的关系：Registry 负责「内存态 + 路由逻辑」，本类负责「落库」。
 * 写操作后 Registry 会同步更新内存副本，避免每次调用都查库。
 */
@Injectable()
export class ProviderConfigStore {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 数据库未连接时直接跳过写操作。
   *
   * 原因：数据库不可达时，Prisma 的写操作会内部重试并阻塞十几秒。
   * 前端点「保存」时页面会卡住，体验很差。
   * 开发模式（DB_REQUIRED=false）下配置本来就只存内存，跳过写库没有损失。
   */
  private get available(): boolean {
    return this.prisma.isConnected;
  }

  async loadAll(): Promise<ProviderConfig[]> {
    if (!this.available) return [];
    const rows = await this.prisma.providerConfig.findMany({
      orderBy: [{ providerId: 'asc' }, { priority: 'asc' }],
    });
    return rows.map((r) => this.toDomain(r));
  }

  async save(config: ProviderConfig): Promise<void> {
    if (!this.available) {
      throw new Error('数据库未连接，配置仅保存在内存中');
    }
    const data = {
      providerId: config.providerId,
      name: config.name,
      encryptedSecrets: config.encryptedSecrets,
      options: config.options as never,
      enabledCapabilities: config.enabledCapabilities,
      priority: config.priority,
      enabled: config.enabled,
      health: (config.health ?? null) as never,
    };

    await this.prisma.providerConfig.upsert({
      where: { id: config.id },
      create: { id: config.id, ...data },
      update: data,
    });
  }

  async delete(configId: string): Promise<void> {
    if (!this.available) {
      throw new Error('数据库未连接，删除操作已跳过');
    }
    await this.prisma.providerConfig.deleteMany({ where: { id: configId } });
  }

  async loadRoutes(): Promise<CapabilityRoute[]> {
    if (!this.available) return [];
    const rows = await this.prisma.capabilityRoute.findMany();
    return rows.map((r) => ({
      capability: r.capability as Capability,
      chain: r.chain,
      failoverEnabled: r.failoverEnabled,
    }));
  }

  async saveRoute(route: CapabilityRoute): Promise<void> {
    if (!this.available) {
      throw new Error('数据库未连接，路由链仅保存在内存中');
    }
    await this.prisma.capabilityRoute.upsert({
      where: { capability: route.capability },
      create: {
        capability: route.capability,
        chain: route.chain,
        failoverEnabled: route.failoverEnabled,
      },
      update: {
        chain: route.chain,
        failoverEnabled: route.failoverEnabled,
      },
    });
  }

  /** 删除某能力的路由链（该能力已无可用服务商时用） */
  async deleteRoute(capability: Capability): Promise<void> {
    if (!this.available) return;
    await this.prisma.capabilityRoute.deleteMany({ where: { capability } });
  }

  /** DB 行 → 领域对象 */
  private toDomain(row: {
    id: string;
    providerId: string;
    name: string;
    encryptedSecrets: string;
    options: unknown;
    enabledCapabilities: string[];
    priority: number;
    enabled: boolean;
    health: unknown;
    updatedAt: Date;
  }): ProviderConfig {
    return {
      id: row.id,
      providerId: row.providerId,
      name: row.name,
      encryptedSecrets: row.encryptedSecrets,
      options: (row.options ?? {}) as Record<string, unknown>,
      enabledCapabilities: row.enabledCapabilities as Capability[],
      priority: row.priority,
      enabled: row.enabled,
      health: (row.health ?? undefined) as ProviderConfig['health'],
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
