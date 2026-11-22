<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useHotspotStore } from '@/stores/hotspot';
import { toastError } from '@/api/client';
import { formatCount } from '@/utils/format';
import WorkCard from '@/components/work/WorkCard.vue';
import ExtractDialog from '@/components/work/ExtractDialog.vue';
import type { Work } from '@shuzi/contracts';

/**
 * 热点追踪 —— 三栏布局，还原原型第一屏。
 *
 *   左：赛道树（5 组 28 赛道）
 *   中：作品卡片（6 项指标 + 话题标签）
 *   右：每日热榜（榜单日期 + 排名）
 */
const store = useHotspotStore();

const dialogVisible = ref(false);
const dialogWork = ref<Work | null>(null);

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
</script>

<template>
  <div class="hotspot-page">
    <!-- 左栏：赛道树 -->
    <aside class="col-tracks">
      <div class="col-title">赛道</div>
      <div class="track-groups">
        <div v-for="g in store.trackGroups" :key="g.group" class="track-group">
          <div class="group-name">{{ g.group }}</div>
          <button
            v-for="item in g.items"
            :key="item.label"
            class="track-item"
            :class="{ active: store.currentTrack === item.label }"
            @click="store.selectTrack(item.label)"
          >
            {{ item.label }}
          </button>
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
          size="small"
          style="width: 220px"
          @keyup.enter="store.loadWorks()"
          @clear="store.loadWorks()"
        />
        <el-radio-group
          :model-value="store.sort"
          size="small"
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
          />
        </div>
      </div>
    </section>

    <!-- 右栏：每日热榜 -->
    <aside class="col-rank">
      <div class="col-title">
        每日热榜
        <div class="rank-tools">
          <el-select
            :model-value="store.rankPlatform"
            size="small"
            style="width: 78px"
            @update:model-value="store.setRankPlatform($event as string)"
          >
            <el-option label="抖音" value="douyin" />
            <el-option label="视频号" value="shipinhao" />
          </el-select>
          <el-select
            v-model="store.rankDate"
            size="small"
            placeholder="榜单日期"
            style="width: 104px"
            @change="store.setRankDate($event as string)"
          >
            <el-option label="最新" value="" />
          </el-select>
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
  </div>
</template>

<style scoped>
.hotspot-page {
  display: grid;
  grid-template-columns: 200px 1fr 280px;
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
  height: 40px;
  flex: 0 0 40px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 12px;
  font-size: 13px;
  font-weight: 600;
  color: #1f2329;
  border-bottom: 1px solid #f0f1f2;
}

.rank-tools {
  display: flex;
  gap: 6px;
  align-items: center;
}

.track-groups {
  flex: 1;
  overflow-y: auto;
  padding: 6px 0 12px;
}

.group-name {
  padding: 8px 12px 4px;
  font-size: 11px;
  color: #8f959e;
}

.track-item {
  display: block;
  width: 100%;
  text-align: left;
  padding: 7px 12px 7px 20px;
  border: none;
  background: transparent;
  font-size: 13px;
  color: #646a73;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s;
}

.track-item:hover {
  background: #f7f8fa;
  color: #1f2329;
}

.track-item.active {
  background: #eaf0ff;
  color: #2b5aed;
  font-weight: 500;
}

.col-toolbar {
  height: 40px;
  flex: 0 0 40px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 12px;
  border-bottom: 1px solid #f0f1f2;
}

.total {
  margin-left: auto;
  font-size: 12px;
  color: #8f959e;
}

.works-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
}

.works-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}

.rank-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 0;
}

.rank-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.rank-item {
  display: flex;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid #f7f8fa;
}

.rank-no {
  flex: 0 0 18px;
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  color: #8f959e;
  line-height: 18px;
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
  font-size: 13px;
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
  font-size: 11px;
  color: #8f959e;
}

.rank-stats {
  margin-top: 3px;
  display: flex;
  gap: 10px;
  font-size: 11px;
  color: #646a73;
}
</style>
