import { Injectable, Logger } from '@nestjs/common';
import { ProviderRegistry } from '../../providers/provider.registry';
import type { ExtractResult, ScriptSegment } from '@shuzi/contracts';

/**
 * 文案结构拆解 —— 「AI解析生成文案」的业务实现。
 *
 * 流程：
 *   1. 拿到作品原文（描述文案）
 *   2. 调 LLM 做结构拆解（钩子/痛点/观点/论证/升华/钩尾 六段式）
 *   3. 调 LLM 改写
 *
 * 为什么自己实现而不用红狐的提文案接口：
 *   实测红狐 `/story/api/cozeSkill/extractCopy` 已返回 404（路径失效），
 *   且它的返回结构不透明。平台自建的好处是：
 *   - 结构可控（严格六段式，前端直接渲染）
 *   - 换模型只改配置
 *   - 不额外消耗红狐积分
 */
@Injectable()
export class ScriptAnalysisService {
  private readonly logger = new Logger(ScriptAnalysisService.name);

  constructor(private readonly registry: ProviderRegistry) {}

  /**
   * 拆解 + 改写一条文案。
   *
   * @param original 原文案
   * @param title 作品标题（辅助 LLM 判断题材）
   */
  async analyze(
    original: string,
    title: string,
    ctx: { requestId: string; userId: string },
  ): Promise<ExtractResult> {
    const text = original.trim();
    if (!text) {
      return { original: '', segments: [], rewritten: '' };
    }

    // ── 第一步：结构拆解 ──
    let segments: ScriptSegment[] = [];
    try {
      const raw = await this.registry.invoke(
        'llm.chat',
        'analyze_script',
        { text, title },
        { ...ctx, timeoutMs: 60_000 },
      );
      segments = this.parseSegments(raw);
    } catch (e) {
      // 拆解失败不阻断 —— 至少把原文展示出来
      this.logger.warn(
        `文案拆解失败，仅返回原文: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }

    // ── 第二步：改写 ──
    let rewritten = '';
    try {
      const raw = await this.registry.invoke(
        'content.rewrite',
        'rewrite',
        { original: text, title },
        { ...ctx, timeoutMs: 60_000 },
      );
      rewritten = typeof raw === 'string' ? raw : '';
    } catch (e) {
      this.logger.warn(
        `文案改写失败: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    return {
      original: text,
      segments,
      rewritten,
      providerId: 'llm',
    };
  }

  /**
   * 解析 LLM 返回的拆解结果。
   *
   * 兼容两种返回：
   *   1. JSON 数组：'[{"role":"钩子","text":"..."}]'
   *   2. 分行文本：'钩子: xxx\n痛点: xxx'
   */
  private parseSegments(raw: unknown): ScriptSegment[] {
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
    if (!text.trim()) return [];

    // 优先按 JSON 解析（去掉可能存在的 ```json 包裹）
    const cleaned = text
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '');
    try {
      const parsed = JSON.parse(cleaned) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .filter(
            (s): s is Record<string, unknown> =>
              typeof s === 'object' && s !== null,
          )
          .map((s) => ({
            role: String(s.role ?? s.name ?? '').trim(),
            text: String(s.text ?? s.content ?? '').trim(),
          }))
          .filter((s) => s.role && s.text);
      }
    } catch {
      // 不是 JSON，用分行解析
    }

    // 分行解析「角色: 内容」
    const roles = ['钩子', '痛点', '观点', '论证', '升华', '钩尾'];
    const segments: ScriptSegment[] = [];
    for (const line of cleaned.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      const hit = roles.find((r) => t.startsWith(r));
      if (hit) {
        segments.push({
          role: hit,
          text: t
            .slice(hit.length)
            .replace(/^[:：]\s*/, '')
            .trim(),
        });
      } else if (segments.length > 0) {
        // 续行接到上一段
        const last = segments[segments.length - 1]!;
        last.text = `${last.text} ${t}`.trim();
      }
    }
    return segments.filter((s) => s.text);
  }
}
