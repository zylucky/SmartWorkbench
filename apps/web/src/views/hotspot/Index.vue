<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useHotspotStore } from '@/stores/hotspot';
import { toastError } from '@/api/client';
import { formatCount } from '@/utils/format';
import WorkCard from '@/components/work/WorkCard.vue';
import ExtractDialog from '@/components/work/ExtractDialog.vue';
import {
  createTopic,
  deleteTopic,
  fetchTopics,
  updateTopic,
  type Topic,
  type TopicStatus,
} from '@/api/topics';
import { TOPIC_STATUS_META, TOPIC_STATUSES } from '@shuzi/contracts';
import type { Work } from '@shuzi/contracts';

/**
 * 热点追踪 —— 三栏布局，还原原型第一屏。
 *
 *   左：赛道树（5 组 28 赛道）
 *   中：作品卡片（6 项指标 + 话题标签）
 *   右：每日热榜（榜单日期 + 排名）
 */
const store = useHotspotStore();

/**
 * 榜单日期文案。
 *
 * 接口的 rankDate 留空表示「最新榜」，直接展示当天日期；
 * 将来支持按日期查榜时，展示的是用户选中的日期。
 */
const rankDateText = computed(() => {
  if (store.rankDate) return store.rankDate;
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
});

/**
 * 分组 → 图标。
 *
 * 用语义对应的线性图标，而不是「每个赛道一个图标」——
 * 28 个赛道各配一个图标既记不住，也会把侧栏塞满视觉噪音。
 * 图标按组分，用户扫一眼就能定位到大致区块。
 */
const GROUP_ICONS: Record<string, string> = {
  热门内容赛道: 'Star',
  生活方式赛道: 'Coffee',
  垂直行业赛道: 'OfficeBuilding',
  综合创作赛道: 'MagicStick',
  个人成长: 'Reading',
};

function groupIcon(group: string): string {
  return GROUP_ICONS[group] ?? 'Grid';
}

const dialogVisible = ref(false);
const dialogWork = ref<Work | null>(null);

/* ────────────────────── 选题池 ────────────────────── */

const topicsVisible = ref(false);
const topics = ref<Topic[]>([]);
const topicsLoading = ref(false);
const topicsTotal = ref(0);
const topicsPage = ref(1);
const topicsStatus = ref<string>('all');
const topicsKeyword = ref('');
const collecting = ref(false);

/** 状态筛选选项：全部 + 四个状态 */
const topicFilters = computed(() => [
  { value: 'all', label: '全部' },
  ...TOPIC_STATUSES.map((s) => ({
    value: s,
    label: TOPIC_STATUS_META[s].label,
  })),
]);

const sortOptions = [
  { label: '综合', value: 'comprehensive' },
  { label: '最新', value: 'latest' },
  { label: '最多点赞', value: 'most_liked' },
  { label: '最多收藏', value: 'most_collected' },
];

onMounted(async () => {
  try {
    await store.loadTracks();
    await Promise.all([store.loadWorks(), store.loadRanks()]);
  } catch (e) {
    toastError(e);
  }
});

function openExtract(work: Work): void {
  dialogWork.value = work;
  dialogVisible.value = true;
}

/* ────────────────────── 选题池操作 ────────────────────── */

/**
 * 收藏一条作品到选题池。
 *
 * 带上溯源信息（来源标题 / 链接 / 平台 / 赛道）——
 * 选题池的价值一半在「这条选题从哪来的」，后期复盘要靠它。
 */
async function onCollect(work: Work): Promise<void> {
  collecting.value = true;
  try {
    await createTopic({
      title: work.title,
      source: 'hotspot',
      sourceTitle: work.title,
      sourceUrl: work.workUrl,
      platform: work.platform,
      track: work.track,
      tags: work.topics ?? [],
      status: 'draft',
    });
    ElMessage.success('已收藏到选题池');
    // 抽屉开着就顺手刷新，避免用户切过去看不到刚收藏的
    if (topicsVisible.value) await loadTopics();
  } catch (e) {
    toastError(e);
  } finally {
    collecting.value = false;
  }
}

async function loadTopics(): Promise<void> {
  topicsLoading.value = true;
  try {
    const res = await fetchTopics({
      status: topicsStatus.value,
      keyword: topicsKeyword.value,
      page: topicsPage.value,
      pageSize: 20,
    });
    topics.value = res.items;
    topicsTotal.value = res.pagination.total;
  } catch (e) {
    toastError(e);
    topics.value = [];
    topicsTotal.value = 0;
  } finally {
    topicsLoading.value = false;
  }
}

async function onOpenTopics(): Promise<void> {
  topicsVisible.value = true;
  await loadTopics();
}

/** 状态流转。用乐观更新：先改本地再请求，失败了回滚 */
async function onTopicStatus(topic: Topic, status: TopicStatus): Promise<void> {
  const prev = topic.status;
  topic.status = status;
  try {
    await updateTopic(topic.id, { status });
  } catch (e) {
    topic.status = prev;
    toastError(e);
  }
}

async function onDeleteTopic(topic: Topic): Promise<void> {
  try {
    await deleteTopic(topic.id);
    ElMessage.success('已删除');
    await loadTopics();
  } catch (e) {
    toastError(e);
  }
}
</script>

<template>
  <div class="hotspot-page">
    <!-- 左栏：赛道树 -->
    <aside class="col-tracks">
      <div class="col-title">
        <span class="col-title-main">
          <el-icon class="col-title-icon"><Compass /></el-icon>
          <span>赛道</span>
        </span>
      </div>
      <div class="track-groups">
        <div v-for="g in store.trackGroups" :key="g.group" class="track-group">
          <div class="group-name">
            <el-icon class="group-icon" aria-hidden="true">
              <component :is="groupIcon(g.group)" />
            </el-icon>
            <span class="group-label">{{ g.group }}</span>
            <span class="group-count">{{ g.items.length }}</span>
          </div>
          <div class="track-grid">
            <button
              v-for="item in g.items"
              :key="item.label"
              class="track-item"
              :class="{ active: store.currentTrack === item.label }"
              :title="item.label"
              @click="store.selectTrack(item.label)"
            >
              <span class="track-label">{{ item.label }}</span>
            </button>
          </div>
        </div>
      </div>
    </aside>

    <!-- 中栏：作品流 -->
    <section class="col-works">
      <div class="col-toolbar">
        <el-input
          v-model="store.keyword"
          placeholder="搜索作品"
          clearable
          style="width: 300px"
          @keyup.enter="store.loadWorks()"
          @clear="store.loadWorks()"
        />
        <el-radio-group
          :model-value="store.sort"
          @update:model-value="store.setSort($event as never)"
        >
          <el-radio-button
            v-for="o in sortOptions"
            :key="o.value"
            :value="o.value"
          >
            {{ o.label }}
          </el-radio-button>
        </el-radio-group>
        <span class="total">共 {{ formatCount(store.worksTotal) }} 条</span>
        <el-button plain @click="onOpenTopics"> 选题池 </el-button>
      </div>

      <div v-loading="store.worksLoading" class="works-body">
        <el-empty
          v-if="!store.worksLoading && store.works.length === 0"
          :description="
            store.worksError ||
            '暂无作品数据。请先在「服务配置」中配置红狐数据源。'
          "
        />
        <div v-else class="works-grid">
          <WorkCard
            v-for="w in store.works"
            :key="w.id"
            :work="w"
            @extract="openExtract(w)"
            @collect="onCollect(w)"
          />
        </div>
      </div>
    </section>

    <!-- 右栏：每日热榜 -->
    <aside class="col-rank">
      <div class="rank-head">
        <div class="rank-head-row">
          <span class="rank-title-text">每日热榜</span>
          <div class="rank-tools">
            <el-select
              :model-value="store.rankPlatform"
              size="small"
              @update:model-value="store.setRankPlatform($event as string)"
            >
              <el-option label="抖音" value="douyin" />
              <el-option label="视频号" value="shipinhao" />
            </el-select>
          </div>
        </div>
        <!-- 榜单日期：只展示不用下拉（当前只有「最新」一种） -->
        <div class="rank-date-line">
          <span class="rank-date-label">榜单日期</span>
          <span class="rank-date-value">{{ rankDateText }}</span>
        </div>
      </div>

      <div v-loading="store.ranksLoading" class="rank-body">
        <el-empty
          v-if="!store.ranksLoading && store.ranks.length === 0"
          :description="
            store.ranksError || '暂无热榜数据，请稍后重试或检查服务配置'
          "
          :image-size="60"
        />
        <ol v-else class="rank-list">
          <li v-for="item in store.ranks" :key="item.rank" class="rank-item">
            <span
              class="rank-no"
              :class="`top-${item.rank <= 3 ? item.rank : 'n'}`"
            >
              {{ item.rank }}
            </span>
            <div class="rank-main">
              <div class="rank-title">
                <el-tag
                  v-if="item.source"
                  size="small"
                  type="warning"
                  effect="plain"
                  class="rank-source"
                >
                  降级 · {{ item.source }}
                </el-tag>
                {{ item.title }}
              </div>
              <div class="rank-meta">
                {{ item.author }}
                <span v-if="item.authorFans"
                  >· {{ formatCount(item.authorFans) }}粉丝</span
                >
              </div>
              <div class="rank-stats">
                <span>赞 {{ formatCount(item.likeCount) }}</span>
                <span>评 {{ formatCount(item.commentCount) }}</span>
                <span>享 {{ formatCount(item.shareCount) }}</span>
              </div>
            </div>
          </li>
        </ol>
      </div>
    </aside>

    <ExtractDialog
      v-model="dialogVisible"
      :work="dialogWork"
      @use-copy="() => {}"
    />

    <!-- 选题池抽屉 -->
    <el-drawer v-model="topicsVisible" size="min(560px, 92vw)">
      <template #header>
        <div class="drawer-head">
          <span class="drawer-title">选题池</span>
        </div>
      </template>

      <div class="topics-toolbar">
        <el-select
          v-model="topicsStatus"
          style="width: 116px"
          @change="
            () => {
              topicsPage = 1;
              loadTopics();
            }
          "
        >
          <el-option
            v-for="f in topicFilters"
            :key="f.value"
            :label="f.label"
            :value="f.value"
          />
        </el-select>
        <el-input
          v-model="topicsKeyword"
          placeholder="搜索标题或文案"
          clearable
          style="flex: 1"
          @keyup.enter="
            () => {
              topicsPage = 1;
              loadTopics();
            }
          "
          @clear="
            () => {
              topicsPage = 1;
              loadTopics();
            }
          "
        />
      </div>

      <div v-loading="topicsLoading" class="topics-body">
        <el-empty
          v-if="!topicsLoading && topics.length === 0"
          description="还没有选题。到作品卡片上点「收藏」试试。"
          :image-size="70"
        />

        <div v-for="t in topics" :key="t.id" class="topic-item">
          <div class="topic-head">
            <el-tag
              :type="TOPIC_STATUS_META[t.status].tagType"
              size="small"
              effect="plain"
            >
              {{ TOPIC_STATUS_META[t.status].label }}
            </el-tag>
            <span class="topic-title" :title="t.title">{{ t.title }}</span>
          </div>

          <div class="topic-meta">
            <span v-if="t.platform">{{ t.platform }}</span>
            <span v-if="t.track">{{ t.track }}</span>
            <span v-if="t.tags.length">{{ t.tags.join(' · ') }}</span>
          </div>

          <div v-if="t.script" class="topic-script">{{ t.script }}</div>

          <div class="topic-actions">
            <el-button
              v-for="s in TOPIC_STATUSES.filter((x) => x !== t.status)"
              :key="s"
              size="small"
              text
              @click="onTopicStatus(t, s)"
            >
              标为{{ TOPIC_STATUS_META[s].label }}
            </el-button>
            <el-button
              size="small"
              text
              type="danger"
              @click="onDeleteTopic(t)"
            >
              删除
            </el-button>
          </div>
        </div>
      </div>

      <div v-if="topicsTotal > 20" class="topics-pager">
        <el-pagination
          layout="prev, pager, next"
          :current-page="topicsPage"
          :page-size="20"
          :total="topicsTotal"
          small
          background
          @current-change="
            (p: number) => {
              topicsPage = p;
              loadTopics();
            }
          "
        />
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.hotspot-page {
  display: grid;
  grid-template-columns: 262px 1fr 280px;
  gap: 12px;
  padding: 12px;
  height: 100%;
  min-height: 0;
}

.col-tracks,
.col-works,
.col-rank {
  background: #fff;
  border-radius: 8px;
  border: 1px solid #e5e6eb;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.col-title {
  height: 46px;
  flex: 0 0 46px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 12px;
  font-size: 15px;
  font-weight: 600;
  color: #1f2329;
  border-bottom: 1px solid #f0f1f2;
  /* 字号放大后右栏标题容易被右侧控件挤换行，这里锁死单行 */
  white-space: nowrap;
}

.col-title-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.col-title-icon {
  font-size: 16px;
  color: #2b5aed;
}

/* 右栏头部：标题行 + 日期行（比左栏多一行，高度自适应） */
.rank-head {
  flex: 0 0 auto;
  padding: 11px 12px 10px;
  border-bottom: 1px solid #f0f1f2;
}

.rank-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rank-title-text {
  font-size: 15px;
  font-weight: 600;
  color: #1f2329;
  white-space: nowrap;
}

.rank-date-line {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 5px;
}

.rank-date-label {
  font-size: 12px;
  color: #8f959e;
}

.rank-date-value {
  font-size: 13px;
  color: #4e5969;
  font-variant-numeric: tabular-nums;
}

.rank-tools {
  display: flex;
  gap: 4px;
  align-items: center;
}

.rank-tools :deep(.el-select) {
  /* 平台切换下拉：放得下「视频号」三个字即可 */
  width: 92px !important;
}

.track-groups {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0 10px;
}

/* 细滚动条：赛道多、区域窄，默认滚动条会吃掉 8px 宽度 */
.track-groups::-webkit-scrollbar {
  width: 6px;
}

.track-groups::-webkit-scrollbar-thumb {
  background: #e5e6eb;
  border-radius: 3px;
}

.track-groups::-webkit-scrollbar-thumb:hover {
  background: #d0d3d9;
}

.track-group {
  padding: 0 8px;
}

/* 组之间留出呼吸空间即可，标题已有底色，不需要再画分隔线 */
.track-group + .track-group {
  margin-top: 12px;
}

/**
 * 分组标题做成浅色底条。
 *
 * 之前标题只是小号灰字，和下面 12px 的分类选项几乎同一层级，
 * 扫视时很容易把「生活方式赛道」当成一个可点的分类。
 * 底条 + 加粗深色文字 + 更小的字号，让「区块标题」和「选项」一眼分开。
 */
.group-name {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 8px;
  padding: 8px 10px;
  background: #f4f6f9;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  color: #1f2329;
}

.track-group:first-child .group-name {
  margin-top: 2px;
}

.group-icon {
  flex: 0 0 15px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  /* 标题图标略浅于文字，避免底条里出现两个视觉重点 */
  color: #4e5969;
}

.group-label {
  flex: 1;
  color: #1f2329;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  letter-spacing: 0.3px;
}

.group-count {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 400;
  color: #9aa1ab;
}

/* 一行两个分类：minmax(0,1fr) 防止长名字把整列撑宽 */
.track-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 8px;
}

.track-item {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  height: 36px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  font-size: 14px;
  color: #5c636e;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s,
    border-color 0.15s;
}

.track-label {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.track-item:hover {
  background: #f7f8fa;
  color: #1f2329;
}

.track-item.active {
  background: #eaf0ff;
  border-color: #d6e2ff;
  color: #2b5aed;
  font-weight: 500;
}

.col-toolbar {
  /* 字号放大后，工具栏跟着加高，避免控件上下贴边 */
  height: 54px;
  flex: 0 0 54px;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 0 16px;
  border-bottom: 1px solid #f0f1f2;
}

.total {
  margin-left: auto;
  font-size: 14px;
  color: #8f959e;
}

.works-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px;
}

.works-grid {
  /* 卡片加宽、间距加大：同样是一屏信息，留白够才不显拥挤 */
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 18px;
}

.rank-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 0;
}

.rank-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.rank-item {
  display: flex;
  gap: 10px;
  padding: 11px 14px;
  border-bottom: 1px solid #f7f8fa;
}

.rank-no {
  flex: 0 0 22px;
  text-align: center;
  font-size: 14px;
  font-weight: 600;
  color: #8f959e;
  line-height: 22px;
}

.rank-no.top-1 {
  color: #f53f3f;
}
.rank-no.top-2 {
  color: #ff7d00;
}
.rank-no.top-3 {
  color: #f7ba1e;
}

.rank-main {
  min-width: 0;
  flex: 1;
}

.rank-title {
  font-size: 15px;
  color: #1f2329;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 降级数据标记：主源故障时走的是免 Key 的全网热榜，需要让用户一眼看出来 */
.rank-source {
  margin-right: 4px;
  vertical-align: 1px;
  font-weight: 400;
}

.rank-meta {
  margin-top: 2px;
  font-size: 13px;
  color: #8f959e;
}

.rank-stats {
  margin-top: 3px;
  display: flex;
  gap: 10px;
  font-size: 13px;
  color: #646a73;
}

/* ────────────────────── 选题池抽屉 ────────────────────── */

.topics-toolbar {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.topics-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 120px;
}

.topic-item {
  padding: 14px 16px;
  border: 1px solid #eef0f3;
  border-radius: 8px;
  background: #fafbfc;
}

.topic-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.topic-title {
  font-size: 15px;
  font-weight: 500;
  line-height: 1.55;
  color: #1f2329;
  /* 标题允许两行：选题标题普遍很长，单行截断太浪费 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.topic-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
  font-size: 13px;
  color: #8f959e;
}

.topic-script {
  margin-top: 6px;
  font-size: 14px;
  line-height: 1.6;
  color: #646a73;
  /* 文案可能很长，限制三行 */
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.topic-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.topics-pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}
</style>
