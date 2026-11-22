import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { resolve } from 'node:path';
import { ProviderRegistry } from '../../providers/provider.registry';
import { FfmpegService } from './ffmpeg.service';
import { MaterialLibraryService } from './material-library.service';

/**
 * 本地合成的实际生效配置。
 *
 * ## 为什么需要这个类
 *
 * 「服务配置」页里「本地合成（FFmpeg）」暴露了 4 个字段：
 * 工作目录 / FFmpeg 路径 / 素材库目录 / 视频编码器。
 * 早期版本这些字段**只在 schema 里声明、代码根本不读** ——
 * 用户在界面上改半天，实际用的还是 .env 里的值。
 * 典型的「看起来能配、其实没用」。
 *
 * 这里把配置真正接上：
 * 1. 从 Registry 里取当前生效的 local-compose 配置
 * 2. 用配置值覆盖模块级默认值（env 解析出来的）
 * 3. 配置为空则回落到默认值 —— 保持「零配置可用」
 *
 * 解析出来的服务实例会做缓存，避免每次调用都新建。
 * 配置变更时通过 `invalidate()` 让缓存失效。
 */
@Injectable()
export class LocalComposeSettings {
  private readonly logger = new Logger(LocalComposeSettings.name);

  /** 缓存键 → 服务实例 */
  private ffmpegCache = new Map<string, FfmpegService>();
  private libraryCache = new Map<string, MaterialLibraryService>();

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly config: ConfigService,
  ) {}

  /** 当前生效的 local-compose 配置（按优先级取第一个启用的） */
  private activeConfigId(): string | undefined {
    return this.registry
      .listConfigs('local-compose')
      .filter((c) => c.enabled)
      .sort((a, b) => a.priority - b.priority)[0]?.id;
  }

  /**
   * 解析出当前生效的路径配置。
   *
   * 优先级：界面配置 > 环境变量 > 内置默认。
   */
  private resolve(): {
    configId: string;
    workDir: string;
    ffmpegPath: string;
    materialRoot: string;
    videoCodec: string;
  } {
    const configId = this.activeConfigId() ?? '';
    const options = (this.registry.getConfig(configId)?.options ??
      {}) as Record<string, unknown>;

    const str = (v: unknown): string =>
      v === null || v === undefined ? '' : String(v).trim();

    const envWorkDir = this.config.get<string>('COMPOSE_WORK_DIR') ?? '';
    const envFfmpeg = this.config.get<string>('FFMPEG_PATH') ?? '';
    const envMaterial = this.config.get<string>('MATERIAL_ROOT') ?? '';
    const envCodec = this.config.get<string>('VIDEO_CODEC') ?? '';

    return {
      configId,
      workDir: str(options.workDir) || envWorkDir,
      ffmpegPath: str(options.ffmpegPath) || envFfmpeg,
      materialRoot: str(options.materialRoot) || envMaterial,
      videoCodec: str(options.videoCodec) || envCodec || 'libx264',
    };
  }

  /**
   * 素材库根目录的绝对路径。
   *
   * 相对路径会按进程 cwd 解析 —— 同一个配置在不同启动目录下指向不同位置，
   * 素材就"找不到"了。所以这里一律转成绝对路径。
   */
  materialRoot(): string {
    const { materialRoot } = this.resolve();
    if (materialRoot) return resolve(materialRoot);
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

  /** 当前生效的 FFmpeg 服务（按配置实例化，带缓存） */
  ffmpeg(defaults: FfmpegService): FfmpegService {
    const r = this.resolve();
    const key = `${r.configId}|${r.ffmpegPath}|${r.workDir}|${r.videoCodec}`;
    const cached = this.ffmpegCache.get(key);
    if (cached) return cached;

    if (!r.ffmpegPath && !r.workDir && r.videoCodec === 'libx264') {
      // 完全用默认值 → 直接复用模块级实例
      return defaults;
    }

    const service = new FfmpegService({
      binPath: r.ffmpegPath || undefined,
      workDir: r.workDir || undefined,
      videoCodec: r.videoCodec,
    });
    this.ffmpegCache.set(key, service);
    this.logger.log(
      `本地合成已应用界面配置：ffmpeg=${r.ffmpegPath || '自动探测'} ` +
        `workDir=${r.workDir || '默认'} codec=${r.videoCodec}`,
    );
    return service;
  }

  /** 当前生效的素材库（按配置实例化，带缓存） */
  library(defaults: MaterialLibraryService): MaterialLibraryService {
    const r = this.resolve();
    const key = `${r.configId}|${r.materialRoot}`;
    const cached = this.libraryCache.get(key);
    if (cached) return cached;

    const root = this.materialRoot();
    if (root === defaults.root) return defaults;

    const service = new MaterialLibraryService({
      rootDir: root,
      minResolution: Number(
        this.config.get<string>('MATERIAL_MIN_RESOLUTION') ?? 480,
      ),
    });
    this.libraryCache.set(key, service);
    this.logger.log(`本地合成已应用界面配置：materialRoot=${root}`);
    return service;
  }

  /** 配置变更后清缓存 */
  invalidate(): void {
    this.ffmpegCache.clear();
    this.libraryCache.clear();
  }
}
