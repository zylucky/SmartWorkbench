<script setup lang="ts">
import { onMounted, ref } from 'vue';
import {
  fetchFfmpegStatus,
  fetchMaterialScenes,
  fetchQueueStats,
  matchMaterials,
  type FfmpegStatus,
  type MaterialScene,
  type QueueStats,
} from '@/api/compose';
import { toastError } from '@/api/client';
import { formatCount } from '@/utils/format';

/**
 * 成片 —— 合成环境状态 + 素材库 + 队列状态 + 任务列表。
 *
 * 当前任务列表是占位（RenderJob 表尚未接 UI），
 * 但环境自检、素材检索、队列状态都是真实接口。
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

onMounted(async () => {
  await loadAll();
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
      <section class="panel">
        <div class="panel-title">成片任务</div>
        <el-empty
          description="暂无成片任务。到「一站式生成」跑一条管线试试。"
          :image-size="80"
        />
      </section>
    </div>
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
  font-size: 12px;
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
  font-size: 12px;
  font-weight: 400;
  color: #8f959e;
  margin-left: 2px;
}

.stat-note {
  margin-top: 4px;
  font-size: 11px;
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
  font-size: 13px;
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
  font-size: 12px;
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
  font-size: 12px;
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
  font-size: 12px;
  line-height: 1.7;
}

.ffmpeg-guide code {
  padding: 1px 5px;
  border-radius: 3px;
  background: rgb(0 0 0 / 6%);
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 11px;
}

.ffmpeg-guide a {
  color: var(--sw-primary, #2b5aed);
}

.ffmpeg-note {
  margin-top: 2px;
  color: #8f959e;
}
</style>
