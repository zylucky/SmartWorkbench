import { get } from './client';
import type { ComposeJob, RunStatus } from '@shuzi/contracts';

/** 素材库场景 */
export interface MaterialScene {
  scene: string;
  count: number;
}

/** 素材匹配结果 */
export interface MaterialMatch {
  keyword: string;
  count: number;
  assets: Array<{
    name: string;
    scene: string;
    kind: string;
    sizeBytes: number;
  }>;
}

/** FFmpeg 环境状态 */
export interface FfmpegStatus {
  ok: boolean;
  detail: string;
  materialRoot: string;
}

/** 队列统计 */
export interface QueueStats {
  queue: string;
  counts: Record<string, number>;
  available?: boolean;
  concurrency?: number;
}

/** FFmpeg 是否可用 */
export async function fetchFfmpegStatus(): Promise<FfmpegStatus> {
  return get<FfmpegStatus>('/compose/ffmpeg/status');
}

/** 素材库场景列表 */
export async function fetchMaterialScenes(): Promise<{
  total: number;
  scenes: MaterialScene[];
}> {
  return get('/compose/materials/scenes');
}

/** 素材匹配预览 */
export async function matchMaterials(
  keyword: string,
  count = 6,
): Promise<MaterialMatch> {
  return get<MaterialMatch>('/compose/materials/match', {
    params: { keyword, count },
  });
}

/** 队列状态 */
export async function fetchQueueStats(): Promise<QueueStats> {
  return get<QueueStats>('/jobs/queue/stats');
}

/** 提交渲染任务（异步，走队列 + SSE） */
export async function enqueueRender(
  pipelineId: string,
  params: Record<string, unknown>,
): Promise<{ runId: string; jobId: string; eventsUrl: string }> {
  const { post } = await import('./client');
  return post(`/jobs/render`, { pipelineId, params });
}

/** 取消任务 */
export async function cancelJob(runId: string): Promise<{ ok: boolean }> {
  const { post } = await import('./client');
  return post(`/jobs/cancel/${runId}`);
}

export type { ComposeJob, RunStatus };
