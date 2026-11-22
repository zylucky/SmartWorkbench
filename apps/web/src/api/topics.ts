import { del, get, patch, post } from './client';
import type {
  CreateTopicRequest,
  Topic,
  TopicStatus,
  UpdateTopicRequest,
} from '@shuzi/contracts';

/** 选题列表 */
export interface TopicList {
  items: Topic[];
  pagination: { page: number; pageSize: number; total: number };
}

export async function fetchTopics(query: {
  status?: string;
  keyword?: string;
  page?: number;
  pageSize?: number;
}): Promise<TopicList> {
  return get<TopicList>('/topics', { params: query });
}

/** 收藏/新增选题 */
export async function createTopic(body: CreateTopicRequest): Promise<Topic> {
  return post<Topic>('/topics', body);
}

/** 更新（状态流转、改文案） */
export async function updateTopic(
  id: string,
  body: UpdateTopicRequest,
): Promise<Topic> {
  return patch<Topic>(`/topics/${id}`, body);
}

/** 删除 */
export async function deleteTopic(id: string): Promise<{ ok: boolean }> {
  return del<{ ok: boolean }>(`/topics/${id}`);
}

export type { Topic, TopicStatus };
