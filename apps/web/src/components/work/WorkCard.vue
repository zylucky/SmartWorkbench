<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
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
  /** 点卡片打开站内详情 */
  (e: 'detail', work: Work): void;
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
    { label: '点赞', value: dash(w.likeCount), icon: 'Star' },
    { label: '互动', value: formatCount(engagement), icon: 'Histogram' },
    { label: '评论', value: dash(w.commentCount), icon: 'ChatLineRound' },
    { label: '收藏', value: dash(w.collectCount), icon: 'Collection' },
    { label: '分享', value: dash(w.shareCount), icon: 'Share' },
    { label: '浏览', value: dash(w.viewCount), icon: 'View' },
  ];
});

/** 封面加载失败（外链防盗链/失效很常见），落到占位图而不是浏览器碎图标 */
const imgFailed = ref(false);

function onImgError(): void {
  imgFailed.value = true;
}

const showPlaceholder = computed(() => !props.work.coverUrl || imgFailed.value);

function openWork(): void {
  if (props.work.workUrl) {
    window.open(props.work.workUrl, '_blank', 'noopener');
    return;
  }
  // 上游没回链接时不能「点了没反应」，明确告知原因
  ElMessage.info('该作品未提供可打开的链接（上游未返回地址）');
}
</script>

<template>
  <article class="work-card" @click="$emit('detail', work)">
    <div class="cover">
      <img
        v-if="!showPlaceholder"
        :src="work.coverUrl"
        :alt="work.title"
        loading="lazy"
        @error="onImgError"
      />
      <div v-else class="cover-placeholder">
        <el-icon><VideoPlay /></el-icon>
        <span class="placeholder-text">暂无封面</span>
      </div>

      <!-- 来源/作者：悬浮在封面左上角，不占正文空间 -->
      <span v-if="work.author" class="cover-author">{{ work.author }}</span>
      <span class="badge">视频</span>
    </div>

    <div class="body">
      <h3 class="title">{{ work.title }}</h3>

      <div v-if="work.topics.length" class="topics">
        <span v-for="t in work.topics" :key="t" class="topic">#{{ t }}</span>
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

      <!-- 操作区推到底部：标签数量不同的卡片底部也不留空 -->
      <div class="footer">
        <div class="actions">
          <el-button size="small" text @click.stop="openWork"
            >打开作品</el-button
          >
          <el-button size="small" plain @click.stop="$emit('collect', work)">
            收藏
          </el-button>
          <el-button
            size="small"
            type="primary"
            plain
            @click.stop="$emit('extract', work)"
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
  cursor: pointer;
  display: flex;
  flex-direction: column;
  height: 100%;
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
  overflow: hidden;
  transition: box-shadow 0.15s;
}

.work-card:hover {
  box-shadow: 0 2px 10px rgb(0 0 0 / 8%);
}

/**
 * 封面定死 16:10。
 *
 * 图片必须绝对定位脱离文档流 —— 竖版封面的固有高度会通过
 * flex 子项的 min-height:auto 撑破 aspect-ratio，把整行卡片拉到 950px 高。
 */
.cover {
  position: relative;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  background: #f2f3f5;
  flex: 0 0 auto;
  min-height: 0;
}

.cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

/* 封面占位：浅灰渐变底 + 图标 + 文字，替代浏览器碎图标 */
.cover-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: #c0c4cc;
  background: linear-gradient(180deg, #f5f6f8 0%, #eef0f3 100%);
}

.cover-placeholder .el-icon {
  font-size: 28px;
}

.placeholder-text {
  font-size: 12px;
}

.cover-author {
  position: absolute;
  left: 10px;
  top: 10px;
  max-width: calc(100% - 20px);
  padding: 2px 8px;
  border-radius: 4px;
  background: rgb(0 0 0 / 55%);
  color: #fff;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.badge {
  position: absolute;
  left: 10px;
  bottom: 10px;
  padding: 2px 8px;
  border-radius: 4px;
  background: rgb(0 0 0 / 55%);
  color: #fff;
  font-size: 12px;
}

.body {
  display: flex;
  flex-direction: column;
  flex: 1;
  padding: 16px 18px 18px;
}

.title {
  margin: 0 0 10px;
  font-size: 15px;
  font-weight: 500;
  line-height: 1.55;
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
  margin-bottom: 12px;
}

/* 话题做成浅色胶囊：比裸文字更像「标签」，也降低文字密度 */
.topic {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 8px;
  border-radius: 4px;
  background: #f2f5ff;
  font-size: 12px;
  color: #2b5aed;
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
  min-width: 0;
  font-size: 13px;
}

.m-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #8f959e;
  min-width: 0;
  /* 指标名不再换行：短标签（互动）后整列刚好放得下 */
  white-space: nowrap;
}

.m-icon {
  flex: 0 0 auto;
  font-size: 13px;
  color: #a6abb5;
}

.m-value {
  color: #1f2329;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

/* 操作区吸底：话题标签多少不一也不会把按钮顶出空白 */
.footer {
  margin-top: auto;
  padding-top: 14px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

.actions {
  flex: 0 0 auto;
}
</style>
