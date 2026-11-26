import { Injectable, Logger } from '@nestjs/common';
import { asRecord, pickString } from '../../../common/utils/upstream';
import {
  BaseProvider,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  ProviderError,
  mapHttpStatus,
} from '@shuzi/contracts';

/**
 * 视频生成 Provider（云端 API）。
 *
 * 用途：MVP 阶段取消数字人后，成片的画面来源。
 *   文生视频 → 云端模型（火山引擎 Seedance / 阿里云万相 / 智谱 / MiniMax / Replicate）
 *   图生视频 → 已有配图 + 运镜
 *
 * 为什么走云端而不本地跑：
 *   本机跑不动主流文生视频模型（显存要求高），云端按次计费、免运维。
 *
 * ## 为什么要按厂商分支
 *
 * 早期版本把 URL 拼成 `${baseUrl}/v1/videos/generations`，看着通用，
 * 实际上**对每一个厂商都是错的** —— 各家的路径、请求体、响应结构都不一样：
 *   火山引擎：POST /api/v3/contents/generations/tasks（异步任务）
 *   阿里云：  POST /api/v1/services/aigc/video-generation/video-synthesis（异步）
 *   智谱：    POST /api/paas/v4/videos/generations
 *   Replicate: POST /v1/predictions
 *   MiniMax： POST /v1/video_generation
 *
 * 现在按厂商维护一张表：域名、路径、请求体、响应解析各不相同。
 * 用户在界面上选厂商 → 域名自动带出 → 仍可手动改（私有部署 / 代理）。
 *
 * ## 模型名
 *
 * 火山引擎要填的是**接入点 ID**（形如 doubao-seedance-2-0-mini-260615），不是模型名。
 * 所以 model 用文本框而不是固定下拉。
 */

/** 轮询间隔 */
const VIDEO_POLL_INTERVAL_MS = 6_000;

/** 轮询最长等待（云端文生视频通常 30s~3min） */
const VIDEO_POLL_TIMEOUT_MS = 9 * 60_000;

/** 轮询状态 */
interface PollState {
  done: boolean;
  failed?: boolean;
  message?: string;
}

/** 厂商定义 */
interface VideoVendor {
  id: string;
  label: string;
  /** 根域名（不含路径） */
  baseUrl: string;
  /** 生成接口的完整路径 */
  path: string;
  /** 请求体构造 */
  buildBody: (args: {
    model: string;
    prompt: string;
    imageUrl?: string;
    duration: number;
    resolution: string;
    aspectRatio: string;
  }) => Record<string, unknown>;
  /** 额外请求头 */
  headers?: () => Record<string, string>;
  /** 从响应里提取任务标识 */
  parseTaskId: (payload: unknown) => string;
  /** 查询任务状态的路径；不实现表示该厂商同步返回结果 */
  pollPath?: (taskId: string) => string;
  /** 解析轮询响应 */
  parsePoll?: (payload: unknown) => PollState;
}

/**
 * 从任意嵌套响应里找出视频地址。
 *
 * 各家返回结构差异极大（有的在 content.video_url，有的在 output.video_url，
 * 有的在 video_result[0].url，还有的要先拿 file_id 再换 URL），
 * 与其给每家写一套取值逻辑，不如递归找第一个像视频地址的字符串。
 */
function findVideoUrl(payload: unknown, depth = 0): string {
  if (depth > 6) return '';
  if (typeof payload === 'string') {
    return /^https?:\/\/\S+\.(mp4|mov|m3u8|webm)(\?\S*)?$/i.test(payload)
      ? payload
      : '';
  }
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const found = findVideoUrl(item, depth + 1);
      if (found) return found;
    }
    return '';
  }
  if (payload && typeof payload === 'object') {
    for (const value of Object.values(payload)) {
      const found = findVideoUrl(value, depth + 1);
      if (found) return found;
    }
  }
  return '';
}

/** 各厂商的 Key / 开通入口（配置页「去开通」按钮用） */
const VENDOR_LINKS: Record<string, string> = {
  volcengine: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apikey',
  dashscope: 'https://bailian.console.aliyun.com/cn-beijing#/api-key',
  zhipu: 'https://bigmodel.cn/usercenter/apikeys',
  replicate: 'https://replicate.com/account/api-tokens',
  minimax:
    'https://platform.minimaxi.com/user-center/basic-information/interface-key',
};

const VENDORS: Record<string, VideoVendor> = {
  volcengine: {
    id: 'volcengine',
    label: '火山引擎 Seedance',
    baseUrl: 'https://ark.cn-beijing.volces.com',
    path: '/api/v3/contents/generations/tasks',
    buildBody: ({ model, prompt, imageUrl, duration, aspectRatio }) => {
      const content: Array<Record<string, unknown>> = [
        { type: 'text', text: prompt },
      ];
      if (imageUrl) {
        content.push({ type: 'image_url', image_url: { url: imageUrl } });
      }
      return {
        model,
        content,
        ratio: aspectRatio,
        duration,
      };
    },
    parseTaskId: (payload) => pickString(asRecord(payload), 'id'),
    pollPath: (id) => `/api/v3/contents/generations/tasks/${id}`,
    parsePoll: (payload) => {
      const data = asRecord(payload);
      const status = pickString(data, 'status');
      if (status === 'succeeded') return { done: true };
      if (status === 'failed') {
        return { done: true, failed: true, message: pickString(data, 'error') };
      }
      return { done: false };
    },
  },

  dashscope: {
    id: 'dashscope',
    label: '阿里云百炼 通义万相',
    baseUrl: 'https://dashscope.aliyuncs.com',
    path: '/api/v1/services/aigc/video-generation/video-synthesis',
    headers: () => ({ 'X-DashScope-Async': 'enable' }),
    buildBody: ({ model, prompt, imageUrl, duration, resolution }) => {
      const input: Record<string, unknown> = { prompt };
      if (imageUrl) input.image_url = imageUrl;
      return {
        model,
        input,
        parameters: {
          size: resolution === '1080p' ? '1920*1080' : '1280*720',
          duration,
        },
      };
    },
    parseTaskId: (payload) =>
      pickString(asRecord(asRecord(payload).output ?? {}), 'task_id'),
    pollPath: (id) => `/api/v1/tasks/${id}`,
    parsePoll: (payload) => {
      const data = asRecord(payload);
      const output = asRecord(data.output ?? {});
      const status = pickString(output, 'task_status');
      if (status === 'SUCCEEDED') return { done: true };
      if (status === 'FAILED' || status === 'UNKNOWN') {
        return {
          done: true,
          failed: true,
          message: pickString(data, 'message'),
        };
      }
      return { done: false };
    },
  },

  zhipu: {
    id: 'zhipu',
    label: '智谱 CogVideoX',
    baseUrl: 'https://open.bigmodel.cn',
    path: '/api/paas/v4/videos/generations',
    buildBody: ({
      model,
      prompt,
      imageUrl,
      duration,
      resolution,
      aspectRatio,
    }) => {
      const sizeMap: Record<string, string> = {
        '720p': '1280*720',
        '1080p': '1920*1080',
        '4k': '3840*2160',
      };
      const body: Record<string, unknown> = {
        model,
        prompt,
        quality: 'quality',
        size: sizeMap[resolution] ?? '1920*1080',
        fps: 30,
      };
      if (imageUrl) body.image_url = imageUrl;
      if (duration) body.duration = duration;
      if (aspectRatio) body.aspect_ratio = aspectRatio;
      return body;
    },
    parseTaskId: (payload) => {
      const data = asRecord(payload);
      return (
        pickString(data, 'id') ||
        pickString(asRecord(data.video ?? {}), 'id') ||
        pickString(asRecord(data.result ?? {}), 'id')
      );
    },
  },

  replicate: {
    id: 'replicate',
    label: 'Replicate 聚合',
    baseUrl: 'https://api.replicate.com',
    path: '/v1/predictions',
    buildBody: ({
      model,
      prompt,
      imageUrl,
      duration,
      resolution,
      aspectRatio,
    }) => {
      const input: Record<string, unknown> = {
        prompt,
        num_frames: Math.round(duration * 24),
        aspect_ratio: aspectRatio,
        resolution,
      };
      if (imageUrl) input.image = imageUrl;
      return { version: model, input };
    },
    parseTaskId: (payload) => pickString(asRecord(payload), 'id'),
    pollPath: (id) => `/v1/predictions/${id}`,
    parsePoll: (payload) => {
      const status = pickString(asRecord(payload), 'status');
      if (status === 'succeeded') return { done: true };
      if (status === 'failed' || status === 'canceled') {
        return {
          done: true,
          failed: true,
          message: pickString(asRecord(payload), 'error'),
        };
      }
      return { done: false };
    },
  },

  minimax: {
    id: 'minimax',
    label: 'MiniMax Video',
    baseUrl: 'https://api.minimax.chat',
    path: '/v1/video_generation',
    buildBody: ({ model, prompt, imageUrl, duration, resolution }) => {
      const body: Record<string, unknown> = {
        model,
        prompt,
        duration,
        resolution,
      };
      if (imageUrl) body.first_frame_image = imageUrl;
      return body;
    },
    parseTaskId: (payload) => pickString(asRecord(payload), 'task_id'),
    pollPath: (id) => `/v1/query/video_generation?task_id=${id}`,
    parsePoll: (payload) => {
      const data = asRecord(payload);
      const status = pickString(data, 'status');
      if (status === 'Success') return { done: true };
      if (status === 'Fail') {
        return {
          done: true,
          failed: true,
          message: pickString(data, 'message'),
        };
      }
      return { done: false };
    },
  },
};

@Injectable()
export class CloudVideoProvider extends BaseProvider {
  private readonly logger = new Logger(CloudVideoProvider.name);

  readonly descriptor: ProviderDescriptor = {
    id: 'cloud-video',
    label: '云端视频生成',
    vendor: '火山引擎 / 阿里云百炼 / 智谱 / Replicate / MiniMax',
    capabilities: ['video.generate'],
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
      'video.generate': ['textToVideo', 'imageToVideo'],
      'avatar.render': [],
      'video.compose': [],
      'publish.video': [],
      'storage.upload': [],
    },
    fields: [
      {
        key: 'vendor',
        label: '服务商',
        type: 'select',
        required: true,
        defaultValue: 'volcengine',
        options: Object.values(VENDORS).map((v) => ({
          label: v.label,
          value: v.id,
          link: VENDOR_LINKS[v.id],
        })),
        helpText: '选厂商后 API 域名自动带出，仍可手动改成私有部署地址',
      },
      {
        key: 'apiKey',
        label: 'API Key',
        type: 'password',
        required: true,
        secret: true,
        placeholder: 'sk-xxxxxxxx',
        helpText: '填所选厂商的 API Key（上方切换厂商后点「去开通」直达）',
      },
      {
        key: 'baseUrl',
        label: 'API 域名',
        type: 'text',
        required: false,
        defaultValue: '',
        helpText: '留空用所选厂商的默认域名',
      },
      {
        key: 'model',
        label: '模型 / 接入点',
        type: 'select',
        required: true,
        defaultValue: '',
        // 只列当前服务商的模型，避免把火山的模型选到阿里云上
        // 火山 Model ID 必须带完整版本后缀（如 -250428），缺后缀会 404「模型不存在」
        options: [
          // 2026-11 实测（对 ark API 发非法参数请求看错误码，不扣费）：
          // 1.0 全系 EOS 2026-11-24 已关停（InvalidEndpointOrModel.NotFound），
          // 2.0/2.5 在售但需逐个开通（ModelNotOpen）。
          // 按「零余额能不能用」排序：2.0 系列有官方免费额度（安心体验下用完自动暂停不扣费），
          // 2.5 开通门槛高（需余额>200 或资源包），充值开通后直接在下拉选中即可。
          {
            label: 'doubao-seedance-2-0-mini-260615（2.0 mini · 免费额度可用）',
            value: 'doubao-seedance-2-0-mini-260615',
            when: { field: 'vendor', values: ['volcengine'] },
          },
          {
            label: 'doubao-seedance-2-0-fast-260128（2.0 fast · 免费额度可用）',
            value: 'doubao-seedance-2-0-fast-260128',
            when: { field: 'vendor', values: ['volcengine'] },
          },
          {
            label:
              'doubao-seedance-2-5-260628（2.5 · 充值开通后可用，需余额>200）',
            value: 'doubao-seedance-2-5-260628',
            when: { field: 'vendor', values: ['volcengine'] },
          },
          {
            label: 'wan2.5-t2v',
            value: 'wan2.5-t2v',
            when: { field: 'vendor', values: ['dashscope'] },
          },
          {
            label: 'wanx2.1-t2v-turbo',
            value: 'wanx2.1-t2v-turbo',
            when: { field: 'vendor', values: ['dashscope'] },
          },
          {
            label: 'cogvideox-2',
            value: 'cogvideox-2',
            when: { field: 'vendor', values: ['zhipu'] },
          },
          {
            label: 'minimax/video-01',
            value: 'minimax/video-01',
            when: { field: 'vendor', values: ['replicate'] },
          },
          {
            label: 'video-01',
            value: 'video-01',
            when: { field: 'vendor', values: ['minimax'] },
          },
        ],
        allowCustom: true,
        helpText:
          '只列当前服务商的模型；火山 2.0 系列有免费额度（安心体验下不扣费），2.5 需充值开通。自建接入点、私有部署模型可直接输入 ID',
      },
      {
        key: 'resolution',
        label: '分辨率',
        type: 'select',
        required: false,
        defaultValue: '1080p',
        options: [
          { label: '720p', value: '720p' },
          { label: '1080p', value: '1080p' },
          { label: '4K', value: '4k' },
        ],
      },
      {
        key: 'defaultDuration',
        label: '默认时长(秒)',
        type: 'number',
        required: false,
        defaultValue: 5,
        helpText: '云端模型多为 5-10 秒，长视频靠分段拼接',
      },
    ],
    docsUrl: 'https://www.volcengine.com/docs/82379/1520757',
    applyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apikey',
    setupSteps: [
      '按上图选好服务商，点「去开通」进入对应控制台并开通视频生成',
      '创建 API Key（火山引擎还要创建推理接入点）',
      '把 Key 与模型 / 接入点 ID 填到下面',
    ],
    notes:
      '文生视频按秒计费，是成本最高的一环。火山引擎需先在控制台创建接入点并填接入点 ID。',
    requiresPaidKey: true,
  };

  override async invoke(
    operation: string,
    input: unknown,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    const opts = ctx.config.options as Record<string, string>;
    const apiKey = opts.apiKey;
    if (!apiKey) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '未配置云端视频生成 API Key',
        this.descriptor.id,
      );
    }

    const vendor = this.resolveVendor(opts);
    const data = (input ?? {}) as Record<string, unknown>;
    const prompt = String(data.prompt ?? data.script ?? '');
    if (!prompt) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        '缺少生成提示词',
        this.descriptor.id,
        'video.generate',
      );
    }

    const body = vendor.buildBody({
      model: opts.model ?? '',
      prompt,
      // 图生视频才带首帧；文生视频忽略传进来的图片
      imageUrl:
        operation === 'imageToVideo' && data.imageUrl
          ? String(data.imageUrl)
          : undefined,
      duration: Number(data.duration ?? opts.defaultDuration ?? 5),
      resolution: String(data.resolution ?? opts.resolution ?? '1080p'),
      aspectRatio: String(data.aspectRatio ?? '9:16'),
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180_000);
    try {
      const resp = await fetch(`${vendor.baseUrl}${vendor.path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          ...(vendor.headers?.() ?? {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const text = await resp.text();
      if (!resp.ok) {
        // 上游错误码能区分两种 404：NotFound（ID 写错/型号已下线）vs ModelNotOpen（在售但没开通）
        const upstream = text.slice(0, 300);
        let msg: string;
        if (resp.status === 404 && upstream.includes('ModelNotOpen')) {
          msg =
            '模型未开通：该型号在售但本账号还没开通，请到方舟「模型广场」开通后重试';
        } else if (resp.status === 404) {
          msg =
            '模型不存在：Model ID 写错或该型号已下线，请到方舟「模型广场」核对完整 Model ID（含日期后缀）；注意 Seedance 1.0 系列已于 2026-11-24 下线，请换 2.0/2.5 系列';
        } else if (resp.status === 401 || resp.status === 403) {
          msg = upstream.includes('format')
            ? 'API Key 格式不对：保存的值不是方舟 API Key，请到方舟「API Key 管理」复制完整 Key 重新粘贴'
            : '方舟鉴权失败或模型未开通：请检查 API Key 并确认模型已开通';
        } else {
          msg = `视频生成接口返回 ${resp.status}`;
        }
        throw new ProviderError(
          mapHttpStatus(resp.status),
          msg,
          this.descriptor.id,
          'video.generate',
          resp.status >= 500 || resp.status === 429,
          text.slice(0, 500),
        );
      }

      const payload = JSON.parse(text) as unknown;
      const taskId = vendor.parseTaskId(payload);

      // 同步返回的厂商（智谱）直接带地址；异步的（其余四家）轮询任务状态。
      const immediateUrl = findVideoUrl(payload);
      if (immediateUrl) {
        return {
          provider: vendor.id,
          providerTaskId: taskId,
          status: 'succeeded',
          url: immediateUrl,
          raw: payload,
        };
      }

      if (!vendor.pollPath) {
        return {
          provider: vendor.id,
          providerTaskId: taskId,
          status: 'submitted',
          raw: payload,
        };
      }

      const finished = await this.pollUntilDone(
        vendor,
        taskId,
        apiKey,
        controller.signal,
      );

      return {
        provider: vendor.id,
        providerTaskId: taskId,
        status: 'succeeded',
        url: finished.url,
        raw: finished.payload,
      };
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      const msg =
        e instanceof Error && e.name === 'AbortError'
          ? '视频生成请求超时（180s）'
          : e instanceof Error
            ? e.message
            : String(e);
      throw new ProviderError(
        'UPSTREAM_ERROR',
        `视频生成请求失败: ${msg}`,
        this.descriptor.id,
        'video.generate',
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 连通性检查。
   *
   * 各家没有统一的账户接口，所以不能去请求一个不存在的路径 ——
   * 那样无论 Key 对不对都只会得到 404，测不出任何东西。
   *
   * 改为**探测域名与鉴权**：域名不通 → 提示域名问题；
   * 域名通但鉴权被拒（401/403）→ Key 无效；
   * 域名通且鉴权没被拒 → Key 大概率有效，只是请求体/模型名还要调。
   */
  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string; balance?: string }> {
    const opts = ctx.config.options as Record<string, string>;
    if (!opts.apiKey) return { ok: false, detail: '未填写 API Key' };

    const vendor = this.resolveVendor(opts);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const resp = await fetch(`${vendor.baseUrl}${vendor.path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          'Content-Type': 'application/json',
          ...(vendor.headers?.() ?? {}),
        },
        body: JSON.stringify({}),
        signal: controller.signal,
      });

      if (resp.status === 401 || resp.status === 403) {
        return {
          ok: false,
          detail: `鉴权失败 (${resp.status})：${vendor.label} 拒绝了该 Key`,
        };
      }
      if (resp.status >= 500) {
        return {
          ok: false,
          detail: `${vendor.label} 服务端异常 (${resp.status})，Key 是否正确请稍后重试`,
        };
      }
      return {
        ok: true,
        detail:
          `域名连通正常，Key 未被拒绝（${vendor.label}）。` +
          `当前模型/接入点：${opts.model || '未填写'}`,
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return {
        ok: false,
        detail: `域名不可达（${vendor.baseUrl}）：${msg}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 轮询任务直到完成。
   *
   * 云端文生视频全是异步任务：提交后要等几十秒到几分钟才出片。
   * 管线本身就在队列里跑（整体 15 分钟预算），所以这里同步等是合理的 ——
   * 不然下游 compose 拿到的只是一个 task id，根本没法合成。
   */
  private async pollUntilDone(
    vendor: VideoVendor,
    taskId: string,
    apiKey: string,
    signal: AbortSignal,
  ): Promise<{ url: string; payload: unknown }> {
    if (!vendor.pollPath || !vendor.parsePoll) {
      throw new ProviderError(
        'NOT_FOUND',
        `${vendor.label} 不支持任务轮询`,
        this.descriptor.id,
        'video.generate',
      );
    }

    const deadline = Date.now() + VIDEO_POLL_TIMEOUT_MS;
    let lastPayload: unknown = null;

    while (Date.now() < deadline) {
      if (signal.aborted) {
        throw new ProviderError(
          'TIMEOUT',
          '视频生成任务轮询被中断',
          this.descriptor.id,
          'video.generate',
        );
      }

      await sleep(VIDEO_POLL_INTERVAL_MS);

      const resp = await fetch(`${vendor.baseUrl}${vendor.pollPath(taskId)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          ...(vendor.headers?.() ?? {}),
        },
        signal,
      });

      const text = await resp.text();
      if (!resp.ok) {
        // 轮询偶发失败不立即放弃 —— 任务可能还在跑
        this.logger.warn(
          `轮询 ${vendor.label} 任务 ${taskId} 返回 ${resp.status}，继续等待`,
        );
        continue;
      }

      lastPayload = JSON.parse(text) as unknown;
      const state = vendor.parsePoll(lastPayload);

      if (state.failed) {
        throw new ProviderError(
          'UPSTREAM_ERROR',
          `${vendor.label} 生成失败: ${state.message ?? '未提供原因'}`,
          this.descriptor.id,
          'video.generate',
          false,
        );
      }

      if (state.done) {
        const url = findVideoUrl(lastPayload);
        if (!url) {
          throw new ProviderError(
            'UPSTREAM_ERROR',
            `${vendor.label} 任务已完成但响应里没有视频地址`,
            this.descriptor.id,
            'video.generate',
            false,
            lastPayload,
          );
        }
        return { url, payload: lastPayload };
      }
    }

    throw new ProviderError(
      'TIMEOUT',
      `${vendor.label} 生成超时（${Math.round(VIDEO_POLL_TIMEOUT_MS / 1000)}s 未完成）`,
      this.descriptor.id,
      'video.generate',
      true,
      lastPayload,
    );
  }

  override estimateCost(
    _operation: string,
    input: unknown,
  ): { amount: number; unit: string } | undefined {
    const data = input as Record<string, unknown>;
    const duration = Number(data.duration ?? 5);
    // 粗略估算，实际以厂商计费为准
    const perSecond = 0.2;
    return {
      amount: Number((duration * perSecond).toFixed(2)),
      unit: 'CNY',
    };
  }

  /** 解析厂商：按 vendor 字段，缺省回落到火山引擎 */
  private resolveVendor(opts: Record<string, string>): VideoVendor {
    const id = (opts.vendor ?? '').trim();
    if (id && VENDORS[id]) return VENDORS[id]!;

    // 没选厂商但填了 baseUrl —— 按域名猜（老配置兼容）
    const base = (opts.baseUrl ?? '').trim();
    for (const v of Object.values(VENDORS)) {
      if (base && base.includes(new URL(v.baseUrl).hostname)) return v;
    }
    return VENDORS.volcengine!;
  }
}

/** 等待若干毫秒 */
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
