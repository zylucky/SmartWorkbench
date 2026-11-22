import { describe, expect, it, beforeAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, rm, stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  resolveFfmpegPath,
  resolveFfprobePath,
} from '../src/modules/compose/ffmpeg-path';
import { FfmpegService } from '../src/modules/compose/ffmpeg.service';
import {
  buildSrt,
  generateSrtCues,
  toAss,
} from '../src/modules/compose/srt.service';

const exec = promisify(execFile);

/**
 * 真实成片测试 —— 用真 FFmpeg 跑完整合成链路。
 *
 * 这是最有价值的一类测试：不 mock 任何东西，
 * 真的生成测试素材 → 真的合成 → 真的校验输出文件。
 *
 * FFmpeg 不可用时整组跳过（skip），不阻塞 CI 的其他测试。
 */
const ffmpegPath = resolveFfmpegPath();
const ffprobePath = resolveFfprobePath();
const hasFfmpeg = !!ffmpegPath && !!ffprobePath;

const workDir = join(tmpdir(), 'shuzi-compose-test');
const clips: string[] = [];
let audioPath = '';

beforeAll(async () => {
  if (!hasFfmpeg) return;

  await rm(workDir, { recursive: true, force: true });
  await mkdir(workDir, { recursive: true });

  // ── 造测试素材 ──
  // 1) 两段 3 秒的彩色视频（带音频），分辨率不同以验证归一化
  for (let i = 0; i < 2; i++) {
    const color = i === 0 ? 'red' : 'blue';
    const out = join(workDir, `clip-${i}.mp4`);
    await exec(ffmpegPath!, [
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=640x480:d=3`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${300 + i * 200}:d=3`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      out,
    ]);
    clips.push(out);
  }

  // 2) 一段 6 秒的配音音频
  audioPath = join(workDir, 'voice.mp3');
  await exec(ffmpegPath!, [
    '-nostdin',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:d=6',
    '-c:a',
    'libmp3lame',
    '-q:a',
    '5',
    audioPath,
  ]);
}, 120_000);

describe('FFmpeg 合成链路', () => {
  it.skipIf(!hasFfmpeg)('能读取媒体信息', async () => {
    const svc = new FfmpegService({
      binPath: ffmpegPath,
      probePath: ffprobePath,
    });
    const info = await svc.probe(clips[0]!);
    expect(info.width).toBe(640);
    expect(info.height).toBe(480);
    expect(info.hasVideo).toBe(true);
    expect(info.hasAudio).toBe(true);
    expect(info.duration).toBeGreaterThan(2);
  });

  it.skipIf(!hasFfmpeg)(
    '能产出可播放的成片',
    async () => {
      const svc = new FfmpegService({
        binPath: ffmpegPath,
        probePath: ffprobePath,
        workDir: workDir,
      });

      const output = join(workDir, 'out', 'final.mp4');
      const script =
        '今天聊聊新手做自媒体最常犯的三个错误。第一个是选题太宽，没有明确方向。第二个是追热点没有沉淀。第三个是不复盘数据。';

      const result = await svc.compose({
        clips,
        audioPath,
        script,
        audioDuration: 6,
        outputPath: output,
        width: 720,
        height: 1280,
        maxDuration: 6,
      });

      // 产物存在且非空
      const st = await stat(result.outputPath);
      expect(st.size).toBeGreaterThan(1000);

      // 是合法的视频容器
      const info = await svc.probe(result.outputPath);
      expect(info.width).toBe(720);
      expect(info.height).toBe(1280);
      expect(info.hasVideo).toBe(true);
      expect(info.hasAudio).toBe(true);
      // 时长接近音频时长
      expect(info.duration).toBeGreaterThan(4);
      expect(info.duration).toBeLessThan(8);
    },
    120_000,
  );

  it.skipIf(!hasFfmpeg)(
    '能烧录字幕',
    async () => {
      const svc = new FfmpegService({
        binPath: ffmpegPath,
        probePath: ffprobePath,
        workDir: workDir,
      });

      // 先写 ASS 字幕
      const cues = generateSrtCues('第一句字幕。第二句字幕。', 4);
      const assPath = join(workDir, 'sub.ass');
      await (
        await import('node:fs/promises')
      ).writeFile(assPath, toAss(cues), 'utf8');

      const output = join(workDir, 'out', 'with-sub.mp4');
      await svc.compose({
        clips,
        audioPath,
        subtitlePath: assPath,
        outputPath: output,
        width: 720,
        height: 1280,
        maxDuration: 6,
      });

      const st = await stat(output);
      expect(st.size).toBeGreaterThan(1000);
    },
    120_000,
  );

  it.skipIf(!hasFfmpeg)(
    'SRT 格式合法可被 ffmpeg 解析',
    async () => {
      const srt = buildSrt('第一句话。第二句话。第三句话。', 6);
      const srtPath = join(workDir, 'test.srt');
      await (await import('node:fs/promises')).writeFile(srtPath, srt, 'utf8');

      // 用 ffmpeg 把 SRT 转成 ASS，能转说明格式正确
      const assPath = join(workDir, 'converted.ass');
      await exec(ffmpegPath!, ['-nostdin', '-y', '-i', srtPath, assPath]);

      const ass = await readFile(assPath, 'utf8');
      expect(ass).toContain('[Events]');
      expect(ass).toContain('Dialogue:');
    },
    60_000,
  );

  it.skipIf(!hasFfmpeg)('没有片段时报错', async () => {
    const svc = new FfmpegService({
      binPath: ffmpegPath,
      probePath: ffprobePath,
      workDir: workDir,
    });
    await expect(
      svc.compose({
        clips: [],
        audioPath,
        outputPath: join(workDir, 'out', 'empty.mp4'),
      }),
    ).rejects.toThrow(/没有可用的视频片段/);
  });
});

describe('FFmpeg 可用性检测', () => {
  it.skipIf(!hasFfmpeg)('检测到可用', async () => {
    const svc = new FfmpegService({
      binPath: ffmpegPath,
      probePath: ffprobePath,
    });
    const res = await svc.checkAvailable();
    expect(res.ok).toBe(true);
    expect(res.detail).toContain('ffprobe');
  });

  it('路径不存在时给出可操作的提示', async () => {
    const svc = new FfmpegService({
      binPath: 'definitely-not-exist-ffmpeg',
      probePath: 'definitely-not-exist-ffprobe',
    });
    const res = await svc.checkAvailable();
    expect(res.ok).toBe(false);
    // 提示里必须有安装方法，不能只说「不可用」
    expect(res.detail).toContain('ffmpeg');
    expect(res.detail.length).toBeGreaterThan(20);
  });
});
