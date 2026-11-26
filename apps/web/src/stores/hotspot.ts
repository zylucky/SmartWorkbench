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
  const currentTrack = ref('全站热门');

  /**
   * 数据平台 —— **作品区与热榜共用的公共筛选**。
   *
   * 默认抖音：两边都有数据（视频号没有官方日榜，选视频号时右栏必然是空态）。
   * 两个区域不再各自维护平台状态，避免「作品是视频号、热榜是抖音」这种
   * 用户一眼看不出在比对什么的情况。
   */
  const platform = ref('douyin');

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
  /** 热榜口径说明（如「视频号数据源不提供每日热榜」），由后端返回 */
  const ranksNotice = ref<string>('');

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

  /** 每页条数：与后端默认一致，翻页靠「加载更多」累加 */
  const WORKS_PAGE_SIZE = 20;
  const worksPage = ref(1);
  const worksHasMore = ref(false);
  const worksMoreLoading = ref(false);

  async function loadWorks(): Promise<void> {
    worksLoading.value = true;
    worksError.value = '';
    worksPage.value = 1;
    try {
      const res = await fetchWorks({
        track: currentTrack.value,
        platform: platform.value,
        sort: sort.value,
        keyword: keyword.value,
        page: 1,
        pageSize: WORKS_PAGE_SIZE,
      });
      works.value = res.items ?? [];
      worksTotal.value = res.total ?? works.value.length;
      worksHasMore.value = works.value.length < worksTotal.value;
    } catch (e) {
      worksError.value = e instanceof Error ? e.message : '加载作品失败';
      works.value = [];
      worksHasMore.value = false;
    } finally {
      worksLoading.value = false;
    }
  }

  /**
   * 追加下一页。
   *
   * 不自动无限滚动：上游按次计费（红狐积分），由用户决定要不要继续看，
   * 避免一次滚动烧掉好几页的积分。
   */
  async function loadMoreWorks(): Promise<void> {
    if (worksMoreLoading.value || worksLoading.value || !worksHasMore.value) {
      return;
    }
    worksMoreLoading.value = true;
    try {
      const next = worksPage.value + 1;
      const res = await fetchWorks({
        track: currentTrack.value,
        platform: platform.value,
        sort: sort.value,
        keyword: keyword.value,
        page: next,
        pageSize: WORKS_PAGE_SIZE,
      });
      // 分页期间上游排序可能变动，导致相邻页出现同一条作品 —— 按 id 去重
      const seen = new Set(works.value.map((w) => w.id));
      const fresh = (res.items ?? []).filter((w) => !seen.has(w.id));
      works.value = [...works.value, ...fresh];
      worksPage.value = next;
      worksTotal.value = res.total ?? worksTotal.value;
      // 上游返回空页或已取满总数，就没有下一页了
      worksHasMore.value =
        fresh.length > 0 && works.value.length < worksTotal.value;
    } catch (e) {
      // 追加失败不毁掉已有列表，只提示
      worksError.value = e instanceof Error ? e.message : '加载更多失败';
    } finally {
      worksMoreLoading.value = false;
    }
  }

  async function loadRanks(): Promise<void> {
    ranksLoading.value = true;
    ranksError.value = '';
    ranksNotice.value = '';
    try {
      const res = await fetchDailyRanking({
        platform: platform.value,
        track: currentTrack.value,
        rankDate: rankDate.value || undefined,
      });
      ranks.value = res.items ?? [];
      ranksNotice.value = res.notice ?? '';
    } catch (e) {
      const msg = e instanceof Error ? e.message : '加载热榜失败';
      // 视频号没有官方日榜是既成事实（后端已短路，不该再走到这里）；
      // 万一降级到其它源失败，也别把英文接口路径糊给用户。
      ranksError.value =
        /likesRank/.test(msg) && /404|NOT_FOUND/i.test(msg)
          ? '当前平台没有可用的每日热榜，可切到抖音查看'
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

  /**
   * 切换数据平台（作品区 + 热榜一起切）。
   *
   * 抖音的上游作品接口（queryDyAiMsgs）只有关键词+分页、没有排序参数，
   * 切过去时把排序收回「综合」——否则用户点「最新」会看到完全相同的列表，
   * 又变成「点了没变化」的老问题。
   */
  async function setPlatform(next: string): Promise<void> {
    if (next === platform.value) return;
    platform.value = next;
    if (next === 'douyin' && sort.value !== 'comprehensive') {
      sort.value = 'comprehensive';
    }
    await Promise.all([loadWorks(), loadRanks()]);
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
    worksHasMore,
    worksMoreLoading,
    sort,
    keyword,
    ranks,
    ranksLoading,
    rankDate,
    ranksNotice,
    worksError,
    ranksError,
    loadTracks,
    loadWorks,
    loadMoreWorks,
    loadRanks,
    selectTrack,
    setSort,
    setPlatform,
    setRankDate,
  };
});
