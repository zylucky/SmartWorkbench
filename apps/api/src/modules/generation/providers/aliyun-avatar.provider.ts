import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  BaseProvider,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  type ProviderOption,
  ProviderError,
} from '@shuzi/contracts';
import { signAcs3Request } from './aliyun-sign';

/**
 * 数字人视频生成（阿里云 · 智能媒体服务 ICE）。
 *
 * 与火山/腾讯的定位差异：
 *   - 单接口覆盖「文本 → 数字人视频」与「音频 → 数字人视频」两种输入
 *   - 形象用控制台预置的 AvatarId（可用 ListSmartSysAvatarModels 查询）
 *   - **成片必须落到你自己的 OSS**：OutputConfig.MediaURL 需给一个可写的
 *     OSS 地址，因此这条链路绑定阿里云 OSS（对象存储里填同一套 AK 即可）
 *
 * 接口（RPC 风格，ACS3-HMAC-SHA256 签名）：
 *   SubmitAvatarVideoJob  提交 → 返回 JobId
 *   GetSmartHandleJob     查询 → State: Created/Executing/Finished/Failed
 *
 * 注意：智能媒体服务按合成时长/次数计费，需开通 ICE 并授权 RAM 用户
 * ice:SubmitAvatarVideoJob / ice:GetSmartHandleJob。
 */

const API_VERSION = '2020-11-09';

const POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 15 * 60_000;

interface AliyunAvatarOptions {
  accessKeyId: string;
  accessKeySecret: string;
  region: string;
  endpoint: string;
  avatarId: string;
  voice: string;
  outputOssUrl: string;
  speechRate: number;
  volume: number;
}

interface AliyunResponse {
  RequestId?: string;
  JobId?: string;
  MediaId?: string;
  State?: string;
  JobResult?: {
    State?: string;
    MediaUrl?: string;
    MediaId?: string;
    ErrorCode?: string;
    ErrorMessage?: string;
  };
  Code?: string;
  Message?: string;
}

/** 取响应里的第一个数组字段（各家返回命名不完全一致，做兼容） */
function firstArray(
  obj: unknown,
  keys: string[],
): Array<Record<string, unknown>> {
  const rec = (obj ?? {}) as Record<string, unknown>;
  for (const k of keys) {
    const v = rec[k];
    if (Array.isArray(v)) return v as Array<Record<string, unknown>>;
  }
  return [];
}

@Injectable()
export class AliyunAvatarProvider extends BaseProvider {
  private readonly logger = new Logger(AliyunAvatarProvider.name);

  readonly descriptor: ProviderDescriptor = {
    id: 'aliyun-avatar',
    label: '数字人（阿里云 ICE）',
    vendor: '阿里云 · 智能媒体服务 · 虚拟数字人',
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
        key: 'accessKeyId',
        label: 'AccessKey ID',
        type: 'password',
        required: true,
        secret: true,
        helpText: '建议用 RAM 子账号，只授予 ICE 相关权限',
        link: {
          label: '去创建 AccessKey',
          url: 'https://ram.console.aliyun.com/manage/ak',
        },
      },
      {
        key: 'accessKeySecret',
        label: 'AccessKey Secret',
        type: 'password',
        required: true,
        secret: true,
      },
      {
        key: 'avatarId',
        label: '数字人形象',
        type: 'select',
        required: true,
        placeholder: 'xinxin-marketing_standing',
        options: [
          {
            label: 'xinxin-marketing_standing（系统形象示例）',
            value: 'xinxin-marketing_standing',
          },
        ],
        dynamicOptions: true,
        allowCustom: true,
        helpText:
          '填好上面的 AccessKey 后点「拉取云端列表」直接选，也可手填形象 ID',
        link: {
          label: '去创建/查看形象',
          url: 'https://ice.console.aliyun.com/production/avatar2d/create',
        },
      },
      {
        key: 'outputOssUrl',
        label: '成片输出地址（OSS）',
        type: 'text',
        required: true,
        placeholder: 'https://bucket.oss-cn-shanghai.aliyuncs.com/shuzi/avatar',
        helpText:
          '只接受阿里云 OSS 地址：填 https://<bucket>.oss-<region>.aliyuncs.com/<目录>，成品会写成 <目录>/年/月/随机.mp4',
        link: {
          label: '去 OSS 创建目录',
          url: 'https://oss.console.aliyun.com/bucket',
        },
      },
      {
        key: 'voice',
        label: '发音人（文本驱动时生效）',
        type: 'select',
        required: false,
        defaultValue: 'zhichu',
        dynamicOptions: true,
        allowCustom: true,
        options: [
          { label: '知厨 · 男声', value: 'zhichu' },
          { label: '艾夏 · 女声', value: 'aixia' },
        ],
        helpText: '点「拉取云端列表」选系统发音人；音频驱动时忽略',
      },
      {
        key: 'region',
        label: '地域',
        type: 'select',
        defaultValue: 'cn-hangzhou',
        options: [
          { label: '华东1（杭州）cn-hangzhou', value: 'cn-hangzhou' },
          { label: '华东2（上海）cn-shanghai', value: 'cn-shanghai' },
          { label: '华北2（北京）cn-beijing', value: 'cn-beijing' },
          { label: '华南1（深圳）cn-shenzhen', value: 'cn-shenzhen' },
        ],
      },
      {
        key: 'endpoint',
        label: 'API 域名',
        type: 'text',
        required: false,
        defaultValue: 'ice.cn-hangzhou.aliyuncs.com',
        helpText: '一般与地域对应，如 ice.cn-shanghai.aliyuncs.com',
      },
      {
        key: 'speechRate',
        label: '语速',
        type: 'number',
        defaultValue: 0,
        helpText: '范围 -500~500，0 为正常；仅文本驱动生效',
      },
      {
        key: 'volume',
        label: '音量',
        type: 'number',
        defaultValue: 50,
        helpText: '范围 0~100，默认 50；仅文本驱动生效',
      },
    ],
    applyUrl: 'https://ice.console.aliyun.com/production/avatar2d/create',
    setupSteps: [
      '开通「智能媒体服务 ICE」，在「数字人」页挑一个形象',
      '给 RAM 子账号授予 ice:SubmitAvatarVideoJob / ice:GetSmartHandleJob',
      '在 OSS 建一个成片目录，把地址填到「成片输出地址」',
    ],
    notes: '按合成时长计费；成片写到你的 OSS，需保证该目录可写',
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

    const inputConfig = hasAudio
      ? { InputFile: audioUrl }
      : text
        ? { Text: text }
        : null;
    if (!inputConfig) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        '没有可用的驱动内容：需要公网音频 URL 或一段文案',
        this.descriptor.id,
        'avatar.render',
      );
    }
    if (!hasAudio && text.length < 5) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        '文本驱动要求文案不少于 5 个字；更短的内容请改用音频驱动',
        this.descriptor.id,
        'avatar.render',
      );
    }

    const editing: Record<string, unknown> = { AvatarId: opts.avatarId };
    if (!hasAudio) {
      if (opts.voice) editing.Voice = opts.voice;
      editing.SpeechRate = opts.speechRate;
      editing.Volume = opts.volume;
    }
    if (payload.bgUrl) editing.BackgroundUrl = String(payload.bgUrl);

    const mediaUrl = this.buildOutputUrl(opts);
    const res = await this.call(opts, 'SubmitAvatarVideoJob', {
      InputConfig: JSON.stringify(inputConfig),
      EditingConfig: JSON.stringify(editing),
      OutputConfig: JSON.stringify({ MediaURL: mediaUrl }),
      Title: String(payload.title ?? 'shuzi-avatar').slice(0, 128),
    });

    const jobId = String(res.JobId ?? '').trim();
    if (!jobId) {
      throw new ProviderError(
        'UPSTREAM_ERROR',
        '阿里云未返回 JobId',
        this.descriptor.id,
        'avatar.render',
        false,
        res,
      );
    }
    this.logger.log(`阿里云数字人任务已提交：${jobId} → ${mediaUrl}`);

    const url = await this.poll(opts, jobId);
    return {
      url,
      taskId: jobId,
      provider: this.descriptor.id,
      mode: hasAudio ? 'audio' : 'text',
    };
  }

  /**
   * 实时拉取候选值。
   *
   * 形象与发音人都是平台侧的一串 ID/枚举，让用户去控制台抄既不直观也容易错；
   * ICE 提供列表接口，配好 AccessKey 就能直接列出来选。
   */
  override async listOptions(
    field: string,
    input: {
      options: Record<string, unknown>;
      secrets: Record<string, string>;
    },
  ): Promise<ProviderOption[]> {
    const o = { ...input.options, ...input.secrets } as Record<string, unknown>;
    const accessKeyId = String(o.accessKeyId ?? '').trim();
    const accessKeySecret = String(o.accessKeySecret ?? '').trim();
    if (!accessKeyId || !accessKeySecret) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '先填 AccessKey ID / Secret，再拉取列表',
        this.descriptor.id,
        'avatar.render',
      );
    }
    const creds = {
      accessKeyId,
      accessKeySecret,
      endpoint: String(o.endpoint ?? 'ice.cn-hangzhou.aliyuncs.com')
        .replace(/^https?:\/\//, '')
        .replace(/\/+$/, ''),
    };

    if (field === 'avatarId') {
      const res = await this.request(creds, 'ListSmartSysAvatarModels', {
        PageNo: '1',
        PageSize: '100',
      });
      const list = firstArray(res, [
        'AvatarList',
        'AvatarModelList',
        'SmartAvatarModels',
        'AvatarModels',
      ]);
      return list
        .map((a) => {
          const value = String(a.AvatarId ?? a.Id ?? a.ModelId ?? '').trim();
          const name = String(a.Name ?? a.AvatarName ?? a.ModelName ?? value);
          const hint = [a.Gender, a.Style, a.Status]
            .filter((x) => x !== undefined && x !== '')
            .join(' · ');
          return {
            value,
            label: `${name}（${value}）`,
            hint: hint || undefined,
          };
        })
        .filter((x) => Boolean(x.value));
    }

    if (field === 'voice') {
      const res = await this.request(creds, 'ListSmartVoiceGroups', {
        PageNo: '1',
        PageSize: '100',
      });
      const groups = firstArray(res, ['VoiceGroups', 'VoiceGroupList']);
      const out: ProviderOption[] = [];
      for (const g of groups) {
        const groupName = String(g.VoiceGroupName ?? g.Name ?? '').trim();
        for (const v of firstArray(g, ['Voices', 'VoiceList'])) {
          const value = String(v.Voice ?? v.VoiceId ?? v.Id ?? '').trim();
          if (!value) continue;
          const name = String(v.Name ?? v.VoiceName ?? value);
          out.push({
            value,
            label: groupName ? `${name}（${groupName}）` : name,
          });
        }
      }
      if (out.length) return out;
      // 少数账号直接返回平铺列表
      return firstArray(res, ['Voices', 'VoiceList'])
        .map((v) => ({
          value: String(v.Voice ?? v.VoiceId ?? v.Id ?? ''),
          label: String(v.Name ?? v.Voice ?? ''),
        }))
        .filter((x) => Boolean(x.value));
    }

    throw new ProviderError(
      'NOT_FOUND',
      '该字段没有可拉取的列表，请直接填写',
      this.descriptor.id,
      'avatar.render',
    );
  }

  /** 用一次查询验证 AK/SK 与 RAM 授权，不产生合成费用 */
  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string }> {
    let opts: AliyunAvatarOptions;
    try {
      opts = this.readOptions(ctx.config);
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
    try {
      await this.call(opts, 'GetSmartHandleJob', { JobId: 'healthcheck' });
      return { ok: true, detail: 'AK/SK 与 ICE 接口校验通过' };
    } catch (e) {
      if (e instanceof ProviderError) {
        const auth =
          e.code === 'AUTH_FAILED' ||
          /Signature|AccessKey|Forbidden|Unauthorized/i.test(e.message);
        return {
          ok: !auth,
          detail: auth ? `调用被拒绝：${e.message}` : `已连通：${e.message}`,
        };
      }
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }

  override estimateCost(): { amount: number; unit: string } | undefined {
    // 15 秒数字人成片约 0.3~0.8 元
    return { amount: 0.5, unit: 'CNY' };
  }

  /* ────────────────────── 内部实现 ────────────────────── */

  private readOptions(config: ProviderConfig): AliyunAvatarOptions {
    const o = config.options as Record<string, unknown>;
    const accessKeyId = String(o.accessKeyId ?? '').trim();
    const accessKeySecret = String(o.accessKeySecret ?? '').trim();
    const avatarId = String(o.avatarId ?? '').trim();
    const outputOssUrl = String(o.outputOssUrl ?? '')
      .trim()
      .replace(/\/+$/, '');

    const missing: string[] = [];
    if (!accessKeyId || !accessKeySecret) missing.push('AccessKey ID / Secret');
    if (!avatarId) missing.push('数字人形象 ID');
    if (!outputOssUrl) missing.push('成片输出地址');
    if (missing.length) {
      throw new ProviderError(
        'CONFIG_MISSING',
        `阿里云数字人缺少配置：${missing.join('、')}`,
        this.descriptor.id,
        'avatar.render',
      );
    }
    if (!/^https:\/\/[^/]+/i.test(outputOssUrl)) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '成片输出地址必须是完整的 OSS HTTPS 地址，如 https://bucket.oss-cn-hangzhou.aliyuncs.com/shuzi',
        this.descriptor.id,
        'avatar.render',
      );
    }

    const speechRate = Number(o.speechRate ?? 0);
    const volume = Number(o.volume ?? 50);
    return {
      accessKeyId,
      accessKeySecret,
      region: String(o.region ?? 'cn-hangzhou').trim() || 'cn-hangzhou',
      endpoint: String(o.endpoint ?? 'ice.cn-hangzhou.aliyuncs.com')
        .replace(/^https?:\/\//, '')
        .replace(/\/+$/, ''),
      avatarId,
      voice: String(o.voice ?? '').trim(),
      outputOssUrl,
      speechRate: Number.isFinite(speechRate)
        ? Math.min(500, Math.max(-500, speechRate))
        : 0,
      volume: Number.isFinite(volume) ? Math.min(100, Math.max(0, volume)) : 50,
    };
  }

  private buildOutputUrl(opts: AliyunAvatarOptions): string {
    const now = new Date();
    const yyyy = String(now.getFullYear());
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    return `${opts.outputOssUrl}/${yyyy}/${mm}/${randomUUID()}.mp4`;
  }

  private async poll(
    opts: AliyunAvatarOptions,
    jobId: string,
  ): Promise<string> {
    const deadline = Date.now() + POLL_TIMEOUT_MS;

    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));

      let res: AliyunResponse;
      try {
        res = await this.call(opts, 'GetSmartHandleJob', { JobId: jobId });
      } catch (e) {
        this.logger.warn(
          `阿里云任务 ${jobId} 查询失败，继续等待：${
            e instanceof Error ? e.message : String(e)
          }`,
        );
        continue;
      }

      const state = String(res.State ?? res.JobResult?.State ?? '');
      if (state === 'Finished') {
        const url = String(res.JobResult?.MediaUrl ?? '').trim();
        if (!url) {
          throw new ProviderError(
            'UPSTREAM_ERROR',
            '阿里云任务完成但没有返回成片地址（检查 OutputConfig 的 OSS 地址是否可写）',
            this.descriptor.id,
            'avatar.render',
          );
        }
        return url;
      }
      if (state === 'Failed') {
        const code = res.JobResult?.ErrorCode ?? '';
        const msg = res.JobResult?.ErrorMessage ?? '未返回原因';
        throw new ProviderError(
          'UPSTREAM_ERROR',
          `阿里云数字人合成失败${code ? `（${code}）` : ''}：${msg}`,
          this.descriptor.id,
          'avatar.render',
          true,
          res,
        );
      }
      // Created / Executing 继续等
    }

    throw new ProviderError(
      'TIMEOUT',
      '阿里云数字人视频生成超时（超过 15 分钟），可稍后重试',
      this.descriptor.id,
      'avatar.render',
      true,
    );
  }

  /** 发一次 RPC 请求（form-urlencoded），把阿里云错误码翻译成 ProviderError */
  private async call(
    opts: AliyunAvatarOptions,
    action: string,
    params: Record<string, string>,
  ): Promise<AliyunResponse> {
    return this.request(
      {
        accessKeyId: opts.accessKeyId,
        accessKeySecret: opts.accessKeySecret,
        endpoint: opts.endpoint,
      },
      action,
      params,
    );
  }

  /** 真正的网络层：只依赖 AK/域名，列表接口也能复用 */
  private async request(
    creds: { accessKeyId: string; accessKeySecret: string; endpoint: string },
    action: string,
    params: Record<string, string>,
  ): Promise<AliyunResponse> {
    const body = new URLSearchParams(params).toString();
    const headers = signAcs3Request({
      accessKeyId: creds.accessKeyId,
      accessKeySecret: creds.accessKeySecret,
      host: creds.endpoint,
      service: 'ice',
      action,
      version: API_VERSION,
      body,
      contentType: 'application/x-www-form-urlencoded',
    });

    const sendHeaders: Record<string, string> = { ...headers };
    delete sendHeaders.host; // host 由 fetch 按 URL 生成，值一致

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      const resp = await fetch(`https://${creds.endpoint}/`, {
        method: 'POST',
        headers: sendHeaders,
        body,
        signal: controller.signal,
      });
      const text = await resp.text();
      let json: AliyunResponse = {};
      try {
        json = JSON.parse(text) as AliyunResponse;
      } catch {
        throw new ProviderError(
          'UPSTREAM_ERROR',
          `阿里云返回非 JSON（HTTP ${resp.status}）：${text.slice(0, 120)}`,
          this.descriptor.id,
          'avatar.render',
          resp.status >= 500,
        );
      }

      if (!resp.ok || json.Code) {
        const code = String(json.Code ?? `HTTP ${resp.status}`);
        const auth =
          resp.status === 401 ||
          resp.status === 403 ||
          /Signature|AccessKey|Forbidden|Unauthorized|NoPermission/i.test(code);
        throw new ProviderError(
          auth ? 'AUTH_FAILED' : 'UPSTREAM_ERROR',
          auth
            ? `阿里云拒绝访问（${code}）：请检查 AccessKey 与 RAM 授权（需 ice:SubmitAvatarVideoJob / ice:GetSmartHandleJob）`
            : `阿里云返回错误（${code}）：${json.Message ?? '未知错误'}`,
          this.descriptor.id,
          'avatar.render',
          !auth,
          json,
        );
      }
      return json;
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      const aborted = e instanceof Error && e.name === 'AbortError';
      throw new ProviderError(
        aborted ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        aborted
          ? '请求阿里云超时，请稍后重试'
          : `连接阿里云失败：${e instanceof Error ? e.message : String(e)}`,
        this.descriptor.id,
        'avatar.render',
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
