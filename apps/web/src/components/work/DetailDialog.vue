<script lang="ts">
/**
 * 内容详情弹窗（赛道作品 / 每日热榜共用）的数据形状。
 *
 * 为什么要有站内详情：上游经常不回 workUrl，「打开作品」只能干瞪眼；
 * 详情弹窗把**手上有的数据**（封面/标题/作者/指标/话题）完整摊开，
 * 链接可用时再跳出去，不可用时至少信息不丢。
 */
export interface DetailItem {
  id: string;
  title: string;
  author?: string;
  authorFans?: number;
  coverUrl?: string;
  workUrl?: string;
  topics?: string[];
  publishedAt?: string;
  likeCount?: number;
  commentCount?: number;
  collectCount?: number;
  shareCount?: number;
  viewCount?: number;
  /** 来源标识，用于收藏/解析时还原溯源信息 */
  platform?: string;
  track?: string;
  /** 附加说明，如「每日热榜 · 第 3 名」 */
  extra?: string;
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { formatCount } from '@/utils/format';

const props = defineProps<{
  modelValue: boolean;
  item: DetailItem | null;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void;
  (e: 'open-link', item: DetailItem): void;
  (e: 'collect', item: DetailItem): void;
  (e: 'extract', item: DetailItem): void;
}>();

/** 封面加载失败兜底 */
const imgFailed = ref(false);
watch(
  () => props.item?.id,
  () => {
    imgFailed.value = false;
  },
);

const metrics = computed(() => {
  const it = props.item;
  if (!it) return [];
  const engagement =
    (it.likeCount ?? 0) +
    (it.commentCount ?? 0) +
    (it.collectCount ?? 0) +
    (it.shareCount ?? 0);
  const dash = (n: number | undefined): string =>
    n === undefined || n === null ? '—' : formatCount(n);

  return [
    { label: '点赞', value: dash(it.likeCount), icon: 'Star' },
    { label: '互动', value: formatCount(engagement), icon: 'Histogram' },
    { label: '评论', value: dash(it.commentCount), icon: 'ChatLineRound' },
    { label: '收藏', value: dash(it.collectCount), icon: 'Collection' },
    { label: '分享', value: dash(it.shareCount), icon: 'Share' },
    { label: '浏览', value: dash(it.viewCount), icon: 'View' },
  ];
});

function formatTime(value?: string): string {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString('zh-CN', { hour12: false });
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    width="640px"
    class="detail-dialog"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="dlg-title">内容详情</div>
    </template>

    <div v-if="item" class="detail-body">
      <div class="cover-col">
        <div class="cover">
          <img
            v-if="item.coverUrl && !imgFailed"
            :src="item.coverUrl"
            :alt="item.title"
            @error="imgFailed = true"
          />
          <div v-else class="cover-ph">
            <el-icon><VideoPlay /></el-icon>
            <span>暂无封面</span>
          </div>
        </div>
      </div>

      <div class="info-col">
        <div v-if="item.extra" class="extra">{{ item.extra }}</div>
        <h3 class="title">{{ item.title }}</h3>

        <div class="meta">
          <span v-if="item.author" class="meta-item">{{ item.author }}</span>
          <span v-if="item.authorFans" class="meta-item">
            {{ formatCount(item.authorFans) }} 粉丝
          </span>
          <span v-if="item.publishedAt" class="meta-item">
            {{ formatTime(item.publishedAt) }}
          </span>
        </div>

        <div v-if="item.topics?.length" class="topics">
          <span v-for="t in item.topics" :key="t" class="topic">#{{ t }}</span>
        </div>

        <div class="metrics">
          <div v-for="m in metrics" :key="m.label" class="metric">
            <span class="m-label">
              <el-icon class="m-icon"><component :is="m.icon" /></el-icon>
              {{ m.label }}
            </span>
            <span class="m-value">{{ m.value }}</span>
          </div>
        </div>

        <div v-if="!item.workUrl" class="no-link">
          该内容未提供原始链接（上游未返回），以下为可获取到的全部信息
        </div>
      </div>
    </div>

    <template #footer>
      <el-button
        type="primary"
        :disabled="!item?.workUrl"
        @click="item && emit('open-link', item)"
      >
        打开作品
      </el-button>
      <el-button plain @click="item && emit('collect', item)">
        收藏到选题池
      </el-button>
      <el-button plain @click="item && emit('extract', item)">
        AI解析生成文案
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.dlg-title {
  font-size: 16px;
  font-weight: 600;
  color: #1f2329;
}

.detail-body {
  display: flex;
  gap: 18px;
  min-height: 260px;
  /* 弹窗高度固定，内容区自己滚动：
     标题/话题很长时不让整个弹窗被顶高、带着头尾一起滚 */
  max-height: 58vh;
  overflow-y: auto;
}

.cover-col {
  flex: 0 0 180px;
}

.cover {
  width: 180px;
  aspect-ratio: 3 / 4;
  border-radius: 8px;
  overflow: hidden;
  background: #f2f3f5;
}

.cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cover-ph {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: #c0c4cc;
  background: linear-gradient(180deg, #f5f6f8 0%, #eef0f3 100%);
  font-size: 12px;
}

.cover-ph .el-icon {
  font-size: 26px;
}

.info-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.extra {
  font-size: 12px;
  color: #2b5aed;
  background: #f2f5ff;
  border-radius: 4px;
  padding: 2px 8px;
  align-self: flex-start;
  margin-bottom: 8px;
}

.title {
  margin: 0 0 10px;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.6;
  color: #1f2329;
  /* 详情弹窗展示完整标题：不截断，可换行 */
  word-break: break-word;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 13px;
  color: #8f959e;
  margin-bottom: 10px;
}

.topics {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.topic {
  padding: 2px 8px;
  border-radius: 4px;
  background: #f2f5ff;
  font-size: 12px;
  color: #2b5aed;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.metrics {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px 14px;
  padding: 12px 0;
  border-top: 1px solid #f2f3f5;
  border-bottom: 1px solid #f2f3f5;
}

.metric {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 13px;
}

.m-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #8f959e;
  white-space: nowrap;
}

.m-icon {
  font-size: 13px;
  color: #a6abb5;
}

.m-value {
  color: #1f2329;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.no-link {
  margin-top: 10px;
  font-size: 12px;
  color: #8f959e;
  line-height: 1.6;
}
</style>
