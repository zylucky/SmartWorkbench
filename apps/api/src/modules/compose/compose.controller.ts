import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { basename, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import yazl from 'yazl';
import { ProviderRegistry } from '../../providers/provider.registry';
import { RenderJobStore } from '../jobs/render-job.store';
import { FfmpegService } from './ffmpeg.service';
import { MaterialLibraryService } from './material-library.service';
import { LocalComposeSettings } from './local-settings.service';
import { RequirePermission } from '../auth/auth.decorators';

/**
 * 成片模块 API。
 *
 * 提供：
 *  - 任务列表 / 详情 / 打包下载（对应 PRD 的 C1/C2/C3）
 *  - 素材库扫描与场景列表
 *  - FFmpeg 可用性检测
 *  - 手动触发一次合成（便于调试与验证）
 */
@Controller('api/v1/compose')
@RequirePermission('compose:view')
export class ComposeController {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly ffmpeg: FfmpegService,
    private readonly library: MaterialLibraryService,
    private readonly settings: LocalComposeSettings,
    private readonly jobs: RenderJobStore,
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

  /* ────────────────────── 成片任务（C1/C2/C3） ────────────────────── */

  /**
   * 任务列表。
   *
   * 支持按状态筛选 + 分页 —— 成片是持续产出的，列表会越来越长，
   * 一次性全返回会让前端首屏越来越慢。
   */
  @Get('jobs')
  async listJobs(
    @Query('status') status = 'all',
    @Query('page') page = '1',
    @Query('pageSize') pageSize = '10',
  ): Promise<unknown> {
    const pageNum = Math.max(1, Number(page) || 1);
    // 上限 100：再大就不是给人看的了，而且会拖慢串行化
    const size = Math.min(100, Math.max(1, Number(pageSize) || 10));
    return this.jobs.list({ status, page: pageNum, pageSize: size });
  }

  /** 任务详情（含步骤明细、文案、产物地址） */
  @Get('jobs/:id')
  async getJob(@Param('id') id: string): Promise<unknown> {
    const job = await this.jobs.findById(id);
    if (!job) {
      throw new NotFoundException(`任务 ${id} 不存在`);
    }
    return job;
  }

  /**
   * 打包下载：原片 + 文案 + 元信息。
   *
   * 用 zip 而不是直接返回视频：
   * PRD 要求「原片 + 文案 + 封面打包」—— 用户拿到手要能直接发平台，
   * 分开下载三个文件在手机上很难管理。
   */
  @Get('jobs/:id/download')
  async downloadJob(@Param('id') id: string): Promise<StreamableFile> {
    const job = await this.jobs.findById(id);
    if (!job) {
      throw new NotFoundException(`任务 ${id} 不存在`);
    }
    if (!job.videoUrl) {
      throw new NotFoundException('该任务还没有产物（可能仍在执行或已失败）');
    }
    if (/^https?:\/\//i.test(job.videoUrl)) {
      // 远程产物不做代理下载 —— 直接给前端地址让它自己取，
      // 服务端中转会白白吃掉带宽和内存。
      throw new NotFoundException(
        '该任务的产物在远程存储上，请直接使用 videoUrl 下载',
      );
    }

    const videoPath = resolve(job.videoUrl);
    // 路径必须落在允许的根目录内 —— 否则构造 `../../etc/passwd` 就能读任意文件
    if (!this.isAllowedArtifactPath(videoPath)) {
      throw new NotFoundException('产物路径不在允许的目录内');
    }
    if (!existsSync(videoPath) || !statSync(videoPath).isFile()) {
      throw new NotFoundException('产物文件已不存在（可能被清理）');
    }

    const zip = new yazl.ZipFile();
    zip.addFile(videoPath, basename(videoPath));
    if (job.script) {
      zip.addBuffer(Buffer.from(job.script, 'utf8'), '文案.txt');
    }
    zip.addBuffer(
      Buffer.from(
        JSON.stringify(
          {
            id: job.id,
            title: job.title,
            pipelineId: job.pipelineId,
            status: job.status,
            durationSec: job.durationSec,
            cost: job.cost,
            createdAt: job.createdAt,
            finishedAt: job.finishedAt,
            steps: job.steps,
          },
          null,
          2,
        ),
        'utf8',
      ),
      '任务信息.json',
    );
    zip.end();

    // 文件名去掉路径分隔符与非法字符，避免某些浏览器把它当路径
    const safeTitle = job.title.replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 40);
    // yazl 的类型声明写的是 NodeJS.ReadableStream 接口，
    // 实际是 PassThrough（Readable 的子类），运行时完全兼容。
    return new StreamableFile(zip.outputStream as unknown as Readable, {
      type: 'application/zip',
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(
        `${safeTitle || job.id}.zip`,
      )}`,
    });
  }

  /**
   * 流式播放成片。
   *
   * 为什么不能直接用 `videoUrl`：它存的是**服务端本地文件路径**
   * （如 `/app/storage/work/out-xxx.mp4`），浏览器访问不到。
   * 这里做一层受控的文件服务。
   *
   * 必须支持 Range 请求：
   * - 不支持的话浏览器无法拖动进度条（不能 seek）
   * - Safari 遇到不支持 Range 的视频源会直接不加载
   */
  @Get('jobs/:id/video')
  async streamVideo(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const job = await this.jobs.findById(id);
    if (!job?.videoUrl) {
      throw new NotFoundException('该任务没有可播放的产物');
    }
    if (/^https?:\/\//i.test(job.videoUrl)) {
      // 远程产物直接重定向，不做服务端中转
      res.redirect(job.videoUrl);
      return;
    }

    const videoPath = resolve(job.videoUrl);
    if (!this.isAllowedArtifactPath(videoPath)) {
      throw new NotFoundException('产物路径不在允许的目录内');
    }
    if (!existsSync(videoPath) || !statSync(videoPath).isFile()) {
      throw new NotFoundException('产物文件已不存在（可能被清理）');
    }

    const total = statSync(videoPath).size;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    // 产物是本地文件且带随机 id，允许缓存但别太久（重新渲染会覆盖）
    res.setHeader('Cache-Control', 'private, max-age=3600');

    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;

        if (Number.isNaN(start) || start >= total || start > end) {
          res.statusCode = 416;
          res.setHeader('Content-Range', `bytes */${total}`);
          res.end();
          return;
        }

        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        createReadStream(videoPath, { start, end }).pipe(res);
        return;
      }
    }

    res.statusCode = 200;
    res.setHeader('Content-Length', String(total));
    createReadStream(videoPath).pipe(res);
  }

  /** 产物路径是否在允许的根目录内（防目录穿越） */
  private isAllowedArtifactPath(filePath: string): boolean {
    const roots = [
      this.activeFfmpeg().outputDir,
      this.activeLibrary().root,
    ].filter(Boolean);

    return roots.some((root) => {
      const r = resolve(root) + sep;
      return resolve(filePath).startsWith(r);
    });
  }

  /**
   * 手动触发一次合成。
   *
   * 正常流程应该走队列（S4），这个接口用于**验证与调试**：
   * 前端填好参数点一下就能看到结果，不用等队列。
   */
  @Post('run')
  @RequirePermission('compose:run')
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
