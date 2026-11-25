import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import {
  estimateCost,
  fetchVoices,
  type VoiceOptions,
  fetchCapabilities,
  fetchPipelines,
  runPipeline,
  type CapabilityStatus,
} from '@/api/generation';
import type {
  EstimateResult,
  Pipeline,
  Run,
  RunStatus,
  StepProgress,
} from '@shuzi/contracts';

/**
 * 一站式生成状态。
 *
 * 关键点：
 * - 步骤进度来自 SSE（后端 /events/runs/:runId）
 * - 成本预估在参数变化后 debounce 300ms 触发，避免频繁请求
 */
export const useGenerationStore = defineStore('generation', () => {
  const pipelines = ref<Pipeline[]>([]);
  const currentPipelineId = ref('');

  /** 用户填写的参数 */
  const params = ref<Record<string, unknown>>({});

  /** 执行状态 */
  const running = ref(false);
  const runId = ref('');
  const steps = ref<StepProgress[]>([]);
  const status = ref<RunStatus>('pending');

  /** 成本预估 */
  const estimate = ref<EstimateResult | null>(null);
  const estimating = ref(false);

  /** 各能力是否可用（启用 + 密钥齐全），用于提交前的前置检查 */
  const capabilities = ref<CapabilityStatus[]>([]);
  /** 音色下拉的数据源（来自当前 TTS 配置） */
  const voices = ref<VoiceOptions | null>(null);
  const capabilityMap = computed<Record<string, boolean>>(() =>
    Object.fromEntries(
      capabilities.value.map((c) => [c.capability, c.available]),
    ),
  );

  /** 最近一次执行的错误文案（后端已翻译成人话） */
  const lastError = ref('');
  /** 最近一次执行产物的地址（有则可直接去成片查看） */
  const outputUrl = ref('');

  /** 当前管线里「缺配置的必选步骤」——存在就必然跑不完 */
  const blockedSteps = computed(() =>
    (currentPipeline.value?.steps ?? []).filter(
      (s) => !s.optional && !capabilityMap.value[s.capability],
    ),
  );

  const currentPipeline = computed(() =>
    pipelines.value.find((p) => p.id === currentPipelineId.value),
  );

  async function loadPipelines(): Promise<void> {
    pipelines.value = await fetchPipelines();
    if (!currentPipelineId.value && pipelines.value.length > 0) {
      const first = pipelines.value[0];
      currentPipelineId.value = first?.id ?? '';
      resetParams();
    }
  }

  /** 重置参数为管线默认值 */
  function resetParams(): void {
    const p = currentPipeline.value;
    if (!p) return;
    const next: Record<string, unknown> = {};
    for (const field of p.params) {
      if (field.defaultValue !== undefined)
        next[field.key] = field.defaultValue;
    }
    params.value = next;
  }

  function selectPipeline(id: string): void {
    currentPipelineId.value = id;
    resetParams();
    estimate.value = null;
    steps.value = [];
  }

  /** 参数变更后由组件调用（组件内做 debounce） */
  async function loadVoices(): Promise<void> {
    try {
      voices.value = await fetchVoices();
    } catch {
      // 拿不到就退回普通输入框，不阻断生成
      voices.value = null;
    }
  }

  async function loadCapabilities(): Promise<void> {
    try {
      capabilities.value = await fetchCapabilities();
    } catch {
      // 能力查询失败不阻断页面：仅失去前置检查，真正执行时后端仍会校验
      capabilities.value = [];
    }
  }

  async function refreshEstimate(): Promise<void> {
    if (!currentPipelineId.value) return;
    estimating.value = true;
    try {
      estimate.value = await estimateCost({
        pipelineId: currentPipelineId.value,
        params: params.value,
      });
    } catch {
      estimate.value = null;
    } finally {
      estimating.value = false;
    }
  }

  async function run(): Promise<Run> {
    if (!currentPipelineId.value) throw new Error('请先选择生成管线');
    running.value = true;
    status.value = 'running';
    lastError.value = '';
    outputUrl.value = '';
    steps.value = (currentPipeline.value?.steps ?? []).map((s) => ({
      id: s.id,
      label: s.label,
      status: 'pending' as RunStatus,
    }));

    try {
      const res = await runPipeline({
        pipelineId: currentPipelineId.value,
        params: params.value,
      });
      // 后端返回契约化结构：steps 已带中文 label 与逐步 status
      steps.value = res.steps ?? steps.value;
      status.value = res.status ?? 'success';
      runId.value = res.runId ?? '';
      outputUrl.value = res.outputUrl ?? '';
      lastError.value = res.error?.message ?? '';
      return res;
    } catch (e) {
      status.value = 'failed';
      lastError.value = e instanceof Error ? e.message : String(e);
      throw e;
    } finally {
      running.value = false;
    }
  }

  /** SSE 推来的步骤进度 */
  function applyStepProgress(step: StepProgress): void {
    const idx = steps.value.findIndex((s) => s.id === step.id);
    if (idx >= 0) steps.value[idx] = step;
    else steps.value.push(step);
  }

  return {
    pipelines,
    currentPipelineId,
    currentPipeline,
    params,
    running,
    runId,
    steps,
    status,
    estimate,
    estimating,
    capabilities,
    voices,
    capabilityMap,
    blockedSteps,
    lastError,
    outputUrl,
    loadPipelines,
    loadCapabilities,
    loadVoices,
    resetParams,
    selectPipeline,
    refreshEstimate,
    run,
    applyStepProgress,
  };
});
