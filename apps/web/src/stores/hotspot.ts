import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import {
  fetchDailyRanking,
  fetchTracks,
  fetchWorks,
  type TrackGroup,
} from '@/api/hotspot';
import type { RankItem, Work, WorkSortMode } from '@shuzi/contracts';

/**
 * 热点追踪状态。
 *
 * 三个区域共享同一份「当前赛道」状态：
 *   左侧赛道树 ←→ 中间作品列表 ←→ 右侧每日热榜
 */
export const useHotspotStore = defineStore('hotspot', () => {
  /** 赛道分组 */
  const trackGroups = ref<TrackGroup[]>([]);
  const currentTrack = ref('小红书');

  /** 作品列表平台（视频号主源） */
  const platform = ref('shipinhao');
  /** 热榜平台。下拉只服务热榜 —— 红狐就两种源，作品区不需要跟着切 */
  const rankPlatform = ref('douyin');

  /** 作品列表 */
  const works = ref<Work[]>([]);
  const worksTotal = ref(0);
  const worksLoading = ref(false);
  const sort = ref<WorkSortMode>('comprehensive');
  const keyword = ref('');

  /** 每日热榜 */
  const ranks = ref<RankItem[]>([]);
  const ranksLoading = ref(false);
  const rankDate = ref<string>('');

  /**
   * 错误提示。作品与热榜分开存 ——
   * 共用一个会让「热榜失败」把作品区的提示也顶掉。
   */
  const worksError = ref<string>('');
  const ranksError = ref<string>('');

  const trackOptions = computed(() =>
    trackGroups.value.flatMap((g) =>
      g.items.map((i) => ({ label: i.label, value: i.label })),
    ),
  );

  async function loadTracks(): Promise<void> {
    trackGroups.value = await fetchTracks();
  }

  async function loadWorks(): Promise<void> {
    worksLoading.value = true;
    worksError.value = '';
    try {
      const res = await fetchWorks({
        track: currentTrack.value,
        platform: platform.value,
        sort: sort.value,
        keyword: keyword.value,
      });
      works.value = res.items ?? [];
      worksTotal.value = res.total ?? works.value.length;
    } catch (e) {
      worksError.value = e instanceof Error ? e.message : '加载作品失败';
      works.value = [];
    } finally {
      worksLoading.value = false;
    }
  }

  async function loadRanks(): Promise<void> {
    ranksLoading.value = true;
    ranksError.value = '';
    try {
      ranks.value = await fetchDailyRanking({
        platform: rankPlatform.value,
        track: currentTrack.value,
        rankDate: rankDate.value || undefined,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : '加载热榜失败';
      // 视频号热榜端点上游未开放（404）是已知缺口：
      // 不要把英文接口路径直接糊给用户
      ranksError.value =
        /likesRank/.test(msg) && /404|NOT_FOUND/i.test(msg)
          ? '视频号热榜上游暂未开放，可先切到抖音查看热榜（作品列表不受影响）'
          : msg;
      ranks.value = [];
    } finally {
      ranksLoading.value = false;
    }
  }

  /** 切换赛道：同时刷新作品与热榜 */
  async function selectTrack(track: string): Promise<void> {
    currentTrack.value = track;
    await Promise.all([loadWorks(), loadRanks()]);
  }

  function setSort(next: WorkSortMode): void {
    sort.value = next;
    void loadWorks();
  }

  /** 切换热榜平台 */
  function setRankPlatform(next: string): void {
    rankPlatform.value = next;
    void loadRanks();
  }

  function setRankDate(date: string): void {
    rankDate.value = date;
    void loadRanks();
  }

  return {
    trackGroups,
    currentTrack,
    platform,

    trackOptions,
    works,
    worksTotal,
    worksLoading,
    sort,
    keyword,
    ranks,
    ranksLoading,
    rankDate,
    worksError,
    ranksError,
    loadTracks,
    loadWorks,
    loadRanks,
    selectTrack,
    setSort,
    setRankDate,
    rankPlatform,
    setRankPlatform,
  };
});
