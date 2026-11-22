import { Injectable, Logger } from '@nestjs/common';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { FfmpegService } from './ffmpeg.service';
import { MaterialLibraryService } from './material-library.service';

/**
 * 示例素材生成器 —— 让「素材混剪」管线零配置可用。
 *
 * ## 为什么需要
 *
 * 混剪管线是本平台**唯一不依赖任何付费 API** 的成片路径：
 * 素材来自本地 → FFmpeg 拼接 → 字幕烧录 → 配音混音。
 * 但如果用户还没有任何素材，管线会直接失败，
 * 而「配置好 Key 就能跑」是用户对平台的合理预期。
 *
 * 零配置下自动生成几段占位素材，管线立刻可跑通，
 * 用户把自己的素材放进素材库后删掉示例目录即可。
 *
 * ## 设计约束
 *
 * 1. **只在素材库为空时生成** —— 不覆盖用户已有素材，重复启动也不会重复生成
 * 2. **不阻塞启动** —— 在 onApplicationBootstrap 里异步执行，失败只记日志
 * 3. **失败不阻断** —— FFmpeg 不可用时只是少几段素材，管线仍会明确报「没有素材」
 */

/** 示例素材规格 */
const CLIP_DURATION_SEC = 6;
const CLIP_WIDTH = 720;
const CLIP_HEIGHT = 1280;

/**
 * 场景划分沿用短视频创作流程（开场 / 正文 / 结尾），
 * 目录名同时作为素材库的「场景标签」，参与内容匹配。
 */
const SEED_CLIPS: Array<{
  scene: string;
  file: string;
  color: string;
}> = [
  { scene: '开场', file: '开场-示例一.mp4', color: '0x1F6FEB' },
  { scene: '开场', file: '开场-示例二.mp4', color: '0x4C6EF5' },
  { scene: '正文', file: '正文-示例一.mp4', color: '0x7B61FF' },
  { scene: '正文', file: '正文-示例二.mp4', color: '0x00B8A9' },
  { scene: '结尾', file: '结尾-示例一.mp4', color: '0xF56A6A' },
  { scene: '结尾', file: '结尾-示例二.mp4', color: '0xFF9F43' },
];

@Injectable()
export class SeedMaterialsService {
  private readonly logger = new Logger(SeedMaterialsService.name);
  private done = false;

  constructor(
    private readonly ffmpeg: FfmpegService,
    private readonly library: MaterialLibraryService,
  ) {}

  /**
   * 确保素材库里有东西可用。
   *
   * 幂等：已有素材就什么都不做。
   */
  async ensureSeedMaterials(): Promise<void> {
    if (this.done) return;
    this.done = true;

    try {
      const existing = await this.library.scan();
      if (existing.length > 0) {
        this.logger.log(
          `素材库已有 ${existing.length} 个素材，跳过示例素材生成`,
        );
        return;
      }

      const available = await this.ffmpeg.checkAvailable();
      if (!available.ok) {
        this.logger.warn(
          'FFmpeg 不可用，跳过示例素材生成。混剪管线需要素材与 FFmpeg。',
        );
        return;
      }

      const root = this.library.root;
      await mkdir(root, { recursive: true });

      let created = 0;
      for (const clip of SEED_CLIPS) {
        const dir = join(root, clip.scene);
        await mkdir(dir, { recursive: true });
        const output = join(dir, clip.file);
        try {
          await this.ffmpeg.generatePlaceholderClip({
            outputPath: output,
            durationSec: CLIP_DURATION_SEC,
            width: CLIP_WIDTH,
            height: CLIP_HEIGHT,
            color: clip.color,
          });
          created += 1;
        } catch (e) {
          this.logger.warn(
            `生成示例素材失败（${clip.file}）: ${
              e instanceof Error ? e.message : String(e)
            }`,
          );
        }
      }

      if (created > 0) {
        this.logger.log(
          `已生成 ${created} 段示例素材 → ${root}。` +
            '替换成自己的素材后可以删掉示例目录。',
        );
      }
    } catch (e) {
      this.logger.warn(
        `示例素材生成跳过: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
