import { Injectable, Logger } from '@nestjs/common';
import { readdir, stat } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import { existsSync } from 'node:fs';

/**
 * 本地素材库 —— 「素材混剪」管线的数据源。
 *
 * 设计借鉴 MoneyPrinterTurbo 的 materials 预处理：
 * 1. 素材按目录组织（library/scene/*.mp4）
 * 2. 校验最低分辨率（MoneyPrinterTurbo 用 480x480 + 10px 容差）
 * 3. 图片素材按 Ken Burns（缓慢缩放）转成视频片段
 *
 * 我们的实现要点：
 * - 素材检索基于**关键词与场景标签**，而非纯随机 —— 提升内容匹配度
 * - 没有素材时明确报错，而不是静默产出空视频
 */

export interface MaterialAsset {
  path: string;
  name: string;
  kind: 'video' | 'image' | 'audio';
  /** 场景标签，来自目录名或文件名 */
  scene: string;
  duration?: number;
  width?: number;
  height?: number;
  sizeBytes: number;
}

export interface MaterialLibraryOptions {
  /** 素材根目录 */
  rootDir: string;
  /** 最低分辨率（宽高都要满足） */
  minResolution?: number;
  /** 支持的扩展名 */
  videoExts?: string[];
  imageExts?: string[];
  audioExts?: string[];
}

const DEFAULT_VIDEO_EXTS = ['.mp4', '.mov', '.mkv', '.webm', '.avi'];
const DEFAULT_IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];
const DEFAULT_AUDIO_EXTS = ['.mp3', '.wav', '.m4a', '.aac', '.ogg'];

@Injectable()
export class MaterialLibraryService {
  private readonly logger = new Logger(MaterialLibraryService.name);
  private readonly rootDir: string;
  /** 最低分辨率（需要 ffprobe 探测时才校验，扫描阶段先按文件存在性收集） */
  private readonly minResolution: number;
  private readonly videoExts: string[];
  private readonly imageExts: string[];
  private readonly audioExts: string[];

  constructor(options: MaterialLibraryOptions) {
    this.rootDir = resolve(options.rootDir);
    this.minResolution = options.minResolution ?? 480;
    this.videoExts = options.videoExts ?? DEFAULT_VIDEO_EXTS;
    this.imageExts = options.imageExts ?? DEFAULT_IMAGE_EXTS;
    this.audioExts = options.audioExts ?? DEFAULT_AUDIO_EXTS;
  }

  /** 当前最低分辨率配置 */
  get minResolutionValue(): number {
    return this.minResolution;
  }

  /** 素材库根目录是否存在 */
  get exists(): boolean {
    return existsSync(this.rootDir);
  }

  /** 素材库根目录绝对路径 */
  get root(): string {
    return this.rootDir;
  }

  /**
   * 扫描素材库。
   *
   * 目录结构约定：`rootDir/<场景名>/<文件>`
   * 场景名用于后续的内容匹配。
   */
  async scan(): Promise<MaterialAsset[]> {
    if (!this.exists) {
      this.logger.warn(`素材库目录不存在: ${this.rootDir}`);
      return [];
    }

    const assets: MaterialAsset[] = [];

    const walk = async (dir: string, scene: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full, entry.name);
          continue;
        }
        if (!entry.isFile()) continue;

        const ext = extname(entry.name).toLowerCase();
        const isVideo = this.videoExts.includes(ext);
        const isImage = this.imageExts.includes(ext);
        const isAudio = this.audioExts.includes(ext);
        if (!isVideo && !isImage && !isAudio) continue;

        let sizeBytes = 0;
        try {
          sizeBytes = (await stat(full)).size;
        } catch {
          continue;
        }
        if (sizeBytes === 0) continue;

        assets.push({
          path: full,
          name: entry.name.replace(/\.[^.]+$/, ''),
          kind: isVideo ? 'video' : isImage ? 'image' : 'audio',
          scene: scene === '' ? 'default' : scene,
          sizeBytes,
        });
      }
    };

    await walk(this.rootDir, '');
    this.logger.log(`素材库扫描完成：${assets.length} 个素材`);
    return assets;
  }

  /**
   * 按关键词匹配素材。
   *
   * 匹配优先级：
   * 1. 文件名包含关键词（权重最高）
   * 2. 场景目录名包含关键词
   * 3. 都没匹配上则按素材类型轮询（保证至少能用）
   *
   * @param keyword 关键词，通常取自文案中的主题词
   * @param count 需要的素材数量
   */
  async match(keyword: string, count: number): Promise<MaterialAsset[]> {
    const all = await this.scan();
    if (all.length === 0) return [];

    // 只用视频和图片做画面素材
    const visual = all.filter((a) => a.kind === 'video' || a.kind === 'image');

    const kw = keyword.trim().toLowerCase();
    const scored = visual
      .map((a) => {
        let score = 0;
        const name = a.name.toLowerCase();
        const scene = a.scene.toLowerCase();
        if (kw) {
          if (name.includes(kw)) score += 10;
          if (scene.includes(kw)) score += 5;
          // 关键词分词后逐个匹配
          for (const token of kw.split(/\s+/).filter(Boolean)) {
            if (name.includes(token)) score += 3;
            if (scene.includes(token)) score += 1;
          }
        }
        return { asset: a, score };
      })
      .sort((x, y) => y.score - x.score);

    // 有匹配就取前 count 个，没匹配就按顺序轮询取
    const matched = scored.filter((s) => s.score > 0);
    if (matched.length > 0) {
      return matched.slice(0, count).map((m) => m.asset);
    }

    const result: MaterialAsset[] = [];
    for (let i = 0; i < count && visual.length > 0; i++) {
      result.push(visual[i % visual.length]!);
    }
    return result;
  }

  /** 列出所有场景标签 */
  async scenes(): Promise<string[]> {
    const assets = await this.scan();
    return [...new Set(assets.map((a) => a.scene))].sort();
  }
}
