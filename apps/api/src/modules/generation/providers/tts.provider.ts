import { Injectable } from '@nestjs/common';
import { asRecord } from '../../../common/utils/upstream';
import {
  BaseProvider,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  ProviderError,
  mapHttpStatus,
} from '@shuzi/contracts';

/**
 * 语音合成 Provider。
 *
 * 覆盖云端 TTS（阿里云 NLS、腾讯云、火山、Minimax、ElevenLabs）与本地 GPT-SoVITS。
 * MVP 阶段建议直接用云端 TTS —— 本机 2060 跑 GPT-SoVITS 虽然可行但音质与稳定性不占优。
 *
 * 音色来源：
 *   - system: 系统预置音色（云端提供）
 *   - cloned: 克隆音色（需先调 tts.clone 拿到 voiceId）
 */
@Injectable()
export class CloudTtsProvider extends BaseProvider {
  readonly descriptor: ProviderDescriptor = {
    id: 'cloud-tts',
    label: '语音合成（云端）',
    vendor: '阿里云 NLS / 火山引擎 / Minimax / ElevenLabs',
    capabilities: ['tts.synthesize', 'tts.clone'],
    operations: {
      'hotspot.ranking': [],
      'hotspot.works': [],
      'hotspot.categories': [],
      'content.extract': [],
      'content.rewrite': [],
      'llm.chat': [],
      'tts.synthesize': ['synthesize'],
      'tts.clone': ['cloneVoice'],
      'asr.transcribe': [],
      'image.generate': [],
      'video.generate': [],
      'avatar.render': [],
      'video.compose': [],
      'publish.video': [],
      'storage.upload': [],
    },
    fields: [
      {
        key: 'apiKey',
        label: 'API Key',
        type: 'password',
        required: true,
        secret: true,
      },
      {
        key: 'appId',
        label: 'AppKey（阿里云项目 AppKey）',
        type: 'text',
        required: false,
        helpText:
          '阿里云 NLS 的 AppKey（项目 AppKey，不是 AppSecret）；火山/Minimax 不需要',
      },
      {
        key: 'baseUrl',
        label: 'API 域名',
        type: 'text',
        required: false,
        defaultValue: 'https://nls-gateway-cn-shanghai.aliyuncs.com',
      },
      {
        key: 'defaultVoice',
        label: '默认音色',
        type: 'text',
        required: false,
        defaultValue: 'xiaoyun',
        helpText: '阿里云女声 xiaoyun；男声 sunny；语速/音调在请求里传',
      },
      {
        key: 'speed',
        label: '语速',
        type: 'number',
        required: false,
        defaultValue: 0,
        helpText: '阿里云原生区间 -500 ~ 500，0 为正常语速（±500 约 0.5~2 倍）',
      },
      {
        key: 'pitch',
        label: '音调',
        type: 'number',
        required: false,
        defaultValue: 0,
        helpText: '阿里云原生区间 -500 ~ 500，0 为正常音调',
      },
    ],
    docsUrl: 'https://help.aliyun.com/isi/developer-reference/restful-api-3',
    notes:
      '按字符计费。音色克隆需单独计费且多数厂商有有效期（如 30 天），到期需重新克隆',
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
        '未配置 TTS API Key',
        this.descriptor.id,
      );
    }
    const baseUrl = (opts.baseUrl || '').replace(/\/$/, '');

    if (operation === 'cloneVoice') {
      return this.cloneVoice(baseUrl, apiKey, opts, input);
    }
    if (operation === 'synthesize') {
      return this.synthesize(baseUrl, apiKey, opts, input);
    }
    throw new ProviderError(
      'NOT_FOUND',
      `不支持的操作: ${operation}`,
      this.descriptor.id,
    );
  }

  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string; balance?: string }> {
    const opts = ctx.config.options as Record<string, string>;
    if (!opts.apiKey) return { ok: false, detail: '未填写 API Key' };
    if (!opts.appId) {
      return { ok: false, detail: '缺少 AppId（阿里云 NLS 必填）' };
    }

    // 真实发一次最小合成请求 —— 只检查「配置完整」测不出 Key 是否有效，
    // 用户填完 Key 点测试，结果永远是"通过"，等于没测。
    // 合成一个「测试」两个字，消耗可忽略。
    const baseUrl = (opts.baseUrl || '').replace(/\/$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const resp = await fetch(`${baseUrl}/stream/v1/tts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          appkey: opts.appId,
          token: opts.apiKey,
          text: '测试',
          format: 'mp3',
          sample_rate: 16000,
          voice: opts.defaultVoice || 'xiaoyun',
        }),
        signal: controller.signal,
      });

      if (resp.status === 401 || resp.status === 403) {
        return { ok: false, detail: `鉴权失败 (${resp.status})：Token 无效` };
      }
      if (!resp.ok) {
        const detail = (await resp.text()).slice(0, 200);
        return {
          ok: false,
          detail: `合成请求被拒 (${resp.status})，请检查 AppId 与音色：${detail}`,
        };
      }

      const buf = Buffer.from(await resp.arrayBuffer());
      return {
        ok: true,
        detail: `连通正常，已合成 ${buf.length} 字节音频`,
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, detail: `域名不可达或请求失败：${msg}` };
    } finally {
      clearTimeout(timer);
    }
  }

  override estimateCost(
    _operation: string,
    input: unknown,
  ): { amount: number; unit: string } | undefined {
    const text = String(asRecord(input).text ?? '');
    if (!text.length) return undefined;
    // 阿里云 NLS 约 2 元/万字符
    return {
      amount: Number(((text.length / 10000) * 2).toFixed(4)),
      unit: 'CNY',
    };
  }

  private async synthesize(
    baseUrl: string,
    apiKey: string,
    opts: Record<string, string>,
    input: unknown,
  ): Promise<unknown> {
    const data = asRecord(input);
    const text = String(data.text ?? '');
    if (!text) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        '待合成文本为空',
        this.descriptor.id,
      );
    }

    // 阿里云 NLS 的 RESTful 语音合成接口（官方文档 restful-api-3）：
    //   路径   /stream/v1/tts
    //   必填   appkey / token / text
    //   可选   format / sample_rate / voice / volume / speech_rate / pitch_rate
    //
    // 注意两点容易踩的坑：
    // 1. 字段名是 **appkey**，不是 appid
    // 2. **token 放在 body 里**，不是 `X-Acs-Speech-Token` 请求头
    // 用错任一项，网关都只回一句 "json format illegal"，看不出是哪错了。
    const resp = await fetch(`${baseUrl}/stream/v1/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        appkey: opts.appId,
        token: apiKey,
        text,
        format: 'mp3',
        sample_rate: 16000,
        voice: data.voiceId ?? opts.defaultVoice ?? 'xiaoyun',
        volume: 50,
        // 语速/音调用阿里云原生区间：-500 ~ 500（0 = 正常）
        speech_rate: Number(data.speed ?? opts.speed ?? 0),
        pitch_rate: Number(data.pitch ?? opts.pitch ?? 0),
        enable_subtitle: true,
      }),
    });

    if (!resp.ok) {
      throw new ProviderError(
        mapHttpStatus(resp.status),
        `TTS 接口返回 ${resp.status}`,
        this.descriptor.id,
        'tts.synthesize',
        resp.status >= 500 || resp.status === 429,
        (await resp.text()).slice(0, 300),
      );
    }

    const buf = Buffer.from(await resp.arrayBuffer());
    // 实际项目中把音频上传到对象存储后返回 URL
    return {
      audioBase64: buf.toString('base64'),
      contentType: 'audio/mpeg',
      size: buf.length,
      durationSec: Math.round(text.length / 5),
    };
  }

  private async cloneVoice(
    baseUrl: string,
    apiKey: string,
    opts: Record<string, string>,
    input: unknown,
  ): Promise<unknown> {
    const data = asRecord(input);
    const resp = await fetch(`${baseUrl}/stream/v1/voice/enrollment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        appkey: opts.appId,
        token: apiKey,
        voice_id: data.voiceId,
        audio: data.audioBase64,
        format: 'mp3',
      }),
    });
    if (!resp.ok) {
      throw new ProviderError(
        mapHttpStatus(resp.status),
        `音色克隆失败 (${resp.status})`,
        this.descriptor.id,
        'tts.clone',
        false,
        (await resp.text()).slice(0, 300),
      );
    }
    return await resp.json();
  }
}
