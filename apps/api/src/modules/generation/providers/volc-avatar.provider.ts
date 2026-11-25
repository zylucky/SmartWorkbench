import { Injectable, Logger } from '@nestjs/common';
import {
  BaseProvider,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  ProviderError,
} from '@shuzi/contracts';
import { signVolcRequest } from './volc-sign';

/**
 * 数字人视频生成（火山引擎 · 视觉智能）。
 *
 * 两条产品线，配置里选模式：
 *   - omnihuman：图片 + 音频 → 数字人视频（OmniHuman 1.5，即梦同源）
 *   - clone：克隆数字人形象 ID + 音频 → 数字人视频（realman_avatar_creation_task）
 *
 * 共同约束（上游硬限制，必须在提交前拦住）：
 *   - 音频必须是**公网可访问的 URL**（不接受 base64 / 本地路径）
 *   - 音频时长 < 60 秒，超过 15 秒效果明显下降
 *   - 人像图片同样是公网 URL，单张 < 5MB
 *
 * 鉴权：AK/SK（V4 签名），Service=cv、Region=cn-north-1。
 * 注意：控制台里「实时互动数字人 API/SDK」是 RTC 直播场景，不走这条批量出片链路。
 */

/** 轮询间隔与超时：数字人任务是重活，给足时间 */
const POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 15 * 60_000;

const REQ_KEY_OMNIHUMAN = 'jimeng_realman_avatar_picture_omni_v15';
const REQ_KEY_CLONE = 'realman_avatar_creation_task';

/** 上游业务错误码 → 是否值得重试（QPS/并发/内部错误可重试） */
const RETRYABLE_CODES = new Set([50429, 50430, 50500, 50501, 50511]);

interface AvatarOptions {
  baseUrl: string;
  mode: 'omnihuman' | 'clone';
  imageUrl: string;
  resourceId: string;
  resolution: number;
  fastMode: boolean;
  accessKey: string;
  secretKey: string;
}

@Injectable()
export class VolcAvatarProvider extends BaseProvider {
  private readonly logger = new Logger(VolcAvatarProvider.name);

  readonly descriptor: ProviderDescriptor = {
    id: 'volc-avatar',
    label: '数字人（火山引擎）',
    vendor: '火山引擎 · OmniHuman 1.5 / 克隆数字人',
    // 按次计费，无长期免费额度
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
        key: 'accessKey',
        label: 'Access Key ID（AK）',
        type: 'password',
        required: true,
        secret: true,
        helpText: '访问控制 → 密钥管理里创建',
        link: {
          label: '去创建 AK',
          url: 'https://console.volcengine.com/iam/keymanage/',
        },
      },
      {
        key: 'secretKey',
        label: 'Secret Access Key（SK）',
        type: 'password',
        required: true,
        secret: true,
      },
      {
        key: 'mode',
        label: '生成模式',
        type: 'select',
        defaultValue: 'omnihuman',
        options: [
          { label: '图生数字人（OmniHuman 1.5）', value: 'omnihuman' },
          { label: '克隆数字人（形象 ID）', value: 'clone' },
        ],
        helpText:
          'OmniHuman：上传一张人像图即可出镜；克隆模式需要先创建克隆形象',
      },
      {
        key: 'imageUrl',
        label: '人像图片 URL',
        type: 'text',
        required: false,
        placeholder: 'https://.../portrait.jpg',
        helpText:
          'OmniHuman 模式必填：公网可访问的单人正面图，JPG/PNG，小于 5MB',
      },
      {
        key: 'resourceId',
        label: '克隆形象 ID',
        type: 'select',
        required: false,
        defaultValue: '250623-zhibo-linyunzhi',
        options: [
          {
            label: '官方试用形象 · 林云志',
            value: '250623-zhibo-linyunzhi',
          },
        ],
        allowCustom: true,
        helpText: '克隆模式使用；已创建自己的形象可直接填 ID',
      },
      {
        key: 'resolution',
        label: '输出分辨率',
        type: 'select',
        defaultValue: '1080',
        options: [
          { label: '1080P（效果优先）', value: '1080' },
          { label: '720P（速度优先）', value: '720' },
        ],
      },
      {
        key: 'fastMode',
        label: '快速模式',
        type: 'switch',
        defaultValue: false,
        helpText: '用部分画质换速度；与 720P 搭配效果最接近即梦客户端',
      },
      {
        key: 'baseUrl',
        label: 'API 域名',
        type: 'text',
        required: false,
        defaultValue: 'https://visual.volcengineapi.com',
      },
    ],
    applyUrl: 'https://console.volcengine.com/ai/overview',
    setupSteps: [
      '进智能视觉控制台（console.volcengine.com/ai/overview），点左侧菜单「数字人」，找到「数字人快速模式 / OmniHuman」点「开通服务」（可先开免费试用；注意不是「实时互动数字人」）',
      '主账号 AK 直接可用；子账号 AK 要在「访问控制 → 用户管理」给它加 CVFullAccess 策略',
      '准备一张公网可访问的单人正面人像图',
    ],
    notes: '按次计费；音频需公网 URL 且 < 60 秒，成片链接 1 小时有效',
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

    const audioUrl = String(payload.audioUrl ?? payload.audioPath ?? '').trim();
    if (!/^https?:\/\//i.test(audioUrl)) {
      throw new ProviderError(
        'INVALID_ARGUMENT',
        '数字人生成需要公网可访问的音频 URL：当前配音产物是本地文件 / Base64。请先配置能把音频上传到公网的存储，或使用直接返回 URL 的语音合成服务。',
        this.descriptor.id,
        'avatar.render',
      );
    }

    const imageUrl = String(payload.imageUrl ?? opts.imageUrl ?? '').trim();
    if (opts.mode === 'omnihuman' && !/^https?:\/\//i.test(imageUrl)) {
      throw new ProviderError(
        'CONFIG_MISSING',
        'OmniHuman 模式需要在配置里填写「人像图片 URL」，或在生成参数里提供图片地址',
        this.descriptor.id,
        'avatar.render',
      );
    }

    const body =
      opts.mode === 'clone'
        ? {
            req_key: REQ_KEY_CLONE,
            resource_id: opts.resourceId,
            audio_url: audioUrl,
            ...(payload.bgUrl ? { bg_url: String(payload.bgUrl) } : {}),
          }
        : {
            req_key: REQ_KEY_OMNIHUMAN,
            image_url: imageUrl,
            audio_url: audioUrl,
            prompt: String(payload.prompt ?? '').slice(0, 300),
            output_resolution: opts.resolution,
            pe_fast_mode: opts.fastMode,
          };

    const taskId = await this.submit(opts, body);
    this.logger.log(`数字人任务已提交：${taskId}（模式 ${opts.mode}）`);

    const url = await this.poll(opts, taskId, body.req_key);
    return {
      url,
      taskId,
      mode: opts.mode,
      // 视频链接有效期 1 小时，调用方要尽快取走
      expiresInSec: 3600,
    };
  }

  /**
   * 健康检查：只用一次查询接口验证签名是否通过。
   * 不带 task_id 的查询不会产生生成费用，比「提交一个真任务」安全得多。
   */
  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{
    ok: boolean;
    detail?: string;
    actions?: Array<{ label: string; url: string }>;
  }> {
    const opts = this.readOptions(ctx.config);
    try {
      const res = await this.post(opts, 'CVGetResult', {
        req_key: REQ_KEY_OMNIHUMAN,
        task_id: 'healthcheck',
      });
      // 签名错 → HTTP 401/403；这里能拿到业务响应就说明鉴权通过
      const code = Number((res as Record<string, unknown>).code ?? 0);
      return {
        ok: code !== 401 && code !== 403,
        detail: `AK/SK 签名校验通过（查询返回 code=${code}）`,
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // 鉴权类错误（401/403 或 ProviderError.code=AUTH_FAILED）必须判失败，
      // 否则会出现「ok: true + 文案写着鉴权失败」的自相矛盾结果
      const authFailed =
        (e instanceof ProviderError && e.code === 'AUTH_FAILED') ||
        /401|403|InvalidAccessKey|Signature|鉴权失败/i.test(msg);
      // 按报错给对应入口，别把排查动作硬塞给用户
      const balanceIssue = /余额/.test(msg);
      return {
        ok: !authFailed,
        detail: authFailed ? `调用被拒绝：${msg}` : `已连通：${msg}`,
        actions: authFailed
          ? balanceIssue
            ? [
                {
                  label: '去充值',
                  url: 'https://console.volcengine.com/finance/wallet',
                },
                {
                  label: '服务管理',
                  url: 'https://console.volcengine.com/ai/overview',
                },
              ]
            : [
                {
                  label: '去开通服务',
                  url: 'https://console.volcengine.com/ai/overview',
                },
              ]
          : undefined,
      };
    }
  }

  override estimateCost(): { amount: number; unit: string } | undefined {
    // 上游按生成时长计费，这里给数量级参考（约 0.5~1 元/条）
    return { amount: 0.8, unit: 'CNY' };
  }

  /* ────────────────────── 内部实现 ────────────────────── */

  private readOptions(config: ProviderConfig): AvatarOptions {
    const o = config.options as Record<string, unknown>;
    const accessKey = String(o.accessKey ?? '').trim();
    const secretKey = String(o.secretKey ?? '').trim();
    if (!accessKey || !secretKey) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '数字人服务需要 Access Key ID 与 Secret Access Key，请在「服务配置」里填写',
        this.descriptor.id,
        'avatar.render',
      );
    }
    return {
      baseUrl: String(o.baseUrl ?? 'https://visual.volcengineapi.com').replace(
        /\/+$/,
        '',
      ),
      mode: o.mode === 'clone' ? 'clone' : 'omnihuman',
      imageUrl: String(o.imageUrl ?? '').trim(),
      resourceId: String(o.resourceId ?? '250623-zhibo-linyunzhi').trim(),
      resolution: Number(o.resolution ?? 1080) === 720 ? 720 : 1080,
      fastMode: Boolean(o.fastMode),
      accessKey,
      secretKey,
    };
  }

  /** 提交任务，返回 task_id */
  private async submit(
    opts: AvatarOptions,
    body: Record<string, unknown>,
  ): Promise<string> {
    const res = await this.post(opts, 'CVSubmitTask', body);
    const data = (res.data ?? {}) as Record<string, unknown>;
    const taskId = String(data.task_id ?? '').trim();
    if (!taskId) {
      throw new ProviderError(
        'UPSTREAM_ERROR',
        `数字人任务提交失败：${String(res.message ?? '未返回 task_id')}`,
        this.descriptor.id,
        'avatar.render',
        false,
        res,
      );
    }
    return taskId;
  }

  /** 轮询直到 done / 失败 / 超时 */
  private async poll(
    opts: AvatarOptions,
    taskId: string,
    reqKey: string,
  ): Promise<string> {
    const deadline = Date.now() + POLL_TIMEOUT_MS;

    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));

      let res: Record<string, unknown>;
      try {
        res = await this.post(opts, 'CVGetResult', {
          req_key: reqKey,
          task_id: taskId,
        });
      } catch (e) {
        // 只有可重试的错误（限流 / 内部错误 / 网络抖动）才继续等；
        // 内容审核不通过、输入非法这类错误重试也没用，直接抛给用户
        if (e instanceof ProviderError && !e.retryable) throw e;
        this.logger.warn(
          `数字人任务 ${taskId} 查询失败，继续等待：${
            e instanceof Error ? e.message : String(e)
          }`,
        );
        continue;
      }

      const data = (res.data ?? {}) as Record<string, unknown>;
      const status = String(data.status ?? '');
      if (status === 'done') {
        const url = String(data.video_url ?? '').trim();
        if (!url) {
          // done 也可能是失败，看外层 message（内容审核拦截等）
          const msg = String(res.message ?? '').trim();
          throw new ProviderError(
            'UPSTREAM_ERROR',
            msg && msg !== 'Success'
              ? `数字人任务失败：${msg}`
              : '数字人任务完成但没有返回视频地址',
            this.descriptor.id,
            'avatar.render',
          );
        }
        return url;
      }
      if (status === 'expired' || status === 'not_found') {
        throw new ProviderError(
          'UPSTREAM_ERROR',
          `数字人任务${status === 'expired' ? '已过期' : '不存在'}，请重新提交`,
          this.descriptor.id,
          'avatar.render',
          true,
        );
      }
      // processing / in_queue / generating 继续等
    }

    throw new ProviderError(
      'TIMEOUT',
      '数字人视频生成超时（超过 15 分钟），可稍后重试或降低分辨率',
      this.descriptor.id,
      'avatar.render',
      true,
    );
  }

  /** 带签名的 POST：Action / Version 放 query，业务参数放 body */
  private async post(
    opts: AvatarOptions,
    action: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const host = new URL(opts.baseUrl).host;
    const url = new URL(opts.baseUrl);
    const query = { Action: action, Version: '2022-08-31' };
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, v);
    }

    const payload = JSON.stringify(body);
    const headers = signVolcRequest({
      accessKey: opts.accessKey,
      secretKey: opts.secretKey,
      region: 'cn-north-1',
      service: 'cv',
      method: 'POST',
      host,
      path: url.pathname || '/',
      query,
      body: payload,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      const resp = await fetch(url.toString(), {
        method: 'POST',
        headers: { ...headers },
        body: payload,
        signal: controller.signal,
      });

      const text = await resp.text();
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new ProviderError(
          'UPSTREAM_ERROR',
          `火山引擎返回非 JSON（HTTP ${resp.status}）：${text.slice(0, 120)}`,
          this.descriptor.id,
          'avatar.render',
          resp.status >= 500,
        );
      }

      // 鉴权/授权类失败单独提示，避免用户以为是「模型问题」。
      const code0 = Number(json.code ?? 0);
      const reqId = String(json.request_id ?? '');
      const ticket = reqId ? `（工单请附 request_id: ${reqId}）` : '';
      if (resp.status === 401 || resp.status === 403 || code0 === 50400) {
        if (code0 === 50401) {
          throw new ProviderError(
            'AUTH_FAILED',
            `请确认账户余额 ≥ 100 元${ticket}`,
            this.descriptor.id,
            'avatar.render',
            false,
            json,
          );
        }
        throw new ProviderError(
          'AUTH_FAILED',
          code0 === 50400 || resp.status === 403
            ? `未开通「数字人（OmniHuman）」服务，或 AK 无 CV 权限${ticket}`
            : `AK/SK 不正确，请核对后重试${ticket}`,
          this.descriptor.id,
          'avatar.render',
          false,
          json,
        );
      }

      const code = Number(json.code ?? 0);
      if (code !== 10000) {
        const message = String(json.message ?? '未知错误');
        throw new ProviderError(
          RETRYABLE_CODES.has(code) ? 'RATE_LIMITED' : 'UPSTREAM_ERROR',
          `火山引擎返回错误 ${code}：${message}`,
          this.descriptor.id,
          'avatar.render',
          RETRYABLE_CODES.has(code),
          json,
        );
      }
      return json;
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      const isAbort =
        e instanceof Error &&
        (e.name === 'AbortError' || e.name === 'TimeoutError');
      throw new ProviderError(
        isAbort ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        isAbort
          ? '请求火山引擎超时，请稍后重试'
          : `连接火山引擎失败：${e instanceof Error ? e.message : String(e)}`,
        this.descriptor.id,
        'avatar.render',
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
