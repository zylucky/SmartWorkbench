import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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
/** 各厂商的域名、入口、音色；切换服务商时链接与默认域名一起变 */
interface TtsVendor {
  id: string;
  label: string;
  /** 控制台申请 / 创建应用入口 */
  link: string;
  baseUrl: string;
  defaultVoice: string;
  voices: Array<{ label: string; value: string }>;
}

const TTS_VENDORS: Record<string, TtsVendor> = {
  aliyun: {
    id: 'aliyun',
    label: '阿里云 NLS',
    link: 'https://nls-portal.console.aliyun.com/applist',
    baseUrl: 'https://nls-gateway-cn-shanghai.aliyuncs.com',
    defaultVoice: 'xiaoyun',
    voices: [
      { label: '小云 · 标准女声', value: 'xiaoyun' },
      { label: '小刚 · 标准男声', value: 'xiaogang' },
      { label: '若兮 · 温柔女声', value: 'ruoxi' },
      { label: '思琪 · 儿童音', value: 'siqi' },
      { label: '艾夏 · 亲和女声', value: 'aixia' },
      { label: '艾达 · 英文女声', value: 'aida' },
      { label: '宁宁 · 新闻女声', value: 'ningning' },
      { label: 'Sunny · 粤语男声', value: 'sunny' },
    ],
  },
  volcengine: {
    id: 'volcengine',
    label: '火山引擎（豆包语音）',
    link: 'https://console.volcengine.com/speech/app',
    baseUrl: 'https://openspeech.bytedance.com',
    // 2.0/3.0 音色：控制台开通对应版本即可用；资源 ID 按音色后缀自动匹配
    defaultVoice: 'zh_female_vv_uranus_bigtts',
    voices: [
      { label: 'V V · 女声（2.0）', value: 'zh_female_vv_uranus_bigtts' },
      {
        label: '悠悠君子 · 男声（2.0）',
        value: 'zh_male_youyoujunzi_uranus_bigtts',
      },
      {
        label: '爽快思思 · 女声（2.0）',
        value: 'zh_female_shuangkuaisisi_uranus_bigtts',
      },
      {
        label: '新闻解说女 · 多语种（3.0）',
        value: 'multi_female_xinwenjieshuonv_v3_uranus_bigtts',
      },
      {
        label: '阳光解说男 · 多语种（3.0）',
        value: 'multi_male_yangguangjieshuonan_v3_uranus_bigtts',
      },
      {
        label: 'Stokie · 多语种（3.0）',
        value: 'multi_female_stokie_v3_uranus_bigtts',
      },
    ],
  },
  minimax: {
    id: 'minimax',
    label: 'MiniMax 海螺',
    link: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    baseUrl: 'https://api.minimax.chat',
    defaultVoice: 'female-shaonv',
    voices: [
      { label: '少女 · 女声', value: 'female-shaonv' },
      { label: '御姐 · 女声', value: 'female-yujie' },
      { label: '青涩青年 · 男声', value: 'male-qn-qingse' },
      { label: '主持人 · 男声', value: 'presenter_male' },
    ],
  },
  elevenlabs: {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    link: 'https://elevenlabs.io/app/settings/api-keys',
    baseUrl: 'https://api.elevenlabs.io',
    defaultVoice: '21m00Tcm4TlvDq8ikWAM',
    voices: [
      { label: 'Rachel · 女声', value: '21m00Tcm4TlvDq8ikWAM' },
      { label: 'Bella · 女声', value: 'EXAVITQu4vr4xnSDxMaL' },
      { label: 'Daniel · 男声', value: 'onwK4e9ZLuTAKqWW03F9' },
    ],
  },
};

/**
 * 老配置没有 vendor 字段时，按已保存的域名/音色反推是哪家。
 *
 * 只认很明确的特征：阿里云 nls-gateway、火山 openspeech、MiniMax、ElevenLabs。
 * 都没有（比如刚建的空配置）就走当前默认 —— 火山引擎。
 */
function inferVendorId(saved: Record<string, unknown>): string {
  const url = String(saved.baseUrl ?? '');
  const voice = String(saved.defaultVoice ?? '');
  if (/nls-gateway|aliyuncs/i.test(url)) return 'aliyun';
  if (/openspeech|bytedance/i.test(url)) return 'volcengine';
  if (/minimax/i.test(url)) return 'minimax';
  if (/elevenlabs/i.test(url)) return 'elevenlabs';
  if (voice.startsWith('zh_')) return 'volcengine';
  return 'volcengine';
}

/** 下拉展示顺序：默认厂商（火山）排第一 */
const TTS_VENDOR_ORDER = ['volcengine', 'aliyun', 'minimax', 'elevenlabs'];

/**
 * 火山返回码 → 人话。
 *
 * 3001 `requested resource not granted` 最常见：**Token 是有效的**，
 * 只是账号/应用没开通该服务，或没在「音色管理」里下单/领取这个音色。
 * 原生报错只给 resource_id，用户根本不知道该去哪点，所以必须翻成动作。
 */
/**
 * 音色 → X-Api-Resource-Id。
 *
 * 火山按音色代际分开授权/计费：
 *   2.0 音色 `*_uranus_bigtts` / `saturn_*` → seed-tts-2.0
 *   1.0 音色 `*_moon_bigtts` / `*_mars_bigtts` / ICL_* → seed-tts-1.0
 *   克隆音色 S_ 开头 → seed-icl-2.0
 * 配错会直接报 resource not granted / resource ID mismatch。
 */
export function volcResourceIdForVoice(voice: string): string {
  const v = String(voice ?? '');
  // 克隆/设计音色（声音复刻 2.0）
  if (v.startsWith('S_')) return 'seed-icl-2.0';
  // 3.0 音色：ID 带 _v3_（如 multi_female_stokie_v3_uranus_bigtts）。
  // 注意必须先于 _uranus_ 判断 —— 3.0 音色同时含 v3 与 uranus。
  if (/_v3_/i.test(v)) return 'seed-tts-3.0';
  // 2.0 音色：*_uranus_bigtts / saturn_*
  if (v.includes('_uranus_') || v.startsWith('saturn_')) return 'seed-tts-2.0';
  // 1.0 音色：*_moon_bigtts / *_mars_bigtts / ICL_* / BV*_streaming
  return 'seed-tts-1.0';
}

export function describeVolcTtsError(
  code: number,
  message: string,
): {
  code:
    'AUTH_FAILED' | 'QUOTA_EXHAUSTED' | 'INVALID_ARGUMENT' | 'UPSTREAM_ERROR';
  text: string;
} | null {
  const raw = `${code} ${message}`;
  if (/45000010|load grant|grant not found|invalid x-api-key/i.test(raw)) {
    return {
      code: 'AUTH_FAILED',
      text: '凭证无效：请填写火山语音的 Access Token（不是登录密码或方舟 Key）',
    };
  }
  if (/45000000|speaker permission denied/i.test(raw)) {
    return {
      code: 'AUTH_FAILED',
      text: '音色未授权或版本不符：请到音色库领取与已开通版本匹配的音色',
    };
  }
  if (/resource ID is mismatch|55000000/i.test(raw)) {
    return {
      code: 'INVALID_ARGUMENT',
      text: '音色与资源版本不匹配：请在「资源 ID」里选择对应版本',
    };
  }
  if (/3001|resource not granted|resource id|access denied/i.test(raw)) {
    return {
      code: 'AUTH_FAILED',
      text: '未开通语音合成或未领取音色：请到控制台开通服务并领取音色',
    };
  }
  if (/3050/.test(raw)) {
    return {
      code: 'INVALID_ARGUMENT',
      text: '音色 ID 不存在：请核对「默认音色」',
    };
  }
  if (/quota exceeded/i.test(raw)) {
    return {
      code: 'QUOTA_EXHAUSTED',
      text: '额度或并发已用完：请到控制台查看余量',
    };
  }
  if (/Init Engine Instance|Fail to feed text/i.test(raw)) {
    return {
      code: 'INVALID_ARGUMENT',
      text: '音色与已开通服务不匹配：请检查「默认音色」',
    };
  }
  if (/authenticate request|load grant/i.test(raw)) {
    return {
      code: 'AUTH_FAILED',
      text: 'AppID 或 Access Token 不匹配：请重新从控制台复制',
    };
  }
  return null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

@Injectable()
export class CloudTtsProvider extends BaseProvider {
  readonly descriptor: ProviderDescriptor = {
    id: 'cloud-tts',
    label: '语音合成（云端）',
    vendor: '火山引擎（默认）/ 阿里云 NLS / MiniMax / ElevenLabs',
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
        key: 'vendor',
        label: '服务商',
        type: 'select',
        required: true,
        defaultValue: 'volcengine',
        options: TTS_VENDOR_ORDER.map((id) => TTS_VENDORS[id]!).map((v) => ({
          label: v.label,
          value: v.id,
          link: v.link,
          // 切服务商时把音色切到该厂商的默认音色，避免拿阿里音色去调火山
          defaults: { baseUrl: '', defaultVoice: v.defaultVoice },
        })),
        allowCustom: false,
        helpText: '切换后按所选厂商填 Key；下面「去申请 / 开通」会跟着变',
      },
      {
        key: 'apiKey',
        label: 'API Key / Token',
        type: 'password',
        required: true,
        secret: true,
        helpText:
          '阿里云填 Token；火山填 Access Token；MiniMax 填 API Key；ElevenLabs 填 xi-api-key',
      },
      {
        key: 'appId',
        label: 'AppKey / AppID / GroupId',
        type: 'text',
        required: false,
        helpText:
          '阿里云填项目 AppKey；火山填 AppID；MiniMax 填 GroupId；ElevenLabs 不需要',
      },
      {
        key: 'baseUrl',
        label: 'API 域名',
        type: 'text',
        required: false,
        defaultValue: '',
        helpText: '留空用所选厂商的默认域名；自建代理再填',
      },
      {
        key: 'defaultVoice',
        label: '默认音色',
        type: 'select',
        required: false,
        defaultValue: 'zh_female_vv_uranus_bigtts',
        // 只列当前服务商的音色；换服务商时 vendor 的 defaults 会把音色一并换掉
        options: TTS_VENDOR_ORDER.map((id) => TTS_VENDORS[id]!).flatMap((v) =>
          v.voices.map((voice) => ({
            label: voice.label,
            value: voice.value,
            when: { field: 'vendor', values: [v.id] },
          })),
        ),
        allowCustom: true,
        helpText: '只列当前服务商的音色；克隆音色 ID 可直接输入',
      },
      {
        key: 'resourceId',
        label: '资源 ID（火山，留空自动匹配）',
        type: 'select',
        required: false,
        defaultValue: '',
        options: [
          { label: '自动（按音色后缀匹配，推荐）', value: '' },
          { label: 'seed-tts-3.0 · 语音合成 3.0', value: 'seed-tts-3.0' },
          { label: 'seed-tts-2.0 · 语音合成 2.0', value: 'seed-tts-2.0' },
          { label: 'seed-tts-1.0 · 语音合成 1.0', value: 'seed-tts-1.0' },
          { label: 'seed-icl-2.0 · 声音复刻 2.0', value: 'seed-icl-2.0' },
        ],
        allowCustom: true,
        helpText:
          '仅火山引擎使用。2.0/3.0 音色会自动匹配；官方新出版本时可在此手动指定',
      },
      {
        key: 'speed',
        label: '语速',
        type: 'number',
        required: false,
        defaultValue: 0,
        helpText: '阿里云 -500~500（0 正常）；其它厂商会自动换算成倍率',
      },
      {
        key: 'pitch',
        label: '音调',
        type: 'number',
        required: false,
        defaultValue: 0,
        helpText: '阿里云 -500~500；其它厂商暂不生效',
      },
    ],
    docsUrl: 'https://www.volcengine.com/docs/6561/79820',
    applyUrl: 'https://console.volcengine.com/speech/app',
    setupSteps: [
      '选服务商并开通「语音合成」',
      '在控制台创建应用 / 项目，复制 AppID(AppKey) 与 Token(API Key)',
      '选一个音色，点「连通性测试」验证（会真合成两个字）',
      '火山引擎还要在「音色管理」领取要用的音色（很多 0 元，但必须点一次）',
    ],
    notes:
      '按字符计费。已对接火山引擎（默认）、阿里云 NLS、MiniMax、ElevenLabs；' +
      '火山音色需先在控制台「音色库」领取（很多 0 元）；2.0 服务只能用 *_uranus_bigtts 音色、1.0 只能用 *_moon_bigtts，系统会按音色自动匹配资源；音色克隆目前仅阿里云自带接口',
    requiresPaidKey: true,
  };

  override async invoke(
    operation: string,
    input: unknown,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    const opts = ctx.config.options as Record<string, string>;
    const vendor = this.resolveVendor(opts);

    if (!String(opts.apiKey ?? '').trim()) {
      throw new ProviderError(
        'CONFIG_MISSING',
        `未配置 ${vendor.label} 的 API Key`,
        this.descriptor.id,
      );
    }

    if (operation === 'cloneVoice') {
      if (vendor.id !== 'aliyun') {
        throw new ProviderError(
          'INVALID_ARGUMENT',
          `音色克隆目前仅对接阿里云 NLS；${vendor.label} 请先在控制台克隆，再把音色 ID 填到「默认音色」`,
          this.descriptor.id,
          'tts.clone',
        );
      }
      return this.cloneVoice(
        this.baseUrlOf(opts, vendor),
        String(opts.apiKey),
        opts,
        input,
      );
    }

    if (operation === 'synthesize') {
      const out = await this.synthesize(opts, input);
      return this.withLocalUrl(out);
    }

    throw new ProviderError(
      'NOT_FOUND',
      `不支持的操作: ${operation}`,
      this.descriptor.id,
    );
  }

  /**
   * 连通性测试：真合成「测试」两个字。
   *
   * 只看「配置填全没」测不出 Key 是否有效 —— 用户点测试永远"通过"等于没测。
   * 这里按所选厂商实际打一次，两个字成本可忽略。
   */
  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{
    ok: boolean;
    detail?: string;
    balance?: string;
    actions?: Array<{ label: string; url: string }>;
  }> {
    const opts = ctx.config.options as Record<string, string>;
    const vendor = this.resolveVendor(opts);
    if (!String(opts.apiKey ?? '').trim()) {
      return { ok: false, detail: `未填写 ${vendor.label} 的 API Key` };
    }
    try {
      const out = (await this.synthesize(opts, { text: '测试' })) as {
        size?: number;
      };
      return {
        ok: true,
        detail: `${vendor.label} 连通正常，已合成 ${out.size ?? 0} 字节音频`,
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const auth = e instanceof ProviderError && e.code === 'AUTH_FAILED';
      const notGranted = /3001|resource not granted|未授权/.test(msg);

      // 火山 3001：真正要做的是「开通服务 + 领取音色」，直接给两个入口
      const actions =
        vendor.id === 'volcengine'
          ? notGranted
            ? [
                {
                  label: '去开通语音合成',
                  url: 'https://console.volcengine.com/speech/app',
                },
                {
                  label: '开通管理（新版控制台）',
                  url: 'https://console.volcengine.com/speech/new/setting/activate',
                },
              ]
            : [
                {
                  label: '去控制台检查应用',
                  url: 'https://console.volcengine.com/speech/app',
                },
              ]
          : [{ label: '去申请 / 获取 Key', url: vendor.link }];

      return {
        ok: false,
        detail: auth ? `调用被拒绝：${msg}` : `合成失败：${msg}`,
        actions,
      };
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

  /**
   * 音色优先级：本次任务指定 > 服务配置默认 > 厂商兜底。
   *
   * 注意空字符串要当成「没填」：生成页把「音色」清空后传的是 ''，
   * 用 ?? 判断会把这个空串当成有效值，直接把配置里的默认音色顶掉。
   */
  private pickVoice(
    data: Record<string, unknown>,
    opts: Record<string, string>,
    fallback: string,
  ): string {
    const fromInput = String(data.voiceId ?? '').trim();
    const fromConfig = String(opts.defaultVoice ?? '').trim();
    return fromInput || fromConfig || fallback;
  }

  /**
   * 把合成产物落盘并补 url / localPath。
   *
   * 下游（字幕、合成成片）用 `{{steps.voice.output.url}}` 取音频，
   * 只返回 base64 时这条链路接不上。这里返回**本地路径**：
   * 本地 FFmpeg 合成直接可用；需要公网 URL 的上游（如数字人）会
   * 据此报错提示启用对象存储，与 storage.upload 的本地兜底一致。
   */
  private async withLocalUrl(out: unknown): Promise<unknown> {
    const data = asRecord(out);
    const base64 = String(data.audioBase64 ?? '');
    if (!base64) return out;
    const buffer = Buffer.from(base64, 'base64');
    // dist 与 src 目录深度一致，都是上跳 6 级到仓库根
    const dir = resolve(__dirname, '../../../../../..', 'storage', 'uploads');
    await mkdir(dir, { recursive: true });
    const filePath = resolve(dir, `${Date.now()}-voice.mp3`);
    await writeFile(filePath, buffer);
    return { ...data, url: filePath, localPath: filePath };
  }

  private resolveVendor(opts: Record<string, string>): TtsVendor {
    const explicit = String(opts.vendor ?? '').trim();
    if (explicit && TTS_VENDORS[explicit]) return TTS_VENDORS[explicit]!;
    return TTS_VENDORS[inferVendorId(opts)] ?? TTS_VENDORS.volcengine!;
  }

  /** 老配置缺 vendor 时按域名推断，避免「配置是阿里云、页面显示火山」 */
  override inferOptions(
    saved: Record<string, unknown>,
  ): Record<string, unknown> {
    if (saved.vendor !== undefined && saved.vendor !== '') return {};
    return { vendor: inferVendorId(saved) };
  }

  private baseUrlOf(opts: Record<string, string>, vendor: TtsVendor): string {
    const custom = String(opts.baseUrl ?? '')
      .trim()
      .replace(/\/+$/, '');
    return custom || vendor.baseUrl;
  }

  /** 按服务商分发 */
  private async synthesize(
    opts: Record<string, string>,
    input: unknown,
  ): Promise<unknown> {
    const vendor = this.resolveVendor(opts);
    const apiKey = String(opts.apiKey ?? '').trim();
    if (!apiKey) {
      throw new ProviderError(
        'CONFIG_MISSING',
        `未配置 ${vendor.label} 的 API Key`,
        this.descriptor.id,
      );
    }
    const baseUrl = this.baseUrlOf(opts, vendor);
    if (vendor.id === 'volcengine') {
      return this.synthesizeVolc(baseUrl, apiKey, opts, input);
    }
    if (vendor.id === 'minimax') {
      return this.synthesizeMinimax(baseUrl, apiKey, opts, input);
    }
    if (vendor.id === 'elevenlabs') {
      return this.synthesizeEleven(baseUrl, apiKey, opts, input);
    }
    return this.synthesizeAliyun(baseUrl, apiKey, opts, input);
  }

  /**
   * 火山引擎语音合成（openspeech /api/v1/tts）。
   *
   * 两个容易踩的点：
   *   1. Authorization 是 `Bearer;<token>`（分号，不是空格）
   *   2. token 同时要放 body 的 app.token 里
   * 成功码是 3000，不是 200。
   */
  /**
   * 火山引擎语音合成（V3 HTTP 单向流式）。
   *
   * 为什么用 V3 而不是 V1：
   *   控制台按「音色代际」分开授权，2.0 音色（*_uranus_bigtts）只认
   *   `X-Api-Resource-Id: seed-tts-2.0`，V1 的 appid+cluster 调不通，
   *   会一直报 resource not granted。
   *
   * 响应是 NDJSON（每行一个 JSON）：code=0 + data(base64) 为音频分片，
   * code=20000000 表示合成结束。
   */
  private async synthesizeVolc(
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
    const appId = String(opts.appId ?? '').trim();
    if (!appId) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '火山引擎语音合成需要 AppID（控制台 → 语音技术 → 应用管理）',
        this.descriptor.id,
      );
    }
    const vendor = TTS_VENDORS.volcengine!;
    const voice = this.pickVoice(data, opts, vendor.defaultVoice);
    // 配置里显式指定资源 ID 时优先用它（官方文档可能滞后于新版本发布）
    const resourceId =
      String(opts.resourceId ?? '').trim() || volcResourceIdForVoice(voice);
    // 我们配置里的语速是阿里云口径（-500~500），V3 是 -50~100
    const speechRate = clamp(
      Math.round(Number(data.speed ?? opts.speed ?? 0) / 5),
      -50,
      100,
    );

    const resp = await fetch(`${baseUrl}/api/v3/tts/unidirectional`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // 旧版控制台的应用凭证（appid + access token）
        'X-Api-App-Id': appId,
        'X-Api-Access-Key': apiKey,
        'X-Api-Resource-Id': resourceId,
        'X-Api-Request-Id': randomUUID(),
      },
      body: JSON.stringify({
        user: { uid: 'shuzi' },
        req_params: {
          text,
          speaker: voice,
          audio_params: {
            format: 'mp3',
            sample_rate: 24000,
            speech_rate: speechRate,
          },
        },
      }),
    });

    const rawText = await resp.text();
    if (!resp.ok && !rawText.trim()) {
      throw new ProviderError(
        resp.status === 401 || resp.status === 403
          ? 'AUTH_FAILED'
          : 'UPSTREAM_ERROR',
        `火山语音合成失败（HTTP ${resp.status}）`,
        this.descriptor.id,
        'tts.synthesize',
        resp.status >= 500,
      );
    }

    const chunks: Buffer[] = [];
    let failCode = 0;
    let failMessage = '';
    for (const line of rawText.split(/\r?\n/)) {
      // SSE 格式会带 "data:" 前缀；3.0/新版本可能用 SSE 而不是裸 NDJSON
      const trimmed = line
        .trim()
        .replace(/^data:/, '')
        .trim();
      if (!trimmed) continue;
      let item: Record<string, unknown>;
      try {
        item = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      // 错误可能平铺（code/message）也可能包在 header 里（3.0 实测格式）
      const header = (item.header ?? {}) as Record<string, unknown>;
      const code = Number(item.code ?? header.code ?? 0);
      const message = String(item.message ?? header.message ?? '无返回信息');
      if (code === 20000000) {
        // 合成结束标志，忽略
        continue;
      }
      if (code !== 0) {
        failCode = code;
        failMessage = message;
        break;
      }
      const b64 = String(item.data ?? '');
      if (b64) chunks.push(Buffer.from(b64, 'base64'));
    }

    if (failCode !== 0) {
      const hint = describeVolcTtsError(failCode, failMessage);
      throw new ProviderError(
        hint?.code ?? 'UPSTREAM_ERROR',
        hint?.text ?? `火山语音合成失败（${failCode}）：${failMessage}`,
        this.descriptor.id,
        'tts.synthesize',
        false,
      );
    }
    if (!chunks.length) {
      throw new ProviderError(
        'UPSTREAM_ERROR',
        '火山未返回音频，请确认音色与已开通的模型版本一致',
        this.descriptor.id,
        'tts.synthesize',
      );
    }

    const buf = Buffer.concat(chunks);
    return {
      audioBase64: buf.toString('base64'),
      contentType: 'audio/mpeg',
      size: buf.length,
      durationSec: Math.round(text.length / 5),
      resourceId,
    };
  }

  /** MiniMax 语音合成（/v1/t2a_v2，音频是 hex 字符串） */
  private async synthesizeMinimax(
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
    const groupId = String(opts.appId ?? '').trim();
    if (!groupId) {
      throw new ProviderError(
        'CONFIG_MISSING',
        'MiniMax 需要 GroupId（控制台账号信息里查看）',
        this.descriptor.id,
      );
    }
    const vendor = TTS_VENDORS.minimax!;
    const voice = this.pickVoice(data, opts, vendor.defaultVoice);
    const speed = clamp(
      1 + Number(data.speed ?? opts.speed ?? 0) / 500,
      0.5,
      2,
    );

    const resp = await fetch(
      `${baseUrl}/v1/t2a_v2?GroupId=${encodeURIComponent(groupId)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: 'speech-01-turbo',
          text,
          stream: false,
          voice_setting: { voice_id: voice, speed, vol: 1, pitch: 0 },
          audio_setting: {
            sample_rate: 32000,
            bitrate: 128000,
            format: 'mp3',
          },
        }),
      },
    );

    const json = (await resp.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const baseResp = (json.base_resp ?? {}) as Record<string, unknown>;
    const statusCode = Number(baseResp.status_code ?? 0);
    if (!resp.ok || statusCode !== 0) {
      throw new ProviderError(
        resp.status === 401 || resp.status === 403
          ? 'AUTH_FAILED'
          : 'UPSTREAM_ERROR',
        `MiniMax 语音合成失败（HTTP ${resp.status} / code ${statusCode}）：${String(baseResp.status_msg ?? '无返回信息')}`,
        this.descriptor.id,
        'tts.synthesize',
        resp.status >= 500,
        json,
      );
    }
    const hex = String(
      ((json.data ?? {}) as Record<string, unknown>).audio ?? '',
    );
    if (!hex) {
      throw new ProviderError(
        'UPSTREAM_ERROR',
        'MiniMax 返回成功但没有音频数据',
        this.descriptor.id,
        'tts.synthesize',
      );
    }
    const buf = Buffer.from(hex, 'hex');
    return {
      audioBase64: buf.toString('base64'),
      contentType: 'audio/mpeg',
      size: buf.length,
      durationSec: Math.round(text.length / 5),
    };
  }

  /** ElevenLabs 语音合成（直接返回二进制音频） */
  private async synthesizeEleven(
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
    const vendor = TTS_VENDORS.elevenlabs!;
    const voice = this.pickVoice(data, opts, vendor.defaultVoice);

    const resp = await fetch(
      `${baseUrl}/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'xi-api-key': apiKey,
        },
        body: JSON.stringify({
          text,
          model_id: 'eleven_multilingual_v2',
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
      },
    );
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      throw new ProviderError(
        resp.status === 401 || resp.status === 403
          ? 'AUTH_FAILED'
          : 'UPSTREAM_ERROR',
        `ElevenLabs 合成失败（HTTP ${resp.status}）：${detail.slice(0, 200) || '无返回内容'}`,
        this.descriptor.id,
        'tts.synthesize',
        resp.status >= 500,
      );
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    return {
      audioBase64: buf.toString('base64'),
      contentType: 'audio/mpeg',
      size: buf.length,
      durationSec: Math.round(text.length / 5),
    };
  }

  private async synthesizeAliyun(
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

    const appId = String(opts.appId ?? '').trim();
    if (!appId) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '阿里云 NLS 需要项目 AppKey（控制台 → 项目 → AppKey）',
        this.descriptor.id,
        'tts.synthesize',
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
        appkey: appId,
        token: apiKey,
        text,
        format: 'mp3',
        sample_rate: 16000,
        voice: this.pickVoice(data, opts, 'xiaoyun'),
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
