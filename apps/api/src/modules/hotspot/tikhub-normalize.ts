import type { RankItem, Work } from '@shuzi/contracts';

/**
 * TikHub 响应归一化。
 *
 * 与红狐归一化同样的职责：上游字段五花八门，业务层只认契约。
 *
 * TikHub 不同端点的字段命名不统一（snake_case / camelCase 混用，
 * raw=true/false 结构还不同），所以这里用**多候选取值**：
 * 同一个语义按候选列表依次找，谁先命中算谁。
 * 拿到真实 Key 后用真实响应校准候选顺序（见 docs/tikhub-integration-plan.md）。
 */

type Dict = Record<string, unknown>;

function isDict(v: unknown): v is Dict {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

/** 按候选键取字符串 */
function pickStr(obj: Dict, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

/**
 * 按候选键取**真链接**。
 *
 * 上游个别字段会塞占位文案（红狐的 videoUrl 就干过这事），原样透传给前端后
 * window.open 把中文当相对路径 → 打开 localhost/中文 → 路由兜底弹回首页。
 * 这里只放行 http(s) / 协议相对地址，其余视为无链接。
 */
function pickUrl(obj: Dict, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v !== 'string') continue;
    const s = v.trim();
    if (/^https?:\/\//i.test(s) || s.startsWith('//')) return s;
  }
  return '';
}

function pickNum(obj: Dict, keys: string[]): number {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) {
      return Number(v);
    }
  }
  return 0;
}

/**
 * 同 pickNum，但上游没给时返回 undefined。
 *
 * 计数字段不能用 0 兜底：「没有这项数据」和「这项数据是 0」是两回事，
 * 前端要据此决定展示还是隐藏该指标。
 */
function pickNumOpt(obj: Dict, keys: string[]): number | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) {
      return Number(v);
    }
  }
  return undefined;
}

/** 嵌套取值：'a.b.c' */
function dig(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/**
 * 从 TikHub 响应里挖出条目数组。
 *
 * 响应壳是 { code, data, ... }；data 可能直接是数组、
 * 也可能是 { list: [...] } / { aweme_list: [...] } 等包装。
 */
export function extractList(payload: unknown): Dict[] {
  const candidates: unknown[] = [payload];
  if (isDict(payload)) {
    candidates.push(
      payload.data,
      dig(payload, 'data.data'),
      dig(payload, 'data.list'),
      dig(payload, 'data.video_list'),
      dig(payload, 'data.aweme_list'),
      dig(payload, 'data.records'),
      dig(payload, 'data.items'),
      dig(payload, 'data.searchResult'),
      dig(payload, 'data.search_result'),
    );
  }

  for (const c of candidates) {
    if (Array.isArray(c) && c.length > 0 && isDict(c[0])) {
      return c as Dict[];
    }
    if (isDict(c)) {
      for (const v of Object.values(c)) {
        if (Array.isArray(v) && v.length > 0 && isDict(v[0])) {
          return v as Dict[];
        }
      }
    }
  }
  return [];
}

/** 时间字段 → ISO 字符串（秒级时间戳 / 毫秒 / ISO 串都兼容） */
function toIso(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    const ms = v > 1e12 ? v : v * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof v === 'string' && v.trim()) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return undefined;
}

function pickTopics(obj: Dict): string[] {
  for (const k of ['topics', 'hashtags', 'textExtra', 'text_extra', 'tag']) {
    const v = obj[k];
    if (Array.isArray(v)) {
      return v
        .map((t) =>
          isDict(t)
            ? str(t.name ?? t.tagName ?? t.hashtag_name ?? t.title)
            : str(t),
        )
        .map((t) => t.replace(/^#/, ''))
        .filter(Boolean)
        .slice(0, 12);
    }
    if (typeof v === 'string' && v.trim()) {
      return v
        .split(/[,，#\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 12);
    }
  }
  return [];
}

/** 单条作品 → 契约 Work */
export function toWork(
  raw: Dict,
  platform: 'shipinhao' | 'douyin',
  track: string,
): Work {
  const desc = pickStr(raw, ['desc', 'description', 'content', 'text']);
  const title = pickStr(raw, [
    'title',
    'desc',
    'description',
    'content',
    'text',
    'caption',
  ]);

  const cover =
    pickStr(raw, ['coverUrl', 'cover_url', 'cover', 'thumbUrl', 'thumb_url']) ||
    (Array.isArray(raw.cover_url_list) ? str(raw.cover_url_list[0]) : '') ||
    (Array.isArray(raw.coverUrlList) ? str(raw.coverUrlList[0]) : '') ||
    str(dig(raw, 'cover.url_list.0')) ||
    str(dig(raw, 'video.cover.url_list.0'));

  const id = pickStr(raw, [
    'id',
    'itemId',
    'item_id',
    'awemeId',
    'aweme_id',
    'objectId',
    'object_id',
    'exportId',
    'export_id',
    'docID',
    'docId',
    'feedNonceId',
  ]);

  return {
    id: id || `tikhub-${Math.random().toString(36).slice(2, 10)}`,
    platform,
    track,
    title,
    author: pickStr(raw, [
      'nickname',
      'author',
      'userName',
      'username',
      'accountName',
      'account_name',
    ]),
    authorFans:
      pickNum(raw, [
        'followerCount',
        'follower_count',
        'fansCount',
        'fans_count',
        'fans',
      ]) || undefined,
    coverUrl: cover || undefined,
    workUrl:
      pickUrl(raw, [
        'shareUrl',
        'share_url',
        'shareURL',
        'workUrl',
        'videoUrl',
        'video_url',
        'url',
        'link',
        'jumpUrl',
        'jump_url',
      ]) || undefined,
    likeCount: pickNumOpt(raw, [
      'likeCount',
      'like_count',
      'digg_count',
      'diggCount',
      'like',
    ]),
    commentCount: pickNumOpt(raw, ['commentCount', 'comment_count', 'comment']),
    collectCount: pickNumOpt(raw, [
      'collectCount',
      'collect_count',
      'fav_count',
      'favCount',
      'favorite_count',
    ]),
    shareCount: pickNumOpt(raw, [
      'shareCount',
      'share_count',
      'forward_count',
      'forwardCount',
      'share',
    ]),
    viewCount: pickNumOpt(raw, [
      'viewCount',
      'view_count',
      'read_count',
      'readCount',
      'play_count',
      'playCount',
    ]),
    topics: pickTopics(raw),
    publishedAt:
      toIso(
        raw.create_time ??
          raw.createTime ??
          raw.publishTime ??
          raw.publish_time ??
          raw.timestamp,
      ) ?? undefined,
    // desc 常常是正文文案，title 空时顶上（视频号搜索尤其如此）
    ...(title ? {} : { title: desc.slice(0, 80) }),
  };
}

/** 单条热榜条目 → 契约 RankItem */
export function toRankItem(raw: Dict, index: number): RankItem {
  return {
    rank: pickNum(raw, ['rank', 'position', 'index']) || index + 1,
    title: pickStr(raw, [
      'title',
      'word',
      'wordCover',
      'hotWord',
      'name',
      'desc',
      'content',
    ]),
    author: pickStr(raw, [
      'author',
      'nickname',
      'userName',
      'accountName',
      'account_name',
    ]),
    authorFans:
      pickNum(raw, ['followerCount', 'follower_count', 'fansCount']) ||
      undefined,
    likeCount: pickNumOpt(raw, [
      'likeCount',
      'like_count',
      'digg_count',
      'hotValue',
      'hot_value',
      'hot_score',
      'heat',
    ]),
    commentCount: pickNumOpt(raw, ['commentCount', 'comment_count']),
    shareCount: pickNumOpt(raw, ['shareCount', 'share_count', 'forward_count']),
    coverUrl:
      pickStr(raw, [
        'coverUrl',
        'cover_url',
        'cover',
        'thumbUrl',
        'image_url',
      ]) ||
      str(dig(raw, 'wordCover.url_list.0')) ||
      undefined,
    workUrl:
      pickUrl(raw, [
        'shareUrl',
        'share_url',
        'url',
        'link',
        'jumpUrl',
        'word_url',
      ]) || undefined,
    source: 'tikhub',
  };
}

/** 提文案响应 → pickOriginalText 可识别的形状 */
export function toExtractPayload(payload: unknown): Dict {
  const data = isDict(payload) ? (payload.data ?? payload) : payload;
  if (typeof data === 'string') return { text: data };
  if (!isDict(data)) return { text: '' };

  const title = pickStr(data, ['title', 'desc', 'description']);
  const body = pickStr(data, [
    'description',
    'desc',
    'content',
    'text',
    'caption',
  ]);
  return {
    text: [title, body].filter(Boolean).join('\n'),
    title,
    description: body,
  };
}
