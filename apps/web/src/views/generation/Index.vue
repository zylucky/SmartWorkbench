<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useGenerationStore } from '@/stores/generation';
import { toastError } from '@/api/client';
import { formatCost, formatDuration } from '@/utils/format';

const router = useRouter();

/** 结果区引用：执行结束后滚到可见位置，别让用户自己找 */
const resultEl = ref<HTMLElement | null>(null);

/** 能力名 → 人话（前置检查与步骤标签都用这套） */
const CAPABILITY_LABEL: Record<string, string> = {
  'llm.chat': 'AI 文案',
  'content.rewrite': '文案改写',
  'content.extract': '文案提取',
  'tts.synthesize': '语音合成（配音）',
  'tts.clone': '音色克隆',
  'asr.transcribe': '语音识别（字幕）',
  'video.generate': '视频生成',
  'video.compose': '本地合成',
  'avatar.render': '数字人出镜',
  'image.generate': '图片生成',
  'hotspot.rank': '热榜数据',
  'hotspot.ranking': '热榜数据',
  'hotspot.works': '作品数据',
  'publish.video': '平台发布',
  'storage.upload': '对象存储',
};

/** 步骤状态 → 中文 */
const STATUS_LABEL: Record<string, string> = {
  pending: '未执行',
  running: '运行中',
  success: '成功',
  partial: '部分降级',
  failed: '失败',
};

function capLabel(cap: string): string {
  return CAPABILITY_LABEL[cap] ?? cap;
}

/**
 * 一站式生成 —— 管线卡片 + 参数表单 + 步骤条 + 成本预估。
 */
const store = useGenerationStore();

let estimateTimer: ReturnType<typeof setTimeout> | undefined;

onMounted(async () => {
  try {
    await Promise.all([
      store.loadPipelines(),
      store.loadCapabilities(),
      store.loadVoices(),
    ]);
    void store.refreshEstimate();
  } catch (e) {
    toastError(e);
  }
});

// 参数变化后 debounce 300ms 再预估，避免每次输入都打接口
watch(
  () => store.params,
  () => {
    clearTimeout(estimateTimer);
    estimateTimer = setTimeout(() => void store.refreshEstimate(), 300);
  },
  { deep: true },
);

/** 音色下拉的占位：告诉用户「留空会用配置里的哪个音色」 */
const voicePlaceholder = computed(() => {
  const v = store.voices;
  if (!v?.available) return '留空 = 用服务配置里的默认音色';
  const name = v.voices.find((o) => o.value === v.defaultVoice)?.label;
  const tail = name ? `（${name}）` : '';
  return `留空 = 用「${v.configName ?? '服务配置'}」的默认音色${tail}`;
});

function onSelectPipeline(id: string): void {
  store.selectPipeline(id);
  void store.refreshEstimate();
}

/**
 * 提交前的配置检查：缺能力必然失败，先问用户是去配置还是硬跑。
 * 之前这里什么都没提示 —— 后端 201 带 status=failed 返回，
 * 前端当成功、结果区又字段对不上，用户只看到按钮转一下。
 */
async function ensureReady(): Promise<boolean> {
  const blocked = store.blockedSteps;
  if (blocked.length === 0) return true;

  const names = [...new Set(blocked.map((s) => capLabel(s.capability)))];
  try {
    await ElMessageBox.confirm(
      `当前缺少「${names.join('、')}」的配置，这条管线会在对应步骤失败。`,
      '配置不完整',
      {
        type: 'warning',
        confirmButtonText: '去配置',
        cancelButtonText: '仍要执行',
        distinguishCancelAndClose: true,
      },
    );
    // 确认 = 去服务配置
    await router.push('/settings');
    return false;
  } catch (action) {
    // 点「仍要执行」继续；直接关闭弹窗则中止
    return action === 'cancel';
  }
}

async function onRun(): Promise<void> {
  if (!(await ensureReady())) return;

  try {
    const res = await store.run();
    await nextTick();
    resultEl.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (res.status === 'success') {
      ElMessage.success('生成完成，成片已加入「成片」列表');
    } else if (res.status === 'partial') {
      ElMessage.warning('生成完成，但部分步骤降级处理（详见下方步骤状态）');
    } else {
      ElMessage.error(store.lastError || '生成失败，请查看下方失败原因');
    }
  } catch (e) {
    toastError(e);
  }
}

function goCompose(): void {
  void router.push('/compose');
}

function goSettings(): void {
  void router.push('/settings');
}
</script>

<template>
  <div class="generation-page">
    <!-- 管线卡片 -->
    <section class="pipes">
      <div
        v-for="p in store.pipelines"
        :key="p.id"
        class="pipe-card"
        :class="{ active: store.currentPipelineId === p.id }"
        @click="onSelectPipeline(p.id)"
      >
        <div class="pipe-name">{{ p.label }}</div>
        <div class="pipe-desc">{{ p.description }}</div>
        <div class="pipe-cost">
          <template v-if="p.costRange">
            单条约 {{ formatCost(p.costRange[0]) }} ~
            {{ formatCost(p.costRange[1]) }}
          </template>
          <template v-else>成本待评估</template>
        </div>
      </div>
    </section>

    <div class="bottom">
      <!-- 参数表单 -->
      <section class="params">
        <div class="panel-title">参数</div>
        <el-form label-position="top">
          <el-form-item
            v-for="f in store.currentPipeline?.params ?? []"
            :key="f.key"
            :label="f.label"
            :required="f.required"
          >
            <!-- 音色：选项来自服务配置里的 TTS，留空则跟随配置默认 -->
            <el-select
              v-if="
                f.key === 'voiceId' && (store.voices?.voices.length ?? 0) > 0
              "
              v-model="store.params[f.key] as string"
              :placeholder="voicePlaceholder"
              filterable
              allow-create
              default-first-option
              clearable
              style="width: 100%"
            >
              <el-option
                v-for="o in store.voices?.voices ?? []"
                :key="o.value"
                :label="o.label"
                :value="o.value"
              />
            </el-select>

            <el-select
              v-else-if="f.type === 'select'"
              v-model="store.params[f.key]"
              :placeholder="f.placeholder"
              clearable
              style="width: 100%"
            >
              <el-option
                v-for="o in f.options ?? []"
                :key="o.value"
                :label="o.label"
                :value="o.value"
              />
            </el-select>

            <el-input-number
              v-else-if="f.type === 'number'"
              v-model="store.params[f.key] as number"
              :placeholder="f.placeholder"
              style="width: 100%"
            />

            <el-input
              v-else-if="f.type === 'textarea'"
              v-model="store.params[f.key] as string"
              type="textarea"
              :rows="3"
              :placeholder="f.placeholder"
            />

            <el-input
              v-else
              v-model="store.params[f.key] as string"
              :placeholder="f.placeholder"
            />

            <div v-if="f.helpText" class="help">{{ f.helpText }}</div>
          </el-form-item>
        </el-form>
      </section>

      <!-- 流程与成本 -->
      <section class="flow">
        <div class="panel-title">流程</div>

        <ol class="steps">
          <li
            v-for="(s, i) in store.currentPipeline?.steps ?? []"
            :key="s.id"
            class="step"
          >
            <span class="step-no">{{ i + 1 }}</span>
            <div class="step-main">
              <div class="step-label">{{ s.label }}</div>
              <div class="step-cap">
                {{ capLabel(s.capability) }}
                <span v-if="s.segment" class="tag">分段</span>
                <span v-if="s.optional" class="tag optional">可选</span>
                <span
                  v-else-if="
                    store.capabilities.length &&
                    store.capabilityMap[s.capability] === false
                  "
                  class="tag missing"
                  >缺少配置</span
                >
              </div>
            </div>
          </li>
        </ol>

        <!-- 成本预估 -->
        <div v-loading="store.estimating" class="cost-bar">
          <div class="cost-item">
            <span class="c-label">预估成本</span>
            <span class="c-value">
              {{ store.estimate ? formatCost(store.estimate.amount) : '—' }}
            </span>
          </div>
          <div class="cost-item">
            <span class="c-label">预估耗时</span>
            <span class="c-value">
              {{
                store.estimate
                  ? formatDuration(store.estimate.durationSec * 1000)
                  : '—'
              }}
            </span>
          </div>
          <el-button
            type="primary"
            :loading="store.running"
            :disabled="!store.currentPipelineId"
            @click="onRun"
          >
            开始生成
          </el-button>
        </div>

        <!-- 执行结果 -->
        <div
          v-if="store.status !== 'pending' && store.steps.length"
          ref="resultEl"
          class="result"
        >
          <div class="result-head">
            <span class="result-title">执行结果</span>
            <span class="result-badge" :class="store.status">
              {{
                store.status === 'success'
                  ? '成功'
                  : store.status === 'partial'
                    ? '部分降级'
                    : store.status === 'running'
                      ? '运行中'
                      : '失败'
              }}
            </span>
          </div>

          <div
            v-for="s in store.steps"
            :key="s.id"
            class="result-step"
            :class="s.status"
          >
            <span class="r-label">{{ s.label }}</span>
            <span class="r-status">{{
              STATUS_LABEL[s.status] ?? s.status
            }}</span>
          </div>

          <!-- 失败原因：直接可读，不用去翻网络面板 -->
          <div v-if="store.lastError" class="result-error">
            <div class="re-title">失败原因</div>
            <div class="re-body">{{ store.lastError }}</div>
            <el-button size="small" text type="primary" @click="goSettings">
              去服务配置检查
            </el-button>
          </div>

          <div v-else-if="store.outputUrl" class="result-actions">
            <el-button size="small" type="primary" plain @click="goCompose">
              去成片查看
            </el-button>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.generation-page {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pipes {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}

.pipe-card {
  padding: 12px 14px;
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
  cursor: pointer;
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
}

.pipe-card:hover {
  border-color: #a9c0f5;
}

.pipe-card.active {
  border-color: #2b5aed;
  box-shadow: 0 0 0 2px rgb(43 90 237 / 10%);
}

.pipe-name {
  font-size: 16px;
  font-weight: 600;
  color: #1f2329;
}

.pipe-desc {
  margin-top: 4px;
  font-size: 14px;
  color: #646a73;
  line-height: 1.5;
  min-height: 36px;
}

.pipe-cost {
  margin-top: 8px;
  font-size: 14px;
  color: #f7ba1e;
  font-weight: 500;
}

.bottom {
  display: grid;
  grid-template-columns: 380px 1fr;
  gap: 12px;
  align-items: start;
}

.params,
.flow {
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
  padding: 14px;
}

.panel-title {
  font-size: 15px;
  font-weight: 600;
  color: #1f2329;
  margin-bottom: 12px;
}

.help {
  margin-top: 2px;
  font-size: 14px;
  color: #8f959e;
  line-height: 1.5;
}

.steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.step {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  background: #f7f8fa;
  border-radius: 6px;
}

.step-no {
  flex: 0 0 20px;
  height: 20px;
  line-height: 20px;
  text-align: center;
  border-radius: 50%;
  background: #2b5aed;
  color: #fff;
  font-size: 13px;
  font-weight: 600;
}

.step-main {
  flex: 1;
  min-width: 0;
}

.step-label {
  font-size: 15px;
  color: #1f2329;
}

.step-cap {
  margin-top: 2px;
  font-size: 13px;
  color: #8f959e;
}

.tag {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 3px;
  background: #eaf0ff;
  color: #2b5aed;
  font-size: 12px;
}

.tag.optional {
  background: #f2f3f5;
  color: #646a73;
}

/* 缺少该能力的可用配置：必选步骤缺它必然失败 */
.tag.missing {
  background: #fff1f0;
  color: #d54941;
}

.cost-bar {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid #f0f1f2;
  display: flex;
  align-items: center;
  gap: 20px;
}

.cost-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.c-label {
  font-size: 13px;
  color: #8f959e;
}

.c-value {
  font-size: 16px;
  font-weight: 600;
  color: #1f2329;
}

.cost-bar .el-button {
  margin-left: auto;
}

.result {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 2px;
}

.result-title {
  font-size: 14px;
  font-weight: 600;
  color: #1f2329;
}

.result-badge {
  padding: 1px 8px;
  border-radius: 10px;
  font-size: 12px;
  background: #f2f3f5;
  color: #646a73;
}

.result-badge.success {
  background: #e8f7ee;
  color: #2f9e6e;
}

.result-badge.failed {
  background: #fff1f0;
  color: #d54941;
}

.result-badge.running {
  background: #eaf0ff;
  color: #2b5aed;
}

/* 失败原因块 */
.result-error {
  margin-top: 4px;
  padding: 10px 12px;
  border: 1px solid #f5d4d0;
  border-radius: 6px;
  background: #fffafa;
}

.re-title {
  font-size: 13px;
  font-weight: 600;
  color: #d54941;
  margin-bottom: 4px;
}

.re-body {
  font-size: 13px;
  line-height: 1.6;
  color: #5c3a36;
  word-break: break-word;
}

.result-actions {
  margin-top: 6px;
  display: flex;
  gap: 8px;
}

.result-step {
  display: flex;
  justify-content: space-between;
  padding: 6px 10px;
  border-radius: 4px;
  background: #f7f8fa;
  font-size: 14px;
}

.result-step.success {
  background: #f0f9eb;
}
.result-step.failed {
  background: #ffece8;
}
.result-step.running {
  background: #eaf0ff;
}

.r-status {
  color: #8f959e;
}
</style>
