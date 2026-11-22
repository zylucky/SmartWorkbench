import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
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
    const key = `hotspot:rank:${params.platform}:${upstream}:${params.rankDate ?? 'latest'}`;

    const cached = await this.cacheGet(key);
    if (cached) return cached;

    const result = await this.registry.invoke(
      'hotspot.ranking',
      this.rankOperation(params.platform),
      { category: upstream, date: params.rankDate },
      {
        requestId: params.requestId,
        userId: params.userId,
        timeoutMs: 25_000,
      },
    );

    await this.cacheSet(key, result);
    return result;
  }

  /**
   * 热榜用哪个上游接口。
   *
   * 实测：抖音的 `/dy/search/likesRank` 可用（返回 50 条带点赞排名的作品），
   * 视频号的 `/sph/search/likesRank` 当前返回 404 —— 红狐目前没开放视频号热榜端点。
   * 所以默认走抖音，平台切换留给前端。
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
    // 关键词参与缓存 key —— 不同关键词结果不同，不能共用缓存
    const key = `hotspot:works:${params.platform}:${upstream}:${params.sort}:${params.page}:${params.pageSize}:${params.keyword}`;

    const cached = await this.cacheGet(key);
    if (cached) return cached;

    const operation =
      params.platform === 'douyin' ? 'dyWorksByCategory' : 'sphAiFeed';

    // 视频号作品搜索是按关键词搜的，赛道名作为默认关键词；
    // 用户显式填了关键词就用自己的。
    const keyword = params.keyword || upstream;

    const result = await this.registry.invoke(
      'hotspot.works',
      operation,
      {
        category: upstream,
        keyword,
        sort: this.toUpstreamSort(params.sort),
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

    // 空结果不缓存 —— 上游偶发返回空时不该把空缓存 30 分钟
    const isEmpty = Array.isArray(result)
      ? result.length === 0
      : Array.isArray((result as { items?: unknown[] })?.items) &&
        (result as { items: unknown[] }).items.length === 0;

    if (!isEmpty) {
      await this.cacheSet(key, result);
    }
    return result;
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

  /** 前端排序值 → 上游排序值 */
  private toUpstreamSort(sort: string): string {
    switch (sort) {
      case 'latest':
        return '最新';
      case 'most_liked':
        return '最多点赞';
      case 'most_collected':
        return '最多收藏';
      default:
        return '综合';
    }
  }

  private async cacheGet(key: string): Promise<unknown | null> {
    try {
      const raw = await this.redis.get(key);
      return raw ? (JSON.parse(raw) as unknown) : null;
    } catch {
      return null;
    }
  }

  private async cacheSet(key: string, value: unknown): Promise<void> {
    try {
      await this.redis.set(key, JSON.stringify(value), 'EX', this.ttlSec);
    } catch {
      // 缓存写失败不影响主流程
    }
  }
}
