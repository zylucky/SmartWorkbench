<script setup lang="ts">
import { onMounted, watch } from 'vue';
import { useGenerationStore } from '@/stores/generation';
import { toastError } from '@/api/client';
import { formatCost, formatDuration } from '@/utils/format';

/**
 * 一站式生成 —— 管线卡片 + 参数表单 + 步骤条 + 成本预估。
 */
const store = useGenerationStore();

let estimateTimer: ReturnType<typeof setTimeout> | undefined;

onMounted(async () => {
  try {
    await store.loadPipelines();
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

function onSelectPipeline(id: string): void {
  store.selectPipeline(id);
  void store.refreshEstimate();
}

async function onRun(): Promise<void> {
  try {
    await store.run();
  } catch (e) {
    toastError(e);
  }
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
        <el-form label-position="top" size="small">
          <el-form-item
            v-for="f in store.currentPipeline?.params ?? []"
            :key="f.key"
            :label="f.label"
            :required="f.required"
          >
            <el-select
              v-if="f.type === 'select'"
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
                {{ s.capability }}
                <span v-if="s.segment" class="tag">分段</span>
                <span v-if="s.optional" class="tag optional">可选</span>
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
        <div v-if="store.steps.length" class="result">
          <div
            v-for="s in store.steps"
            :key="s.id"
            class="result-step"
            :class="s.status"
          >
            <span class="r-label">{{ s.label }}</span>
            <span class="r-status">{{ s.status }}</span>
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
  font-size: 14px;
  font-weight: 600;
  color: #1f2329;
}

.pipe-desc {
  margin-top: 4px;
  font-size: 12px;
  color: #646a73;
  line-height: 1.5;
  min-height: 36px;
}

.pipe-cost {
  margin-top: 8px;
  font-size: 12px;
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
  font-size: 13px;
  font-weight: 600;
  color: #1f2329;
  margin-bottom: 12px;
}

.help {
  margin-top: 2px;
  font-size: 11px;
  color: #8f959e;
  line-height: 1.4;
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
  font-size: 11px;
  font-weight: 600;
}

.step-main {
  flex: 1;
  min-width: 0;
}

.step-label {
  font-size: 13px;
  color: #1f2329;
}

.step-cap {
  margin-top: 2px;
  font-size: 11px;
  color: #8f959e;
}

.tag {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 3px;
  background: #eaf0ff;
  color: #2b5aed;
  font-size: 10px;
}

.tag.optional {
  background: #f2f3f5;
  color: #646a73;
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
  font-size: 11px;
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

.result-step {
  display: flex;
  justify-content: space-between;
  padding: 6px 10px;
  border-radius: 4px;
  background: #f7f8fa;
  font-size: 12px;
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
