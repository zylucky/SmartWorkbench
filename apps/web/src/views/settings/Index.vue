<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useProviderStore } from '@/stores/provider';
import { toastError } from '@/api/client';
import { CAPABILITY_META, type Capability } from '@shuzi/contracts';
import type { ProviderConfigView, ProviderDescriptor } from '@shuzi/contracts';

/**
 * 服务配置页。
 *
 * 核心：**表单完全由后端 schema 驱动**。
 * 后端返回 fields: [{key,label,type,required,options,secret}]，
 * 前端按 type 渲染对应控件 —— 新增服务商时前端零改动。
 */
const store = useProviderStore();

const activeProviderId = ref('');
const form = reactive<{
  name: string;
  options: Record<string, unknown>;
  secrets: Record<string, string>;
  enabledCapabilities: Capability[];
  priority: number;
  enabled: boolean;
}>({
  name: '',
  options: {},
  secrets: {},
  enabledCapabilities: [],
  priority: 100,
  enabled: true,
});

const testing = ref(false);
const testResult = ref<{ ok: boolean; detail?: string } | null>(null);

/**
 * 当前正在编辑的配置实例 id。
 *
 * 空字符串 = 新建实例（保存时才生成 id）。
 * 有值 = 编辑已有实例（保存时原地更新，不再新建）。
 *
 * 这一条是「随时灵活配置」的关键：早期版本每次保存都用时间戳当新 id，
 * 用户改一次 Key 就多出一条配置，旧配置还留在路由链里 —— 越用越乱。
 */
const activeConfigId = ref('');

const activeDescriptor = computed<ProviderDescriptor | undefined>(() =>
  store.catalog.find((c) => c.id === activeProviderId.value),
);

/** 当前服务商下的所有配置实例（支持一套服务商配多份：生产 + 备用） */
const providerConfigs = computed(() =>
  store.configs.filter((c) => c.providerId === activeProviderId.value),
);

/** 按分组归类的能力清单 */
const capabilitiesByGroup = computed(() => {
  const groups = new Map<string, Capability[]>();
  for (const [cap, meta] of Object.entries(CAPABILITY_META)) {
    const list = groups.get(meta.group) ?? [];
    list.push(cap as Capability);
    groups.set(meta.group, list);
  }
  return [...groups.entries()].map(([group, caps]) => ({ group, caps }));
});

/** 至少有一个服务商实现了的能力（只有这些能力需要配路由链） */
const routableCapabilities = computed<Capability[]>(() => {
  const supported = new Set<Capability>();
  for (const c of store.catalog) {
    for (const cap of c.capabilities) supported.add(cap);
  }
  return [...supported];
});

/** 取某能力当前的降级链 */
function routeChainOf(capability: Capability): string[] {
  return store.routes.find((r) => r.capability === capability)?.chain ?? [];
}

onMounted(async () => {
  try {
    await store.loadAll();
    const first = store.catalog[0];
    if (first) selectProvider(first.id);
  } catch (e) {
    toastError(e);
  }
});

function selectProvider(id: string): void {
  activeProviderId.value = id;
  // 默认选中该服务商已有的第一个实例，回填其参数
  const first = store.configs.find((c) => c.providerId === id);
  activeConfigId.value = first?.id ?? '';
  loadIntoForm(first);
  testResult.value = null;
}

/**
 * 把一条已有配置回填进表单。
 *
 * 密钥**不回填明文** —— 后端只回传掩码，接口永不返回明文。
 * 所以密钥输入框留空，语义是「保持原密钥不变」；
 * 用户要换 Key 时直接输入新值即可。
 */
function loadIntoForm(cfg?: ProviderConfigView): void {
  const d = activeDescriptor.value;
  if (!d) return;

  if (cfg) {
    form.name = cfg.name;
    form.options = { ...(cfg.options ?? {}) };
    form.secrets = {};
    form.enabledCapabilities = [...cfg.enabledCapabilities];
    form.priority = cfg.priority;
    form.enabled = cfg.enabled;
    return;
  }

  // 新建实例：套用 schema 里的默认值
  form.name = '';
  form.options = {};
  form.secrets = {};
  form.enabledCapabilities = [...d.capabilities];
  form.priority = 100;
  form.enabled = true;

  for (const f of d.fields) {
    if (f.defaultValue !== undefined) {
      if (f.secret) form.secrets[f.key] = '';
      else form.options[f.key] = f.defaultValue;
    }
  }
}

/** 切换到指定实例 */
function selectConfig(id: string): void {
  activeConfigId.value = id;
  loadIntoForm(store.configs.find((c) => c.id === id));
  testResult.value = null;
}

/** 新建一个实例（同一家服务商可配多份，用于主备切换） */
function newConfig(): void {
  activeConfigId.value = '';
  loadIntoForm(undefined);
  testResult.value = null;
}

/** 删除当前实例 */
async function onDelete(): Promise<void> {
  const id = activeConfigId.value;
  if (!id) return;
  try {
    await store.remove(id);
    ElMessage.success('配置已删除');
    const rest = providerConfigs.value;
    activeConfigId.value = rest[0]?.id ?? '';
    loadIntoForm(rest[0]);
    testResult.value = null;
  } catch (e) {
    toastError(e);
  }
}

async function onSave(): Promise<void> {
  const d = activeDescriptor.value;
  if (!d) return;

  // 过滤掉未填写的 secret 字段：留空 = 保持原密钥不变
  const secrets: Record<string, string> = {};
  for (const [k, v] of Object.entries(form.secrets)) {
    if (v !== '' && v !== undefined && v !== null) secrets[k] = String(v);
  }

  try {
    // 有实例 id → 原地更新；没有 → 新建一条。
    // 这样「改 Key」是修改而不是新增，配置列表不会越用越乱。
    const id = activeConfigId.value || `${d.id}-${Date.now()}`;
    await store.save(id, {
      providerId: d.id,
      name: form.name || `${d.label}-默认`,
      options: form.options,
      secrets,
      enabledCapabilities: form.enabledCapabilities,
      priority: form.priority,
      enabled: form.enabled,
    });
    activeConfigId.value = id;
    ElMessage.success('配置已保存');
  } catch (e) {
    toastError(e);
  }
}

async function onTest(): Promise<void> {
  const d = activeDescriptor.value;
  if (!d) return;
  testing.value = true;
  testResult.value = null;
  try {
    // 测当前正在编辑的这个实例，而不是「该服务商的第一条」——
    // 否则同一家服务商配了多份时，测的根本不是你填的那份。
    const id = activeConfigId.value;
    if (!id) {
      testResult.value = { ok: false, detail: '请先保存配置' };
      return;
    }
    testResult.value = await store.test(id);
  } catch (e) {
    testResult.value = {
      ok: false,
      detail: e instanceof Error ? e.message : '测试失败',
    };
  } finally {
    testing.value = false;
  }
}

// ── 路由链编辑器 ──

const routeDrawer = ref(false);
const routeCapability = ref<Capability | null>(null);
const routeChain = ref<string[]>([]);
const routeFailover = ref(true);
const routeSaving = ref(false);

/** 该能力下所有可用的配置实例（按优先级排序） */
const routeCandidates = computed(() => {
  if (!routeCapability.value) return [];
  return store.configs
    .filter(
      (c) =>
        c.enabled &&
        c.enabledCapabilities.includes(routeCapability.value as Capability),
    )
    .sort((a, b) => a.priority - b.priority);
});

function openRoute(capability: Capability): void {
  routeCapability.value = capability;
  const existing = store.routes.find((r) => r.capability === capability);
  routeChain.value = existing ? [...existing.chain] : [];
  routeFailover.value = existing?.failoverEnabled ?? true;
  routeDrawer.value = true;
}

async function saveRoute(): Promise<void> {
  if (!routeCapability.value) return;
  routeSaving.value = true;
  try {
    await store.setRoute(
      routeCapability.value,
      routeChain.value,
      routeFailover.value,
    );
    ElMessage.success('路由链已保存');
    routeDrawer.value = false;
  } catch (e) {
    toastError(e);
  } finally {
    routeSaving.value = false;
  }
}

/** 配置名（路由链里显示的是人话，不是 id） */
function configName(id: string): string {
  return store.configs.find((c) => c.id === id)?.name ?? id;
}

/** 点击候选配置 → 加入/移出降级链 */
function toggleCandidate(id: string): void {
  const idx = routeChain.value.indexOf(id);
  if (idx >= 0) {
    routeChain.value.splice(idx, 1);
  } else {
    routeChain.value.push(id);
  }
}
</script>

<template>
  <div class="settings-page">
    <div class="layout">
      <!-- 左：Provider 目录 -->
      <aside class="catalog">
        <div class="panel-title">服务商</div>
        <button
          v-for="c in store.catalog"
          :key="c.id"
          class="catalog-item"
          :class="{ active: activeProviderId === c.id }"
          @click="selectProvider(c.id)"
        >
          <div class="c-name">{{ c.label }}</div>
          <div class="c-vendor">{{ c.vendor }}</div>
          <el-tag
            v-if="c.requiresPaidKey"
            size="small"
            type="warning"
            effect="plain"
          >
            需付费 Key
          </el-tag>
        </button>

        <div class="panel-title routes-title">
          能力路由链
          <el-tooltip content="点击可编辑降级链" placement="top">
            <el-icon class="hint"><InfoFilled /></el-icon>
          </el-tooltip>
        </div>
        <div
          v-for="cap in routableCapabilities"
          :key="cap"
          class="route-item"
          @click="openRoute(cap)"
        >
          <span class="r-cap">{{ CAPABILITY_META[cap].label }}</span>
          <span class="r-chain">
            {{
              routeChainOf(cap).length
                ? routeChainOf(cap).map(configName).join(' → ')
                : '未配置'
            }}
          </span>
        </div>
        <el-empty
          v-if="routableCapabilities.length === 0"
          description="暂无已配置的服务实例"
          :image-size="50"
        />
      </aside>

      <!-- 右：动态表单 -->
      <section class="form-panel">
        <template v-if="activeDescriptor">
          <div class="panel-title">
            {{ activeDescriptor.label }} 配置
            <span v-if="activeDescriptor.notes" class="notes">
              {{ activeDescriptor.notes }}
            </span>
          </div>

          <!-- 配置实例：同一家服务商可配多份（生产 / 备用），支持切换与删除 -->
          <div class="instances">
            <el-radio-group
              :model-value="activeConfigId"
              size="small"
              @update:model-value="selectConfig"
            >
              <el-radio-button
                v-for="c in providerConfigs"
                :key="c.id"
                :value="c.id"
              >
                {{ c.name }}
                <span class="inst-priority">P{{ c.priority }}</span>
              </el-radio-button>
            </el-radio-group>
            <el-button size="small" @click="newConfig">新建实例</el-button>
            <el-button
              v-if="activeConfigId"
              size="small"
              type="danger"
              plain
              @click="onDelete"
            >
              删除当前
            </el-button>
            <div v-if="providerConfigs.length === 0" class="inst-empty">
              该服务商还没有配置实例，点「新建实例」即可添加（免 Key
              的服务可跳过）。
            </div>
          </div>

          <el-form label-position="top" size="small" class="cfg-form">
            <el-form-item label="配置名称">
              <el-input
                v-model="form.name"
                placeholder="如：红狐-生产 / 红狐-备用"
              />
            </el-form-item>

            <!-- 动态字段：完全由后端 schema 渲染 -->
            <el-form-item
              v-for="f in activeDescriptor.fields"
              :key="f.key"
              :label="f.label"
              :required="f.required"
            >
              <el-select
                v-if="f.type === 'select'"
                v-model="form.options[f.key]"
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
                v-model="form.options[f.key] as number"
                :placeholder="f.placeholder"
                style="width: 100%"
              />

              <el-switch
                v-else-if="f.type === 'switch'"
                v-model="form.options[f.key] as boolean"
              />

              <el-input
                v-else-if="f.type === 'textarea'"
                v-model="form.options[f.key] as string"
                type="textarea"
                :rows="3"
                :placeholder="f.placeholder"
              />

              <el-input
                v-else-if="f.type === 'password'"
                v-model="form.secrets[f.key]"
                type="password"
                show-password
                :placeholder="f.placeholder ?? '留空表示保持原密钥不变'"
              />

              <el-input
                v-else
                v-model="form.options[f.key] as string"
                :placeholder="f.placeholder"
              />

              <div v-if="f.helpText" class="help">{{ f.helpText }}</div>
            </el-form-item>

            <el-form-item label="启用能力">
              <div class="caps">
                <div
                  v-for="g in capabilitiesByGroup"
                  :key="g.group"
                  class="cap-group"
                >
                  <div class="cap-group-name">{{ g.group }}</div>
                  <el-checkbox-group v-model="form.enabledCapabilities">
                    <el-checkbox
                      v-for="c in g.caps"
                      :key="c"
                      :value="c"
                      :disabled="!activeDescriptor.capabilities.includes(c)"
                    >
                      {{ CAPABILITY_META[c].label }}
                    </el-checkbox>
                  </el-checkbox-group>
                </div>
              </div>
            </el-form-item>

            <el-form-item label="优先级">
              <el-input-number v-model="form.priority" :min="1" :max="999" />
              <span class="help"
                >数字越小越优先。配两套 key 时，生产填 10、备用填 20。</span
              >
            </el-form-item>

            <div class="actions">
              <el-button type="primary" :loading="store.saving" @click="onSave">
                保存配置
              </el-button>
              <el-button :loading="testing" @click="onTest"
                >连通性测试</el-button
              >
              <el-alert
                v-if="testResult"
                :type="testResult.ok ? 'success' : 'error'"
                :closable="false"
                :title="
                  testResult.detail ?? (testResult.ok ? '连通正常' : '连接失败')
                "
                class="test-alert"
              />
            </div>
          </el-form>
        </template>

        <el-empty v-else description="请选择一个服务商" />
      </section>
    </div>

    <!-- 路由链编辑器 -->
    <el-drawer
      v-model="routeDrawer"
      :title="
        routeCapability
          ? `${CAPABILITY_META[routeCapability].label} · 降级链`
          : '降级链'
      "
      size="420px"
    >
      <div v-if="routeCapability" class="route-editor">
        <el-alert
          type="info"
          :closable="false"
          show-icon
          title="降级链按顺序尝试。上游出现限流、额度耗尽或超时时，自动切到下一个；参数或配置错误不会降级，直接报错。"
        />

        <div class="section-title">候选配置</div>
        <el-empty
          v-if="routeCandidates.length === 0"
          description="该能力还没有已启用的配置实例"
          :image-size="70"
        />
        <div v-else class="candidates">
          <div
            v-for="c in routeCandidates"
            :key="c.id"
            class="candidate"
            :class="{ inChain: routeChain.includes(c.id) }"
            @click="toggleCandidate(c.id)"
          >
            <el-icon class="c-check">
              <component
                :is="
                  routeChain.includes(c.id) ? 'SuccessFilled' : 'CircleCheck'
                "
              />
            </el-icon>
            <span class="c-label">{{ c.name }}</span>
            <el-tag size="small" effect="plain">优先级 {{ c.priority }}</el-tag>
          </div>
        </div>

        <div class="section-title">
          当前降级顺序
          <span class="section-hint">点击候选配置可增删</span>
        </div>
        <div v-if="routeChain.length === 0" class="chain-empty">
          未配置降级链，调用时会按优先级自动选取可用配置
        </div>
        <div v-else class="chain">
          <div v-for="(id, i) in routeChain" :key="id" class="chain-item">
            <span class="chain-no">{{ i + 1 }}</span>
            <span class="chain-name">{{ configName(id) }}</span>
            <el-button
              size="small"
              text
              type="danger"
              @click="routeChain.splice(i, 1)"
            >
              移除
            </el-button>
          </div>
        </div>

        <div class="failover">
          <el-switch v-model="routeFailover" />
          <span>允许故障自动切换到下一个</span>
        </div>
      </div>

      <template #footer>
        <el-button @click="routeDrawer = false">取消</el-button>
        <el-button type="primary" :loading="routeSaving" @click="saveRoute">
          保存
        </el-button>
      </template>
    </el-drawer>
  </div>
</template>

<style scoped>
.settings-page {
  padding: 12px;
}

.layout {
  display: grid;
  grid-template-columns: 260px 1fr;
  gap: 12px;
  align-items: start;
}

.catalog,
.form-panel {
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
  padding: 14px;
}

.panel-title {
  font-size: 13px;
  font-weight: 600;
  color: #1f2329;
  margin-bottom: 10px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.notes {
  font-size: 11px;
  font-weight: 400;
  color: #8f959e;
}

/* 配置实例切换条 */
.instances {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px dashed #e5e6eb;
}

.instances :deep(.el-radio-button__inner) {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inst-priority {
  font-size: 10px;
  color: #8f959e;
  margin-left: 4px;
}

.inst-empty {
  flex: 1 0 100%;
  font-size: 11px;
  color: #8f959e;
  line-height: 1.5;
}

.catalog-item {
  display: block;
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  margin-bottom: 6px;
  border: 1px solid #f0f1f2;
  border-radius: 6px;
  background: #fff;
  cursor: pointer;
  transition: border-color 0.15s;
}

.catalog-item:hover {
  border-color: #a9c0f5;
}

.catalog-item.active {
  border-color: #2b5aed;
  background: #f7f9ff;
}

.c-name {
  font-size: 13px;
  color: #1f2329;
  font-weight: 500;
}

.c-vendor {
  font-size: 11px;
  color: #8f959e;
  margin: 2px 0 4px;
  /* 服务商列表窄，vendor 文字长 —— 限制两行并省略，
     避免出现「CogVideoX 等」这种孤字换行 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.5;
  word-break: break-word;
}

.routes-title {
  margin-top: 18px;
}

.route-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  margin-bottom: 6px;
  background: #f7f8fa;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.15s;
}

.route-item:hover {
  background: #eaf0ff;
}

.r-cap {
  font-size: 12px;
  color: #1f2329;
  font-weight: 500;
}

.r-chain {
  font-size: 11px;
  color: #8f959e;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.help {
  margin-top: 2px;
  font-size: 11px;
  color: #8f959e;
  line-height: 1.4;
}

.caps {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.cap-group-name {
  font-size: 11px;
  color: #8f959e;
  margin-bottom: 2px;
}

.actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.test-alert {
  flex: 1;
}

/* ── 路由链编辑器 ── */

.hint {
  color: #c9cdd4;
  cursor: help;
}

.route-editor {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.section-title {
  font-size: 13px;
  font-weight: 600;
  color: #1f2329;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.section-hint {
  font-size: 11px;
  font-weight: 400;
  color: #8f959e;
}

.candidates {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.candidate {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid #e5e6eb;
  border-radius: 6px;
  cursor: pointer;
  transition:
    border-color 0.15s,
    background 0.15s;
}

.candidate:hover {
  border-color: #a9c0f5;
}

.candidate.inChain {
  border-color: #2b5aed;
  background: #f7f9ff;
}

.c-check {
  color: #c9cdd4;
}

.candidate.inChain .c-check {
  color: #00b42a;
}

.c-label {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: #1f2329;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chain {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.chain-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  background: #f7f8fa;
  border-radius: 6px;
}

.chain-no {
  flex: 0 0 18px;
  height: 18px;
  line-height: 18px;
  text-align: center;
  border-radius: 50%;
  background: #2b5aed;
  color: #fff;
  font-size: 11px;
  font-weight: 600;
}

.chain-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: #1f2329;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chain-empty {
  padding: 12px;
  border: 1px dashed #dcdfe6;
  border-radius: 6px;
  font-size: 12px;
  color: #8f959e;
  text-align: center;
  line-height: 1.6;
}

.failover {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: #646a73;
  padding-top: 4px;
  border-top: 1px solid #f0f1f2;
}
</style>
