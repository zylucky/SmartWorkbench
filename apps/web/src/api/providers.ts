import { del, get, post, put } from './client';
import type {
  Capability,
  CapabilityRoute,
  CostReport,
  HealthBoard,
  ProviderConfigView,
  ProviderDescriptor,
} from '@shuzi/contracts';

/** Provider 目录（含配置表单 schema） */
export async function fetchCatalog(): Promise<ProviderDescriptor[]> {
  return get<ProviderDescriptor[]>('/providers/catalog');
}

/** 已配置实例列表 */
export async function fetchConfigs(): Promise<ProviderConfigView[]> {
  return get<ProviderConfigView[]>('/providers/configs');
}

/** 新建或更新配置 */
export async function saveConfig(
  id: string,
  body: {
    providerId: string;
    name: string;
    options?: Record<string, unknown>;
    secrets?: Record<string, string>;
    enabledCapabilities?: Capability[];
    priority?: number;
    enabled?: boolean;
  },
): Promise<ProviderConfigView> {
  return put<ProviderConfigView>(`/providers/configs/${id}`, body);
}

/** 连通性测试 */
export async function healthCheck(
  id: string,
): Promise<{ ok: boolean; detail?: string; balance?: string }> {
  return post<{ ok: boolean; detail?: string; balance?: string }>(
    `/providers/configs/${id}/health-check`,
  );
}

/** 删除配置 */
export async function deleteConfig(id: string): Promise<{ ok: boolean }> {
  return del<{ ok: boolean }>(`/providers/configs/${id}`);
}

/** 能力路由链 */
export async function fetchRoutes(): Promise<CapabilityRoute[]> {
  return get<CapabilityRoute[]>('/providers/routes');
}

/** 设置能力路由链 */
export async function saveRoute(
  capability: Capability,
  body: { chain: string[]; failoverEnabled?: boolean },
): Promise<CapabilityRoute> {
  return put<CapabilityRoute>(`/providers/routes/${capability}`, body);
}

/** 某能力的候选服务商 */
export async function fetchCandidates(
  capability: Capability,
): Promise<Array<{ providerId: string; label: string; configIds: string[] }>> {
  return get(`/providers/capabilities/${capability}/candidates`);
}

/* ────────────────── 健康看板与成本统计（D6/D7/D8） ────────────────── */

/** 健康看板：各配置实例的状态、24 小时调用统计、最近一次调用 */
export async function fetchHealthBoard(): Promise<HealthBoard> {
  return get<HealthBoard>('/providers/health');
}

/** 成本统计（默认最近 7 天） */
export async function fetchCostReport(days = 7): Promise<CostReport> {
  return get<CostReport>('/providers/costs', { params: { days } });
}
