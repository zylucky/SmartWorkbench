import { Injectable } from '@nestjs/common';
import {
  BaseProvider,
  ProviderError,
  mapHttpStatus,
  type Capability,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
} from '@shuzi/contracts';
import {
  REDFOX_OK,
  extractList,
  extractTotal,
  isInsufficientCredits,
  mapSortToRedFox,
  toRankItem,
  toWork,
} from './redfox-normalize';

/**
 * 红狐数据（RedFox）Provider —— 热点追踪模块的数据源。
 *
 * 覆盖能力：
 *  - hotspot.ranking    每日热榜（抖音 likesRank / 视频号 sphDailyHot）
 *  - hotspot.works      赛道下的作品列表（抖音涨粉榜 / 视频号作品搜索）
 *  - content.extract    链接提文案（视频号/抖音）
 *
 * 官方 API 文档：https://redfox.hk/apis
 * 开源 skill 集：https://github.com/redfox-data/redfox-community
 *
 * 重要事实（实测 + 官方 skill 源码确认）：
 * 1. **成功码是 2000**，不是 200。判断错了健康检查会永远失败。
 * 2. **积分不足码是 3210 / 3201**，此时 data.cashierUrl 是充值链接。
 * 3. 视频号作品搜索的字段名与抖音不同（description/nickname/favCount/forwardCount），
 *    由 redfox-normalize.ts 统一翻译成契约字段。
 * 4. topic 字段是 JSON 字符串，需要解析。
 */
@Injectable()
export class RedFoxProvider extends BaseProvider {
  readonly descriptor: ProviderDescriptor = {
    id: 'redfox',
    label: '红狐数据',
    vendor: '红狐（redfox.hk）',
    capabilities: ['hotspot.ranking', 'hotspot.works', 'content.extract'],
    operations: {
      'hotspot.ranking': ['dyDailyHot', 'sphDailyHot'],
      'hotspot.works': [
        'sphAiFeed',
        'sphSearchWork',
        'dyAiFeed',
        'dyWorksByCategory',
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
        label: 'API Key',
        type: 'password',
        required: true,
        secret: true,
        placeholder: 'ak_xxxxxxxx',
        helpText: '注册后在设置里生成 API Key，新用户有免费积分',
        link: {
          label: '去申请 Key',
          url: 'https://redfox.hk/settings/api-keys',
        },
      },
      {
        key: 'baseUrl',
        label: 'API 域名',
        type: 'text',
        required: false,
        defaultValue: 'https://redfox.hk',
        helpText: '私有部署或代理时修改',
      },
    ],
    docsUrl: 'https://redfox.hk/apis',
    notes:
      '按积分计费，调用热榜与作品查询会消耗积分；积分不足（code=3210）时平台会自动降级到备用数据源',
    requiresPaidKey: true,
  };

  override async invoke(
    operation: string,
    input: unknown,
    _ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    const opts = this.configOptions(_ctx);
    const data = (input ?? {}) as Record<string, unknown>;

    switch (operation) {
      case 'dyDailyHot': {
        const payload = await this.post(
          opts,
          '/story/api/dy/search/likesRank',
          {
            type: (data.category as string) ?? '全部',
            startTime: data.date,
            endTime: data.date,
          },
        );
        return extractList(payload).map((item, i) => toRankItem(item, i));
      }

      case 'sphDailyHot': {
        const payload = await this.post(
          opts,
          '/story/api/sph/search/likesRank',
          {
            type: (data.category as string) ?? '全部',
            startTime: data.date,
            endTime: data.date,
          },
        );
        return extractList(payload).map(toRankItem);
      }

      case 'dyWorksByCategory': {
        const payload = await this.post(
          opts,
          '/story/api/dyData/getDyRiseFansRank',
          {
            rank_type: (data.rankType as string) ?? 'day',
            category: (data.category as string) ?? '全部',
            top_n: (data.topN as number) ?? 50,
          },
        );
        // 涨粉榜返回的是账号维度数据，不是作品 —— 明确返回空列表，
        // 避免前端卡片拿到不匹配的字段。
        return {
          items: [],
          total: extractList(payload).length,
          notice: '抖音涨粉榜是账号维度数据，作品列表请用视频号作品搜索',
        };
      }

      case 'sphAiFeed': {
        // AI 作品流：字段最全（title/userName/shareCount/topic/gmtCreate），
        // 是视频号作品列表的主数据源。
        const payload = await this.post(
          opts,
          '/story/api/parseWork/querySphAiMsgs',
          {
            keyword: (data.keyword as string) ?? '',
            pageNum: (data.page as number) ?? 1,
            pageSize: (data.size as number) ?? 20,
          },
        );
        return {
          // 不能用 .map(toWork)：Array.map 会把下标当第二个参数，
          // 正好落在 platform 上（toWork 第二个参数就是平台）
          items: extractList(payload).map((it) => toWork(it, 'shipinhao')),
          total: extractTotal(payload),
        };
      }

      case 'dyAiFeed': {
        // 抖音 AI 作品流：抖音侧唯一能按关键词拿「作品」（而非账号）的接口。
        // 字段与视频号 AI 流几乎一致；注意上游不提供 url（url 恒为 null），
        // 也没有排序参数 —— 排序由前端限制为「综合」，避免「点了没变化」。
        const payload = await this.post(
          opts,
          '/story/api/parseWork/queryDyAiMsgs',
          {
            keyword: (data.keyword as string) ?? '',
            pageNum: (data.page as number) ?? 1,
            pageSize: (data.size as number) ?? 20,
          },
        );
        return {
          items: extractList(payload).map((it) => toWork(it, 'douyin')),
          total: extractTotal(payload),
        };
      }

      case 'sphSearchWork': {
        const payload = await this.post(
          opts,
          '/story/api/sphAllData/searchWork',
          {
            // 官方参数名是 keyword（不是 key_word）
            keyword: (data.keyword as string) ?? '',
            // 上游按中文排序词取值（最新/最多点赞/最多收藏/综合），
            // 不传或传错都会静默回退到默认序 —— 正是「点最新没变化」的老毛病
            sort: mapSortToRedFox(data.sort),
            page: (data.page as number) ?? 1,
            size: (data.size as number) ?? 20,
          },
        );
        return {
          items: extractList(payload).map((it) => toWork(it, 'shipinhao')),
          total: extractTotal(payload),
        };
      }

      case 'sphExtractCopy': {
        return this.post(opts, '/story/api/cozeSkill/extractCopy', {
          url: data.url,
        });
      }

      case 'dyExtractCopy': {
        return this.post(opts, '/story/api/cozeSkill/extractCopy', {
          url: data.url,
          source: 'douyin',
        });
      }

      default:
        throw new ProviderError(
          'NOT_FOUND',
          `红狐 Provider 不支持操作: ${operation}`,
          this.descriptor.id,
          'hotspot.ranking' as Capability,
        );
    }
  }

  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string; balance?: string }> {
    try {
      const opts = this.configOptions(ctx);
      // 用最便宜的接口探活（作品搜索 size=1）
      const payload = await this.post(
        opts,
        '/story/api/sphAllData/searchWork',
        { keyword: '测试', sort: '综合', page: 1, size: 1 },
        { allowInsufficient: true },
      );

      const code = Number((payload as { code?: number }).code ?? 0);
      if (isInsufficientCredits(code)) {
        return {
          ok: false,
          detail: '积分不足，请到 https://redfox.hk/dashboard 充值',
        };
      }
      if (code !== REDFOX_OK) {
        return {
          ok: false,
          detail: (payload as { msg?: string }).msg ?? `上游返回 code=${code}`,
        };
      }
      return { ok: true, detail: '连通正常' };
    } catch (e) {
      return {
        ok: false,
        detail: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** 估算成本：红狐按积分计费，这里给粗略量级 */
  override estimateCost(
    operation: string,
  ): { amount: number; unit: string } | undefined {
    const perCall: Record<string, number> = {
      dyDailyHot: 10,
      sphDailyHot: 10,
      dyWorksByCategory: 20,
      // AI 作品流（视频号 / 抖音）与作品搜索同档
      sphAiFeed: 5,
      dyAiFeed: 5,
      sphSearchWork: 5,
      sphExtractCopy: 5,
      dyExtractCopy: 5,
    };
    const credits = perCall[operation];
    if (credits === undefined) return undefined;
    return { amount: credits, unit: '积分' };
  }

  /** 从 ctx 里取配置 */
  private configOptions(ctx: { config: ProviderConfig }): {
    apiKey: string;
    baseUrl: string;
  } {
    const opts = ctx.config.options as Record<string, unknown>;
    const apiKey = String(opts.apiKey ?? '');
    const baseUrl = String(opts.baseUrl ?? 'https://redfox.hk');
    return { apiKey, baseUrl };
  }

  /**
   * 调用红狐接口。
   *
   * 关键：判断业务状态码 `code`，不是 HTTP 状态码。
   * 红狐的 code=2000 才是成功；3210/3201 是积分不足。
   */
  private async post(
    opts: { apiKey: string; baseUrl: string },
    path: string,
    body: Record<string, unknown>,
    options: { allowInsufficient?: boolean } = {},
  ): Promise<unknown> {
    if (!opts.apiKey) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '未配置红狐 API Key，请在「服务配置」中填写',
        this.descriptor.id,
      );
    }

    const controller = new AbortController();
    // 上游超时收紧到 12 秒。
    // 原来 30 秒太长了：主源卡住时，用户要干等 30 秒才等到降级源的结果。
    // 12 秒足够正常调用返回，又能让降级链及时接管（热榜接口总预算 25 秒，
    // 12 秒超时 + 降级源 8 秒仍在预算内）。
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const resp = await fetch(`${opts.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'X-API-KEY': opts.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...body,
          source: body.source ?? '视频号作品爬虫-GitHub',
        }),
        signal: controller.signal,
      });

      const text = await resp.text();

      if (!resp.ok) {
        throw new ProviderError(
          mapHttpStatus(resp.status),
          `红狐接口 ${path} 返回 HTTP ${resp.status}`,
          this.descriptor.id,
          undefined,
          resp.status >= 500 || resp.status === 429,
          text.slice(0, 500),
        );
      }

      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new ProviderError(
          'UPSTREAM_ERROR',
          `红狐接口 ${path} 返回非 JSON 响应`,
          this.descriptor.id,
          undefined,
          true,
          text.slice(0, 300),
        );
      }

      const code = Number(
        (payload as { code?: number | string }).code ?? REDFOX_OK,
      );

      // 积分不足 —— 可重试（会触发降级到备用数据源）
      if (isInsufficientCredits(code)) {
        if (options.allowInsufficient) return payload;
        const cashierUrl = (
          (payload as { data?: { cashierUrl?: string } }).data ?? {}
        ).cashierUrl;
        throw new ProviderError(
          'QUOTA_EXHAUSTED',
          `红狐积分不足（code=${code}）${
            cashierUrl ? `，充值链接：${cashierUrl}` : ''
          }`,
          this.descriptor.id,
          undefined,
          true,
          payload,
        );
      }

      // 业务失败
      if (code !== REDFOX_OK) {
        const msg = (payload as { msg?: string }).msg ?? `code=${code}`;

        // ⚠️ 这里必须区分「参数错」和「上游故障」。
        //
        // 早期把业务失败一律标成 retryable=false，理由是「业务错误重试没意义」。
        // 但红狐**上游自己挂掉时也返回业务错误码**（HTTP 200 + code≠2000），
        // 于是降级链在整个故障期间完全失效 —— 实测 133 次主源失败，
        // 只触发了 1 次降级，用户看到的效果就是「降级机制形同虚设」。
        //
        // 判断策略：先看有没有故障类字眼（异常/超时/系统/不可用），
        // 有就按可重试处理；只有明确的参数类错误才不可重试。
        // 判断不准时**优先可重试** —— 降级到备用源的代价远小于整条链失效。
        const isUpstreamFault =
          /异常|超时|失败|系统|不可用|繁忙|internal|timeout|unavailable/i.test(
            msg,
          );
        const looksLikeParamIssue =
          !isUpstreamFault &&
          /参数|不存在|无权限|非法|格式|缺少|invalid|forbidden/i.test(msg);

        throw new ProviderError(
          looksLikeParamIssue ? 'INVALID_ARGUMENT' : 'UPSTREAM_ERROR',
          `红狐接口 ${path} 返回错误：${msg}`,
          this.descriptor.id,
          undefined,
          !looksLikeParamIssue,
          payload,
        );
      }

      return payload;
    } catch (e) {
      // fetch 被 AbortController 中止时抛的是 DOMException(AbortError)，
      // message 是英文的 "This operation was aborted" —— 直接冒到前端
      // 会被当作业务错误原文展示。这里统一翻译成可读文案。
      if (e instanceof ProviderError) throw e;

      const raw = e instanceof Error ? e.message : String(e);
      const isAbort =
        e instanceof Error &&
        (e.name === 'AbortError' || e.name === 'TimeoutError');

      if (isAbort) {
        throw new ProviderError(
          'TIMEOUT',
          `红狐接口 ${path} 响应超时（12 秒），请稍后重试`,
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
          ? '连接红狐服务失败，请检查网络后重试'
          : `红狐接口 ${path} 请求失败：${raw}`,
        this.descriptor.id,
        undefined,
        true,
        raw,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
