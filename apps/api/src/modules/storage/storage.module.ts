import { Module } from '@nestjs/common';
import { ObjectStorageProvider } from './object-storage.provider';
import { TencentCosProvider } from './tencent-cos.provider';
import { ProviderRegistry } from '../../providers/provider.registry';

/**
 * 对象存储模块（可选件）。
 *
 * 只注册 Provider，不创建默认配置 —— 未启用时 `storage.upload` 由
 * 本地合成 Provider 兜底（产物落本机路径）。用户需要「公网 URL」时
 * 才在服务配置里新建实例，不影响现有流程。
 *
 * 两个实现：
 *   - object-storage：S3 兼容（火山 TOS / 阿里 OSS / MinIO / R2）
 *   - tencent-cos：腾讯云 COS 原生签名
 */
@Module({
  providers: [ObjectStorageProvider, TencentCosProvider],
})
export class StorageModule {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly provider: ObjectStorageProvider,
    private readonly cos: TencentCosProvider,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.provider);
    this.registry.register(this.cos);
  }
}
