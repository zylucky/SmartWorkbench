import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { RankItem, Work } from '@shuzi/contracts';
import Redis from 'ioredis';
import { ProviderRegistry } from '../../providers/provider.registry';
import { ScriptAnalysisService } from './script-analysis.service';
import { TRACK_TO_UPSTREAM, UPSTREAM_TO_TRACK } from './tracks';

/**
 * 热点追踪业务服务。
 *
 * 职责：
 * 1. 把平台侧赛道名映射成上游 category（隔离上游改词表）
 * 2. Redis 缓存热榜与作品列表（同赛道 30 分钟不重复拉，直接省积分）
 * 3. 把上游返回结构归一化成契约里的 Work / RankItem
 */
@Injectable()
export class HotspotService {
  private readonly logger = new Logger(HotspotService.name);
  private readonly redis: Redis;
  private readonly ttlSec = 30 * 60;

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly analysis: ScriptAnalysisService,
    config: ConfigService,
  ) {
    this.redis = new Redis(config.get<string>('REDIS_URL') ?? '', {
      maxRetriesPerRequest: 1,
      lazyConnect: true,
      enableOfflineQueue: false,
      // Redis 不可用时重试 1 次就放弃，不无限重连拖慢请求
      retryStrategy: (times) => (times > 1 ? null : 200),
    });
    this.redis.on('error', (e) => {
      // Redis 不可用不应让接口 500 —— 降级为直连上游
      this.logger.warn(`Redis 异常，缓存降级为直连: ${e.message}`);
    });
  }

  /** 每日热榜 */
  async dailyRanking(params: {
    platform: string;
    track: string;
    rankDate?: string;
    userId: string;
    requestId: string;
  }): Promise<unknown> {
    const upstream = this.toUpstream(params.track);

    // 视频号没有官方日榜：红狐官方 API 目录与 TikHub 都不提供该端点
    // （`/sph/search/likesRank` 实测长期 404）。
    // 不空打这个接口，改为用「作品搜索 + 最多点赞」凑一组推荐内容填右栏，
    // 并在 notice 里写清楚这不是官方榜单 —— 空栏对用户没有任何价值。
    if (params.platform === 'shipinhao') {
      return this.shipinhaoRecommend(upstream, params);
    }

    const key = `hotspot:rank:${params.platform}:${upstream}:${params.rankDate ?? 'latest'}`;

    const cached = await this.cacheGet(key);
    if (cached) return cached;

    const raw = await this.registry.invoke(
      'hotspot.ranking',
      this.rankOperation(params.platform),
      { category: upstream, date: params.rankDate },
      {
        requestId: params.requestId,
        userId: params.userId,
        timeoutMs: 25_000,
      },
    );

    const result = this.normalizeRanking(raw);

    // 空榜单不缓存：上游偶发返回空（或某赛道当天没数据）时，
    // 不该让用户在整个 TTL 里都看不到数据。
    if (result.items.length > 0) {
      await this.cacheSet(key, result);
    }
    return result;
  }

  /**
   * 视频号「推荐」内容 —— 顶替不存在的官方日榜。
   *
   * 分两种情况取，因为「全站热门」和具体赛道的语义不同：
   *
   * 1. **全站热门**（上游 category = 全部）：用「最多点赞」，拿到的就是全站最热，
   *    正好符合「全站热门」的语义。关键词传「热门」——传「全部」会被上游当字面词搜，
   *    返回一堆「全部入库 / 全部现车」这种点名内容（实测）。
   * 2. **具体赛道**：用「综合」排序 + 赛道关键词，内容才真的贴题。
   *    不用「最多点赞」：该排序会忽略关键词直接给全站最热，选「美食」会推荐星座。
   *    取第 2 页是为了避开作品区第一页（同样综合排序），避免两栏内容一模一样；
   *    取不到再回退第 1 页。
   *
   * notice 必须写明「非官方排名」：这是推荐位，不是平台榜单。
   */
  private async shipinhaoRecommend(
    upstream: string,
    params: { requestId: string; userId: string },
  ): Promise<{ items: RankItem[]; notice?: string }> {
    const isAll = upstream === '全部';
    const key = `hotspot:rank:shipinhao:${upstream}:recommend:v4`;
    const cached = await this.cacheGet(key);
    if (cached) return cached as { items: RankItem[]; notice?: string };

    const fetchPage = async (page: number, sort: string): Promise<Work[]> => {
      const raw = await this.registry.invoke(
        'hotspot.works',
        'sphSearchWork',
        {
          category: upstream,
          keyword: isAll ? '热门' : upstream,
          sort,
          page,
          size: 10,
          topN: 10,
        },
        {
          requestId: params.requestId,
          userId: params.userId,
          timeoutMs: 25_000,
        },
      );
      return ((raw as { items?: Work[] })?.items ?? []) as Work[];
    };

    let works = isAll
      ? await fetchPage(1, 'most_liked')
      : await fetchPage(2, 'comprehensive');
    if (works.length === 0) {
      works = await fetchPage(1, isAll ? 'most_liked' : 'comprehensive');
    }

    const result = {
      items: this.workToRank(works).slice(0, 10),
      notice: isAll
        ? '视频号无官方日榜 · 全站最热作品，非官方排名'
        : '视频号无官方日榜 · 该赛道相关推荐，非官方排名',
    };

    if (result.items.length > 0) {
      // 推荐内容比日榜稳定，10 分钟足够省积分
      await this.cacheSet(key, result, 10 * 60);
    }
    return result;
  }

  /** 作品 → 热榜条目（右栏用同一套 RankItem 渲染，序号按数组顺序给） */
  private workToRank(works: Work[]): RankItem[] {
    return works.map((w, i) => ({
      rank: i + 1,
      title: w.title ?? '',
      author: w.author ?? '',
      authorFans: w.authorFans,
      // 上游没给的指标保持 undefined —— 右栏据此隐藏该项，不显示假的 0
      likeCount: w.likeCount,
      commentCount: w.commentCount,
      shareCount: w.shareCount,
      coverUrl: w.coverUrl,
      workUrl: w.workUrl,
    }));
  }

  /**
   * 热榜返回结构统一。
   *
   * 各 Provider 历史返回不一致（红狐给裸数组，TikHub 给 { items, notice }），
   * 前端只能盲猜。这里收敛成 { items, notice? } 一种形状，
   * notice 用来带「降级来源 / 口径限制」这类说明。
   */
  private normalizeRanking(raw: unknown): {
    items: RankItem[];
    notice?: string;
  } {
    if (Array.isArray(raw)) {
      return { items: raw as RankItem[] };
    }
    const obj = (raw ?? {}) as { items?: RankItem[]; notice?: string };
    return {
      items: Array.isArray(obj.items) ? obj.items : [],
      notice: obj.notice,
    };
  }

  /** 结果是否为空（数组形式或 {items:[]} 形式都算） */
  private isEmptyResult(result: unknown): boolean {
    if (Array.isArray(result)) return result.length === 0;
    const items = (result as { items?: unknown[] } | null)?.items;
    return Array.isArray(items) && items.length === 0;
  }

  /**
   * 热榜用哪个上游接口。
   *
   * 实测：抖音的 `/dy/search/likesRank` 可用（返回 50 条带点赞排名的作品）。
   * 视频号的热榜端点（`/sph/search/likesRank`）**不存在** —— 红狐官方 API 目录
   * 与开源 skill 库都只有视频号「作品流 / 作品搜索 / 涨粉榜」，没有作品日榜；
   * TikHub 同样没有。前端因此给视频号热榜做了空态引导
   * （跳到作品区按「最多点赞」看爆款），这里保留 sphDailyHot 分支是为了
   * 上游哪天真的开放端点时只改 Provider 一处即可。
   */
  private rankOperation(platform: string): string {
    return platform === 'shipinhao' ? 'sphDailyHot' : 'dyDailyHot';
  }

  /** 某赛道下的作品列表 */
  async works(params: {
    platform: string;
    track: string;
    keyword: string;
    sort: string;
    page: number;
    pageSize: number;
    userId: string;
    requestId: string;
  }): Promise<unknown> {
    const upstream = this.toUpstream(params.track);
    // 抖音的上游（queryDyAiMsgs）只有 keyword + 分页，没有排序参数：
    // 统一按「综合」处理，也让缓存 key 不会因为切排序白拉几次积分。
    const isDouyin = params.platform === 'douyin';
    const sort = isDouyin ? 'comprehensive' : params.sort;
    // 关键词参与缓存 key —— 不同关键词结果不同，不能共用缓存。
    // v3：指标字段改为「上游没给就留 undefined」，旧缓存里是 collectCount/viewCount = 0 的
    // 假数据，升版让它立即失效（否则用户最长 10 分钟仍会看到「收藏 0」）。
    const key = `hotspot:works:v3:${params.platform}:${upstream}:${sort}:${params.page}:${params.pageSize}:${params.keyword}`;

    const cached = await this.cacheGet(key);
    if (cached) return cached;

    const operation = isDouyin
      ? 'dyAiFeed'
      : sort === 'comprehensive'
        ? 'sphAiFeed'
        : 'sphSearchWork';

    // 视频号作品搜索是按关键词搜的，赛道名作为默认关键词；
    // 用户显式填了关键词就用自己的。
    // 「全站热门」的上游值是「全部」，直接当关键词会被上游当字面词搜
    // （返回「全部入库 / 全部现车」这类点名内容），用「热门」兜底更合理。
    const keyword = params.keyword || (upstream === '全部' ? '热门' : upstream);

    const result = await this.registry.invoke(
      'hotspot.works',
      operation,
      {
        category: upstream,
        keyword,
        // 传平台统一的英文排序枚举，由各 Provider 自己映射成上游格式
        // （红狐 searchWork 要中文「最新」，TikHub 要英文 latest）
        sort,
        page: params.page,
        size: params.pageSize,
        topN: params.pageSize,
      },
      {
        requestId: params.requestId,
        userId: params.userId,
        timeoutMs: 25_000,
      },
    );

    // 抖音作品流的上游没有排序参数：在返回体里明确口径，
    // 前端已置灰排序按钮，这里再给 API 调用方一个可识别的说明。
    const finalResult =
      isDouyin && result && typeof result === 'object' && !Array.isArray(result)
        ? {
            ...(result as Record<string, unknown>),
            notice: '抖音作品流不支持排序，已按综合返回',
          }
        : result;

    // 空结果不缓存 —— 上游偶发返回空时不该把空缓存住
    if (!this.isEmptyResult(finalResult)) {
      // 「最新」排序的意义就是看到变化：缓存压到 5 分钟；
      // 其他排序（综合/点赞/收藏）结果相对稳定，10 分钟足够省积分。
      await this.cacheSet(
        key,
        finalResult,
        sort === 'latest' ? 5 * 60 : 10 * 60,
      );
    }
    return finalResult;
  }

  /**
   * 「AI解析生成文案」——结构拆解 + 改写。
   *
   * 不走红狐的提文案接口（实测 /cozeSkill/extractCopy 已 404），
   * 改用平台自己的 LLM 能力：
   *   1. content.extract → 拿到原文
   *   2. llm.chat/analyze_script → 六段式拆解
   *   3. content.rewrite/rewrite → 改写稿
   */
  async extractCopy(params: {
    url: string;
    title?: string;
    original?: string;
    userId: string;
    requestId: string;
  }): Promise<unknown> {
    // 原文优先用前端传来的（作品卡片的 description），
    // 没有再去上游拉
    let original = params.original?.trim() ?? '';
    const title = params.title ?? '';

    if (!original) {
      const extracted = await this.registry.invoke(
        'content.extract',
        'sphExtractCopy',
        { url: params.url },
        {
          requestId: params.requestId,
          userId: params.userId,
          timeoutMs: 60_000,
        },
      );
      original = this.pickOriginalText(extracted);
    }

    if (!original) {
      throw new Error('未能获取原文案，无法解析');
    }

    return this.analysis.analyze(original, title, {
      requestId: params.requestId,
      userId: params.userId,
    });
  }

  /** 从上游提文案响应里挑出原文文本 */
  private pickOriginalText(extracted: unknown): string {
    if (typeof extracted === 'string') return extracted.trim();
    if (!extracted || typeof extracted !== 'object') return '';
    const data = extracted as Record<string, unknown>;
    const candidates = [
      data.text,
      data.content,
      data.copy,
      data.caption,
      data.description,
      (data.data as Record<string, unknown> | undefined)?.text,
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && c.trim()) return c.trim();
    }
    return '';
  }

  /** 平台赛道名 → 上游 category */
  toUpstream(track: string): string {
    const upstream = TRACK_TO_UPSTREAM.get(track);
    if (!upstream) {
      throw new Error(`未知赛道: ${track}`);
    }
    return upstream;
  }

  /** 上游 category → 平台赛道名 */
  toPlatform(upstream: string): string {
    return UPSTREAM_TO_TRACK.get(upstream) ?? upstream;
  }

  private async cacheGet(key: string): Promise<unknown | null> {
    try {
      const raw = await this.redis.get(key);
      return raw ? (JSON.parse(raw) as unknown) : null;
    } catch {
      return null;
    }
  }

  private async cacheSet(
    key: string,
    value: unknown,
    ttlSec = this.ttlSec,
  ): Promise<void> {
    try {
      await this.redis.set(key, JSON.stringify(value), 'EX', ttlSec);
    } catch {
      // 缓存写失败不影响主流程
    }
  }
}
