import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { resolve } from 'node:path';
import { ComposeController } from './compose.controller';
import { FfmpegService } from './ffmpeg.service';
import { MaterialLibraryService } from './material-library.service';
import { SeedMaterialsService } from './seed-materials.service';
import { LocalComposeSettings } from './local-settings.service';
import { ComposeProvider } from './providers/compose.provider';
import { ProviderRegistry } from '../../providers/provider.registry';
import { JobsModule } from '../jobs/jobs.module';

/**
 * 解析素材库根目录。
 *
 * 优先用环境变量；没配就落到仓库根的 storage/materials。
 *
 * __dirname 在源码运行时是 apps/api/src/modules/compose，
 * 编译后是 apps/api/dist/modules/compose —— 两种情况往上 5 层都是仓库根
 * （compose → modules → src/dist → api → apps → 仓库根）。
 */
function resolveMaterialRoot(configured?: string): string {
  const value = (configured ?? '').trim();
  if (value) return resolve(value);
  return resolve(
    __dirname,
    '..',
    '..',
    '..',
    '..',
    '..',
    'storage',
    'materials',
  );
}

/**
 * 成片模块。
 *
 * 合成能力是**本地执行**（FFmpeg），不消耗外部额度。
 * 素材库与工作目录都从环境变量读，方便部署时调整。
 */
@Module({
  imports: [ConfigModule, JobsModule],
  controllers: [ComposeController],
  providers: [
    {
      provide: FfmpegService,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new FfmpegService({
          binPath: config.get<string>('FFMPEG_PATH'),
          probePath: config.get<string>('FFPROBE_PATH'),
          workDir: config.get<string>('COMPOSE_WORK_DIR'),
          videoCodec: config.get<string>('VIDEO_CODEC'),
        }),
    },
    {
      provide: MaterialLibraryService,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new MaterialLibraryService({
          // 未配置时用仓库根的 storage/materials。
          // 不能用相对路径 —— 相对路径取决于进程 cwd，
          // 从 apps/api 启动会落到 apps/api/storage，
          // 从仓库根启动又落到仓库根/storage，素材就分散了。
          rootDir: resolveMaterialRoot(config.get<string>('MATERIAL_ROOT')),
          minResolution: Number(
            config.get<string>('MATERIAL_MIN_RESOLUTION') ?? 480,
          ),
        }),
    },
    SeedMaterialsService,
    LocalComposeSettings,
    ComposeProvider,
  ],
  exports: [
    FfmpegService,
    MaterialLibraryService,
    SeedMaterialsService,
    LocalComposeSettings,
  ],
})
export class ComposeModule {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly compose: ComposeProvider,
    private readonly seed: SeedMaterialsService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.compose);
  }

  /**
   * 素材库为空时自动生成示例素材。
   *
   * 放在 onApplicationBootstrap 而不是 onModuleInit：
   * 生成素材要调 FFmpeg（每段约 2 秒），不能拖慢服务启动。
   */
  onApplicationBootstrap(): void {
    void this.seed.ensureSeedMaterials();
  }
}
