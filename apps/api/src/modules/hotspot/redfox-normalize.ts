import type { RankItem, Work } from '@shuzi/contracts';

/**
 * 上游响应归一化 —— 把红狐的多套字段结构翻译成平台统一契约。
 *
 * 为什么需要这一层：
 * 红狐不同接口的字段命名不一致：
 *
 * | 契约字段       | AI作品流 querySphAiMsgs | 作品搜索 searchWork | 抖音热榜 likesRank |
 * |-------------|---------------------|-------------------|------------------|
 * | title        | title               | description        | title            |
 * | author       | userName            | nickname          | accountName      |
 * | likeCount    | likeCount           | likeCount         | likeCount        |
 * | commentCount | commentCount        | commentCount      | commentCount     |
 * | collectCount | （无）               | favCount          | collectCount     |
 * | shareCount   | shareCount          | forwardCount      | shareCount       |
 * | coverUrl     | coverUrl            | coverUrl          | coverUrl         |
 * | topics       | topic（#空格分隔）    | topic（JSON 字符串）| （无）           |
 * | publishedAt  | gmtCreate           | publishTime       | publishTime      |
 *
 * 归一化放在 Provider 层，业务代码只认契约字段。
 * 上游改字段时只改这里。
 */

/** 安全取数字（缺失按 0，仅用于求和等必须数值的场景） */
function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 安全取数字，但**保留「上游没给」**。
 *
 * 计数字段不能用 0 兜底：视频号 / 抖音的作品流都不返回收藏数和浏览数，
 * 兜成 0 会让前端把「没有这项数据」显示成「收藏 0」，是假数据。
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
 * 解析话题标签。
 *
 * 三种形态都要兼容：
 *   - JSON 字符串：'["美食","探店"]'   （searchWork）
 *   - #空格分隔：'#AI #AI创作'          （querySphAiMsgs）
 *   - 逗号分隔：'AI,创作'              （type 字段）
 */
export function parseTopics(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((t) => str(t).trim()).filter(Boolean);
  }
  if (typeof raw !== 'string') return [];

  const s = raw.trim();
  if (!s) return [];

  // 优先按 JSON 数组解析
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.map((t) => str(t).trim()).filter(Boolean);
      }
    } catch {
      // 不是合法 JSON，继续往下
    }
  }

  // #空格分隔 或 逗号分隔
  return s
    .split(/[\s,，]+/)
    .map((t) => t.trim().replace(/^#/, ''))
    .filter(Boolean);
}

/**
 * 校验候选链接是否真的是 URL。
 *
 * 上游的 videoUrl 字段经常塞的不是链接而是占位提示
 * （如「广域库的video URL 返回请前往可以提供eid /object ID 去下载视频链接的接口」），
 * 原样透传给前端后，window.open 把一串中文当相对路径打开
 * → 浏览器访问 localhost/中文 → 路由兜底 → 弹回热点首页。
 * 这里只放行 http(s) / 协议相对地址，其余一律视为「无链接」。
 */
function asHttpUrl(v: unknown): string | undefined {
  const s = str(v).trim();
  if (!s) return undefined;
  return /^https?:\/\//i.test(s) || s.startsWith('//') ? s : undefined;
}

/**
 * 拼作品链接。
 *
 * 分平台处理，实测结论：
 *   - **抖音**：作品页地址就是 `https://www.douyin.com/video/{aweme_id}`，
 *     `photoId` 正是 aweme_id（19 位数字）。真实浏览器打开会渲染完整作品页
 *     （标题、作者、播放器都在，未登录也能看），所以这里直接拼出来。
 *   - **视频号**：`channels.weixin.qq.com` 的所有页面都要求微信客户端环境，
 *     非微信请求一律返回 `{"errMsg":"非法请求","errCode":10012}`；
 *     视频号也没有公开的 web 播放页。上游又不返回 oid/nid，因此**拼不出链接**，
 *     留空由前端退化为「复制标题去平台搜索」。
 */
function buildWorkUrl(
  raw: Record<string, unknown>,
  platform: 'shipinhao' | 'douyin',
): string | undefined {
  const direct =
    asHttpUrl(raw.url) ??
    asHttpUrl(raw.workUrl) ??
    asHttpUrl(raw.videoUrl) ??
    asHttpUrl(raw.shareUrl) ??
    asHttpUrl(raw.jumpUrl) ??
    asHttpUrl(raw.link);
  if (direct) return direct;

  if (platform === 'douyin') {
    const awemeId = str(raw.photoId ?? raw.awemeId ?? raw.videoId ?? '').trim();
    // 只接受纯数字作品号，避免把脏值拼进 URL
    if (/^\d{15,20}$/.test(awemeId)) {
      return `https://www.douyin.com/video/${awemeId}`;
    }
    return undefined;
  }

  const oid = str(raw.oid ?? '');
  const nid = str(raw.nid ?? '');
  if (oid && nid) {
    return `https://channels.weixin.qq.com/web/pages/feed?oid=${oid}&nid=${nid}`;
  }
  return undefined;
}

/**
 * 作品 → 契约 Work。
 *
 * 同时兼容三种上游字段：视频号 AI 作品流（querySphAiMsgs）、
 * 视频号作品搜索（searchWork）、抖音 AI 作品流（queryDyAiMsgs）。
 *
 * 抖音流的字段与视频号 AI 流几乎一致（title/userName/likeCount/coverUrl/gmtCreate），
 * 所以共用一套映射，只把 platform 显式传进来 —— 上游返回的 `platform` 字段是数字（1），
 * 不能直接当平台标识用。
 */
export function toWork(
  raw: Record<string, unknown>,
  platform: 'shipinhao' | 'douyin' = 'shipinhao',
): Work {
  const topics = parseTopics(raw.topic ?? raw.topics);
  const typeTopics = parseTopics(raw.type);
  const id = str(
    raw.photoId ?? raw.videoId ?? raw.exportId ?? raw.objectId ?? '',
  );

  return {
    id,
    platform,
    track: str(raw.category ?? ''),
    title: str(raw.title ?? raw.description ?? '').trim(),
    author: str(raw.userName ?? raw.nickname ?? raw.accountName ?? '').trim(),
    authorFans: num(raw.followerCount ?? raw.fansCount ?? 0) || undefined,
    coverUrl: str(raw.coverUrl ?? raw.thumbUrl ?? '') || undefined,
    workUrl: buildWorkUrl(raw, platform),
    likeCount: optNum(raw.likeCount),
    commentCount: optNum(raw.commentCount),
    collectCount: optNum(raw.favCount ?? raw.collectCount),
    shareCount: optNum(raw.shareCount ?? raw.forwardCount),
    viewCount: optNum(raw.viewCount ?? raw.playCount),
    topics: topics.length > 0 ? topics : typeTopics,
    publishedAt:
      str(raw.gmtCreate ?? raw.publishTime ?? raw.publishedAt ?? '') ||
      undefined,
  };
}

/**
 * 抖音热榜条目 → 契约 RankItem。
 *
 * 注意：**抖音 likesRank 返回的条目里没有排名字段**，
 * 排名就是它在数组里的顺序（已按点赞降序）。所以要用索引补上。
 *
 * 字段对应：
 *   title/accountName/likeCount/commentCount/collectCount/shareCount
 *   都是直接同名，只有 repostCount 归到 shareCount 一起。
 */
export function toRankItem(raw: Record<string, unknown>, index = 0): RankItem {
  return {
    // 抖音接口不返回排名，用数组下标（从 1 开始）
    rank: num(raw.ranking ?? raw.rank) || index + 1,
    title: str(raw.title ?? raw.content ?? raw.description ?? '').trim(),
    author: str(raw.accountName ?? raw.nickname ?? '').trim(),
    authorFans: num(raw.followerCount ?? raw.fansCount ?? 0) || undefined,
    likeCount: optNum(raw.likeCount),
    commentCount: optNum(raw.commentCount),
    shareCount: optNum(raw.shareCount ?? raw.forwardCount ?? raw.repostCount),
    coverUrl:
      str(raw.coverUrl ?? raw.thumbUrl ?? raw.cover ?? raw.imageUrl ?? '') ||
      undefined,
    workUrl:
      asHttpUrl(raw.workUrl) ??
      asHttpUrl(raw.videoUrl) ??
      asHttpUrl(raw.shareUrl) ??
      asHttpUrl(raw.url),
  };
}

/**
 * 判断红狐响应是否表示积分不足。
 * 官方文档：3210 / 3201 表示积分不足或账户异常。
 */
export function isInsufficientCredits(code: number): boolean {
  return code === 3210 || code === 3201;
}

/**
 * 平台统一排序枚举 → 红狐 searchWork 的中文排序词。
 *
 * 上游只认「最新 / 最多点赞 / 最多收藏 / 综合」这几个中文值，
 * 传英文或不传都会**静默回退默认序** —— 之前「点最新没变化」就是这么来的。
 */
export function mapSortToRedFox(sort: unknown): string {
  switch (String(sort ?? '')) {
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

/** 红狐成功码 */
export const REDFOX_OK = 2000;

/**
 * 从红狐响应体里取出数据数组。
 *
 * 不同接口的 data 结构不一致：
 *   - searchWork: data.list
 *   - likesRank:  data（本身就是数组）
 */
export function extractList(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as { data?: unknown }).data;

  if (Array.isArray(data)) {
    return data.filter(
      (d): d is Record<string, unknown> => typeof d === 'object' && d !== null,
    );
  }
  if (data && typeof data === 'object') {
    const list = (data as { list?: unknown }).list;
    if (Array.isArray(list)) {
      return list.filter(
        (d): d is Record<string, unknown> =>
          typeof d === 'object' && d !== null,
      );
    }
  }
  return [];
}

/** 取总数 */
export function extractTotal(payload: unknown): number {
  if (!payload || typeof payload !== 'object') return 0;
  const data = (payload as { data?: unknown }).data;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return num((data as { total?: unknown }).total);
  }
  return extractList(payload).length;
}
