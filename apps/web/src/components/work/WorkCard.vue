<script setup lang="ts">
import { computed } from 'vue';
import { formatCount } from '@/utils/format';
import type { Work } from '@shuzi/contracts';

/**
 * 作品卡片。
 *
 * 六项指标：点赞 / 互动量 / 评论 · 收藏 / 分享 / 浏览
 * 话题标签、打开作品、AI解析生成文案
 */
const props = defineProps<{
  work: Work;
}>();

defineEmits<{
  (e: 'extract', work: Work): void;
  /** 收藏到选题池 */
  (e: 'collect', work: Work): void;
}>();

/**
 * 六项指标。
 *
 * 注意「互动量」是**各项互动之和**（点赞+评论+收藏+分享），
 * 不是评论数 —— 早前误用了 commentCount，导致「互动量」和「评论」显示同一个数。
 *
 * 「浏览」很多平台不返回，为 0 时显示「—」而不是「0」，
 * 避免用户误以为数据确实是 0。
 */
const metrics = computed(() => {
  const w = props.work;
  const engagement =
    (w.likeCount ?? 0) +
    (w.commentCount ?? 0) +
    (w.collectCount ?? 0) +
    (w.shareCount ?? 0);

  const dash = (n: number | undefined): string =>
    n === undefined || n === null ? '—' : formatCount(n);

  return [
    { label: '点赞', value: dash(w.likeCount) },
    { label: '互动量', value: formatCount(engagement) },
    { label: '评论', value: dash(w.commentCount) },
    { label: '收藏', value: dash(w.collectCount) },
    { label: '分享', value: dash(w.shareCount) },
    { label: '浏览', value: dash(w.viewCount) },
  ];
});

function openWork(): void {
  if (props.work.workUrl) {
    window.open(props.work.workUrl, '_blank', 'noopener');
  }
}
</script>

<template>
  <article class="work-card">
    <div class="cover">
      <img
        v-if="work.coverUrl"
        :src="work.coverUrl"
        :alt="work.title"
        loading="lazy"
      />
      <div v-else class="cover-placeholder">
        <el-icon><VideoCamera /></el-icon>
      </div>
      <span class="badge">视频</span>
    </div>

    <div class="body">
      <h3 class="title">{{ work.title }}</h3>

      <div v-if="work.topics.length" class="topics">
        <span v-for="t in work.topics" :key="t" class="topic">#{{ t }}</span>
      </div>

      <div class="metrics">
        <div v-for="m in metrics" :key="m.label" class="metric">
          <span class="m-label">{{ m.label }}</span>
          <span class="m-value">{{ m.value }}</span>
        </div>
      </div>

      <div class="footer">
        <span class="author">{{ work.author }}</span>
        <div class="actions">
          <el-button size="small" text @click="openWork">打开作品</el-button>
          <el-button size="small" plain @click="$emit('collect', work)">
            收藏
          </el-button>
          <el-button
            size="small"
            type="primary"
            plain
            @click="$emit('extract', work)"
          >
            AI解析生成文案
          </el-button>
        </div>
      </div>
    </div>
  </article>
</template>

<style scoped>
.work-card {
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
  overflow: hidden;
  transition: box-shadow 0.15s;
}

.work-card:hover {
  box-shadow: 0 2px 10px rgb(0 0 0 / 8%);
}

.cover {
  position: relative;
  aspect-ratio: 16 / 10;
  background: #f2f3f5;
}

.cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cover-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #c9cdd4;
  font-size: 28px;
}

.badge {
  position: absolute;
  left: 8px;
  bottom: 8px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgb(0 0 0 / 55%);
  color: #fff;
  font-size: 11px;
}

.body {
  padding: 10px 12px 12px;
}

.title {
  margin: 0 0 6px;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.45;
  color: #1f2329;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.topics {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

.topic {
  font-size: 11px;
  color: #2b5aed;
}

.metrics {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px 8px;
  padding: 8px 0;
  border-top: 1px solid #f7f8fa;
  border-bottom: 1px solid #f7f8fa;
}

.metric {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
}

.m-label {
  color: #8f959e;
}

.m-value {
  color: #1f2329;
  font-weight: 500;
}

.footer {
  margin-top: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.author {
  font-size: 12px;
  color: #646a73;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actions {
  flex: 0 0 auto;
}
</style>
