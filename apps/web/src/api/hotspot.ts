import { get, post } from './client';
import type {
  ExtractRequest,
  ExtractResult,
  RankQuery,
  RankItem,
  Work,
  WorkSortMode,
} from '@shuzi/contracts';

/** 赛道分组（与后端 tracks.ts 一致） */
export interface TrackGroup {
  group: string;
  items: Array<{ label: string; upstream: string; group: string }>;
}

/** 左侧赛道树 */
export async function fetchTracks(): Promise<TrackGroup[]> {
  return get<TrackGroup[]>('/hotspot/tracks');
}

/**
 * 每日热榜响应。
 *
 * 后端统一成 { items, notice? }：
 *   - items  榜单条目
 *   - notice 口径 / 降级说明（如「视频号数据源不提供每日热榜」）
 */
export interface DailyRankingResponse {
  items: RankItem[];
  notice?: string;
}

/** 每日热榜 */
export async function fetchDailyRanking(
  query: RankQuery,
): Promise<DailyRankingResponse> {
  return get<DailyRankingResponse>('/hotspot/daily-ranking', {
    params: query,
  });
}

/** 作品列表响应 */
export interface WorksResponse {
  items: Work[];
  total: number;
}

/** 赛道作品列表 */
export async function fetchWorks(params: {
  track: string;
  platform?: string;
  sort?: WorkSortMode;
  keyword?: string;
  page?: number;
  pageSize?: number;
}): Promise<WorksResponse> {
  return get<WorksResponse>('/hotspot/works', {
    params: {
      track: params.track,
      platform: params.platform ?? 'douyin',
      sort: params.sort ?? 'comprehensive',
      keyword: params.keyword ?? '',
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
    },
  });
}

/** AI 解析生成文案 */
export async function extractCopy(req: ExtractRequest): Promise<ExtractResult> {
  return post<ExtractResult>('/hotspot/extract-copy', req);
}
