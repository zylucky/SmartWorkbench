import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { estimateCost, fetchPipelines, runPipeline } from '@/api/generation';
import type {
  EstimateResult,
  Pipeline,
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

  async function run(): Promise<void> {
    if (!currentPipelineId.value) return;
    running.value = true;
    status.value = 'running';
    steps.value = (currentPipeline.value?.steps ?? []).map((s) => ({
      id: s.id,
      label: s.label,
      status: 'pending' as RunStatus,
    }));

    try {
      const res = (await runPipeline({
        pipelineId: currentPipelineId.value,
        params: params.value,
      })) as { steps?: StepProgress[]; status?: RunStatus };
      steps.value = res.steps ?? steps.value;
      status.value = res.status ?? 'success';
    } catch (e) {
      status.value = 'failed';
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
    loadPipelines,
    resetParams,
    selectPipeline,
    refreshEstimate,
    run,
    applyStepProgress,
  };
});
