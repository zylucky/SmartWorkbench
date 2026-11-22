import { get, post } from './client';
import type {
  EstimateRequest,
  EstimateResult,
  Pipeline,
  RunPipelineRequest,
} from '@shuzi/contracts';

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
export async function runPipeline(req: RunPipelineRequest): Promise<unknown> {
  return post<unknown>(`/generation/pipelines/${req.pipelineId}/run`, req);
}
