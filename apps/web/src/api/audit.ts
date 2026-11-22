import type { AuditLogView, PagedResult } from '@shuzi/contracts';
import { get } from './client';

/** 操作日志（仅 system:audit，只读） */
export function fetchAuditLogs(params: {
  page?: number;
  pageSize?: number;
  action?: string;
  actor?: string;
}): Promise<PagedResult<AuditLogView>> {
  const query = new URLSearchParams();
  query.set('page', String(params.page ?? 1));
  query.set('pageSize', String(params.pageSize ?? 20));
  if (params.action) query.set('action', params.action);
  if (params.actor) query.set('actor', params.actor);
  return get<PagedResult<AuditLogView>>(`/audit-logs?${query.toString()}`);
}
