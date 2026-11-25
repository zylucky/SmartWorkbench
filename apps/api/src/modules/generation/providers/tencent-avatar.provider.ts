import { Injectable, Logger } from '@nestjs/common';
import {
  BaseProvider,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  ProviderError,
} from '@shuzi/contracts';
import { signTc3 } from './tc3-sign';

/**
 * 数字人视频生成（腾讯云 · 智能数智人 IVH）。
 *
 * 与火山 OmniHuman 的定位差异：
 *   - 火山：一张人像图 + 音频 → 出片（免训练，形象自由）
 *   - 腾讯：**先选形象**（VirtualmanKey，控制台/API 创建后得到），
 *     支持文本驱动（自带 TTS，不需要先有音频）或音频驱动（原声口型）
 *
 * 因此腾讯这条链路**可以不吃对象存储**：文本驱动时不需要公网音频 URL。
 * 音频驱动时输入音频仍是公网 URL（与火山一致）。
 *
 * 接口（path 风格，签名用 TC3-HMAC-SHA256）：
 *   POST /v2/ivh/videomaker/broadcastservice/videomake     提交
 *   POST /v2/ivh/videomaker/broadcastservice/getprogress   查询
 *
 * 注意：数智人为独立售卖的服务，需在控制台开通并创建形象；
 * 成片默认存数智人侧 COS，仅保留 7 天。
 */

const SUBMIT_PATH = '/v2/ivh/videomaker/broadcastservice/videomake';
const PROGRESS_PATH = '/v2/ivh/videomaker/broadcastservice/getprogress';

const POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 15 * 60_000;

interface TencentAvatarOptions {
  secretId: string;
  secretKey: string;
  region: string;
  baseUrl: string;
  virtualmanKey: string;
  driverMode: 'auto' | 'audio' | 'text';
  timbreKey: string;
  speed: number;
  format: string;
}

interface IvhResponse {
  Header?: { Code?: number; Message?: string; RequestID?: string };
  Payload?: Record<string, unknown>;
  Response?: { Error?: { Code?: string; Message?: string } };
}

@Injectable()
export class TencentAvatarProvider extends BaseProvider {
  private readonly logger = new Logger(TencentAvatarProvider.name);

  readonly descriptor: ProviderDescriptor = {
    id: 'tencent-avatar',
    label: '数字人（腾讯云数智人）',
    vendor: '腾讯云 · 智能数智人 IVH',
    requiresPaidKey: true,
    capabilities: ['avatar.render'],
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
      'avatar.render': ['renderVideo'],
      'video.compose': [],
      'publish.video': [],
      'storage.upload': [],
    },
    fields: [
      {
        key: 'secretId',
        label: 'SecretId',
        type: 'password',
        required: true,
        secret: true,
        helpText: '访问管理 → API 密钥管理',
        link: {
          label: '去创建密钥',
          url: 'https://console.cloud.tencent.com/cam/capi',
        },
      },
      {
        key: 'secretKey',
        label: 'SecretKey',
        type: 'password',
        required: true,
        secret: true,
      },
      {
        key: 'virtualmanKey',
        label: '形象 Key（VirtualmanKey）',
        type: 'text',
        required: true,
        placeholder: 'k3dda2d3b56f4ec89778f2e032c2e294',
        helpText: '形象资产里复制 Key；需先开通服务并创建/购买形象',
        link: {
          label: '去数智人平台（形象设定 → 资产管理）',
          url: 'https://console.cloud.tencent.com/ivh',
        },
      },
      {
        key: 'region',
        label: '地域',
        type: 'select',
        defaultValue: 'ap-guangzhou',
        options: [
          { label: '广州 ap-guangzhou', value: 'ap-guangzhou' },
          { label: '上海 ap-shanghai', value: 'ap-shanghai' },
          { label: '北京 ap-beijing', value: 'ap-beijing' },
        ],
        helpText: '与形象所在地域一致，签名会用到',
      },
      {
        key: 'driverMode',
        label: '驱动方式',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { label: '自动（有公网音频用音频，否则用文案）', value: 'auto' },
          { label: '音频驱动（原声口型）', value: 'audio' },
          { label: '文本驱动（自带 TTS）', value: 'text' },
        ],
        helpText: '文本驱动不需要对象存储；音频驱动要求音频是公网 URL',
      },
      {
        key: 'timbreKey',
        label: '音色 Key（可选）',
        type: 'text',
        required: false,
        placeholder: 'female_1',
        helpText: '文本驱动时生效，留空用形象自带音色',
      },
      {
        key: 'speed',
        label: '语速',
        type: 'number',
        defaultValue: 1,
        helpText: '范围 0.5–1.5，1 为正常语速；音频驱动时不生效',
      },
      {
        key: 'format',
        label: '输出格式',
        type: 'select',
        defaultValue: 'Mp4',
        options: [
          { label: 'MP4（绿幕 / 原始背景）', value: 'Mp4' },
          { label: 'WebM（透明通道）', value: 'TransparentWebm' },
        ],
      },
      {
        key: 'baseUrl',
        label: 'API 域名',
        type: 'text',
        required: false,
        defaultValue: 'https://ivh.tencentcloudapi.com',
      },
    ],
    applyUrl: 'https://console.cloud.tencent.com/ivh',
    setupSteps: [
      '开通「智能数智人」，创建或购买一个形象',
      '访问管理创建 SecretId / SecretKey（建议子账号）',
      '复制形象 Key 填到下面，驱动方式先用「自动」即可',
    ],
    notes: '按播报时长计费；成片在腾讯侧只保留 7 天',
  };

  override async invoke(
    operation: string,
    input: unknown,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    if (operation !== 'renderVideo') {
      throw new ProviderError(
        'NOT_FOUND',
        `数字人服务不支持操作: ${operation}`,
        this.descriptor.id,
        'avatar.render',
      );
    }
    const opts = this.readOptions(ctx.config);
    const payload = (input ?? {}) as Record<string, unknown>;

    const audioUrl = String(payload.audioUrl ?? '').trim();
    const text = String(payload.text ?? payload.script ?? '').trim();
    const hasAudio = /^https?:\/\//i.test(audioUrl);

    let driverType: 'OriginalVoice' | 'Text';
    if (opts.driverMode === 'audio') {
      if (!hasAudio) {
        throw new ProviderError(
          'INVALID_ARGUMENT',
          '当前配置为「音频驱动」，但音频不是公网 URL。请启用对象存储，或把驱动方式改成「文本驱动」/「自动」。',
          this.descriptor.id,
          'avatar.render',
        );
      }
      driverType = 'OriginalVoice';
    } else if (opts.driverMode === 'text') {
      if (!text) {
        throw new ProviderError(
          'INVALID_ARGUMENT',
          '当前配置为「文本驱动」，但上游没有传文案',
          this.descriptor.id,
          'avatar.render',
        );
      }
      driverType = 'Text';
    } else if (hasAudio) {
      driverType = 'OriginalVoice';
    } else if (text) {
      driverType = 'Text';
    } else {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        '没有可用的驱动内容：需要公网音频 URL 或一段文案',
        this.descriptor.id,
        'avatar.render',
      );
    }

    const speech: Record<string, unknown> = { Speed: opts.speed };
    if (opts.timbreKey) speech.TimbreKey = opts.timbreKey;

    const body: Record<string, unknown> = {
      VirtualmanKey: opts.virtualmanKey,
      SpeechParam: speech,
      VideoParam: { Format: opts.format },
      DriverType: driverType,
    };
    if (driverType === 'OriginalVoice') body.InputAudioUrl = audioUrl;
    else body.InputSsml = text.slice(0, 20_000);

    const taskId = await this.submit(opts, body);
    this.logger.log(`腾讯数智人任务已提交：${taskId}（${driverType}）`);

    const url = await this.poll(opts, taskId);
    return {
      url,
      taskId,
      provider: this.descriptor.id,
      driverType,
      // 成片只保留 7 天，调用方应尽快转存
      expiresInSec: 7 * 24 * 3600,
    };
  }

  /** 用一次「查询不存在的任务」验证签名，不产生生成费用 */
  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string }> {
    let opts: TencentAvatarOptions;
    try {
      opts = this.readOptions(ctx.config);
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
    const res = await this.request(opts, PROGRESS_PATH, {
      TaskId: 'healthcheck',
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        detail: `签名被拒绝（HTTP ${res.status}）：请检查 SecretId / SecretKey 与地域`,
      };
    }
    const err = res.json.Response?.Error;
    if (err?.Code && /AuthFailure|Unauthorized/i.test(err.Code)) {
      return {
        ok: false,
        detail: `鉴权失败：${err.Code} ${err.Message ?? ''}`.trim(),
      };
    }
    // 业务报错（任务不存在/参数错）说明签名已通过
    return {
      ok: true,
      detail: `SecretId/SecretKey 校验通过（查询返回 Header.Code=${res.json.Header?.Code ?? res.status}）`,
    };
  }

  override estimateCost(): { amount: number; unit: string } | undefined {
    // 数智人按播报时长计费，15 秒口播约 0.3~0.6 元
    return { amount: 0.5, unit: 'CNY' };
  }

  /* ────────────────────── 内部实现 ────────────────────── */

  private readOptions(config: ProviderConfig): TencentAvatarOptions {
    const o = config.options as Record<string, unknown>;
    const secretId = String(o.secretId ?? '').trim();
    const secretKey = String(o.secretKey ?? '').trim();
    const missing: string[] = [];
    if (!secretId || !secretKey) missing.push('SecretId / SecretKey');
    if (!String(o.virtualmanKey ?? '').trim()) missing.push('形象 Key');
    if (missing.length) {
      throw new ProviderError(
        'CONFIG_MISSING',
        `腾讯云数智人缺少配置：${missing.join('、')}`,
        this.descriptor.id,
        'avatar.render',
      );
    }

    const rawSpeed = Number(o.speed ?? 1);
    return {
      secretId,
      secretKey,
      region: String(o.region ?? 'ap-guangzhou').trim() || 'ap-guangzhou',
      baseUrl: String(o.baseUrl ?? 'https://ivh.tencentcloudapi.com').replace(
        /\/+$/,
        '',
      ),
      virtualmanKey: String(o.virtualmanKey).trim(),
      driverMode:
        o.driverMode === 'audio' || o.driverMode === 'text'
          ? o.driverMode
          : 'auto',
      timbreKey: String(o.timbreKey ?? '').trim(),
      speed: Number.isFinite(rawSpeed)
        ? Math.min(1.5, Math.max(0.5, rawSpeed))
        : 1,
      format: o.format === 'TransparentWebm' ? 'TransparentWebm' : 'Mp4',
    };
  }

  private async submit(
    opts: TencentAvatarOptions,
    payload: Record<string, unknown>,
  ): Promise<string> {
    const res = await this.request(opts, SUBMIT_PATH, payload);
    this.assertOk(res, '提交数字人任务失败');
    const taskId = String(res.json.Payload?.TaskId ?? '').trim();
    if (!taskId) {
      throw new ProviderError(
        'UPSTREAM_ERROR',
        '腾讯云数智人未返回 TaskId',
        this.descriptor.id,
        'avatar.render',
        false,
        res.json,
      );
    }
    return taskId;
  }

  private async poll(
    opts: TencentAvatarOptions,
    taskId: string,
  ): Promise<string> {
    const deadline = Date.now() + POLL_TIMEOUT_MS;

    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));

      let res: Awaited<ReturnType<TencentAvatarProvider['request']>>;
      try {
        res = await this.request(opts, PROGRESS_PATH, { TaskId: taskId });
      } catch (e) {
        this.logger.warn(
          `数智人任务 ${taskId} 查询失败，继续等待：${
            e instanceof Error ? e.message : String(e)
          }`,
        );
        continue;
      }

      const data = res.json.Payload ?? {};
      const status = String(data.Status ?? '').toUpperCase();
      const progress = Number(data.Progress ?? 0);

      if (status === 'SUCCESS' || progress === 100) {
        const url = String(data.MediaUrl ?? '').trim();
        if (!url) {
          throw new ProviderError(
            'UPSTREAM_ERROR',
            '数智人任务完成但没有返回视频地址（可能被内容审核拦截）',
            this.descriptor.id,
            'avatar.render',
          );
        }
        return url;
      }
      if (status === 'FAIL' || progress === -1) {
        throw new ProviderError(
          'UPSTREAM_ERROR',
          `数智人合成失败${data.FailCode ? `（${String(data.FailCode)}）` : ''}：${String(
            data.FailMessage ?? '未返回原因',
          )}`,
          this.descriptor.id,
          'avatar.render',
          true,
          data,
        );
      }
      // COMMIT / MAKING 继续等
    }

    throw new ProviderError(
      'TIMEOUT',
      '数智人视频生成超时（超过 15 分钟），可稍后重试',
      this.descriptor.id,
      'avatar.render',
      true,
    );
  }

  /** Header.Code 非 0 即业务失败（腾讯 path 风格接口成功也返回 HTTP 200） */
  private assertOk(
    res: { status: number; json: IvhResponse },
    prefix: string,
  ): void {
    if (res.status === 401 || res.status === 403) {
      throw new ProviderError(
        'AUTH_FAILED',
        `${prefix}：腾讯云鉴权失败，请检查 SecretId / SecretKey 与地域`,
        this.descriptor.id,
        'avatar.render',
        false,
        res.json,
      );
    }
    const err = res.json.Response?.Error;
    if (err?.Code) {
      const auth = /AuthFailure|Unauthorized/i.test(err.Code);
      throw new ProviderError(
        auth ? 'AUTH_FAILED' : 'UPSTREAM_ERROR',
        `${prefix}：${err.Code} ${err.Message ?? ''}`.trim(),
        this.descriptor.id,
        'avatar.render',
        !auth,
        res.json,
      );
    }
    const code = Number(res.json.Header?.Code ?? 0);
    if (code !== 0) {
      const msg = String(res.json.Header?.Message ?? '未知错误');
      // 100001 参数错误 / 100002 余额不足 / 100006 服务未开通 等
      throw new ProviderError(
        /未开通|not.*open|Unauthorized/i.test(msg)
          ? 'AUTH_FAILED'
          : 'UPSTREAM_ERROR',
        `${prefix}（${code}）：${msg}`,
        this.descriptor.id,
        'avatar.render',
        false,
        res.json,
      );
    }
  }

  /** 发一次签名请求，返回状态码与 JSON（4xx 不抛异常，交给调用方判断） */
  private async request(
    opts: TencentAvatarOptions,
    path: string,
    payload: Record<string, unknown>,
  ): Promise<{ status: number; json: IvhResponse }> {
    const body = JSON.stringify({ Header: {}, Payload: payload });
    const headers = signTc3({
      secretId: opts.secretId,
      secretKey: opts.secretKey,
      service: 'ivh',
      host: new URL(opts.baseUrl).host,
      path,
      method: 'POST',
      body,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    const sendHeaders: Record<string, string> = { ...headers };
    delete sendHeaders.host; // host 由 fetch 按 URL 生成，值一致
    try {
      const resp = await fetch(`${opts.baseUrl}${path}`, {
        method: 'POST',
        headers: { ...sendHeaders, 'X-TC-Region': opts.region },
        body,
        signal: controller.signal,
      });
      const text = await resp.text();
      let json: IvhResponse = {};
      try {
        json = JSON.parse(text) as IvhResponse;
      } catch {
        if (resp.status === 401 || resp.status === 403) {
          return { status: resp.status, json: {} };
        }
        throw new ProviderError(
          'UPSTREAM_ERROR',
          `腾讯云返回非 JSON（HTTP ${resp.status}）：${text.slice(0, 120)}`,
          this.descriptor.id,
          'avatar.render',
          resp.status >= 500,
        );
      }
      return { status: resp.status, json };
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      const aborted = e instanceof Error && e.name === 'AbortError';
      throw new ProviderError(
        aborted ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        aborted
          ? '请求腾讯云超时，请稍后重试'
          : `连接腾讯云失败：${e instanceof Error ? e.message : String(e)}`,
        this.descriptor.id,
        'avatar.render',
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
