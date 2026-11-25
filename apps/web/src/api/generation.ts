import { get, post } from './client';
import type {
  EstimateRequest,
  EstimateResult,
  Pipeline,
  Run,
  RunPipelineRequest,
} from '@shuzi/contracts';

/** 能力可用性（是否有启用且密钥齐全的配置） */
export interface CapabilityStatus {
  capability: string;
  available: boolean;
  providers: string[];
}

export async function fetchCapabilities(): Promise<CapabilityStatus[]> {
  const res = await get<{ items: CapabilityStatus[] }>(
    '/generation/capabilities',
  );
  return res.items;
}

/** 生成页「音色」下拉：当前 TTS 配置会用哪家、有哪些音色 */
export interface VoiceOptions {
  available: boolean;
  configName?: string;
  vendor?: string;
  defaultVoice?: string;
  voices: Array<{ label: string; value: string }>;
}

export async function fetchVoices(): Promise<VoiceOptions> {
  return get<VoiceOptions>('/generation/voices');
}

/** 管线列表（带参数定义与成本区间） */
export async function fetchPipelines(): Promise<Pipeline[]> {
  return get<Pipeline[]>('/generation/pipelines');
}

/** 成本预估 */
export async function estimateCost(
  req: EstimateRequest,
): Promise<EstimateResult> {
  return post<EstimateResult>(
    `/generation/pipelines/${req.pipelineId}/estimate`,
    req,
  );
}

/** 执行管线（同步跑完返回结果；生产环境改为队列 + SSE） */
export async function runPipeline(req: RunPipelineRequest): Promise<Run> {
  return post<Run>(`/generation/pipelines/${req.pipelineId}/run`, req);
}
