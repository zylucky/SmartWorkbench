<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  composeJobDownloadUrl,
  composeJobVideoUrl,
  fetchComposeJobs,
  fetchFfmpegStatus,
  fetchMaterialScenes,
  fetchPublishes,
  fetchPublishPlatforms,
  fetchQueueStats,
  matchMaterials,
  publishJob,
  type FfmpegStatus,
  type MaterialScene,
  type PublishPlatformInfo,
  type QueueStats,
} from '@/api/compose';
import { toastError } from '@/api/client';
import {
  formatCost,
  formatCount,
  formatDuration,
  formatRelativeTime,
} from '@/utils/format';
import type {
  ComposeJob,
  ComposeJobStatusFilter,
  PublishPlatform,
  PublishRecord,
  RunStatus,
} from '@shuzi/contracts';

/**
 * 成片 —— 合成环境状态 + 素材库 + 队列状态 + 任务列表。
 *
 * 任务列表读 `render_jobs` 表，与「一站式生成」跑到队列里的是同一份记录，
 * 所以生成完回到这一页就能看到产物。
 */
const ffmpeg = ref<FfmpegStatus | null>(null);
const scenes = ref<MaterialScene[]>([]);
const materialTotal = ref(0);
const queue = ref<QueueStats | null>(null);
const loading = ref(false);

const matchKeyword = ref('');
const matchResult = ref<Awaited<ReturnType<typeof matchMaterials>> | null>(
  null,
);
const matching = ref(false);

/* ────────────────────── 任务列表 ────────────────────── */

const jobs = ref<ComposeJob[]>([]);
const jobTotal = ref(0);
const jobPage = ref(1);
const jobPageSize = ref(8);
const jobStatus = ref<ComposeJobStatusFilter>('all');
const jobsLoading = ref(false);

const playJob = ref<ComposeJob | null>(null);
const playVisible = ref(false);

const STATUS_LABEL: Record<RunStatus, string> = {
  pending: '排队中',
  running: '执行中',
  success: '已完成',
  partial: '部分降级',
  failed: '失败',
};

const STATUS_TYPE: Record<
  RunStatus,
  'info' | 'warning' | 'success' | 'danger'
> = {
  pending: 'info',
  running: 'warning',
  success: 'success',
  partial: 'warning',
  failed: 'danger',
};

/** 有任务在跑时开轮询，全部结束就停 —— 不能一直空转 */
const hasActiveJob = computed(() =>
  jobs.value.some((j) => j.status === 'pending' || j.status === 'running'),
);

/* ────────────────────── 分发 ────────────────────── */

const publishVisible = ref(false);
const publishTarget = ref<ComposeJob | null>(null);
const platformInfos = ref<PublishPlatformInfo[]>([]);
const publishForm = ref<{
  platforms: PublishPlatform[];
  title: string;
  description: string;
  tagsText: string;
}>({ platforms: [], title: '', description: '', tagsText: '' });
const publishRecords = ref<PublishRecord[]>([]);
const publishing = ref(false);
const publishLoading = ref(false);

let pollTimer: ReturnType<typeof setTimeout> | undefined;

onMounted(async () => {
  await loadAll();
  await loadJobs();
  // 平台矩阵只用来渲染弹窗里的勾选项，失败不影响主流程
  platformInfos.value = await fetchPublishPlatforms().catch(() => []);
});

onUnmounted(() => {
  if (pollTimer) clearTimeout(pollTimer);
});

async function loadAll(): Promise<void> {
  loading.value = true;
  try {
    const [ff, sc, q] = await Promise.all([
      fetchFfmpegStatus(),
      fetchMaterialScenes(),
      fetchQueueStats().catch(() => null),
    ]);
    ffmpeg.value = ff;
    scenes.value = sc.scenes;
    materialTotal.value = sc.total;
    queue.value = q;
  } catch (e) {
    toastError(e);
  } finally {
    loading.value = false;
  }
}

async function loadJobs(): Promise<void> {
  jobsLoading.value = true;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = undefined;
  }
  try {
    const res = await fetchComposeJobs({
      status: jobStatus.value,
      page: jobPage.value,
      pageSize: jobPageSize.value,
    });
    jobs.value = res.items;
    jobTotal.value = res.pagination.total;

    // 还有在跑的任务 → 3 秒后再拉一次，让状态自动往前走
    if (hasActiveJob.value) {
      pollTimer = setTimeout(() => void loadJobs(), 3000);
    }
  } catch (e) {
    toastError(e);
    jobs.value = [];
    jobTotal.value = 0;
  } finally {
    jobsLoading.value = false;
  }
}

function onJobStatusChange(): void {
  jobPage.value = 1;
  void loadJobs();
}

function onJobPageChange(page: number): void {
  jobPage.value = page;
  void loadJobs();
}

function onPlay(job: ComposeJob): void {
  playJob.value = job;
  playVisible.value = true;
}

async function onPublish(job: ComposeJob): Promise<void> {
  publishTarget.value = job;
  publishVisible.value = true;
  publishing.value = false;
  // 默认勾选支持自动发布的平台，其余的让用户按需勾
  publishForm.value = {
    platforms: platformInfos.value
      .filter((p) => p.autoPublish)
      .map((p) => p.platform),
    title: job.title,
    description: job.script ?? '',
    tagsText: '',
  };
  await loadPublishRecords(job.id);
}

/** 拉发布记录。有 pending/running 时继续轮询 */
async function loadPublishRecords(renderJobId?: string): Promise<void> {
  const id = renderJobId ?? publishTarget.value?.id;
  if (!id) return;
  publishLoading.value = true;
  try {
    const res = await fetchPublishes(id);
    publishRecords.value = res.items;
    const active = res.items.some(
      (r) => r.status === 'pending' || r.status === 'running',
    );
    if (active && publishVisible.value) {
      setTimeout(() => void loadPublishRecords(id), 3000);
    }
  } catch (e) {
    toastError(e);
  } finally {
    publishLoading.value = false;
  }
}

/** 勾选/取消某个平台 */
function onTogglePlatform(platform: PublishPlatform, checked: unknown): void {
  const list = publishForm.value.platforms;
  if (checked) {
    if (!list.includes(platform)) list.push(platform);
  } else {
    publishForm.value.platforms = list.filter((p) => p !== platform);
  }
}

/** 提交发布 */
async function onSubmitPublish(): Promise<void> {
  const job = publishTarget.value;
  if (!job) return;
  if (publishForm.value.platforms.length === 0) {
    ElMessage.warning('请至少选择一个平台');
    return;
  }
  publishing.value = true;
  try {
    await publishJob(job.id, {
      platforms: publishForm.value.platforms,
      title: publishForm.value.title.trim() || job.title,
      description: publishForm.value.description,
      tags: publishForm.value.tagsText
        .split(/[,，\s]+/)
        .map((t) => t.replace(/^#/, '').trim())
        .filter(Boolean),
    });
    ElMessage.success('已提交发布任务');
    await loadPublishRecords(job.id);
  } catch (e) {
    toastError(e);
  } finally {
    publishing.value = false;
  }
}

function onDownload(job: ComposeJob): void {
  // 让浏览器自己处理 Content-Disposition，文件名由后端给（含任务标题）
  window.open(composeJobDownloadUrl(job.id), '_blank');
}

async function onMatch(): Promise<void> {
  matching.value = true;
  try {
    matchResult.value = await matchMaterials(matchKeyword.value, 6);
  } catch (e) {
    toastError(e);
  } finally {
    matching.value = false;
  }
}
</script>

<template>
  <div v-loading="loading" class="compose-page">
    <!-- 环境自检 -->
    <section class="cards">
      <div class="stat-card">
        <div class="stat-label">FFmpeg</div>
        <!-- 未安装是中性状态（不是错误），用 warning 而非 danger -->
        <div class="stat-value" :class="ffmpeg?.ok ? 'ok' : 'idle'">
          {{ ffmpeg?.ok ? '可用' : '未安装' }}
        </div>
        <div class="stat-note">{{ ffmpeg?.detail }}</div>
      </div>

      <div class="stat-card">
        <div class="stat-label">素材库</div>
        <div class="stat-value">{{ materialTotal }}</div>
        <div class="stat-note">
          {{ scenes.length }} 个场景 ·
          {{ ffmpeg?.materialRoot ?? 'storage/materials' }}
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-label">渲染队列</div>
        <div class="stat-value">
          {{ queue?.counts?.waiting ?? 0 }}
          <span class="unit">等待</span>
        </div>
        <div class="stat-note">
          运行 {{ queue?.counts?.active ?? 0 }} · 完成
          {{ queue?.counts?.completed ?? 0 }} · 失败
          {{ queue?.counts?.failed ?? 0 }}
        </div>
      </div>
    </section>

    <!-- FFmpeg 缺失提示：给出可操作的安装指引 -->
    <el-alert
      v-if="ffmpeg && !ffmpeg.ok"
      type="warning"
      :closable="false"
      show-icon
      title="未检测到 FFmpeg，成片功能不可用"
    >
      <div class="ffmpeg-guide">
        <div>
          <strong>Windows</strong>：下载
          <a
            href="https://www.gyan.dev/ffmpeg/builds/"
            target="_blank"
            rel="noopener"
          >
            gyan.dev/ffmpeg/builds
          </a>
          解压后把 <code>bin</code> 目录加入系统 PATH
        </div>
        <div><strong>macOS</strong>：<code>brew install ffmpeg</code></div>
        <div><strong>Linux</strong>：<code>apt install ffmpeg</code></div>
        <div class="ffmpeg-note">
          或在 .env 里配置 <code>FFMPEG_PATH</code> /
          <code>FFPROBE_PATH</code> 指向可执行文件
        </div>
      </div>
    </el-alert>

    <div class="panels">
      <!-- 素材检索 -->
      <section class="panel">
        <div class="panel-title">素材检索</div>
        <div class="toolbar">
          <el-input
            v-model="matchKeyword"
            placeholder="输入关键词，从素材库匹配画面"
            clearable
            size="small"
            style="width: 240px"
            @keyup.enter="onMatch"
          />
          <el-button
            size="small"
            type="primary"
            :loading="matching"
            @click="onMatch"
          >
            匹配
          </el-button>
        </div>

        <div v-if="matchResult" class="match-result">
          <div class="match-count">匹配到 {{ matchResult.count }} 个素材</div>
          <el-empty
            v-if="matchResult.count === 0"
            description="素材库为空或无匹配。请在「服务配置」里检查素材库目录。"
            :image-size="60"
          />
          <div v-else class="match-list">
            <div
              v-for="(a, i) in matchResult.assets"
              :key="i"
              class="match-item"
            >
              <el-icon class="m-icon">
                <component
                  :is="a.kind === 'video' ? 'VideoCamera' : 'Picture'"
                />
              </el-icon>
              <span class="m-name">{{ a.name }}</span>
              <el-tag size="small" effect="plain">{{ a.scene }}</el-tag>
              <span class="m-size"
                >{{ formatCount(a.sizeBytes / 1024) }} KB</span
              >
            </div>
          </div>
        </div>
        <el-empty
          v-else
          description="输入关键词测试素材匹配效果"
          :image-size="60"
        />
      </section>

      <!-- 任务列表 -->
      <section class="panel jobs-panel">
        <div class="panel-head">
          <div class="panel-title">成片任务</div>
          <div class="panel-actions">
            <el-radio-group
              v-model="jobStatus"
              size="small"
              @change="onJobStatusChange"
            >
              <el-radio-button value="all">全部</el-radio-button>
              <el-radio-button value="success">已完成</el-radio-button>
              <el-radio-button value="running">执行中</el-radio-button>
              <el-radio-button value="failed">失败</el-radio-button>
            </el-radio-group>
            <el-button size="small" text @click="loadJobs">刷新</el-button>
          </div>
        </div>

        <div v-loading="jobsLoading" class="job-list">
          <el-empty
            v-if="!jobsLoading && jobs.length === 0"
            description="暂无成片任务。到「一站式生成」跑一条管线试试。"
            :image-size="80"
          />

          <div v-for="job in jobs" :key="job.id" class="job-item">
            <div class="job-main">
              <div class="job-title-row">
                <el-tag
                  :type="STATUS_TYPE[job.status]"
                  size="small"
                  :effect="job.status === 'success' ? 'plain' : 'dark'"
                >
                  {{ STATUS_LABEL[job.status] }}
                </el-tag>
                <span class="job-title" :title="job.title">{{
                  job.title
                }}</span>
              </div>
              <div class="job-meta">
                <span v-if="job.durationSec">
                  时长 {{ job.durationSec.toFixed(1) }}s
                </span>
                <span v-if="job.durationMs">
                  耗时 {{ formatDuration(job.durationMs) }}
                </span>
                <span v-if="job.cost !== undefined">{{
                  formatCost(job.cost)
                }}</span>
                <span>{{ formatRelativeTime(job.createdAt) }}</span>
                <span v-if="job.attempts > 1"
                  >第 {{ job.attempts }} 次尝试</span
                >
              </div>
              <div v-if="job.errorMessage" class="job-error">
                {{ job.errorMessage }}
              </div>
            </div>

            <div class="job-actions">
              <template v-if="job.status === 'success'">
                <el-button
                  size="small"
                  type="primary"
                  plain
                  @click="onPlay(job)"
                >
                  播放
                </el-button>
                <el-button size="small" plain @click="onDownload(job)">
                  下载
                </el-button>
                <el-button size="small" plain @click="onPublish(job)">
                  发布
                </el-button>
              </template>
              <span v-else-if="job.status === 'failed'" class="job-fail-hint">
                见上方原因
              </span>
              <span v-else class="job-wait-hint">处理中…</span>
            </div>
          </div>
        </div>

        <el-pagination
          v-if="jobTotal > jobPageSize"
          class="job-pager"
          layout="prev, pager, next"
          :current-page="jobPage"
          :page-size="jobPageSize"
          :total="jobTotal"
          small
          background
          @current-change="onJobPageChange"
        />
      </section>
    </div>

    <!-- 播放弹窗。destroy-on-close 保证关闭即停止加载，不留后台播放 -->
    <el-dialog
      v-model="playVisible"
      :title="playJob?.title ?? '成片预览'"
      width="560px"
      destroy-on-close
      append-to-body
    >
      <video
        v-if="playJob"
        class="job-player"
        :src="composeJobVideoUrl(playJob.id)"
        controls
        autoplay
        playsinline
      />
      <div v-if="playJob" class="player-meta">
        <span v-if="playJob.durationSec"
          >时长 {{ playJob.durationSec.toFixed(1) }}s</span
        >
        <span v-if="playJob.cost !== undefined">{{
          formatCost(playJob.cost)
        }}</span>
        <span>{{ formatRelativeTime(playJob.createdAt) }}</span>
      </div>
    </el-dialog>

    <!-- 分发弹窗 -->
    <el-dialog
      v-model="publishVisible"
      title="发布到平台"
      width="620px"
      append-to-body
    >
      <div class="pub-target">
        成片：<strong>{{ publishTarget?.title }}</strong>
      </div>

      <el-form label-position="top" size="small" class="pub-form">
        <el-form-item label="发布平台">
          <div class="pub-platforms">
            <label
              v-for="p in platformInfos"
              :key="p.platform"
              class="pub-platform"
              :class="{ active: publishForm.platforms.includes(p.platform) }"
            >
              <el-checkbox
                :model-value="publishForm.platforms.includes(p.platform)"
                @change="onTogglePlatform(p.platform, $event)"
              />
              <span class="pub-platform-name">{{ p.label }}</span>
              <el-tag
                size="small"
                :type="p.autoPublish ? 'success' : 'info'"
                effect="plain"
              >
                {{ p.autoPublish ? '自动发布' : '导出包' }}
              </el-tag>
            </label>
          </div>
          <div class="pub-hint">
            标「导出包」的平台没有公开投稿 API，会生成含文案的发布包供手动上传
          </div>
        </el-form-item>

        <el-form-item label="标题">
          <el-input
            v-model="publishForm.title"
            maxlength="100"
            show-word-limit
          />
        </el-form-item>

        <el-form-item label="简介">
          <el-input
            v-model="publishForm.description"
            type="textarea"
            :rows="3"
            placeholder="可选"
          />
        </el-form-item>

        <el-form-item label="话题标签">
          <el-input
            v-model="publishForm.tagsText"
            placeholder="用逗号或空格分隔，不带 #"
          />
        </el-form-item>
      </el-form>

      <div class="pub-actions">
        <el-button
          type="primary"
          size="small"
          :loading="publishing"
          @click="onSubmitPublish"
        >
          发起发布
        </el-button>
        <el-button size="small" text @click="loadPublishRecords()">
          刷新记录
        </el-button>
      </div>

      <div v-loading="publishLoading" class="pub-records">
        <div class="pub-records-title">发布记录</div>
        <el-empty
          v-if="publishRecords.length === 0 && !publishLoading"
          description="还没有发布记录"
          :image-size="50"
        />
        <div v-for="r in publishRecords" :key="r.id" class="pub-record">
          <el-tag
            :type="STATUS_TYPE[r.status]"
            size="small"
            :effect="r.status === 'success' ? 'plain' : 'dark'"
          >
            {{ STATUS_LABEL[r.status] }}
          </el-tag>
          <span class="pub-record-platform">{{ r.platformLabel }}</span>
          <span class="pub-record-mode">{{
            r.mode === 'auto' ? '自动发布' : '导出包'
          }}</span>
          <a
            v-if="r.url"
            class="pub-record-link"
            :href="r.url"
            target="_blank"
            rel="noopener"
            >查看作品</a
          >
          <span
            v-if="r.exportPath"
            class="pub-record-path"
            :title="r.exportPath"
          >
            {{ r.exportPath }}
          </span>
          <span v-if="r.errorMessage" class="pub-record-error">
            {{ r.errorMessage }}
          </span>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.compose-page {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 12px;
}

.stat-card {
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
  padding: 14px 16px;
}

.stat-label {
  font-size: 14px;
  color: #8f959e;
}

.stat-value {
  margin-top: 4px;
  font-size: 22px;
  font-weight: 600;
  color: #1f2329;
  line-height: 1.3;
}

.stat-value.ok {
  color: #00b42a;
}

/* 未安装：中性提示色，不用告警红 —— 未装 FFmpeg 不代表出错 */
.stat-value.idle {
  color: #8f959e;
}

.unit {
  font-size: 14px;
  font-weight: 400;
  color: #8f959e;
  margin-left: 2px;
}

.stat-note {
  margin-top: 4px;
  font-size: 13px;
  color: #8f959e;
  line-height: 1.5;
  word-break: break-all;
}

.panels {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  align-items: start;
}

.panel {
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
  padding: 14px;
}

.panel-title {
  font-size: 15px;
  font-weight: 600;
  color: #1f2329;
  margin-bottom: 10px;
}

.toolbar {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.match-result {
  margin-top: 4px;
}

.match-count {
  font-size: 14px;
  color: #646a73;
  margin-bottom: 8px;
}

.match-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.match-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  background: #f7f8fa;
  border-radius: 4px;
  font-size: 14px;
}

.m-icon {
  color: #8f959e;
}

.m-name {
  flex: 1;
  min-width: 0;
  color: #1f2329;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.m-size {
  color: #8f959e;
  flex: 0 0 auto;
}

.ffmpeg-guide {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 14px;
  line-height: 1.7;
}

.ffmpeg-guide code {
  padding: 1px 5px;
  border-radius: 3px;
  background: rgb(0 0 0 / 6%);
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 13px;
}

.ffmpeg-guide a {
  color: var(--sw-primary, #2b5aed);
}

.ffmpeg-note {
  margin-top: 2px;
  color: #8f959e;
}

/* ────────────────────── 成片任务 ────────────────────── */

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  /* 筛选条窄屏会挤，允许换行但保持两端对齐 */
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.panel-head .panel-title {
  margin-bottom: 0;
}

.panel-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.job-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* 加载态要有最小高度，否则 v-loading 的遮罩会塌成一条线 */
  min-height: 120px;
}

.job-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid #eef0f3;
  border-radius: 6px;
  background: #fafbfc;
  transition: border-color 0.15s;
}

.job-item:hover {
  border-color: #d6dae0;
}

.job-main {
  min-width: 0;
  flex: 1 1 auto;
}

.job-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.job-title {
  font-size: 15px;
  font-weight: 500;
  color: #1f2329;
  /* 单行省略：标题可能很长，不能把布局撑破 */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.job-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 4px;
  font-size: 13px;
  color: #8f959e;
}

.job-error {
  margin-top: 4px;
  font-size: 13px;
  line-height: 1.5;
  color: #d93026;
  /* 错误信息可能很长，限制两行避免撑高 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-all;
}

.job-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}

.job-fail-hint,
.job-wait-hint {
  font-size: 13px;
  color: #8f959e;
  white-space: nowrap;
}

.job-pager {
  margin-top: 10px;
  justify-content: flex-end;
}

.job-player {
  width: 100%;
  max-height: 60vh;
  border-radius: 6px;
  background: #000;
  display: block;
}

.player-meta {
  display: flex;
  gap: 12px;
  margin-top: 8px;
  font-size: 14px;
  color: #8f959e;
}

/* ────────────────────── 分发弹窗 ────────────────────── */

.pub-target {
  margin-bottom: 10px;
  font-size: 14px;
  color: #646a73;
  padding: 8px 10px;
  background: #f7f8fa;
  border-radius: 6px;
  /* 长标题不能把弹窗撑开 */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pub-platforms {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.pub-platform {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid #e5e6eb;
  border-radius: 6px;
  cursor: pointer;
  transition: border-color 0.15s;
  /* 复选框自己处理点击，label 只负责容器样式 */
  user-select: none;
}

.pub-platform.active {
  border-color: #2b5aed;
  background: #f2f6ff;
}

.pub-platform-name {
  font-size: 14px;
  color: #1f2329;
}

.pub-hint {
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.6;
  color: #8f959e;
}

.pub-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 4px 0 10px;
}

.pub-records {
  border-top: 1px solid #f0f1f2;
  padding-top: 10px;
  /* 记录多时给个上限，不要把弹窗撑出屏幕 */
  max-height: 220px;
  overflow-y: auto;
  min-height: 60px;
}

.pub-records-title {
  font-size: 14px;
  font-weight: 500;
  color: #1f2329;
  margin-bottom: 8px;
}

.pub-record {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 8px;
  border-radius: 4px;
  background: #fafbfc;
  font-size: 13px;
  margin-bottom: 6px;
}

.pub-record-platform {
  color: #1f2329;
  font-weight: 500;
}

.pub-record-mode {
  color: #8f959e;
}

.pub-record-link {
  color: #2b5aed;
}

.pub-record-path {
  color: #8f959e;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
}

.pub-record-error {
  color: #d93026;
  /* 错误可能很长，限制两行 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-all;
  width: 100%;
}
</style>
