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

/** 安全取数字 */
function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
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
 * 拼作品链接。
 *
 * 视频号的可打开地址是 `feed?oid=xx&nid=yy` 形态，单靠 objectId 拼不出来，
 * 上游没回 oid/nid 或直链时宁可留空 —— 前端会明确提示「未提供链接」，
 * 而不是给一个打不开的假地址。
 */
function buildWorkUrl(raw: Record<string, unknown>): string | undefined {
  const direct = str(
    raw.url ??
      raw.workUrl ??
      raw.videoUrl ??
      raw.shareUrl ??
      raw.jumpUrl ??
      raw.link ??
      '',
  );
  if (direct) return direct;

  const oid = str(raw.oid ?? '');
  const nid = str(raw.nid ?? '');
  if (oid && nid) {
    return `https://channels.weixin.qq.com/web/pages/feed?oid=${oid}&nid=${nid}`;
  }
  return undefined;
}

/**
 * 视频号作品 → 契约 Work。
 *
 * 同时兼容 AI 作品流（querySphAiMsgs）与作品搜索（searchWork）两套字段。
 */
export function toWork(raw: Record<string, unknown>): Work {
  const topics = parseTopics(raw.topic ?? raw.topics);
  const typeTopics = parseTopics(raw.type);
  const id = str(
    raw.photoId ?? raw.videoId ?? raw.exportId ?? raw.objectId ?? '',
  );

  return {
    id,
    platform: 'shipinhao',
    track: str(raw.category ?? ''),
    title: str(raw.title ?? raw.description ?? '').trim(),
    author: str(raw.userName ?? raw.nickname ?? raw.accountName ?? '').trim(),
    authorFans: num(raw.followerCount ?? raw.fansCount ?? 0) || undefined,
    coverUrl: str(raw.coverUrl ?? raw.thumbUrl ?? '') || undefined,
    workUrl: buildWorkUrl(raw),
    likeCount: num(raw.likeCount),
    commentCount: num(raw.commentCount),
    collectCount: num(raw.favCount ?? raw.collectCount),
    shareCount: num(raw.shareCount ?? raw.forwardCount),
    viewCount: num(raw.viewCount ?? raw.playCount),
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
    likeCount: num(raw.likeCount),
    commentCount: num(raw.commentCount),
    shareCount: num(raw.shareCount ?? raw.forwardCount ?? raw.repostCount),
    coverUrl:
      str(raw.coverUrl ?? raw.thumbUrl ?? raw.cover ?? raw.imageUrl ?? '') ||
      undefined,
    workUrl: str(raw.workUrl ?? raw.videoUrl ?? '') || undefined,
  };
}

/**
 * 判断红狐响应是否表示积分不足。
 * 官方文档：3210 / 3201 表示积分不足或账户异常。
 */
export function isInsufficientCredits(code: number): boolean {
  return code === 3210 || code === 3201;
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
