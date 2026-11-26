/**
 * 赛道分类词表 —— 热点追踪模块的垂类维度。
 *
 * 数据来源：https://github.com/redfox-data/redfox-community
 *   skills/douyin-top-account/assets/category_config.json  (exact_categories + cat_display)
 *   skills/douyin-daily-hot/SKILL.md                        (28 赛道)
 *
 * 本地维护一份，理由：
 * 1. 赛道词表是产品 UI 的一等公民，需要分组展示（热门内容/生活方式/垂直行业/综合创作）
 * 2. 上游改了词表，我们不能被动跟随导致 UI 抖动
 * 3. 上游 API 只接受它自己的 category 值，做一层映射隔离
 */

/**
 * 上游平台的原始 category 值。
 *
 * 严格对齐红狐官方 28 赛道词表
 * （douyin-daily-hot/scripts/douyin_daily_hot.py 里的 CATEGORIES）。
 * 早期版本凭印象写的词表有几个值上游并不存在
 * （情感 / 个人才艺 / 生活vlog / 化妆美容），会导致调用返回空数据
 * —— 现在以官方词表为准。
 */
export type UpstreamCategory =
  | '全部'
  | '小剧场'
  | '财富理财'
  | '二次元'
  | '身体锻炼'
  | '居家装修'
  | '数码科技'
  | '科学普及'
  | '旅行'
  | '美食'
  | '动物'
  | '明星娱乐'
  | '汽车'
  | '亲子'
  | '人文'
  | '三农'
  | '潮流风尚'
  | '游戏'
  | '生活记录'
  | '体育'
  | '舞蹈才艺'
  | '学习教育'
  | '休闲玩乐'
  | '影视'
  | '音乐'
  | '颜值造型'
  | '健康医学'
  | '综艺'
  | '个人成长';

/** 平台侧的分组（与截图左侧一致） */
export type TrackGroup =
  | '热门内容赛道'
  | '生活方式赛道'
  | '垂直行业赛道'
  | '综合创作赛道'
  | '个人成长';

export interface TrackDefinition {
  /** 平台展示名 */
  label: string;
  /** 上游 API 的 category 值 */
  upstream: UpstreamCategory;
  /** 所属分组 */
  group: TrackGroup;
}

/**
 * 完整赛道表。顺序即 UI 展示顺序。
 *
 * 平台名（label）保持产品侧的叫法，upstream 严格用红狐官方词表。
 * 5 组共 28 项，覆盖官方全部赛道。
 */
export const TRACKS: TrackDefinition[] = [
  // —— 热门内容赛道 ——
  // 上游 category「全部」= 该平台全站热门。
  // 早期这里叫「小红书」（历史遗留：当初只有小红书作品源），
  // 现在作品来自抖音/视频号，名字很容易让人以为是小红书平台的数据 —— 改名为「全站热门」。
  { label: '全站热门', upstream: '全部', group: '热门内容赛道' },
  { label: '财商理财', upstream: '财富理财', group: '热门内容赛道' },
  { label: '二次元', upstream: '二次元', group: '热门内容赛道' },
  { label: '身体健康', upstream: '身体锻炼', group: '热门内容赛道' },
  { label: '居家装修', upstream: '居家装修', group: '热门内容赛道' },
  { label: '数码科技', upstream: '数码科技', group: '热门内容赛道' },
  { label: '科普普及', upstream: '科学普及', group: '热门内容赛道' },

  // —— 生活方式赛道 ——
  { label: '旅行', upstream: '旅行', group: '生活方式赛道' },
  { label: '美食', upstream: '美食', group: '生活方式赛道' },
  { label: '动物', upstream: '动物', group: '生活方式赛道' },
  { label: '明星娱乐', upstream: '明星娱乐', group: '生活方式赛道' },
  { label: '汽车', upstream: '汽车', group: '生活方式赛道' },
  { label: '亲子', upstream: '亲子', group: '生活方式赛道' },
  { label: '休闲玩乐', upstream: '休闲玩乐', group: '生活方式赛道' },

  // —— 垂直行业赛道 ——
  { label: '三农', upstream: '三农', group: '垂直行业赛道' },
  { label: '潮流运动', upstream: '潮流风尚', group: '垂直行业赛道' },
  { label: '游戏', upstream: '游戏', group: '垂直行业赛道' },
  { label: '生活记录', upstream: '生活记录', group: '垂直行业赛道' },
  { label: '体育', upstream: '体育', group: '垂直行业赛道' },
  { label: '舞蹈才艺', upstream: '舞蹈才艺', group: '垂直行业赛道' },

  // —— 综合创作赛道 ——
  { label: '日常娱乐', upstream: '小剧场', group: '综合创作赛道' },
  { label: '影视', upstream: '影视', group: '综合创作赛道' },
  { label: '音乐', upstream: '音乐', group: '综合创作赛道' },
  { label: '情绪造型', upstream: '颜值造型', group: '综合创作赛道' },
  { label: '健康医疗', upstream: '健康医学', group: '综合创作赛道' },
  { label: '综艺人文', upstream: '人文', group: '综合创作赛道' },

  // —— 个人成长 ——
  { label: '学习教育', upstream: '学习教育', group: '个人成长' },
  { label: '个人成长', upstream: '个人成长', group: '个人成长' },
];

/** 平台名 → 上游 category */
export const TRACK_TO_UPSTREAM = new Map<string, UpstreamCategory>(
  TRACKS.map((t) => [t.label, t.upstream]),
);

/** 上游 category → 平台名（用于把接口返回的赛道值翻译回来） */
export const UPSTREAM_TO_TRACK = new Map<string, string>(
  TRACKS.map((t) => [t.upstream, t.label]),
);

/** 按分组返回，供前端左侧导航渲染 */
export function tracksByGroup(): Array<{
  group: TrackGroup;
  items: TrackDefinition[];
}> {
  const groups: TrackGroup[] = [
    '热门内容赛道',
    '生活方式赛道',
    '垂直行业赛道',
    '综合创作赛道',
    '个人成长',
  ];
  return groups.map((group) => ({
    group,
    items: TRACKS.filter((t) => t.group === group),
  }));
}
