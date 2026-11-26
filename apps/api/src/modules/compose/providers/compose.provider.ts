import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  BaseProvider,
  ProviderError,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
} from '@shuzi/contracts';
import { FfmpegService } from '../ffmpeg.service';
import { MaterialLibraryService } from '../material-library.service';
import { LocalComposeSettings } from '../local-settings.service';
import { generateSrtCues, toAss } from '../srt.service';

/**
 * 视频合成 Provider —— 把 `video.compose` 能力接入 Registry。
 *
 * 覆盖操作：
 *  - `compose`        片段 + 配音 + 字幕 → 成片
 *  - `matchClips`     从素材库检索画面片段
 *  - `composeFromImages` 图片序列 → 成片
 *  - `burnSubtitle`   单独烧录字幕
 *
 * 这条能力是**本地执行**（FFmpeg），不消耗外部额度，所以单条成本接近 0。
 * 这是「素材混剪批量出片」管线成本能做到 ¥0.07 的关键。
 */
@Injectable()
export class ComposeProvider extends BaseProvider {
  readonly descriptor: ProviderDescriptor = {
    id: 'local-compose',
    label: '本地合成（FFmpeg）',
    vendor: '本地（FFmpeg）',
    capabilities: ['video.compose', 'storage.upload'],
    operations: {
      'hotspot.ranking': [],
      'hotspot.works': [],
      'hotspot.categories': [],
      'content.extract': [],
      'content.rewrite': [],
      'llm.chat': [],
      'tts.synthesize': [],
      'tts.clone': [],
      'asr.transcribe': [],
      'image.generate': [],
      'video.generate': [],
      'avatar.render': [],
      'video.compose': [
        'compose',
        'matchClips',
        'composeFromImages',
        'burnSubtitle',
      ],
      'publish.video': [],
      'storage.upload': ['upload'],
    },
    fields: [
      {
        key: 'workDir',
        label: '工作目录',
        type: 'text',
        required: false,
        defaultValue: '',
        helpText: 'FFmpeg 中间文件与成片的输出目录，留空用系统临时目录',
      },
      {
        key: 'ffmpegPath',
        label: 'FFmpeg 路径',
        type: 'text',
        required: false,
        defaultValue: '',
        helpText: '留空自动探测（npm 静态包 → 系统 PATH → 常见安装目录）',
      },
      {
        key: 'materialRoot',
        label: '素材库目录',
        type: 'text',
        required: false,
        defaultValue: '',
        helpText: '留空用仓库根的 storage/materials，按 <场景>/<文件> 组织',
      },
      {
        key: 'videoCodec',
        label: '视频编码器',
        type: 'select',
        required: false,
        defaultValue: 'libx264',
        options: [
          { label: 'libx264（兼容性最好）', value: 'libx264' },
          { label: 'h264_nvenc（NVIDIA 硬件加速）', value: 'h264_nvenc' },
        ],
      },
    ],
    docsUrl: 'https://ffmpeg.org/documentation.html',
    notes:
      '本地执行，不消耗外部额度，单条成本接近 0。需要系统安装 FFmpeg 并加入 PATH。',
    requiresPaidKey: false,
  };

  constructor(
    private readonly ffmpeg: FfmpegService,
    private readonly library: MaterialLibraryService,
    private readonly settings: LocalComposeSettings,
  ) {
    super();
  }

  /**
   * 取当前生效的服务实例。
   *
   * 用界面配置覆盖模块级默认值 ——
   * 「本地合成」表单里的工作目录 / FFmpeg 路径 / 素材库目录 / 视频编码器
   * 必须真的生效，否则就是「看起来能配、其实没用」。
   */
  private services(): {
    ffmpeg: FfmpegService;
    library: MaterialLibraryService;
  } {
    return {
      ffmpeg: this.settings.ffmpeg(this.ffmpeg),
      library: this.settings.library(this.library),
    };
  }

  override async invoke(
    operation: string,
    input: unknown,
    _ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    const data = (input ?? {}) as Record<string, unknown>;
    const svc = this.services();

    switch (operation) {
      case 'compose':
        return this.compose(this.normalizeComposeInput(data), svc.ffmpeg);

      case 'matchClips':
        return this.matchClips(data, svc.library);

      case 'composeFromImages':
        return this.composeFromImages(data, svc.ffmpeg);

      case 'burnSubtitle':
        return this.burnSubtitle(data, svc.ffmpeg);

      case 'upload':
        return this.uploadLocal(data);

      default:
        throw new ProviderError(
          'NOT_FOUND',
          `本地合成 Provider 不支持操作: ${operation}`,
          this.descriptor.id,
          'video.compose',
        );
    }
  }

  /**
   * 本地上传兜底。
   *
   * 没启用对象存储时，`storage.upload` 落到这里：
   *   - 传路径 → 原样返回（产物本来就在磁盘上）
   *   - 传 base64 → 落盘到 storage/uploads 并返回本地绝对路径
   *
   * 返回的 url 是**本地路径**，需要公网 URL 的上游（如数字人）会据此报错，
   * 提示用户去启用对象存储 —— 这是刻意的：默认不把文件传到外部。
   */
  private async uploadLocal(
    data: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const existing = String(data.path ?? '').trim();
    if (existing) {
      return {
        ok: true,
        detail: '本地存储无需上传，产物已保存在本地路径',
        url: existing,
        localPath: existing,
        kind: 'local',
      };
    }

    const base64 = String(data.base64 ?? '').trim();
    if (!base64) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        '本地上传需要 base64 内容或文件路径',
        this.descriptor.id,
        'storage.upload',
      );
    }

    const buffer = Buffer.from(
      base64.replace(/^data:[^;]+;base64,/, ''),
      'base64',
    );
    const rawName = String(data.filename ?? 'file').replace(/[^\w.-]/g, '_');
    const name = `${Date.now()}-${rawName}`;
    // dist 与 src 目录深度一致，都是上跳 6 级到仓库根
    const dir = resolve(__dirname, '../../../../../..', 'storage', 'uploads');
    await mkdir(dir, { recursive: true });
    const filePath = resolve(dir, name);
    await writeFile(filePath, buffer);

    return {
      ok: true,
      detail: '已保存到本地（未启用对象存储）',
      url: filePath,
      localPath: filePath,
      size: buffer.length,
      kind: 'local',
    };
  }

  /**
   * 管线入参 → compose() 内部参数。
   *
   * 管线步骤声明的是语义字段（audioUrl / visuals / aspectRatio），
   * compose() 要的是本地文件参数（clips / audioPath / outputPath）。
   * 这里做一层适配并补默认值（输出路径、画幅映射），管线保持声明式。
   */
  private normalizeComposeInput(
    data: Record<string, unknown>,
  ): Record<string, unknown> {
    const rawClips = data.clips ?? data.visuals ?? [];
    const clips = (Array.isArray(rawClips) ? rawClips : [rawClips])
      .map((v) => {
        if (typeof v === 'string') return v.trim();
        const rec = (v ?? {}) as Record<string, unknown>;
        return String(rec.url ?? rec.path ?? rec.outputPath ?? '').trim();
      })
      .filter((v): v is string => Boolean(v));

    const audioPath = String(
      data.audioPath ?? data.audioUrl ?? data.audioBase64 ?? '',
    ).trim();

    // 输出路径不填时落 storage/outputs，别让「缺少 outputPath」挡住整条链
    let outputPath = String(data.outputPath ?? '').trim();
    if (!outputPath) {
      const outDir = resolve(
        __dirname,
        '../../../../../..',
        'storage',
        'outputs',
      );
      outputPath = resolve(outDir, `output-${Date.now()}.mp4`);
    }

    // 字幕只认字幕文件；asr 的文本产出交给 compose() 里的「按脚本生成」兜底
    const subtitle = String(data.subtitle ?? '');
    const subtitlePath = String(data.subtitlePath ?? '').trim()
      ? String(data.subtitlePath)
      : /\.(srt|ass|vtt)$/i.test(subtitle)
        ? subtitle
        : '';

    const bgmPath = String(data.bgmPath ?? data.bgm ?? '').trim() || undefined;

    // 画幅：显式宽高优先，否则按 aspectRatio 映射（9:16 竖屏为默认）
    const aspect = String(data.aspectRatio ?? '9:16');
    const [w, h] =
      aspect === '16:9'
        ? [1920, 1080]
        : aspect === '1:1'
          ? [1080, 1080]
          : [1080, 1920];

    return {
      ...data,
      clips,
      audioPath,
      outputPath,
      subtitlePath,
      bgmPath,
      audioDuration: Number(data.audioDuration ?? 0),
      width: Number(data.width ?? w),
      height: Number(data.height ?? h),
    };
  }

  /** 片段 + 配音 + 字幕 → 成片 */
  private async compose(
    data: Record<string, unknown>,
    ffmpeg: FfmpegService,
  ): Promise<unknown> {
    const clips = (data.clips as string[]) ?? [];
    const audioPath = String(data.audioPath ?? '');
    const script = String(data.script ?? '');
    const audioDuration = Number(data.audioDuration ?? 0);
    const subtitlePath = String(data.subtitlePath ?? '');
    const outputPath = String(data.outputPath ?? '');

    if (!outputPath) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        '缺少 outputPath',
        this.descriptor.id,
        'video.compose',
      );
    }

    // 字幕生成交给 FfmpegService（它知道画布尺寸，ASS 样式才对得上）
    const result = await ffmpeg.compose({
      clips,
      audioPath,
      // 字幕生成在 FfmpegService 里做（它知道画布尺寸）
      script,
      audioDuration,
      subtitlePath: subtitlePath || undefined,
      bgmPath: data.bgmPath ? String(data.bgmPath) : undefined,
      bgmVolume: Number(data.bgmVolume ?? 0.15),
      voiceVolume: Number(data.voiceVolume ?? 1),
      width: Number(data.width ?? 1080),
      height: Number(data.height ?? 1920),
      outputPath,
      maxDuration: audioDuration > 0 ? audioDuration : undefined,
    });

    return {
      outputPath: result.outputPath,
      duration: result.duration,
    };
  }

  /** 从素材库检索画面片段 */
  private async matchClips(
    data: Record<string, unknown>,
    library: MaterialLibraryService,
  ): Promise<unknown> {
    const keyword = String(data.keyword ?? data.script ?? '');
    const count = Number(data.count ?? 6);
    const assets = await library.match(keyword, count);
    return {
      clips: assets.map((a) => a.path),
      assets: assets.map((a) => ({
        name: a.name,
        scene: a.scene,
        kind: a.kind,
      })),
      count: assets.length,
    };
  }

  /** 图片序列 → 成片（Ken Burns 缓慢缩放） */
  private async composeFromImages(
    data: Record<string, unknown>,
    ffmpeg: FfmpegService,
  ): Promise<unknown> {
    const images = (data.images as string[]) ?? [];
    const audioPath = String(data.audioPath ?? '');
    const outputPath = String(data.outputPath ?? '');
    const audioDuration = Number(data.audioDuration ?? 0);
    const script = String(data.script ?? '');
    const width = Number(data.width ?? 1080);
    const height = Number(data.height ?? 1920);

    if (images.length === 0) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        '没有可用的图片素材',
        this.descriptor.id,
        'video.compose',
      );
    }

    // 每张图分配时长：总时长均分
    const perImage = audioDuration > 0 ? audioDuration / images.length : 3;

    const { mkdir, rm } = await import('node:fs/promises');
    const { dirname, join } = await import('node:path');
    const { randomUUID } = await import('node:crypto');

    const jobDir = join(dirname(outputPath), `.imgjob-${randomUUID()}`);
    await mkdir(jobDir, { recursive: true });

    try {
      // 逐张转成片段（Ken Burns：缓慢放大）
      const segments: string[] = [];
      for (let i = 0; i < images.length; i++) {
        const seg = join(jobDir, `seg-${i}.mp4`);
        const zoom = `scale=${width * 1.15}:${height * 1.15},zoompan=z='min(zoom+0.0008,1.15)':d=${Math.ceil(perImage * 30)}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=30`;
        await ffmpeg.exec([
          '-nostdin',
          '-y',
          '-loop',
          '1',
          '-t',
          perImage.toFixed(3),
          '-i',
          images[i]!,
          '-vf',
          zoom,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-pix_fmt',
          'yuv420p',
          seg,
        ]);
        segments.push(seg);
      }

      // concat 拼接
      const listFile = join(jobDir, 'concat.txt');
      const { writeFile } = await import('node:fs/promises');
      await writeFile(
        listFile,
        segments
          .map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
          .join('\n'),
        'utf8',
      );

      const silent = join(jobDir, 'silent.mp4');
      await ffmpeg.exec([
        '-nostdin',
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listFile,
        '-c',
        'copy',
        '-pix_fmt',
        'yuv420p',
        silent,
      ]);

      // 生成字幕并烧录
      let subPath: string | undefined;
      if (script && audioDuration > 0) {
        const ass = toAss(generateSrtCues(script, audioDuration));
        subPath = join(jobDir, 'sub.ass');
        await writeFile(subPath, ass, 'utf8');
      }

      const finalVideo = subPath ? join(jobDir, 'subtitled.mp4') : silent;
      if (subPath) {
        const escaped = subPath.replace(/\\/g, '/').replace(/:/g, '\\:');
        await ffmpeg.exec([
          '-nostdin',
          '-y',
          '-i',
          silent,
          '-vf',
          `subtitles='${escaped}'`,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-pix_fmt',
          'yuv420p',
          finalVideo,
        ]);
      }

      // 混音
      await ffmpeg.exec([
        '-nostdin',
        '-y',
        '-i',
        finalVideo,
        '-i',
        audioPath,
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-shortest',
        outputPath,
      ]);

      return { outputPath, subtitlePath: subPath };
    } finally {
      await rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** 单独烧录字幕 */
  private async burnSubtitle(
    data: Record<string, unknown>,
    ffmpeg: FfmpegService,
  ): Promise<unknown> {
    const videoPath = String(data.videoPath ?? '');
    const outputPath = String(data.outputPath ?? '');
    const script = String(data.script ?? '');
    const duration = Number(data.duration ?? 0);
    let subPath = String(data.subtitlePath ?? '');

    if (!subPath && script && duration > 0) {
      const ass = toAss(generateSrtCues(script, duration));
      const { writeFile, mkdir } = await import('node:fs/promises');
      const { dirname, join } = await import('node:path');
      subPath = join(dirname(outputPath), `${Date.now()}.ass`);
      await mkdir(dirname(subPath), { recursive: true });
      await writeFile(subPath, ass, 'utf8');
    }

    const escaped = subPath.replace(/\\/g, '/').replace(/:/g, '\\:');
    await ffmpeg.exec([
      '-nostdin',
      '-y',
      '-i',
      videoPath,
      '-vf',
      `subtitles='${escaped}'`,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'copy',
      outputPath,
    ]);

    return { outputPath, subtitlePath: subPath };
  }
}
