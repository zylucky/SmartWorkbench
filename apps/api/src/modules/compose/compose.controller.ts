import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ProviderRegistry } from '../../providers/provider.registry';
import { FfmpegService } from './ffmpeg.service';
import { MaterialLibraryService } from './material-library.service';
import { LocalComposeSettings } from './local-settings.service';

/**
 * 成片模块 API。
 *
 * 提供：
 *  - 任务列表（成片产物）
 *  - 素材库扫描与场景列表
 *  - FFmpeg 可用性检测
 *  - 手动触发一次合成（便于调试与验证）
 */
@Controller('api/v1/compose')
export class ComposeController {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly ffmpeg: FfmpegService,
    private readonly library: MaterialLibraryService,
    private readonly settings: LocalComposeSettings,
  ) {}

  /** 当前生效的 FFmpeg 服务（界面配置优先） */
  private activeFfmpeg(): FfmpegService {
    return this.settings.ffmpeg(this.ffmpeg);
  }

  /** 当前生效的素材库（界面配置优先） */
  private activeLibrary(): MaterialLibraryService {
    return this.settings.library(this.library);
  }

  /** FFmpeg 是否可用 */
  @Get('ffmpeg/status')
  async ffmpegStatus(): Promise<unknown> {
    const ffmpeg = this.activeFfmpeg();
    const library = this.activeLibrary();
    const check = await ffmpeg.checkAvailable();
    return {
      ...check,
      materialRoot: library.exists
        ? '可用'
        : '目录不存在（素材混剪管线会失败）',
      // 让界面能看到「当前实际生效的是哪套路径」
      effective: {
        workDir: ffmpeg.outputDir,
        materialRoot: library.root,
      },
    };
  }

  /** 素材库场景列表 */
  @Get('materials/scenes')
  async scenes(): Promise<unknown> {
    const assets = await this.activeLibrary().scan();
    const grouped = new Map<string, number>();
    for (const a of assets) {
      grouped.set(a.scene, (grouped.get(a.scene) ?? 0) + 1);
    }
    return {
      total: assets.length,
      scenes: [...grouped.entries()].map(([scene, count]) => ({
        scene,
        count,
      })),
    };
  }

  /** 素材匹配预览（不实际合成，用于验证检索效果） */
  @Get('materials/match')
  async match(
    @Query('keyword') keyword = '',
    @Query('count') count = '6',
  ): Promise<unknown> {
    const assets = await this.activeLibrary().match(
      keyword,
      Number(count) || 6,
    );
    return {
      keyword,
      count: assets.length,
      assets: assets.map((a) => ({
        name: a.name,
        scene: a.scene,
        kind: a.kind,
        sizeBytes: a.sizeBytes,
      })),
    };
  }

  /**
   * 手动触发一次合成。
   *
   * 正常流程应该走队列（S4），这个接口用于**验证与调试**：
   * 前端填好参数点一下就能看到结果，不用等队列。
   */
  @Post('run')
  async run(
    @Body()
    body: {
      clips?: string[];
      audioPath?: string;
      script?: string;
      audioDuration?: number;
      subtitlePath?: string;
      bgmPath?: string;
      outputPath?: string;
      width?: number;
      height?: number;
    },
  ): Promise<unknown> {
    const outputPath =
      body.outputPath ??
      `${this.activeFfmpeg().outputDir}/out-${randomUUID()}.mp4`;

    return this.registry.invoke(
      'video.compose',
      'compose',
      {
        clips: body.clips ?? [],
        audioPath: body.audioPath ?? '',
        script: body.script ?? '',
        audioDuration: body.audioDuration ?? 0,
        subtitlePath: body.subtitlePath ?? '',
        bgmPath: body.bgmPath ?? '',
        outputPath,
        width: body.width ?? 1080,
        height: body.height ?? 1920,
      },
      {
        requestId: `compose-${randomUUID()}`,
        userId: 'demo',
        timeoutMs: 600_000,
      },
    );
  }
}
