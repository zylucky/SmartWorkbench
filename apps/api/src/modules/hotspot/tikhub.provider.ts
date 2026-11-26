import { Injectable } from '@nestjs/common';
import {
  BaseProvider,
  mapHttpStatus,
  ProviderError,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
} from '@shuzi/contracts';
import {
  extractList,
  toExtractPayload,
  toRankItem,
  toWork,
} from './tikhub-normalize';

/**
 * TikHub 数据源适配器（备用源）。
 *
 * 定位：红狐之后的第二数据源。红狐主源故障时按路由链自动接管；
 * Key 由用户在「服务配置」页配置，未配置时抛 CONFIG_MISSING 交给降级链。
 *
 * 端点均对照官方 Swagger 核实（docs.tikhub.io）：
 * - 视频号搜索  POST /api/v1/wechat_search/v2/fetch_search_videos
 * - 抖音热榜    GET  /api/v1/douyin/web/fetch_hot_search_result
 * - 首页推荐    POST /api/v1/douyin/web/fetch_home_feed
 * - 知识推荐    GET  /api/v1/douyin/web/fetch_knowledge_aweme
 * - 视频号详情  POST /api/v1/wechat_channels/v2/fetch_video_detail
 * - 分享链接    POST /api/v1/wechat_channels/v2/fetch_video_share_url
 *
 * 已知缺口（如实声明，不假装有）：
 * - 视频号**没有热榜端点**（官方目录确认），sphDailyHot 直接声明不可用，
 *   让降级链走到下一环；
 * - 微信系端点官方要求客户端超时 ≥30s，超时过小会「已扣费但收不到响应」。
 */
@Injectable()
export class TikHubProvider extends BaseProvider {
  /** 微信系端点官方建议 30 秒超时 */
  private static readonly TIMEOUT_MS = 30_000;

  readonly descriptor: ProviderDescriptor = {
    id: 'tikhub',
    label: 'TikHub（社交数据）',
    vendor: 'TikHub（tikhub.io）',
    // 按次计费、无免费长期额度 —— 目录里要像红狐一样标「需付费 Key」
    requiresPaidKey: true,
    capabilities: ['hotspot.ranking', 'hotspot.works', 'content.extract'],
    operations: {
      'hotspot.ranking': ['dyDailyHot', 'sphDailyHot'],
      'hotspot.works': [
        'sphAiFeed',
        'sphSearchWork',
        'dyWorksByCategory',
        'dyAiFeed',
      ],
      'hotspot.categories': [],
      'content.extract': ['sphExtractCopy', 'dyExtractCopy'],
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
    fields: [
      {
        key: 'apiKey',
        label: 'API Token',
        type: 'password',
        required: true,
        secret: true,
        placeholder: '在 user.tikhub.io 控制台创建 API Token',
        helpText:
          'Bearer 认证。按次计费约 $0.001–0.01/次（失败调用不扣费），最低充值 $5。',
        link: {
          label: '去申请 Token',
          url: 'https://user.tikhub.io/',
        },
      },
      {
        key: 'baseUrl',
        label: 'Base URL',
        type: 'text',
        required: true,
        defaultValue: 'https://api.tikhub.io',
        helpText: '官方域名 https://api.tikhub.io，一般无需修改。',
      },
    ],
  };

  override async invoke(
    operation: string,
    input: unknown,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    const opts = this.configOptions(ctx);
    const data = (input ?? {}) as Record<string, unknown>;

    switch (operation) {
      // ── 视频号作品流（搜索）──
      case 'sphAiFeed':
      case 'sphSearchWork': {
        const keyword = this.str(data.keyword) || '热门';
        const size = this.num(data.size, 20);
        const page = Math.max(1, this.num(data.page, 1));
        const payload = await this.request(
          opts,
          'POST',
          '/api/v1/wechat_search/v2/fetch_search_videos',
          {
            keyword,
            sort: this.mapSort(this.str(data.sort)),
            offset: (page - 1) * size,
            raw: false,
          },
        );
        return {
          items: extractList(payload).map((r) =>
            toWork(r, 'shipinhao', this.str(data.track)),
          ),
          total: extractList(payload).length,
        };
      }

      // ── 抖音作品流（垂类推荐 / 首页推荐近似）──
      // dyAiFeed 是红狐侧的抖音作品流操作名，这里复用同一实现做降级，
      // 否则红狐不可用时抖音作品会直接断掉。
      case 'dyWorksByCategory':
      case 'dyAiFeed': {
        const size = this.num(data.size, 16);
        const page = Math.max(1, this.num(data.page, 1));
        const category = `${this.str(data.category)}${this.str(data.track)}${this.str(data.keyword)}`;
        // 仅「知识」垂类的端点做过文档核实；其余分类走首页推荐流近似。
        // 红狐主源在前，这里是备用，覆盖面不完整可接受（见接入方案 S1 范围）。
        const isKnowledge = /知识|科普|教育|科技|数码|学习/.test(category);
        const path = isKnowledge
          ? '/api/v1/douyin/web/fetch_knowledge_aweme'
          : '/api/v1/douyin/web/fetch_home_feed';
        const payload = isKnowledge
          ? await this.request(
              opts,
              'GET',
              `${path}?count=${size}&refresh_index=${page}`,
            )
          : await this.request(opts, 'POST', path, {
              count: size,
              refresh_index: page - 1,
            });
        return {
          items: extractList(payload).map((r) =>
            toWork(r, 'douyin', this.str(data.track)),
          ),
          total: extractList(payload).length,
        };
      }

      // ── 抖音热榜 ──
      case 'dyDailyHot': {
        const payload = await this.request(
          opts,
          'GET',
          '/api/v1/douyin/web/fetch_hot_search_result',
        );
        return {
          items: extractList(payload).map((r, i) => toRankItem(r, i)),
          notice: '来源：TikHub 抖音热榜',
        };
      }

      // ── 视频号热榜：上游无此端点，声明不可用让降级链接手 ──
      case 'sphDailyHot':
        throw new ProviderError(
          'UPSTREAM_ERROR',
          'TikHub 未提供视频号热榜端点（官方目录确认），请走其它数据源',
          this.descriptor.id,
          'hotspot.ranking' as never,
          true,
        );

      // ── 文案提取：视频号分享链接 → 详情描述 ──
      case 'sphExtractCopy': {
        const url = this.str(data.url);
        if (!/^https?:\/\/weixin\.qq\.com\/sph\//.test(url)) {
          // TikHub 详情要分享短链/objectId；红狐可能有别的路子，让它试
          throw new ProviderError(
            'NOT_FOUND',
            'TikHub 需要视频号分享短链才能提文案，请走其它数据源',
            this.descriptor.id,
            'content.extract' as never,
            true,
          );
        }
        const payload = await this.request(
          opts,
          'POST',
          '/api/v1/wechat_channels/v2/fetch_video_detail',
          { share_url: url, raw: false },
        );
        return toExtractPayload(payload);
      }

      case 'dyExtractCopy':
        throw new ProviderError(
          'NOT_FOUND',
          'TikHub 的抖音文案提取端点暂未接入（S2 计划），请走其它数据源',
          this.descriptor.id,
          'content.extract' as never,
          true,
        );

      default:
        throw new ProviderError(
          'INVALID_ARGUMENT',
          `TikHub Provider 不支持操作: ${operation}`,
          this.descriptor.id,
        );
    }
  }

  /**
   * 连通性测试：真调一次热榜端点（约 $0.005）。
   * 不做真调用的话，填错 Token 也会显示「正常」，没有意义。
   */
  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string; balance?: string }> {
    try {
      const opts = this.configOptions(ctx);
      await this.request(
        opts,
        'GET',
        '/api/v1/douyin/web/fetch_hot_search_result',
      );
      return { ok: true, detail: 'TikHub 连通正常（本次测试消耗约 $0.005）' };
    } catch (e) {
      return {
        ok: false,
        detail: e instanceof Error ? e.message : 'TikHub 连通失败',
      };
    }
  }

  /** 估算成本（USD，按官方价目） */
  override estimateCost(
    operation: string,
  ): { amount: number; unit: string } | undefined {
    const perCall: Record<string, number> = {
      sphAiFeed: 0.01,
      sphSearchWork: 0.01,
      dyWorksByCategory: 0.005,
      dyDailyHot: 0.005,
      sphDailyHot: 0,
      sphExtractCopy: 0.01,
      dyExtractCopy: 0.01,
    };
    const amount = perCall[operation];
    if (amount === undefined) return undefined;
    return { amount, unit: 'USD' };
  }

  /* ────────────────────── 内部 ────────────────────── */

  private async request(
    opts: { apiKey: string; baseUrl: string },
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    if (!opts.apiKey) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '未配置 TikHub API Token，请在「服务配置」中填写',
        this.descriptor.id,
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      TikHubProvider.TIMEOUT_MS,
    );
    try {
      const resp = await fetch(`${opts.baseUrl.replace(/\/$/, '')}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });

      const text = await resp.text();
      if (!resp.ok) {
        // 401/403/402/429 都标可重试：让降级链走到红狐/免费源，
        // 用户视角「换个源继续出数据」比「报错」有用。
        const retryable = resp.status !== 400 && resp.status !== 404;
        throw new ProviderError(
          mapHttpStatus(resp.status),
          `TikHub 接口 ${path} 返回 HTTP ${resp.status}`,
          this.descriptor.id,
          undefined,
          retryable,
          text.slice(0, 500),
        );
      }

      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new ProviderError(
          'UPSTREAM_ERROR',
          `TikHub 接口 ${path} 返回非 JSON 响应`,
          this.descriptor.id,
          undefined,
          true,
          text.slice(0, 300),
        );
      }

      // 业务码：ResponseModel.code 非 200 也是失败
      const code = Number((payload as { code?: number | string }).code ?? 200);
      if (code !== 200) {
        const msg =
          (payload as { message?: string; message_zh?: string }).message_zh ??
          (payload as { message?: string }).message ??
          `code=${code}`;
        const isUpstreamFault =
          /异常|超时|失败|系统|不可用|繁忙|internal|timeout|unavailable|balance|limit/i.test(
            msg,
          );
        throw new ProviderError(
          code === 402 ? 'QUOTA_EXHAUSTED' : 'UPSTREAM_ERROR',
          `TikHub 接口 ${path} 返回错误：${msg}`,
          this.descriptor.id,
          undefined,
          isUpstreamFault || code === 402,
          payload,
        );
      }

      return payload;
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      const raw = e instanceof Error ? e.message : String(e);
      const isAbort =
        e instanceof Error &&
        (e.name === 'AbortError' || e.name === 'TimeoutError');
      if (isAbort) {
        throw new ProviderError(
          'TIMEOUT',
          `TikHub 接口 ${path} 响应超时（30 秒），请稍后重试`,
          this.descriptor.id,
          undefined,
          true,
          raw,
        );
      }
      const isNetworkIssue =
        /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network/i.test(
          raw,
        );
      throw new ProviderError(
        'UPSTREAM_ERROR',
        isNetworkIssue
          ? '连接 TikHub 服务失败，请检查网络后重试'
          : `TikHub 接口 ${path} 请求失败：${raw}`,
        this.descriptor.id,
        undefined,
        true,
        raw,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** 我们的排序枚举 → TikHub 搜索排序 */
  private mapSort(sort: string): string {
    switch (sort) {
      case 'latest':
        return 'latest';
      case 'most_liked':
      case 'most_collected':
        return 'hot';
      default:
        return 'default';
    }
  }

  private configOptions(ctx: { config: ProviderConfig }): {
    apiKey: string;
    baseUrl: string;
  } {
    const opts = ctx.config.options as Record<string, string>;
    return {
      apiKey: opts.apiKey ?? '',
      baseUrl: opts.baseUrl || 'https://api.tikhub.io',
    };
  }

  private str(v: unknown): string {
    return v === null || v === undefined ? '' : String(v).trim();
  }

  private num(v: unknown, fallback: number): number {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }
}
