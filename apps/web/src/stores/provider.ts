import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import {
  deleteConfig,
  fetchCatalog,
  fetchConfigs,
  fetchRoutes,
  healthCheck,
  saveConfig,
  saveRoute,
} from '@/api/providers';
import type {
  Capability,
  CapabilityRoute,
  ProviderConfigView,
  ProviderDescriptor,
} from '@shuzi/contracts';

/**
 * 服务配置状态。
 *
 * 关键设计：配置表单完全由后端返回的 ProviderDescriptor.fields 驱动，
 * 前端不硬编码任何服务商的字段 —— 新增服务商时前端零改动。
 */
export const useProviderStore = defineStore('provider', () => {
  const catalog = ref<ProviderDescriptor[]>([]);
  const configs = ref<ProviderConfigView[]>([]);
  const routes = ref<CapabilityRoute[]>([]);

  const loading = ref(false);
  const saving = ref(false);

  /** 能力 → 已配置的实例数（配置页概览用） */
  const coverage = computed(() => {
    const map = new Map<Capability, number>();
    for (const c of configs.value) {
      if (!c.enabled) continue;
      for (const cap of c.enabledCapabilities) {
        map.set(cap, (map.get(cap) ?? 0) + 1);
      }
    }
    return map;
  });

  async function loadAll(): Promise<void> {
    loading.value = true;
    try {
      const [cat, cfgs, rts] = await Promise.all([
        fetchCatalog(),
        fetchConfigs(),
        fetchRoutes(),
      ]);
      catalog.value = cat;
      configs.value = cfgs;
      routes.value = rts;
    } finally {
      loading.value = false;
    }
  }

  async function save(
    id: string,
    body: Parameters<typeof saveConfig>[1],
  ): Promise<void> {
    saving.value = true;
    try {
      const updated = await saveConfig(id, body);
      const idx = configs.value.findIndex((c) => c.id === id);
      if (idx >= 0) configs.value[idx] = updated;
      else configs.value.push(updated);
    } finally {
      saving.value = false;
    }
  }

  async function remove(id: string): Promise<void> {
    await deleteConfig(id);
    configs.value = configs.value.filter((c) => c.id !== id);
  }

  async function test(
    id: string,
  ): Promise<{ ok: boolean; detail?: string; balance?: string }> {
    return healthCheck(id);
  }

  async function setRoute(
    capability: Capability,
    chain: string[],
    failoverEnabled = true,
  ): Promise<void> {
    const updated = await saveRoute(capability, { chain, failoverEnabled });
    const idx = routes.value.findIndex((r) => r.capability === capability);
    if (idx >= 0) routes.value[idx] = updated;
    else routes.value.push(updated);
  }

  return {
    catalog,
    configs,
    routes,
    loading,
    saving,
    coverage,
    loadAll,
    save,
    remove,
    test,
    setRoute,
  };
});
