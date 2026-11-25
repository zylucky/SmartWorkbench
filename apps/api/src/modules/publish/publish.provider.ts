import { Injectable, Logger } from '@nestjs/common';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  BaseProvider,
  PUBLISH_PLATFORMS,
  PUBLISH_PLATFORM_META,
  ProviderError,
  type Capability,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  type PublishPlatform,
} from '@shuzi/contracts';

/**
 * 多平台分发 Provider（能力 `publish.video`）。
 *
 * ## 两种模式，按平台能力分流
 *
 * - **auto**：调平台开放接口真实发布（抖音 / TikTok）
 * - **export**：生成发布包（视频 + 文案 + 指引），用户手动上传
 *   （视频号 / 小红书 / B站 —— 它们没有面向开发者的公开投稿 API）
 *
 * 这里的「诚实」是刻意设计：把它写成「一键发布全平台」很容易，
 * 但视频号和小红书根本没有开放投稿接口，只能靠模拟点击这类脆弱手段，
 * 上线后必然天天坏。不如明确区分，用户至少知道下一步该干什么。
 *
 * ## 接口实现的边界
 *
 * 抖音与 TikTok 的请求路径、必需参数按官方文档实现，
 * 但没有真实企业凭证无法端到端联调。因此：
 * - 连通性测试会用真实 token 请求用户信息接口，能验出 token 是否有效
 * - 发布失败时把上游的 HTTP 状态和响应体原样带回，不做模糊化处理
 */

/** 单次上传的读超时 */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;

@Injectable()
export class MultiPublishProvider extends BaseProvider {
  private readonly logger = new Logger(MultiPublishProvider.name);

  readonly descriptor: ProviderDescriptor = {
    id: 'publish-multi',
    label: '多平台分发',
    vendor: '抖音开放平台 / TikTok Content Posting API / 本地导出包',
    // 一个 Provider 实例对应一个平台 —— 用户要给每个平台建一份配置，
    // 这样路由链、优先级、健康状态都能按平台独立管理。
    capabilities: ['publish.video' as Capability],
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
      'video.compose': [],
      'publish.video': ['publish'],
      'storage.upload': [],
    },
    requiresPaidKey: true,
    notes:
      '视频号 / 小红书 / B站 无公开投稿 API，选择这三个平台时走「导出发布包」模式',
    fields: [
      {
        key: 'platform',
        label: '发布平台',
        type: 'select',
        required: true,
        defaultValue: PUBLISH_PLATFORMS[0],
        options: PUBLISH_PLATFORMS.map((p) => ({
          label: PUBLISH_PLATFORM_META[p].label,
          value: p,
        })),
        helpText: '每个平台建一份配置，方便单独配 token 与优先级',
      },
      {
        key: 'accessToken',
        label: 'Access Token',
        type: 'password',
        required: true,
        secret: true,
        helpText: '平台开放接口的访问令牌（auto 模式必填；export 模式可留空）',
      },
      {
        key: 'openId',
        label: 'Open ID',
        type: 'password',
        required: false,
        secret: true,
        helpText: '抖音必填（开放平台授权后获得）',
      },
      {
        key: 'clientKey',
        label: 'Client Key',
        type: 'password',
        required: false,
        secret: true,
        helpText: '抖音必填（应用的 client_key）',
      },
      {
        key: 'exportDir',
        label: '发布包目录',
        type: 'text',
        required: false,
        helpText: '留空则放在合成工作目录下的 publish/ 子目录',
      },
    ],
  };

  override async invoke(
    operation: string,
    input: unknown,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    const data = (input ?? {}) as Record<string, unknown>;
    switch (operation) {
      case 'publish':
        return this.publish(data, ctx);
      default:
        throw new ProviderError(
          'INVALID_ARGUMENT',
          `分发 Provider 不支持操作: ${operation}`,
          this.descriptor.id,
          'publish.video',
        );
    }
  }

  /** 连通性检测：真实请求平台用户信息接口 */
  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string }> {
    const opts = ctx.config.options as Record<string, string>;
    const platform = this.platformOf(opts);
    const meta = PUBLISH_PLATFORM_META[platform];

    if (!meta.autoPublish) {
      // 导出模式不需要 token，配置齐全就算可用
      return {
        ok: true,
        detail: `${meta.label}：导出包模式（无需授权，生成后手动上传）`,
      };
    }

    const token = opts['accessToken'];
    if (!token) {
      return { ok: false, detail: '未填写 Access Token' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      if (platform === 'douyin') {
        // 注意：抖音开放平台**即使 token 无效也返回 HTTP 200**，
        // 真正的错误在 body 的 err_no 里。只看 HTTP 状态会把过期 token 判成「有效」。
        const resp = await fetch('https://open.douyin.com/oauth/userinfo/', {
          method: 'POST',
          headers: {
            'access-token': token,
            'Content-Type': 'application/json',
          },
          body: '{}',
          signal: controller.signal,
        });
        const body = asRecord(await safeJson(resp));
        const errNo = Number(body['err_no'] ?? 0);
        if (errNo !== 0) {
          const msg = str(body['err_msg']) || '未知错误';
          return {
            ok: false,
            detail: `抖音鉴权失败 (err_no=${errNo})：${msg}`,
          };
        }
        if (!resp.ok) {
          return { ok: false, detail: `抖音连通异常 (HTTP ${resp.status})` };
        }
        return { ok: true, detail: '抖音授权有效' };
      }

      // TikTok 用标准 HTTP 状态码
      const resp = await this.tiktokUserInfo(token, controller.signal);
      if (resp.status === 401 || resp.status === 403) {
        const body = asRecord(await safeJson(resp));
        const err = asRecord(body['error']);
        return {
          ok: false,
          detail: `TikTok 鉴权失败 (${resp.status})：${str(err['message']) || 'token 无效'}`,
        };
      }
      if (!resp.ok) {
        return {
          ok: false,
          detail: `TikTok 连通异常 (${resp.status})：${(await resp.text()).slice(0, 160)}`,
        };
      }
      return { ok: true, detail: 'TikTok 授权有效' };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, detail: `请求失败：${msg.slice(0, 160)}` };
    } finally {
      clearTimeout(timer);
    }
  }

  /** 成本：平台发布本身不额外计费，按 0 记 */
  override estimateCost(): { amount: number; unit: string } | undefined {
    return { amount: 0, unit: 'CNY' };
  }

  /* ────────────────────────── 发布主流程 ────────────────────────── */

  private async publish(
    data: Record<string, unknown>,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    const opts = ctx.config.options as Record<string, string>;
    const platform = this.platformOf(opts);
    const meta = PUBLISH_PLATFORM_META[platform];

    const videoPath = str(data['videoPath']);
    const title = str(data['title']) || '未命名视频';
    const description = str(data['description']);
    const tags = Array.isArray(data['tags'])
      ? (data['tags'] as unknown[]).map((t) => String(t))
      : [];

    if (!videoPath) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        '缺少 videoPath',
        this.descriptor.id,
        'publish.video',
      );
    }
    if (!existsSync(videoPath)) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        `视频文件不存在：${videoPath}`,
        this.descriptor.id,
        'publish.video',
      );
    }

    if (!meta.autoPublish) {
      return this.exportPackage({
        platform,
        videoPath,
        title,
        description,
        tags,
        exportDir: opts['exportDir'],
      });
    }

    const token = opts['accessToken'];
    if (!token) {
      throw new ProviderError(
        'CONFIG_MISSING',
        `${meta.label} 需要在配置里填写 Access Token`,
        this.descriptor.id,
        'publish.video',
      );
    }

    if (platform === 'douyin') {
      return this.publishDouyin({
        opts,
        token,
        videoPath,
        title,
        description,
        tags,
      });
    }
    if (platform === 'tiktok') {
      return this.publishTiktok({ token, videoPath, title, tags });
    }

    throw new ProviderError(
      'INVALID_ARGUMENT',
      `暂不支持的平台: ${platform}`,
      this.descriptor.id,
      'publish.video',
    );
  }

  /* ────────────────────────── 抖音 ────────────────────────── */

  /**
   * 抖音两步发布：先传视频拿 video_id，再创建视频条目。
   *
   * 用一次性 multipart 上传（不做分片）——
   * 成片通常在几十 MB 以内，一次性上传够用；分片协议要额外的
   * init/part/complete 三次交互，收益不明显但出错面大得多。
   */
  private async publishDouyin(args: {
    opts: Record<string, string>;
    token: string;
    videoPath: string;
    title: string;
    description: string;
    tags: string[];
  }): Promise<unknown> {
    const openId = args.opts['openId'];
    if (!openId) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '抖音发布需要 openId（开放平台授权后获得）',
        this.descriptor.id,
        'publish.video',
      );
    }

    const size = statSync(args.videoPath).size;
    // 抖音规则：>50MB 建议分片、>128MB 必须分片。
    // 这里用一次性上传，所以超过 128MB 直接拒绝并说明原因 ——
    // 硬传上去大概率网关超时，用户只会看到一句莫名其妙的失败。
    if (size > 128 * 1024 * 1024) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        `视频 ${(size / 1024 / 1024).toFixed(0)}MB 超过抖音一次性上传上限 128MB，` +
          '请缩短时长或降低分辨率后重试（分片上传暂未实现）',
        this.descriptor.id,
        'publish.video',
      );
    }

    const form = new FormData();
    // Node 18+ 的 FormData 接受 Blob；用 createReadStream 需要额外的流转换，
    // 这里直接读成 Blob（视频几十 MB，内存开销可接受）
    const buf = await readFileBuffer(args.videoPath);
    form.append('video', new Blob([buf]), basename(args.videoPath));

    const uploadUrl =
      `https://open.douyin.com/api/douyin/v1/video/upload_video/` +
      `?open_id=${encodeURIComponent(openId)}`;

    const uploadResp = await this.fetchWithTimeout(
      uploadUrl,
      {
        method: 'POST',
        headers: { 'access-token': args.token },
        body: form,
      },
      UPLOAD_TIMEOUT_MS,
    );

    const uploadBody = await safeJson(uploadResp);
    if (!uploadResp.ok) {
      throw this.upstreamError('抖音视频上传', uploadResp.status, uploadBody);
    }
    // 抖音即使业务失败也回 HTTP 200，必须看 err_no / data.error_code
    this.assertDouyinOk('抖音视频上传', uploadBody);

    const videoId = pickPath(uploadBody, ['data', 'video', 'video_id']);
    if (!videoId) {
      throw new ProviderError(
        'UPSTREAM_ERROR',
        `抖音上传未返回 video_id：${JSON.stringify(uploadBody).slice(0, 200)}`,
        this.descriptor.id,
        'publish.video',
      );
    }

    const text = composeText(args.title, args.description, args.tags);
    const createResp = await this.fetchWithTimeout(
      `https://open.douyin.com/api/douyin/v1/video/create_video/` +
        `?open_id=${encodeURIComponent(openId)}`,
      {
        method: 'POST',
        headers: {
          'access-token': args.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ video_id: videoId, text }),
      },
      60_000,
    );

    const createBody = await safeJson(createResp);
    if (!createResp.ok) {
      throw this.upstreamError('抖音创建视频', createResp.status, createBody);
    }
    this.assertDouyinOk('抖音创建视频', createBody);

    const itemId = pickPath(createBody, ['data', 'item_id']);
    this.logger.log(
      `抖音发布完成：video_id=${videoId} item_id=${itemId} size=${size}`,
    );

    return {
      mode: 'auto',
      platform: 'douyin',
      platformVideoId: itemId || videoId,
      url: itemId ? `https://www.douyin.com/video/${itemId}` : undefined,
      raw: createBody,
    };
  }

  /* ────────────────────────── TikTok ────────────────────────── */

  /**
   * TikTok Content Posting API 三步：
   * init 拿 upload_url → PUT 上传视频 → （状态由平台异步审核）。
   */
  private async publishTiktok(args: {
    token: string;
    videoPath: string;
    title: string;
    tags: string[];
  }): Promise<unknown> {
    const size = statSync(args.videoPath).size;

    // 单块上传：chunk_size 必须等于 video_size，total_chunk_count 为 1
    const initResp = await this.fetchWithTimeout(
      'https://open.tiktokapis.com/v2/post/publish/video/init/',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${args.token}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({
          post_info: {
            title: composeText(args.title, '', args.tags).slice(0, 2200),
            privacy_level: 'SELF_ONLY',
            disable_duet: false,
            disable_comment: false,
            disable_stitch: false,
          },
          source_info: {
            source: 'FILE_UPLOAD',
            video_size: size,
            chunk_size: size,
            total_chunk_count: 1,
          },
        }),
      },
      60_000,
    );

    const initBody = await safeJson(initResp);
    if (!initResp.ok) {
      throw this.upstreamError('TikTok 初始化上传', initResp.status, initBody);
    }

    const uploadUrl = pickPath(initBody, ['data', 'upload_url']);
    const publishId = pickPath(initBody, ['data', 'publish_id']);
    if (!uploadUrl) {
      throw new ProviderError(
        'UPSTREAM_ERROR',
        `TikTok 未返回 upload_url：${JSON.stringify(initBody).slice(0, 200)}`,
        this.descriptor.id,
        'publish.video',
      );
    }

    // 上传视频内容
    const buf = await readFileBuffer(args.videoPath);
    const putResp = await this.fetchWithTimeout(
      uploadUrl,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Range': `bytes 0-${size - 1}/${size}`,
          'Content-Length': String(size),
        },
        body: buf,
      },
      UPLOAD_TIMEOUT_MS,
    );

    if (!putResp.ok) {
      const body = await putResp.text();
      throw this.upstreamError('TikTok 视频上传', putResp.status, body);
    }

    this.logger.log(`TikTok 发布已提交：publish_id=${publishId} size=${size}`);
    return {
      mode: 'auto',
      platform: 'tiktok',
      platformVideoId: publishId,
      note: 'TikTok 审核异步进行，可在平台后台查看进度',
    };
  }

  private tiktokUserInfo(
    token: string,
    signal: AbortSignal,
  ): Promise<Response> {
    return fetch(
      'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name',
      { headers: { Authorization: `Bearer ${token}` }, signal },
    );
  }

  /* ────────────────────────── 导出包模式 ────────────────────────── */

  /**
   * 生成发布包：视频 + 文案 + 发布指引。
   *
   * 这不是「降级凑数」—— 对视频号/小红书/B站来说，这是当前唯一可靠的路径。
   * 把文案和话题一起写进包，用户复制粘贴就行，比裸视频文件省事。
   */
  private async exportPackage(args: {
    platform: PublishPlatform;
    videoPath: string;
    title: string;
    description: string;
    tags: string[];
    exportDir?: string;
  }): Promise<unknown> {
    const meta = PUBLISH_PLATFORM_META[args.platform];

    const baseDir =
      args.exportDir && args.exportDir.trim()
        ? resolve(args.exportDir)
        : join(dirname(args.videoPath), 'publish');

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const dir = join(baseDir, `${args.platform}-${stamp}`);

    await mkdir(dir, { recursive: true });
    const videoTarget = join(dir, basename(args.videoPath));
    await copyFile(args.videoPath, videoTarget);

    // 文案单独一个文件：手机上传时可以直接复制
    const text = composeText(args.title, args.description, args.tags);
    await writeFile(join(dir, '发布文案.txt'), text, 'utf8');

    const guide = [
      `平台：${meta.label}`,
      `标题：${args.title}`,
      args.description ? `简介：${args.description}` : '',
      args.tags.length
        ? `话题：${args.tags.map((t) => `#${t}`).join(' ')}`
        : '',
      '',
      `视频文件：${basename(args.videoPath)}`,
      '',
      '—— 发布步骤 ——',
      `1. 打开 ${meta.manualUrl ?? '创作中心'}`,
      '2. 上传本目录下的视频文件',
      '3. 复制「发布文案.txt」里的标题、简介、话题',
      '',
      `说明：${meta.credentialHint}`,
    ]
      .filter((l) => l !== '')
      .join('\n');
    await writeFile(join(dir, '发布指引.txt'), guide, 'utf8');

    this.logger.log(`${meta.label} 发布包已生成：${dir}`);

    return {
      mode: 'export',
      platform: args.platform,
      exportPath: dir,
      note: `${meta.label} 暂无公开投稿 API，已生成发布包，请按「发布指引.txt」手动上传`,
    };
  }

  /* ────────────────────────── 工具 ────────────────────────── */

  /** 从配置里读出平台，非法值当作配置错误 */
  private platformOf(opts: Record<string, string>): PublishPlatform {
    const raw = opts['platform'];
    if (raw && (PUBLISH_PLATFORMS as readonly string[]).includes(raw)) {
      return raw as PublishPlatform;
    }
    throw new ProviderError(
      'CONFIG_MISSING',
      `未选择发布平台（可选：${PUBLISH_PLATFORMS.join(' / ')}）`,
      this.descriptor.id,
      'publish.video',
    );
  }

  private fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return fetch(url, { ...init, signal: controller.signal }).finally(() =>
      clearTimeout(timer),
    );
  }

  /**
   * 抖音业务错误检查。
   *
   * 抖音开放平台的响应形如：
   *   { "err_no": 0, "err_msg": "", "data": { "error_code": 0, ... } }
   * **失败也是 HTTP 200**，不看这两个字段就会把失败当成功返回给用户。
   */
  private assertDouyinOk(scene: string, body: unknown): void {
    const rec = asRecord(body);
    const errNo = Number(rec['err_no'] ?? 0);
    const data = asRecord(rec['data']);
    const dataErr = Number(data['error_code'] ?? 0);

    if (errNo === 0 && dataErr === 0) return;

    const msg =
      str(rec['err_msg']) ||
      str(data['description']) ||
      `err_no=${errNo} error_code=${dataErr}`;
    // token 过期类错误归为 AUTH_FAILED 且不可重试 —— 重试多少次都是过期
    const isAuth = errNo === 28001008 || dataErr === 10008;
    throw new ProviderError(
      isAuth ? 'AUTH_FAILED' : 'UPSTREAM_ERROR',
      `${scene}失败：${msg}`,
      this.descriptor.id,
      'publish.video',
      false,
    );
  }

  /** 上游非 2xx 统一包装。把状态码和响应体带回去，方便用户判断是 token 过期还是参数不对 */
  private upstreamError(
    scene: string,
    status: number,
    body: unknown,
  ): ProviderError {
    const detail = typeof body === 'string' ? body : JSON.stringify(body ?? {});
    const retryable = status >= 500 || status === 429;
    return new ProviderError(
      status === 401 || status === 403 ? 'AUTH_FAILED' : 'UPSTREAM_ERROR',
      `${scene}失败 (HTTP ${status})：${detail.slice(0, 300)}`,
      this.descriptor.id,
      'publish.video',
      retryable,
    );
  }
}

/* ────────────────────────── 模块级工具 ────────────────────────── */

/** 拼发布文案：标题 + 简介 + 话题 */
function composeText(
  title: string,
  description: string,
  tags: string[],
): string {
  const parts = [title];
  if (description) parts.push('', description);
  if (tags.length) parts.push('', tags.map((t) => `#${t}`).join(' '));
  return parts.join('\n');
}

/** 安全解析 JSON：上游可能返回 HTML 错误页 */
async function safeJson(resp: Response): Promise<unknown> {
  const text = await resp.text();
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 500);
  }
}

/** 按路径取字符串字段（响应结构各家不同，取不到就返回 undefined） */
function pickPath(obj: unknown, path: string[]): string | undefined {
  let cur: unknown = obj;
  for (const key of path) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return typeof cur === 'string' && cur ? cur : undefined;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

async function readFileBuffer(path: string): Promise<Buffer> {
  const { readFile } = await import('node:fs/promises');
  return readFile(path);
}

// 保留 createReadStream 的引用说明：当前用一次性读取而非流式上传，
// 若将来视频体积变大（>500MB），应改成流式 + 分片，避免把整个文件读进内存。
void createReadStream;
