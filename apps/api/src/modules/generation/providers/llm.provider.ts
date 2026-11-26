import { Injectable, Logger } from '@nestjs/common';
import {
  asRecord,
  pickArray,
  pickString,
} from '../../../common/utils/upstream';
import {
  BaseProvider,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  ProviderError,
  mapHttpStatus,
} from '@shuzi/contracts';

/**
 * 大模型 Provider —— 走 OpenAI 兼容协议。
 *
 * 一个实现覆盖所有 OpenAI 兼容端点：
 *   OpenAI / DeepSeek / 通义千问 / 智谱 GLM / Kimi / 豆包 / 月之暗面 / 本地 Ollama / vLLM
 *
 * 切换模型 = 改 baseUrl + model，不用改代码。
 * 任务分工建议：
 *   - script / outline / rewrite → 便宜快的模型（DeepSeek / Qwen-turbo）
 *   - 需要长上下文的复刻分析 → 强模型
 */
@Injectable()
export class OpenAICompatProvider extends BaseProvider {
  private readonly logger = new Logger(OpenAICompatProvider.name);

  readonly descriptor: ProviderDescriptor = {
    id: 'llm-openai-compat',
    label: '大模型（OpenAI 兼容）',
    vendor: 'OpenAI / DeepSeek / 通义 / 智谱 / Kimi / 豆包 / Ollama',
    capabilities: ['llm.chat', 'content.rewrite'],
    operations: {
      'hotspot.ranking': [],
      'hotspot.works': [],
      'hotspot.categories': [],
      'content.extract': [],
      'content.rewrite': ['rewrite'],
      'llm.chat': [
        'generate_script',
        'outline',
        'analyze_script',
        'chat',
        'summarize',
      ],
      'tts.synthesize': [],
      'tts.clone': [],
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
        placeholder: 'sk-xxxxxxxx',
        helpText: '本地 Ollama 可填任意非空字符串',
      },
      {
        key: 'baseUrl',
        label: 'Base URL',
        type: 'text',
        required: true,
        defaultValue: 'https://api.deepseek.com/v1',
        helpText:
          'DeepSeek: https://api.deepseek.com/v1 ｜ 智谱: https://open.bigmodel.cn/api/paas/v4 ｜ Ollama: http://localhost:11434/v1',
      },
      {
        key: 'model',
        label: '模型',
        type: 'text',
        required: true,
        defaultValue: 'deepseek-flash',
        helpText:
          '按服务商填写。DeepSeek: deepseek-flash（deepseek-chat/reasoner 已于 2026-07 下线）｜ 豆包: doubao-seed-2-1-lite-260915（有免费额度）｜ 通义: qwen-plus ｜ 智谱: glm-4-flash',
      },
      {
        key: 'temperature',
        label: '温度',
        type: 'number',
        required: false,
        defaultValue: 0.7,
      },
      {
        key: 'maxTokens',
        label: '最大 Token',
        type: 'number',
        required: false,
        defaultValue: 4096,
      },
      {
        key: 'systemPrompt',
        label: '系统提示词',
        type: 'textarea',
        required: false,
        defaultValue:
          '你是一名资深短视频编导。输出必须是可以直接朗读的口播稿，不要包含任何标记符号。',
        helpText: '写好提示词能显著提升成稿质量',
      },
    ],
    docsUrl: 'https://platform.openai.com/docs/api-reference/chat',
    notes:
      '按 Token 计费。建议为「写稿」和「长文分析」分别建两套配置，用优先级控制路由',
    requiresPaidKey: true,
  };

  /**
   * 模型别名解析。
   *
   * deepseek-chat / deepseek-reasoner 已于 2026-07-24 官方下线，
   * 但存量配置里还存着旧名 —— 直接透传会被上游 400。
   * 这里静默映射到现行模型，避免用户被迫手动改配置。
   */
  private resolveModel(raw: string | undefined): string {
    const model = (raw || '').trim();
    if (!model) return 'deepseek-flash';
    if (model === 'deepseek-chat' || model === 'deepseek-reasoner') {
      this.logger.warn(
        `配置里的模型「${model}」已被 DeepSeek 下线，自动切换为 deepseek-flash`,
      );
      return 'deepseek-flash';
    }
    return model;
  }

  override async invoke(
    operation: string,
    input: unknown,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    const opts = ctx.config.options as Record<string, string>;
    const apiKey = opts.apiKey;
    const baseUrl = (opts.baseUrl || 'https://api.deepseek.com/v1').replace(
      /\/$/,
      '',
    );
    const model = this.resolveModel(opts.model);

    const messages = this.buildMessages(operation, input, opts.systemPrompt);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey && apiKey !== 'none'
            ? { Authorization: `Bearer ${apiKey}` }
            : {}),
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: Number(opts.temperature ?? 0.7),
          max_tokens: Number(opts.maxTokens ?? 4096),
          stream: false,
        }),
        signal: controller.signal,
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new ProviderError(
          mapHttpStatus(resp.status),
          `大模型接口返回 ${resp.status}`,
          this.descriptor.id,
          'llm.chat',
          resp.status >= 500 || resp.status === 429,
          text.slice(0, 500),
        );
      }
      const data = asRecord(JSON.parse(text));
      const content = pickString(data, 'choices.0.message.content');

      // 脚本类操作直接返回文本，其余返回完整结构
      if (
        operation === 'generate_script' ||
        operation === 'outline' ||
        operation === 'rewrite'
      ) {
        return content.trim();
      }
      return {
        content: content.trim(),
        usage: data?.usage,
        model: data?.model,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string; balance?: string }> {
    const opts = ctx.config.options as Record<string, string>;
    if (!opts.apiKey) return { ok: false, detail: '未填写 API Key' };
    const baseUrl = (opts.baseUrl || '').replace(/\/$/, '');
    try {
      const resp = await fetch(`${baseUrl}/models`, {
        headers: { Authorization: `Bearer ${opts.apiKey}` },
      });
      if (!resp.ok) return { ok: false, detail: `鉴权失败 (${resp.status})` };
      const data = asRecord(await resp.json());
      const modelIds = pickArray(data, 'data')
        .map((m) => pickString(m, 'id'))
        .filter((id): id is string => Boolean(id));
      const hasModel = modelIds.includes(opts.model ?? '');

      // 模型没匹配上时，把账号实际可用的模型列出来 ——
      // 只说「未找到模型」用户无从下手，
      // 而账号权限与模型名不匹配（比如只有 flash 版）是极常见的坑。
      const detail = hasModel
        ? '连通正常'
        : modelIds.length > 0
          ? `连通正常，但账号可用模型为：${modelIds.join(', ')}（当前配置 ${opts.model}）`
          : `连通正常，但未找到模型 ${opts.model}`;

      return {
        ok: true,
        detail,
        balance: pickString(data, 'total_available'),
      };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }

  private buildMessages(
    operation: string,
    input: unknown,
    systemPrompt?: string,
  ): Array<{ role: string; content: string }> {
    const data = asRecord(input);
    const base = systemPrompt ?? '你是一名资深短视频编导。';

    switch (operation) {
      case 'generate_script': {
        const lines: string[] = [];
        lines.push(`${base}`);
        lines.push(
          `请为「${data.topic ?? ''}」写一条${data.durationSec ?? 60}秒的口播稿。`,
        );
        if (data.track) lines.push(`内容赛道：${data.track}。`);
        if (data.style) lines.push(`语气风格：${data.style}。`);
        if (data.platform)
          lines.push(`发布平台：${data.platform}，需符合该平台调性。`);
        lines.push(
          '要求：开头 3 秒必须抓人；每句不超过 25 字，适合朗读；不要用任何 markdown 标记；只输出正文。',
        );
        return [{ role: 'user', content: lines.join('\n') }];
      }

      case 'outline': {
        return [
          {
            role: 'user',
            content: `把以下长文拆成 5-8 个小节，每节一个标题和 1-2 句摘要，用于后续转成口播稿：\n\n${data.content ?? ''}`,
          },
        ];
      }

      case 'analyze_script': {
        // 六段式结构拆解。输出 JSON 数组，便于前端直接渲染。
        return [
          {
            role: 'system',
            content:
              '你是短视频文案分析师。分析给定文案的结构，拆成六段式。' +
              '只输出 JSON 数组，不要任何解释、不要 markdown 代码块。',
          },
          {
            role: 'user',
            content:
              `标题：${data.title ?? '（无）'}\n\n` +
              `文案：\n${data.text ?? ''}\n\n` +
              '按以下结构拆解，role 只能是这六个之一：\n' +
              '钩子（开场吸引注意）\n' +
              '痛点（指出观众的问题）\n' +
              '观点（给出核心主张）\n' +
              '论证（支撑观点的论据）\n' +
              '升华（拔高价值或引出金句）\n' +
              '钩尾（结尾引导互动）\n\n' +
              '输出格式：\n' +
              '[{"role":"钩子","text":"..."},{"role":"痛点","text":"..."}]\n' +
              '没有对应内容的段可以省略。',
          },
        ];
      }

      case 'rewrite': {
        // 主题为空时走「同题材改写」，非空时走「换主题复刻」
        const topic = String(data.topic ?? '').trim();
        const original = String(data.original ?? '');
        const style = data.style ? `【风格】${data.style}\n` : '';
        const title = data.title ? `【原标题】${data.title}\n` : '';

        const instruction = topic
          ? `参考下面这段爆款文案的结构和节奏，围绕【新主题】写一条全新的原创文案。\n\n${title}【原文】\n${original}\n\n【新主题】${topic}\n${style}`
          : `把下面这条文案改写成一条同题材的原创文案，保持结构与节奏，但换掉具体细节与表达。\n\n${title}【原文】\n${original}\n${style}`;

        return [
          {
            role: 'user',
            content: `${instruction}\n\n要求：每句不超过 25 字，适合朗读；不要用任何 markdown 标记；只输出正文。`,
          },
        ];
      }

      case 'summarize':
        return [
          { role: 'user', content: String(data.text ?? data.content ?? '') },
        ];

      default:
        return [
          {
            role: 'user',
            content:
              typeof data.prompt === 'string'
                ? data.prompt
                : JSON.stringify(data),
          },
        ];
    }
  }
}
