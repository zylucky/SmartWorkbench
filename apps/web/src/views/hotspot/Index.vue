<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useHotspotStore } from '@/stores/hotspot';
import { toastError } from '@/api/client';
import { formatCount } from '@/utils/format';
import { copyText } from '@/utils/clipboard';
import WorkCard from '@/components/work/WorkCard.vue';
import ExtractDialog from '@/components/work/ExtractDialog.vue';
import DetailDialog, {
  type DetailItem,
} from '@/components/work/DetailDialog.vue';
import {
  createTopic,
  deleteTopic,
  fetchTopics,
  updateTopic,
  type Topic,
  type TopicStatus,
} from '@/api/topics';
import { TOPIC_STATUS_META, TOPIC_STATUSES } from '@shuzi/contracts';
import type { RankItem, Work } from '@shuzi/contracts';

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
/**
 * 热榜封面加载失败标记（防盗链/失效时落到占位块，
 * 但不显示浏览器碎图）。键用 coverUrl。
 */
const coverFailed = reactive<Record<string, boolean>>({});

const rankDateText = computed(() => {
  if (store.rankDate) return store.rankDate;
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
});

/** 平台展示名（热榜标题右侧只读显示） */
const platformLabel = computed(() =>
  store.platform === 'douyin' ? '抖音' : '视频号',
);

/**
 * 公共筛选条的能力说明。
 *
 * 两个平台能看的东西不一样，与其让用户点进去发现空白，
 * 不如在选择器旁边直接写清楚 —— 「哪里不能做什么」提前告知，比事后解释便宜。
 */
const platformDesc = computed(() =>
  store.platform === 'douyin'
    ? '作品流 + 每日热榜均可用（作品流不支持排序：数据源限制）'
    : '作品流可用；视频号无官方日榜，右栏为空态',
);

/**
 * 视频号没有官方日榜：引导到作品区按「最多点赞」看该赛道爆款 ——
 * 内容与热榜等效，且是真实数据。
 */
function viewShipinhaoHot(): void {
  store.setSort('most_liked');
  ElMessage.success('已切到作品区「最多点赞」：这就是视频号该赛道的爆款榜');
}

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

/* ────────────────────── 站内详情（作品 / 热榜） ────────────────────── */

const detailVisible = ref(false);
const detailItem = ref<DetailItem | null>(null);

function openWorkDetail(work: Work): void {
  detailItem.value = {
    id: work.id,
    title: work.title,
    author: work.author,
    authorFans: work.authorFans,
    coverUrl: work.coverUrl,
    workUrl: work.workUrl,
    topics: work.topics,
    publishedAt: work.publishedAt,
    likeCount: work.likeCount,
    commentCount: work.commentCount,
    collectCount: work.collectCount,
    shareCount: work.shareCount,
    viewCount: work.viewCount,
    platform: work.platform,
    track: work.track,
    extra: work.track ? `赛道 · ${work.track}` : undefined,
  };
  detailVisible.value = true;
}

function openRankDetail(item: RankItem): void {
  detailItem.value = {
    id: `rank-${item.rank}-${item.title.slice(0, 12)}`,
    title: item.title,
    author: item.author,
    authorFans: item.authorFans,
    coverUrl: item.coverUrl,
    workUrl: item.workUrl,
    likeCount: item.likeCount,
    commentCount: item.commentCount,
    shareCount: item.shareCount,
    platform: store.platform,
    track: '每日热榜',
    extra: `每日热榜 · 第 ${item.rank} 名`,
  };
  detailVisible.value = true;
}

/** 详情项 → Work 形状，复用收藏 / AI 解析链路 */
function detailToWork(item: DetailItem): Work {
  return {
    id: item.id,
    platform: item.platform ?? store.platform,
    track: item.track ?? '',
    title: item.title,
    author: item.author ?? '',
    authorFans: item.authorFans,
    coverUrl: item.coverUrl,
    workUrl: item.workUrl,
    // 指标原样带过去：上游没给的保持 undefined，展示层再决定是否显示
    likeCount: item.likeCount,
    commentCount: item.commentCount,
    collectCount: item.collectCount,
    shareCount: item.shareCount,
    viewCount: item.viewCount,
    topics: item.topics ?? [],
    publishedAt: item.publishedAt,
  };
}

async function onDetailLink(item: DetailItem): Promise<void> {
  const url = item.workUrl;
  // 与 WorkCard 同样的防护：非 http(s) 链接不让 window.open
  // （脏值会被浏览器按 localhost 相对路径解析后弹回热点首页）
  if (url && /^https?:\/\//i.test(url)) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  // 没有链接（视频号）：复制标题，用户去平台搜索
  const ok = await copyText(item.title?.trim() ?? '');
  ElMessage[ok ? 'success' : 'info'](
    ok
      ? '已复制标题，粘贴到视频号搜索即可找到该作品'
      : '该作品没有可打开的链接，请手动选中标题复制',
  );
}

function onDetailCollect(item: DetailItem): void {
  void onCollect(detailToWork(item));
}

function onDetailExtract(item: DetailItem): void {
  openExtract(detailToWork(item));
}

/* ────────────────────── 选题池操作 ────────────────────── */

/** 选题详情：文案可能几百字，列表里只放摘要，点「详情」看全文 */
const topicDetailVisible = ref(false);
const topicDetail = ref<Topic | null>(null);

function openTopicDetail(t: Topic): void {
  topicDetail.value = t;
  topicDetailVisible.value = true;
}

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
    <!-- 公共筛选条：数据平台同时作用于作品区（中栏）与每日热榜（右栏） -->
    <div class="hotspot-filter">
      <span class="filter-label">数据平台</span>
      <el-radio-group
        :model-value="store.platform"
        @update:model-value="store.setPlatform($event as string)"
      >
        <el-radio-button value="douyin">抖音</el-radio-button>
        <el-radio-button value="shipinhao">视频号</el-radio-button>
      </el-radio-group>
      <span class="filter-desc">{{ platformDesc }}</span>
      <span class="filter-source">数据源：红狐</span>
    </div>

    <div class="hotspot-grid">
      <!-- 左栏：赛道树 -->
      <aside class="col-tracks">
        <div class="col-title">
          <span class="col-title-main">
            <el-icon class="col-title-icon"><Compass /></el-icon>
            <span>赛道</span>
          </span>
        </div>
        <div class="track-groups">
          <div
            v-for="g in store.trackGroups"
            :key="g.group"
            class="track-group"
          >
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
            style="width: 260px"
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
              :disabled="
                store.platform === 'douyin' && o.value !== 'comprehensive'
              "
            >
              {{ o.label }}
            </el-radio-button>
          </el-radio-group>
          <span v-if="store.platform === 'douyin'" class="sort-hint">
            抖音数据源不支持排序
          </span>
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
          <template v-else>
            <div class="works-grid">
              <WorkCard
                v-for="w in store.works"
                :key="w.id"
                :work="w"
                @extract="openExtract(w)"
                @collect="onCollect(w)"
                @detail="openWorkDetail"
              />
            </div>
            <!-- 加载更多：上游按次计费，不做自动无限滚动，由用户决定是否继续 -->
            <div class="works-more">
              <el-button
                v-if="store.worksHasMore"
                plain
                :loading="store.worksMoreLoading"
                @click="store.loadMoreWorks()"
              >
                加载更多（已显示 {{ store.works.length }} / 共
                {{ formatCount(store.worksTotal) }} 条）
              </el-button>
              <span v-else class="works-end">
                已显示全部 {{ store.works.length }} 条
              </span>
            </div>
          </template>
        </div>
      </section>

      <!-- 右栏：每日热榜 -->
      <aside class="col-rank">
        <div class="rank-head">
          <div class="rank-head-row">
            <span class="rank-title-text">每日热榜</span>
            <div class="rank-tools">
              <!-- 平台由顶部公共筛选决定，这里只显示当前值（不重复提供一个下拉） -->
              <span class="rank-platform">{{ platformLabel }}</span>
            </div>
          </div>
          <!-- 榜单日期：只展示不用下拉（当前只有「最新」一种）
             视频号没有官方日榜，日期对它不成立，直接不显示 -->
          <div v-if="store.platform !== 'shipinhao'" class="rank-date-line">
            <span class="rank-date-label">榜单日期</span>
            <span class="rank-date-value">{{ rankDateText }}</span>
          </div>
        </div>

        <div v-loading="store.ranksLoading" class="rank-body">
          <el-empty
            v-if="!store.ranksLoading && store.ranks.length === 0"
            :description="
              store.ranksError ||
              store.ranksNotice ||
              '暂无热榜数据，请稍后重试或检查服务配置'
            "
            :image-size="60"
          >
            <!-- 视频号没有官方日榜：与其让用户反复切过来看到空，
               直接给两条可执行的路（换成抖音的榜，或看视频号等价内容） -->
            <template v-if="store.platform === 'shipinhao'">
              <el-button
                size="small"
                type="primary"
                @click="store.setPlatform('douyin')"
              >
                切到抖音看热榜
              </el-button>
              <el-button size="small" plain @click="viewShipinhaoHot">
                看视频号爆款（按点赞）
              </el-button>
            </template>
          </el-empty>
          <ol v-else class="rank-list">
            <li
              v-for="item in store.ranks"
              :key="item.rank"
              class="rank-item"
              @click="openRankDetail(item)"
            >
              <!-- 封面常驻（无图用占位块），序号角标悬浮左上角，省掉整列宽度 -->
              <div class="rank-cover">
                <img
                  v-if="item.coverUrl && !coverFailed[item.coverUrl]"
                  :src="item.coverUrl"
                  :alt="item.title"
                  loading="lazy"
                  @error="coverFailed[item.coverUrl!] = true"
                />
                <div v-else class="rank-cover-ph">
                  <el-icon><VideoPlay /></el-icon>
                </div>
                <span
                  class="rank-no"
                  :class="`top-${item.rank <= 3 ? item.rank : 'n'}`"
                >
                  {{ item.rank }}
                </span>
              </div>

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
                <!-- 指标图标与作品卡片保持同一套（Star / ChatLineRound / Share） -->
                <!-- 指标上游给了才显示：缺的（如评论数）直接不占位，不显示假的 0 -->
                <div class="rank-stats">
                  <span v-if="item.likeCount !== undefined">
                    <el-icon class="rs-icon"><Star /></el-icon>赞
                    {{ formatCount(item.likeCount) }}
                  </span>
                  <span v-if="item.commentCount !== undefined">
                    <el-icon class="rs-icon"><ChatLineRound /></el-icon>评
                    {{ formatCount(item.commentCount) }}
                  </span>
                  <span v-if="item.shareCount !== undefined">
                    <el-icon class="rs-icon"><Share /></el-icon>享
                    {{ formatCount(item.shareCount) }}
                  </span>
                </div>
              </div>
            </li>
          </ol>
        </div>

        <!-- 口径备注：常驻栏底、不随列表滚动 ——
           放在列表末尾的话，用户不滚到底根本看不到「这不是官方榜」 -->
        <div v-if="store.ranks.length && store.ranksNotice" class="rank-notice">
          {{ store.ranksNotice }}
        </div>
      </aside>
    </div>

    <ExtractDialog
      v-model="dialogVisible"
      :work="dialogWork"
      @use-copy="() => {}"
    />

    <!-- 站内详情：作品 / 热榜共用 -->
    <DetailDialog
      v-model="detailVisible"
      :item="detailItem"
      @open-link="onDetailLink"
      @collect="onDetailCollect"
      @extract="onDetailExtract"
    />

    <!-- 选题详情 -->
    <el-dialog
      v-model="topicDetailVisible"
      title="选题详情"
      width="560px"
      class="topic-detail-dialog"
    >
      <div v-if="topicDetail" class="topic-detail">
        <h3 class="td-title">{{ topicDetail.title }}</h3>
        <div class="td-meta">
          <el-tag size="small" effect="plain">
            {{ TOPIC_STATUS_META[topicDetail.status].label }}
          </el-tag>
          <span v-if="topicDetail.sourceTitle">
            来源：{{ topicDetail.sourceTitle }}
          </span>
          <span v-else>来源：{{ topicDetail.source }}</span>
          <span v-if="topicDetail.platform"
            >平台：{{ topicDetail.platform }}</span
          >
          <span v-if="topicDetail.track">赛道：{{ topicDetail.track }}</span>
        </div>
        <div v-if="topicDetail.tags.length" class="td-tags">
          <span v-for="t in topicDetail.tags" :key="t" class="td-tag"
            >#{{ t }}</span
          >
        </div>
        <div class="td-label">文案</div>
        <div class="td-script">{{ topicDetail.script || '（暂无文案）' }}</div>
        <div v-if="topicDetail.sourceUrl" class="td-link">
          <a
            :href="topicDetail.sourceUrl"
            target="_blank"
            rel="noopener noreferrer"
            >打开来源链接</a
          >
        </div>
      </div>
    </el-dialog>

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
            <el-button size="small" text @click="openTopicDetail(t)">
              详情
            </el-button>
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
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  height: 100%;
  min-height: 0;
}

/* 公共筛选条：横跨三栏上方，平台对作品区与热榜同时生效 */
.hotspot-filter {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 12px;
  height: 46px;
  padding: 0 16px;
  background: #fff;
  border: 1px solid #eef0f2;
  border-radius: 10px;
}

.filter-label {
  font-size: 13px;
  font-weight: 500;
  color: #606266;
  white-space: nowrap;
}

/* 能力说明：比正文小一号、灰一档，不抢平台的视觉重心 */
.filter-desc {
  font-size: 12.5px;
  color: #8f959e;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.filter-source {
  margin-left: auto;
  font-size: 12px;
  color: #b1b3b8;
  white-space: nowrap;
}

.hotspot-grid {
  display: grid;
  grid-template-columns: 262px 1fr 320px;
  gap: 12px;
  flex: 1;
  min-height: 0;
}

/* 热榜标题右侧的平台标识（只读，平台切换在顶部公共筛选条） */
.rank-platform {
  font-size: 12px;
  color: #8f959e;
  padding: 2px 8px;
  background: #f5f6f7;
  border-radius: 9px;
  white-space: nowrap;
}

.rank-tools {
  display: flex;
  gap: 4px;
  align-items: center;
}

.rank-tools :deep(.el-select) {
  /* 热榜平台切换：放得下「视频号」三个字即可 */
  width: 92px !important;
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
  /* 常驻细边框：赛道之间有个边界，28 个平铺的文字块才不糊成一片。
     1px 一直存在（未选中是浅灰），选中时只换颜色，不会因加边框而抖动布局。 */
  border: 1px solid #e9ebef;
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
  border-color: #d8dce3;
  color: #1f2329;
}

.track-item.active {
  background: #eaf0ff;
  /* 边框跟着文字色走：选中态是「一整块都在强调」，而不是文字蓝、边框浅蓝 */
  border-color: #2b5aed;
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

/* 抖音不支持排序时的内联提示：不抢宽度，也不让工具栏换行 */
.sort-hint {
  font-size: 12px;
  color: #a8abb2;
  white-space: nowrap;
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

/* 「加载更多」行：居中、与卡片留出呼吸位，不抢卡片视觉 */
.works-more {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 18px 0 6px;
}

.works-end {
  font-size: 13px;
  color: #a8abb2;
}

.rank-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  /* overflow-y:auto 会连带把 overflow-x 计算成 auto ——
     指标行宽出几个像素就冒出横向滚动条，这里显式关掉 */
  overflow-x: hidden;
  padding: 10px 0;
}

/* 榜单口径备注：常驻栏底（不随列表滚动），说明「这一栏是什么、不是什么」 */
.rank-notice {
  flex: 0 0 auto;
  margin: 0 14px 10px;
  padding-top: 8px;
  border-top: 1px dashed #eef0f2;
  font-size: 12px;
  line-height: 1.55;
  color: #a8abb2;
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
  align-items: flex-start;
  cursor: pointer;
  transition: background 0.15s;
}

.rank-item:hover {
  background: #f7f8fa;
}

/* 热榜封面：3:4 小图，加载失败落浅灰占位 */
.rank-cover {
  position: relative;
  flex: 0 0 56px;
  width: 56px;
  aspect-ratio: 3 / 4;
  border-radius: 6px;
  overflow: hidden;
  background: #f2f3f5;
}

/**
 * 排名角标：悬浮封面左上角。
 * 独占一列会白吃 30px 横向空间，序号信息量就一个数字，放角标足够。
 */
.rank-no {
  position: absolute;
  left: 0;
  top: 0;
  min-width: 20px;
  height: 18px;
  padding: 0 5px;
  border-radius: 0 0 6px 0;
  background: rgb(0 0 0 / 60%);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  text-align: center;
}

.rank-no.top-1 {
  background: #f53f3f;
}
.rank-no.top-2 {
  background: #ff7d00;
}
.rank-no.top-3 {
  background: #f7ba1e;
  color: #4a3500;
}

.rank-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.rank-cover-ph {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #c0c4cc;
  background: linear-gradient(180deg, #f5f6f8 0%, #eef0f3 100%);
}

.rank-cover-ph .el-icon {
  font-size: 18px;
}

.rank-main {
  min-width: 0;
  flex: 1;
  overflow: hidden;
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
  margin-top: 4px;
  display: flex;
  flex-wrap: nowrap;
  gap: 8px;
  font-size: 13px;
  color: #646a73;
  white-space: nowrap;
  overflow: hidden;
}

.rank-stats span {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  /* 按内容排布，仅在极端长数字时收缩省略，而不是强制等分把「11.6w」截断 */
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 与作品卡片指标同一套图标、同一档灰 */
.rs-icon {
  font-size: 13px;
  color: #a6abb5;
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

/* ────────────────────── 选题详情 ────────────────────── */

.td-title {
  margin: 0 0 10px;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.6;
  color: #1f2329;
  word-break: break-word;
}

.td-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  font-size: 13px;
  color: #8f959e;
  margin-bottom: 10px;
}

.td-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.td-tag {
  padding: 2px 8px;
  border-radius: 4px;
  background: #f2f5ff;
  font-size: 12px;
  color: #2b5aed;
}

.td-label {
  font-size: 13px;
  font-weight: 600;
  color: #1f2329;
  margin-bottom: 6px;
}

.td-script {
  font-size: 14px;
  line-height: 1.8;
  color: #4e5969;
  background: #fafbfc;
  border: 1px solid #eef0f3;
  border-radius: 6px;
  padding: 12px 14px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 320px;
  overflow-y: auto;
}

.td-link {
  margin-top: 12px;
  font-size: 13px;
}

.td-link a {
  color: #2b5aed;
}
</style>
