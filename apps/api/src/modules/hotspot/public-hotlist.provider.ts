import { Injectable } from '@nestjs/common';
import {
  BaseProvider,
  ProviderError,
  mapHttpStatus,
  type Capability,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  type RankItem,
} from '@shuzi/contracts';

/**
 * 公开热榜 Provider —— 主数据源故障时的降级数据源。
 *
 * ## 为什么需要它
 *
 * 热点追踪的主源是红狐（按赛道细分，覆盖抖音/小红书/视频号 28 个赛道）。
 * 但红狐是第三方服务，实测出现过 story 接口全线 502 的情况。
 * 此时如果只有一条链路，「热点追踪」页面会直接空白 ——
 * Provider 中枢的失败切换机制没有第二条链可切，等于形同虚设。
 *
 * 所以这里提供一条**完全免费、不需要 Key** 的降级链：
 *   - 百度热搜（实时榜，公开接口）
 *   - B 站热门榜（公开接口）
 *
 * ## 与主源的差异（重要）
 *
 * 公开榜是**全网通用热榜，没有赛道维度**，也无法按 28 赛道过滤。
 * 因此降级数据在契约里带 `source` 字段（"百度热搜" / "哔哩哔哩"），
 * 前端据此显示「降级数据」标记，不会让用户误以为是所选赛道的榜单。
 * 赛道内的精细选题仍需红狐恢复。
 *
 * ## 稳定性考量
 *
 * 两个源并发拉取，谁先成功用谁；全部失败才抛错（错误标记为可重试，
 * 让路由链继续往后走）。百度与 B 站偶发 403/限流，属于可重试范围。
 */

/** 百度热搜实时榜 */
const BAIDU_HOT_URL =
  'https://top.baidu.com/api/board?platform=wise&tab=realtime';

/** B 站综合热门榜 */
const BILIBILI_POPULAR_URL = 'https://api.bilibili.com/x/web-interface/popular';

const DEFAULT_TIMEOUT_MS = 8000;

@Injectable()
export class PublicHotListProvider extends BaseProvider {
  readonly descriptor: ProviderDescriptor = {
    id: 'public-hotlist',
    label: '公开热榜（免费降级源）',
    vendor: '百度热搜 / 哔哩哔哩',
    capabilities: ['hotspot.ranking'],
    operations: {
      'hotspot.ranking': ['dyDailyHot', 'sphDailyHot'],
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
      'publish.video': [],
      'storage.upload': [],
    },
    fields: [],
    docsUrl: 'https://top.baidu.com/board',
    notes:
      '无需 API Key。用于主数据源故障时兜底：提供全网通用热榜，' +
      '不含赛道细分维度，降级数据会带 source 标记。',
    requiresPaidKey: false,
  };

  override async invoke(
    operation: string,
    _input: unknown,
    _ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    if (operation !== 'dyDailyHot' && operation !== 'sphDailyHot') {
      throw new ProviderError(
        'NOT_FOUND',
        `公开热榜 Provider 不支持操作: ${operation}`,
        this.descriptor.id,
        'hotspot.ranking' as Capability,
      );
    }

    // 两个源并发拉，谁先成功用谁
    const results = await Promise.allSettled([
      this.fetchJson(BAIDU_HOT_URL),
      this.fetchJson(BILIBILI_POPULAR_URL, {
        Referer: 'https://www.bilibili.com',
      }),
    ]);

    const errors: string[] = [];
    for (const r of results) {
      if (r.status === 'fulfilled') {
        const items =
          r.value === BAIDU_HOT_URL
            ? parseBaiduHot(r.value as unknown)
            : parseBilibiliPopular(r.value as unknown);
        if (items.length > 0) return items;
        errors.push('返回结构无法解析');
      } else {
        errors.push(
          r.reason instanceof Error ? r.reason.message : String(r.reason),
        );
      }
    }

    // 全部失败 —— 标记为可重试，让路由链继续往后找服务商
    throw new ProviderError(
      'UPSTREAM_ERROR',
      `公开热榜全部数据源不可用: ${errors.join('; ')}`,
      this.descriptor.id,
      'hotspot.ranking' as Capability,
      true,
      undefined,
    );
  }

  override async healthCheck(
    _operation: string,
    _ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string }> {
    try {
      const payload = await this.fetchJson(BAIDU_HOT_URL);
      const items = parseBaiduHot(payload);
      if (items.length > 0) {
        return { ok: true, detail: `连通正常，百度热搜 ${items.length} 条` };
      }
      return { ok: false, detail: '百度热搜返回结构无法解析' };
    } catch (e) {
      return {
        ok: false,
        detail: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** 免费源，无成本 */
  override estimateCost(): undefined {
    return undefined;
  }

  /** 带超时的 JSON GET */
  private async fetchJson(
    url: string,
    extraHeaders: Record<string, string> = {},
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const resp = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
            '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'application/json, text/plain, */*',
          ...extraHeaders,
        },
        signal: controller.signal,
      });

      if (!resp.ok) {
        throw new ProviderError(
          mapHttpStatus(resp.status),
          `公开热榜接口返回 HTTP ${resp.status}`,
          this.descriptor.id,
          'hotspot.ranking' as Capability,
          resp.status >= 500 || resp.status === 429 || resp.status === 403,
          undefined,
        );
      }

      const text = await resp.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new ProviderError(
          'UPSTREAM_ERROR',
          '公开热榜接口返回非 JSON 响应',
          this.descriptor.id,
          'hotspot.ranking' as Capability,
          true,
          text.slice(0, 200),
        );
      }
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      const msg =
        e instanceof Error && e.name === 'AbortError'
          ? `请求超时 (${DEFAULT_TIMEOUT_MS}ms)`
          : e instanceof Error
            ? e.message
            : String(e);
      throw new ProviderError(
        'UPSTREAM_ERROR',
        `公开热榜请求失败: ${msg}`,
        this.descriptor.id,
        'hotspot.ranking' as Capability,
        undefined,
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 安全取数字 */
/**
 * 保留「上游没给」的取值：降级源大多只有热度值，
 * 没有评论数/分享数，填 0 会让前端显示「评 0 享 0」这种假数据。
 */
function optNum(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** 安全取字符串 */
function str(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v);
}

/**
 * 百度热搜解析。
 *
 * 响应结构：data.cards[0].content[0].content[]
 * 每项：word(标题) / desc(摘要) / hotScore(热度) / url(链接) / img(封面)
 */
export function parseBaiduHot(payload: unknown): RankItem[] {
  const data = (payload as { data?: unknown })?.data;
  if (!data || typeof data !== 'object') return [];

  const cards = (data as { cards?: unknown }).cards;
  if (!Array.isArray(cards) || cards.length === 0) return [];

  const card = cards[0] as { content?: unknown };
  if (!Array.isArray(card.content) || card.content.length === 0) return [];

  const inner = (card.content[0] as { content?: unknown }).content;
  if (!Array.isArray(inner)) return [];

  const items: RankItem[] = [];
  for (const raw of inner) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const title = str(row.word ?? row.query).trim();
    if (!title) continue;

    items.push({
      rank: items.length + 1,
      title,
      author: '百度热搜',
      // 百度热搜只给热度值，没有评论/分享 —— 不填，前端不展示这两项
      likeCount: optNum(row.hotScore),
      workUrl: str(row.url) || undefined,
      source: '百度热搜',
    });
  }
  return items;
}

/**
 * B 站热门解析。
 *
 * 响应结构：data.list[]
 * 每项：title / owner.name / stat.{view,like,reply,share} / bvid / pic
 */
export function parseBilibiliPopular(payload: unknown): RankItem[] {
  const data = (payload as { data?: unknown })?.data;
  if (!data || typeof data !== 'object') return [];

  const list = (data as { list?: unknown }).list;
  if (!Array.isArray(list)) return [];

  const items: RankItem[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const title = str(row.title).trim();
    if (!title) continue;

    const owner = (row.owner ?? {}) as Record<string, unknown>;
    const stat = (row.stat ?? {}) as Record<string, unknown>;
    const bvid = str(row.bvid);

    items.push({
      rank: items.length + 1,
      title,
      author: str(owner.name),
      likeCount: optNum(stat.like),
      commentCount: optNum(stat.reply),
      shareCount: optNum(stat.share),
      workUrl: bvid ? `https://www.bilibili.com/video/${bvid}` : undefined,
      source: '哔哩哔哩',
    });
  }
  return items;
}
