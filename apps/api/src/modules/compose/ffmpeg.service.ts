import { Injectable, Logger } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  FFMPEG_INSTALL_GUIDE,
  resolveFfmpegPath,
  resolveFfprobePath,
} from './ffmpeg-path';
import { generateSrtCues, toAss } from './srt.service';

/**
 * FFmpeg 合成服务 —— 成片模块的媒体处理核心。
 *
 * 实现思路借鉴 MoneyPrinterTurbo（144.9k★, MIT）的 video.py，但用 Node 实现：
 *
 * 1. **拼接用 concat demuxer 而非 filter_complex**
 *    MoneyPrinterTurbo 的注释说得很清楚：
 *    「使用 ffmpeg 只做一次串联与编码，避免逐段合并时反复重编码，
 *      从而降低画质劣化与颜色偏移风险」
 *    concat demuxer 只需一次编码，比 filter_complex 的 concat filter 快得多。
 *
 * 2. **色彩统一用 BT.709**
 *    `-vf scale=out_color_matrix=bt709:out_range=tv,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv`
 *    这是 MoneyPrinterTurbo 的 `_BT709_FFMPEG_PARAMS`。不做这一步，
 *    不同来源的片段拼接后会出现明显色差。
 *
 * 3. **字幕用 ASS 而非 SRT**
 *    ASS 能精确控制字体/字号/描边/阴影/边距，SRT 烧录要靠 force_style 转写，
 *    参数长且容易出错（尤其 Windows 路径转义）。
 *
 * 4. **音频统一 AAC 192k / 30fps / yuv420p**
 *    保证各平台（视频号/抖音/B站）都能正常播放。
 */

export interface FfmpegConfig {
  /** ffmpeg 可执行文件路径 */
  binPath?: string;
  /** ffprobe 可执行文件路径 */
  probePath?: string;
  /** 工作目录（临时文件），默认系统 temp */
  workDir?: string;
  /** 视频编码器，默认 libx264 */
  videoCodec?: string;
  /** 编码线程数 */
  threads?: number;
}

export interface ComposeInput {
  /** 视频片段（已下载到本地） */
  clips: string[];
  /** 配音音频 */
  audioPath: string;
  /** 口播稿全文 —— 提供时自动生成字幕（ASR 不可用时的兜底） */
  script?: string;
  /** 配音音频时长（秒），用于生成字幕时间轴 */
  audioDuration?: number;
  /** 字幕文件（ASS 或 SRT）。给了就用它，不给则按 script 自动生成 */
  subtitlePath?: string;
  /** BGM 文件 */
  bgmPath?: string;
  /** BGM 音量 0-1 */
  bgmVolume?: number;
  /** 配音音量 0-1 */
  voiceVolume?: number;
  /** 画布宽高 */
  width?: number;
  height?: number;
  /** 输出文件路径 */
  outputPath: string;
  /** 最大时长（秒），一般等于音频时长 */
  maxDuration?: number;
}

export interface MediaInfo {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  hasVideo: boolean;
}

@Injectable()
export class FfmpegService {
  private readonly logger = new Logger(FfmpegService.name);
  private readonly binPath: string;
  private readonly probePath: string;
  private readonly workDir: string;
  private readonly videoCodec: string;
  private readonly threads: number;

  constructor(config: FfmpegConfig = {}) {
    // 空字符串一律视为「未指定」。
    //
    // 这个细节很容易踩：.env 里写 `COMPOSE_WORK_DIR=`（留空）时，
    // config.get() 拿到的是空字符串而不是 undefined，
    // 用 `??` 判断会让默认值失效 —— workDir 变成 ''，
    // 于是所有产物路径都拼成 `/out-xxx.mp4` 直接写到根目录，
    // 而且产物路径校验（必须在工作目录内）也会全部判失败。
    const pick = (v?: string): string | undefined => {
      const t = v?.trim();
      return t ? t : undefined;
    };

    // 路径探测顺序：显式配置 → npm 静态包 → 系统 PATH → 常见安装目录
    const explicitBin =
      pick(config.binPath) || pick(process.env['FFMPEG_PATH']);
    const explicitProbe =
      pick(config.probePath) || pick(process.env['FFPROBE_PATH']);

    this.binPath = explicitBin || resolveFfmpegPath() || 'ffmpeg';
    this.probePath = explicitProbe || resolveFfprobePath() || 'ffprobe';
    this.workDir = pick(config.workDir) ?? join(tmpdir(), 'shuzi-compose');
    this.videoCodec = pick(config.videoCodec) ?? 'libx264';
    this.threads = config.threads ?? 2;
  }

  /** 工作目录（对外只读，用于拼输出路径） */
  get outputDir(): string {
    return this.workDir;
  }

  /**
   * 用已解析的 ffmpeg 可执行文件执行一段命令。
   *
   * 为什么要暴露这个：
   * Provider 里有些操作（图片转 Ken Burns 片段、单独烧字幕）需要自己拼参数，
   * 早期版本直接 spawn 裸命令 'ffmpeg' —— 那就绕过了
   * 「npm 静态包 → PATH → 常见安装目录」的探测链，
   * 在没装系统 FFmpeg 的机器上直接 spawn ENOENT。
   */
  async exec(args: string[]): Promise<{ stdout: string; stderr: string }> {
    return this.run(this.binPath, args);
  }

  /** 检查 ffmpeg / ffprobe 是否可用 */
  async checkAvailable(): Promise<{ ok: boolean; detail: string }> {
    try {
      const out = await this.run(this.probePath, ['-version']);
      const first = out.stdout.split('\n')[0] ?? '';
      return { ok: true, detail: first.trim() };
    } catch (e) {
      // 路径是绝对路径 = 探测找到了但跑不起来（通常是权限不足），
      // 这跟「压根没装」是两回事，给的提示必须区分开。
      const looksResolved =
        this.probePath.includes('/') || this.probePath.includes('\\');
      const reason = e instanceof Error ? e.message : String(e);
      return {
        ok: false,
        detail: looksResolved
          ? `已找到 ffprobe（${this.probePath}）但无法执行：${reason}\n` +
            `多半是执行位缺失，可执行 chmod +x "${this.probePath}" 后重试。`
          : `未找到 ffmpeg/ffprobe。\n${FFMPEG_INSTALL_GUIDE}`,
      };
    }
  }

  /** 用 ffprobe 读取媒体信息 */
  async probe(filePath: string): Promise<MediaInfo> {
    const { stdout } = await this.run(this.probePath, [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ]);

    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
      }>;
    };

    const streams = parsed.streams ?? [];
    const video = streams.find((s) => s.codec_type === 'video');
    const audio = streams.find((s) => s.codec_type === 'audio');

    return {
      duration: Number(parsed.format?.duration ?? 0),
      width: video?.width ?? 0,
      height: video?.height ?? 0,
      hasVideo: !!video,
      hasAudio: !!audio,
    };
  }

  /**
   * 合成成片。
   *
   * 流程（对齐 MoneyPrinterTurbo 的阶段划分）：
   *   1. 统一各片段的编码参数与画布（缩放 + 色彩空间）
   *   2. concat demuxer 拼接成无声视频
   *   3. 叠加字幕（ASS burn）
   *   4. 混入配音与 BGM
   *   5. 输出最终 MP4
   *
   * 分步执行而不是一条龙，是为了每步都能单独失败重试，
   * 也便于中间产物排查（MoneyPrinterTurbo 也是分步的）。
   */
  async compose(
    input: ComposeInput,
  ): Promise<{ outputPath: string; duration: number }> {
    const {
      clips,
      audioPath,
      script,
      audioDuration,
      subtitlePath,
      bgmPath,
      bgmVolume = 0.15,
      voiceVolume = 1.0,
      width = 1080,
      height = 1920,
      outputPath,
      maxDuration,
    } = input;

    if (clips.length === 0) {
      throw new Error('没有可用的视频片段');
    }

    await mkdir(dirname(outputPath), { recursive: true });
    const jobDir = join(this.workDir, randomUUID());
    await mkdir(jobDir, { recursive: true });

    try {
      // ── 步骤 0：没有字幕文件时，用口播稿自动生成 ──
      let subPath = subtitlePath;
      if (!subPath && script) {
        const duration = audioDuration ?? maxDuration ?? 0;
        if (duration > 0) {
          const ass = toAss(generateSrtCues(script, duration), {
            width,
            height,
          });
          subPath = join(jobDir, 'auto.ass');
          await writeFile(subPath, ass, 'utf8');
        }
      }

      // ── 步骤 1：统一每个片段的编码参数 ──
      const normalized: string[] = [];
      for (let i = 0; i < clips.length; i++) {
        const out = join(jobDir, `norm-${i}.mp4`);
        await this.normalizeClip(clips[i]!, out, width, height);
        normalized.push(out);
      }

      // ── 步骤 2：concat demuxer 拼接 ──
      const concatList = join(jobDir, 'concat.txt');
      const listContent = normalized
        .map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
        .join('\n');
      await writeFile(concatList, listContent, 'utf8');

      const silentVideo = join(jobDir, 'silent.mp4');
      await this.concatVideos(concatList, silentVideo, maxDuration);

      // ── 步骤 3：叠加字幕 ──
      let withSubtitle = silentVideo;
      if (subPath) {
        withSubtitle = join(jobDir, 'subtitled.mp4');
        await this.burnSubtitle(silentVideo, withSubtitle, subPath);
      }

      // ── 步骤 4：混音（配音 + BGM）──
      await this.muxAudio(withSubtitle, audioPath, outputPath, {
        bgmPath,
        bgmVolume,
        voiceVolume,
        maxDuration,
      });

      const info = await this.probe(outputPath);
      this.logger.log(
        `成片完成: ${outputPath} (${info.width}x${info.height}, ${info.duration.toFixed(2)}s)`,
      );

      return { outputPath, duration: info.duration };
    } finally {
      // 清理中间产物
      await rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * 统一单个片段的编码参数。
   *
   * 关键：
   * - scale + pad 到目标画布（保持比例，不裁切内容）
   * - setsar=1 修正非方形像素（不同来源素材 SAR 常常不一致，
   *   不修的话拼接后画面会被拉伸）
   * - BT.709 色彩空间统一，避免拼接后色差
   */
  private async normalizeClip(
    input: string,
    output: string,
    width: number,
    height: number,
  ): Promise<void> {
    const vf = [
      // 等比缩放后居中裁切填充（cover 模式，与 MoneyPrinterTurbo 的 cover 一致）
      `scale=${width}:${height}:force_original_aspect_ratio=increase`,
      `crop=${width}:${height}`,
      'setsar=1',
      'scale=out_color_matrix=bt709:out_range=tv',
      'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
    ].join(',');

    await this.run(this.binPath, [
      '-nostdin',
      '-y',
      '-i',
      input,
      '-vf',
      vf,
      '-c:v',
      this.videoCodec,
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-threads',
      String(this.threads),
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-an',
      output,
    ]);
  }

  /**
   * concat demuxer 拼接。
   *
   * 用 `-c copy` 直接复制码流，**不重编码** —— 这是 MoneyPrinterTurbo
   * 「避免反复重编码降低画质」的核心手段。因为上一步已经把所有片段
   * 统一成了同样的编码参数，所以 copy 是安全的。
   */
  private async concatVideos(
    listFile: string,
    output: string,
    maxDuration?: number,
  ): Promise<void> {
    const args = [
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
    ];
    if (maxDuration && maxDuration > 0) {
      args.push('-t', maxDuration.toFixed(3));
    }
    args.push(output);

    await this.run(this.binPath, args);
  }

  /**
   * 烧录字幕。
   *
   * 用 `subtitles` filter 加载 ASS 文件。
   * Windows 路径要转义：盘符冒号、反斜杠、单引号。
   */
  private async burnSubtitle(
    input: string,
    output: string,
    subtitlePath: string,
  ): Promise<void> {
    const escaped = this.escapeFilterPath(subtitlePath);

    await this.run(this.binPath, [
      '-nostdin',
      '-y',
      '-i',
      input,
      '-vf',
      `subtitles='${escaped}':fontsdir='C\\:/Windows/Fonts'`,
      '-c:v',
      this.videoCodec,
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-c:a',
      'copy',
      output,
    ]);
  }

  /**
   * 混音并封装输出。
   *
   * BGM 用 `-stream_loop -1` 循环铺满，再用 volume 调整音量，
   * 最后用 amix 混合。BGM 失败不阻断出片（降级为只有配音）。
   */
  private async muxAudio(
    videoPath: string,
    audioPath: string,
    output: string,
    opts: {
      bgmPath?: string;
      bgmVolume: number;
      voiceVolume: number;
      maxDuration?: number;
    },
  ): Promise<void> {
    const { bgmPath, bgmVolume, voiceVolume, maxDuration } = opts;

    // 基础：视频 + 配音
    const args: string[] = ['-nostdin', '-y', '-i', videoPath, '-i', audioPath];

    let filter: string;
    if (bgmPath) {
      args.push('-stream_loop', '-1', '-i', bgmPath);
      // 配音 → volume → atrim；BGM → volume → atrim（截到视频长度）
      filter = [
        `[1:a]volume=${voiceVolume}[voice];` +
          `[2:a]volume=${bgmVolume},atrim=0:${maxDuration ?? 3600},afade=t=out:st=${Math.max(0, (maxDuration ?? 60) - 3)}:d=3[bgm];` +
          `[voice][bgm]amix=inputs=2:duration=first:dropout_transition=2[aout]`,
      ].join('');
      args.push('-filter_complex', filter, '-map', '0:v', '-map', '[aout]');
    } else {
      filter = `[1:a]volume=${voiceVolume}[aout]`;
      args.push('-filter_complex', filter, '-map', '0:v', '-map', '[aout]');
    }

    args.push(
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '44100',
      '-shortest',
    );
    if (maxDuration && maxDuration > 0) {
      args.push('-t', maxDuration.toFixed(3));
    }
    args.push(output);

    try {
      await this.run(this.binPath, args);
    } catch (e) {
      if (!bgmPath) throw e;
      // BGM 混音失败 → 降级为只用配音重试
      this.logger.warn(
        `BGM 混音失败，降级为纯配音: ${e instanceof Error ? e.message : String(e)}`,
      );
      await this.run(this.binPath, [
        '-nostdin',
        '-y',
        '-i',
        videoPath,
        '-i',
        audioPath,
        '-filter_complex',
        `[1:a]volume=${voiceVolume}[aout]`,
        '-map',
        '0:v',
        '-map',
        '[aout]',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-shortest',
        output,
      ]);
    }
  }

  /**
   * 生成一段占位素材（纯色 + 色相流动 + 轻微噪点）。
   *
   * 用途：让「素材混剪」管线在用户还没准备素材时也能开箱跑通 ——
   * 混剪管线不依赖任何付费 API，理应零配置可用。
   * 用户把自己的素材放进素材库后，示例素材可以直接删掉。
   *
   * 不用 `gradients` 滤镜：ffmpeg 静态包里没有该滤镜（只有 color / testsrc2），
   * 用 hue 的时间表达式做色相流动，兼容性最好。
   */
  async generatePlaceholderClip(opts: {
    outputPath: string;
    durationSec: number;
    width: number;
    height: number;
    /** 十六进制颜色，如 0x1F6FEB */
    color: string;
  }): Promise<void> {
    const { outputPath, durationSec, width, height, color } = opts;
    const dur = Math.max(1, Math.round(durationSec));

    const args = [
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=${width}x${height}:d=${dur}:r=30`,
      '-vf',
      // 色相随时间转一圈 + 轻微噪点，避免纯色看起来像"坏了"
      `hue=H=2*PI*t/${dur}:s=1.25,noise=alls=5:allf=t,format=yuv420p`,
      '-c:v',
      this.videoCodec,
      '-preset',
      'veryfast',
      '-crf',
      '30',
      outputPath,
    ];

    await this.run(this.binPath, args);
  }

  /**
   * 转义 ffmpeg filter 中的路径。
   *
   * Windows 路径 `C:\a\b.srt` → `C\:/a/b.srt`
   * 冒号要转义，否则会被当成 filter 参数分隔符。
   */
  private escapeFilterPath(filePath: string): string {
    return resolve(filePath)
      .replace(/\\/g, '/')
      .replace(/:/g, '\\:')
      .replace(/'/g, "\\'");
  }

  /** 执行命令并收集输出 */
  private run(
    bin: string,
    args: string[],
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolvePromise, rejectPromise) => {
      const proc = spawn(bin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';

      proc.stdout.on('data', (d: Buffer) => {
        stdout += d.toString();
      });
      proc.stderr.on('data', (d: Buffer) => {
        stderr += d.toString();
      });

      proc.on('error', (err) => {
        rejectPromise(
          new Error(
            `执行 ${bin} 失败: ${err.message}. ` +
              '请确认已安装 FFmpeg 并加入 PATH。',
          ),
        );
      });

      proc.on('close', (code) => {
        if (code === 0) {
          resolvePromise({ stdout, stderr });
        } else {
          // ffmpeg 的错误信息在 stderr，取最后 20 行便于排查
          const tail = stderr.split('\n').slice(-20).join('\n');
          rejectPromise(new Error(`${bin} 退出码 ${code}:\n${tail}`));
        }
      });
    });
  }
}
