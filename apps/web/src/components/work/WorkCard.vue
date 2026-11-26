<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { CopyDocument, Link } from '@element-plus/icons-vue';
import { formatCount } from '@/utils/format';
import { copyText } from '@/utils/clipboard';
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
 * 互动指标 —— **上游给了才展示**。
 *
 * 两个平台的作品流都不返回收藏数和浏览数，早期用 default(0) 兜底会显示
 * 「收藏 0」「浏览 0」，看起来像真实数据。现在契约里统一留 undefined，
 * 这里直接跳过没有的项（真实为 0 的仍会显示 0）。
 *
 * 「互动」是派生值（点赞+评论+收藏+分享），只要有任一原始指标就展示，
 * 缺的按 0 计入。
 */
const metrics = computed(() => {
  const w = props.work;
  const parts = [w.likeCount, w.commentCount, w.collectCount, w.shareCount];
  const hasAny = parts.some((n) => n !== undefined && n !== null);

  const out: Array<{ label: string; value: string; icon: string }> = [];
  const push = (label: string, icon: string, n?: number): void => {
    if (n === undefined || n === null) return;
    out.push({ label, icon, value: formatCount(n) });
  };

  push('点赞', 'Star', w.likeCount);
  if (hasAny) {
    const engagement = parts.reduce<number>((sum, n) => sum + (n ?? 0), 0);
    out.push({
      label: '互动',
      icon: 'Histogram',
      value: formatCount(engagement),
    });
  }
  push('评论', 'ChatLineRound', w.commentCount);
  push('收藏', 'Collection', w.collectCount);
  push('分享', 'Share', w.shareCount);
  push('浏览', 'View', w.viewCount);

  return out;
});

/** 封面加载失败（外链防盗链/失效很常见），落到占位图而不是浏览器碎图标 */
const imgFailed = ref(false);

function onImgError(): void {
  imgFailed.value = true;
}

const showPlaceholder = computed(() => !props.work.coverUrl || imgFailed.value);

/**
 * 有没有可打开的作品链接。
 *
 * 抖音：后端用 aweme_id 拼 `douyin.com/video/{id}`，能开；
 * 视频号：微信侧没有公开 web 播放页（channels 接口一律「非法请求」），没有链接。
 */
const hasLink = computed(() => {
  const u = props.work.workUrl;
  return !!u && /^https?:\/\//i.test(u);
});

/** 有链接用「外链」图标，没有链接（视频号）用「复制」图标，一眼看出点下去会发生什么 */
const openIcon = computed(() => (hasLink.value ? Link : CopyDocument));

async function openWork(): Promise<void> {
  const url = props.work.workUrl;
  // 防御：脏数据（占位文案/相对路径）会被浏览器按 localhost 解析，
  // 表现为「跳到 localhost 又弹回热点首页」。只放行真链接。
  if (hasLink.value && url) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  // 视频号没有可打开地址：退化为复制标题，用户粘到视频号搜索即可定位作品
  const title = props.work.title?.trim();
  if (!title) {
    ElMessage.info('该作品没有标题，无法复制');
    return;
  }
  const ok = await copyText(title);
  ElMessage[ok ? 'success' : 'info'](
    ok
      ? '已复制标题，粘贴到视频号搜索即可找到该作品'
      : '该作品没有可打开的链接，请手动选中标题复制',
  );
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
          <!-- 第一动作：描边主色 + 图标，和「收藏」的灰框区分开；
               但不用实心蓝——实心留给真正的核心动作「AI解析生成文案」 -->
          <el-button
            size="small"
            class="btn-open"
            :icon="openIcon"
            @click.stop="openWork"
          >
            {{ hasLink ? '打开作品' : '复制标题' }}
          </el-button>
          <el-button size="small" plain @click.stop="$emit('collect', work)">
            收藏
          </el-button>
          <el-button
            size="small"
            type="primary"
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
  /* 指标项数不固定（上游只返回点赞/评论/分享时是 4 项，
     全返回才是 6 项），用 auto-fit 让它自己排均衡的列数，
     避免「3 列 + 第二行孤零零 1 项」的参差。 */
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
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

/**
 * 「打开作品 / 复制标题」：描边主色按钮（白底 + 蓝框 + 蓝字 + 图标）。
 *
 * 卡片底部三档层级：
 *   实心蓝（AI解析生成文案，核心动作）> 描边蓝（打开作品）> 灰框（收藏）
 * 所以这里**不加底色**，否则会和实心主按钮抢视觉重心。
 *
 * 用 Element Plus 的按钮 CSS 变量覆盖，而不是直接写 color/border ——
 * `.el-button--default:hover` 的特异性比单个 class 高，直写会被压掉，
 * 表现就是「悬停时又变回灰框」。
 */
.btn-open {
  --el-button-text-color: #2b5aed;
  --el-button-bg-color: #ffffff;
  --el-button-border-color: #c9d7fc;
  --el-button-hover-text-color: #1f47c9;
  --el-button-hover-bg-color: #f2f6ff;
  --el-button-hover-border-color: #2b5aed;
  --el-button-active-text-color: #1f47c9;
  --el-button-active-bg-color: #e6eeff;
  --el-button-active-border-color: #1f47c9;
}
</style>
