<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useProviderStore } from '@/stores/provider';
import { toastError } from '@/api/client';
import { formatCost } from '@/utils/format';
import { CAPABILITY_META, type Capability } from '@shuzi/contracts';
import type {
  CostBucket,
  CostReport,
  HealthBoard,
  ProviderConfigView,
  ProviderDescriptor,
} from '@shuzi/contracts';
import {
  fetchCostReport,
  fetchHealthBoard,
  fetchProviderOptions,
} from '@/api/providers';
import SchemaField, {
  type SchemaFieldDef,
} from '@/components/settings/SchemaField.vue';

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

/** 云端拉取的候选项（按字段 key 存，切换服务商时清空） */
const remoteOptions = reactive<Record<string, SchemaFieldDef['options']>>({});
const loadingOptions = reactive<Record<string, boolean>>({});

const testing = ref(false);
const testResult = ref<{
  ok: boolean;
  detail?: string;
  actions?: Array<{ label: string; url: string }>;
} | null>(null);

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

/**
 * 当前实例已保存的密钥掩码（后端只回掩码，永不回明文）。
 * 用来做「回显」：输入框保持留空语义（留空=不改），
 * 但界面要能看出「这里已经有一把有效密钥」。
 */
const secretMask = ref<Record<string, string>>({});

/* ────────────────────── 服务商预设（大模型） ────────────────────── */

interface LlmPreset {
  key: string;
  label: string;
  baseUrl: string;
  models: string[];
  hint: string;
  /** 该厂商申请 Key 的入口 */
  applyUrl?: string;
}

/**
 * 大模型服务商预设。
 *
 * 新用户只需要「选预设 + 填 Key」：接口地址和推荐模型自动带出；
 * 模型名跟官方现行命名（deepseek-chat 已于 2026-07 下线）。
 * 高级设置里仍可改地址/模型/参数，向导不牺牲灵活性。
 */
const LLM_PRESETS: LlmPreset[] = [
  {
    key: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    hint: '官方现行模型：flash 日常够用，pro 适合复杂推理',
    applyUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    key: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-flash', 'glm-4-air', 'glm-4-plus'],
    hint: 'glm-4-flash 有免费额度，适合先跑通',
    applyUrl: 'https://bigmodel.cn/usercenter/apikeys',
  },
  {
    key: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-turbo', 'qwen-max'],
    hint: '阿里云百炼控制台申请 Key',
    applyUrl: 'https://bailian.console.aliyun.com/cn-beijing#/api-key',
  },
  {
    key: 'doubao',
    label: '豆包',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    models: [
      'doubao-seed-2-1-lite-260915',
      'doubao-seed-2-1-turbo-260628',
      'doubao-seed-2-1-pro-260915',
    ],
    hint: '方舟一键开通即用，每模型送 50 万 token 免费额度；安心体验开启时超额自动暂停、不扣费',
    applyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apikey',
  },
  {
    key: 'kimi',
    label: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k'],
    hint: '月之暗面开放平台申请 Key',
    applyUrl: 'https://platform.moonshot.cn/console/api-keys',
  },
  {
    key: 'ollama',
    label: '本地 Ollama',
    baseUrl: 'http://localhost:11434/v1',
    models: ['qwen2.5', 'deepseek-r1', 'llama3.1'],
    hint: '本地部署，API Key 随意填',
    applyUrl: 'https://ollama.com/download',
  },
  {
    key: 'custom',
    label: '自定义',
    baseUrl: '',
    models: [],
    hint: '自行填写接口地址与模型名',
  },
];

const presetKey = ref('custom');

const isLlmProvider = computed(
  () => activeDescriptor.value?.id === 'llm-openai-compat',
);

const activePreset = computed(
  () => LLM_PRESETS.find((p) => p.key === presetKey.value) ?? null,
);

const modelOptions = computed<string[]>(() => activePreset.value?.models ?? []);

/** 字段分区：密钥与模型是「填了就能用」的核心，其余进高级 */
/**
 * 哪些字段放「基础区」。
 *
 * 密码类必填自不必说；model / mode / imageUrl / resourceId 属于
 * 「不说就没法用」的关键选择，藏在高级里会导致配完跑不起来。
 * 其它服务商没有这些 key，不受影响。
 */
const BASIC_KEYS = new Set([
  'model',
  'mode',
  'imageUrl',
  'resourceId',
  // 对象存储：地址/地域/桶不填就没法上传，不能藏进高级
  'endpoint',
  'region',
  'bucket',
  // 数字人：形象与输出地址是「不填就跑不起来」的关键项（火山/腾讯/阿里各异，
  // 各服务商只命中自己有的 key）
  'virtualmanKey',
  'avatarId',
  'outputOssUrl',
  // COS：权限策略影响能否公网读取，放在基础区更好理解
  'acl',
  // 多服务商字段：选哪家决定后面填什么，藏在高级里等于让人瞎填
  'vendor',
  // 语音合成：AppKey 与默认音色是「不填跑不出声音」的核心
  'appId',
  'defaultVoice',
  // 腾讯数字人：驱动方式决定是否需要音频
  'driverMode',
]);

function isBasicField(f: SchemaFieldDef): boolean {
  return f.type === 'password' || BASIC_KEYS.has(f.key);
}

const basicFields = computed<SchemaFieldDef[]>(() =>
  (activeDescriptor.value?.fields ?? []).filter(isBasicField),
);
const advFields = computed<SchemaFieldDef[]>(() =>
  (activeDescriptor.value?.fields ?? []).filter((f) => !isBasicField(f)),
);

function fieldModel(f: SchemaFieldDef): string | number | boolean | undefined {
  return f.type === 'password'
    ? form.secrets[f.key]
    : (form.options[f.key] as string | number | boolean | undefined);
}

function setFieldModel(f: SchemaFieldDef, v: string | number | boolean): void {
  if (f.type === 'password') form.secrets[f.key] = String(v);
  else form.options[f.key] = v;
}

/**
 * 选项自带的默认值联动。
 *
 * 典型场景：语音合成切到火山引擎时，把「默认音色」一起换成火山的音色、
 * 清掉上一家的 API 域名 —— 否则会拿阿里云的音色去调火山接口。
 */
function applyOptionDefaults(
  f: SchemaFieldDef,
  value: string | number | boolean,
): void {
  const hit = f.options?.find((o) => o.value === String(value));
  const defaults = (hit as { defaults?: Record<string, unknown> } | undefined)
    ?.defaults;
  if (!defaults) return;
  for (const [key, v] of Object.entries(defaults)) {
    form.options[key] = v as string | number | boolean;
  }
}

function applyPreset(): void {
  const p = activePreset.value;
  if (!p || p.key === 'custom') return;
  form.options.baseUrl = p.baseUrl;
  if (p.models.length > 0) form.options.model = p.models[0];
}

/** 载入已有配置时按接口地址反推预设，避免预设与配置内容脱节 */
function inferPreset(): void {
  const baseUrl = String(form.options.baseUrl ?? '').replace(/\/+$/, '');
  const hit = LLM_PRESETS.find(
    (p) => p.baseUrl && p.baseUrl.replace(/\/+$/, '') === baseUrl,
  );
  presetKey.value = hit ? hit.key : 'custom';
}

/* ────────────────────── 配置完成度 ────────────────────── */

/**
 * 「哪些能力已经能用了」一目了然。
 * 数据来自已启用配置的 enabledCapabilities —— 和运行时路由选择同源。
 */
/**
 * 某能力该跳到哪个服务商。
 *
 * 数字人、对象存储都有多家实现，硬编码一家会让「已配腾讯」的用户
 * 点进去看到火山。优先跳到当前已配置该能力的实例所属服务商。
 */
function providerForCapability(cap: Capability, fallback: string): string {
  const configured = store.configs.find(
    (c) => c.enabled && c.enabledCapabilities.includes(cap),
  );
  if (configured) return configured.providerId;
  return (
    store.catalog.find((c) => c.capabilities.includes(cap))?.id ?? fallback
  );
}

const readiness = computed(() => {
  const caps = new Set<string>();
  for (const c of store.configs) {
    if (!c.enabled) continue;
    // 健康检查明确失败（如密钥无效、服务未开通）不算可用，避免绿点误导
    if (c.health && c.health.ok === false) continue;
    for (const cap of c.enabledCapabilities) caps.add(cap);
  }
  return [
    {
      label: '热点数据',
      ok: caps.has('hotspot.ranking') || caps.has('hotspot.works'),
      providerId: providerForCapability('hotspot.ranking', 'redfox'),
    },
    {
      label: 'AI 文案',
      ok: caps.has('llm.chat'),
      providerId: 'llm-openai-compat',
    },
    {
      label: '语音合成',
      ok: caps.has('tts.synthesize'),
      providerId: 'cloud-tts',
    },
    {
      label: '视频生成',
      ok: caps.has('video.generate'),
      providerId: 'cloud-video',
    },
    {
      label: '数字人',
      ok: caps.has('avatar.render'),
      providerId: providerForCapability('avatar.render', 'volc-avatar'),
    },
    {
      label: '对象存储',
      ok: caps.has('storage.upload'),
      providerId: providerForCapability('storage.upload', 'object-storage'),
    },
    {
      label: '本地成片',
      ok: caps.has('video.compose'),
      providerId: 'local-compose',
    },
    {
      label: '一键分发',
      ok: caps.has('publish.video'),
      providerId: 'publish-multi',
    },
  ];
});

function gotoProvider(providerId: string): void {
  const d = store.catalog.find((c) => c.id === providerId);
  if (d) selectProvider(d.id);
}

const activeDescriptor = computed<ProviderDescriptor | undefined>(() =>
  store.catalog.find((c) => c.id === activeProviderId.value),
);

/** 当前服务商下的所有配置实例（支持一套服务商配多份：生产 + 备用） */
const providerConfigs = computed(() =>
  store.configs.filter((c) => c.providerId === activeProviderId.value),
);

/* ────────────────────── 功能分组（同一功能多服务商） ────────────────────── */

/**
 * 同一个功能只占一个菜单，服务商在菜单内切换。
 *
 * 数字人、对象存储都是「一套接口契约 + 多家实现」：
 * 把它们拆成三个菜单，用户看到的是三份重复的功能；
 * 合并后左栏是「数字人」，进到表单里再选火山 / 腾讯 / 阿里。
 *
 * 切换服务商 = 换一份配置实例与字段（各家的 Key、形象、输出地址本来就不同）。
 */
interface ProviderGroup {
  key: string;
  /** 左栏菜单名 */
  label: string;
  /** 菜单副标题：可用服务商一览 */
  vendor: string;
  providerIds: string[];
  /** 组内展示名：菜单里不必再重复「数字人」前缀 */
  aliases: Record<string, string>;
}

const PROVIDER_GROUPS: ProviderGroup[] = [
  {
    key: 'avatar',
    label: '数字人',
    vendor: '火山引擎 / 腾讯云 / 阿里云',
    providerIds: ['volc-avatar', 'tencent-avatar', 'aliyun-avatar'],
    aliases: {
      'volc-avatar': '火山引擎',
      'tencent-avatar': '腾讯云数智人',
      'aliyun-avatar': '阿里云 ICE',
    },
  },
  {
    key: 'storage',
    label: '对象存储（可选）',
    vendor: '火山 TOS / 阿里 OSS / 腾讯 COS',
    providerIds: ['object-storage', 'tencent-cos'],
    aliases: {
      'object-storage': 'S3 兼容（火山/阿里/MinIO）',
      'tencent-cos': '腾讯云 COS',
    },
  },
  {
    key: 'hotspot',
    label: '热点数据源',
    vendor: '红狐 / TikHub',
    providerIds: ['redfox', 'tikhub'],
    aliases: {
      redfox: '红狐数据',
      tikhub: 'TikHub',
    },
  },
];

interface CatalogEntry {
  key: string;
  label: string;
  vendor: string;
  providerIds: string[];
  requiresPaidKey: boolean;
}

/** 左栏目录：分组后的服务商只出现一次，位置跟随组内第一个服务商 */
const catalogEntries = computed<CatalogEntry[]>(() => {
  const ids = new Set(store.catalog.map((c) => c.id));
  const seen = new Set<string>();
  const out: CatalogEntry[] = [];
  for (const d of store.catalog) {
    const group = PROVIDER_GROUPS.find((g) => g.providerIds.includes(d.id));
    if (!group) {
      out.push({
        key: d.id,
        label: d.label,
        vendor: d.vendor,
        providerIds: [d.id],
        requiresPaidKey: Boolean(d.requiresPaidKey),
      });
      continue;
    }
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    const members = group.providerIds.filter((id) => ids.has(id));
    out.push({
      key: group.key,
      label: group.label,
      vendor: group.vendor,
      providerIds: members,
      requiresPaidKey: store.catalog.some(
        (c) => members.includes(c.id) && c.requiresPaidKey,
      ),
    });
  }
  return out;
});

/** 当前选中的服务商属于哪个功能组（不属于任何组时为空） */
const activeGroup = computed<ProviderGroup | undefined>(() =>
  PROVIDER_GROUPS.find((g) => g.providerIds.includes(activeProviderId.value)),
);

/** 组内可选的服务商（按定义顺序） */
const groupMembers = computed<ProviderDescriptor[]>(() => {
  const group = activeGroup.value;
  if (!group) return [];
  return group.providerIds
    .map((id) => store.catalog.find((c) => c.id === id))
    .filter((d): d is ProviderDescriptor => Boolean(d));
});

function vendorLabel(providerId: string): string {
  const group = PROVIDER_GROUPS.find((g) => g.providerIds.includes(providerId));
  return (
    group?.aliases[providerId] ??
    store.catalog.find((c) => c.id === providerId)?.label ??
    providerId
  );
}

/** 该服务商是否已有配置实例（切换按钮上点个绿点） */
function vendorConfigured(providerId: string): boolean {
  return store.configs.some((c) => c.providerId === providerId);
}

/** 点目录项：单服务商直接选；功能组优先落到「已配置」的那家 */
function selectEntry(entry: CatalogEntry): void {
  const first = entry.providerIds[0];
  if (!first) return;
  const configured = entry.providerIds.find((id) => vendorConfigured(id));
  selectProvider(configured ?? first);
}

/** 配置名称占位：跟着当前功能走，别再写死「红狐」 */
const namePlaceholder = computed(() => {
  // 组内用功能名（如「热点数据源」），不带服务商前缀
  const label =
    activeGroup.value?.label ?? activeDescriptor.value?.label ?? '服务';
  const base = label.replace(/（[^）]*）/g, '').trim();
  return `如：${base}-生产 / ${base}-备用`;
});

function onFieldChange(f: SchemaFieldDef, v: string | number | boolean): void {
  setFieldModel(f, v);
  applyOptionDefaults(f, v);
}

/**
 * 把云端拉到的候选项并进字段定义。
 *
 * 云端值排在前面（那是账号里真实可用的），schema 里的静态值留作兜底；
 * 同值去重，避免一个音色出现两次。
 */
/** 顶部「去申请 / 开通」：优先跟随当前选中的服务商选项 */
const applyLink = computed(() => {
  const d = activeDescriptor.value;
  if (!d) return '';
  for (const f of d.fields) {
    if (f.type !== 'select') continue;
    const current = String(form.options[f.key] ?? '');
    const hit = f.options?.find((o) => o.value === current) as
      { link?: string } | undefined;
    if (hit?.link) return hit.link;
  }
  return d.applyUrl ?? '';
});

function fieldWithOptions(f: SchemaFieldDef): SchemaFieldDef {
  const remote = remoteOptions[f.key];
  const seen = new Set((remote ?? []).map((o) => o.value));
  const merged = [
    ...(remote ?? []),
    ...(f.options ?? []).filter((o) => !seen.has(o.value)),
  ];

  // 选项可声明依赖：只显示当前服务商对应的音色 / 模型，避免跨厂商选错
  const visible = merged.filter((o) => {
    if (!o.when) return true;
    return o.when.values.includes(String(form.options[o.when.field] ?? ''));
  });

  // 依赖字段还没值时不要把所有选项都藏掉，退回完整列表更安全
  const options = visible.length ? visible : merged;
  if (!remote?.length && options.length === (f.options?.length ?? 0)) return f;
  return { ...f, options };
}

/** 点「拉取云端列表」：用当前表单里的 Key 去问服务商 */
async function pullOptions(f: SchemaFieldDef): Promise<void> {
  const d = activeDescriptor.value;
  if (!d) return;
  loadingOptions[f.key] = true;
  try {
    const list = await fetchProviderOptions({
      providerId: d.id,
      field: f.key,
      options: { ...form.options },
      secrets: { ...form.secrets },
      configId: activeConfigId.value || undefined,
    });
    remoteOptions[f.key] = list;
    if (!list.length) {
      ElMessage.warning('云端没有返回可选项，可以直接手动填写');
      return;
    }
    // 当前没值时顺手选中第一项，少一次点击
    const current = String(fieldModel(f) ?? '').trim();
    if (!current) setFieldModel(f, list[0]?.value ?? '');
    ElMessage.success(`已拉取 ${list.length} 个可选项`);
  } catch (e) {
    toastError(e);
  } finally {
    loadingOptions[f.key] = false;
  }
}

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
    const first = catalogEntries.value[0];
    if (first) selectEntry(first);
  } catch (e) {
    toastError(e);
  }
});

function selectProvider(id: string): void {
  activeProviderId.value = id;
  // 换服务商 = 换一套云端资源，旧候选值不能带过去
  for (const k of Object.keys(remoteOptions)) delete remoteOptions[k];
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
    // 老配置可能没有新加的字段（如「服务商」），用 schema 默认值补齐，
    // 否则下拉是空的，用户会以为配置坏了
    for (const f of d.fields) {
      if (f.secret || f.defaultValue === undefined) continue;
      if (form.options[f.key] === undefined) {
        form.options[f.key] = f.defaultValue;
      }
    }
    form.secrets = {};
    secretMask.value = { ...(cfg.secretMask ?? {}) };
    form.enabledCapabilities = [...cfg.enabledCapabilities];
    form.priority = cfg.priority;
    form.enabled = cfg.enabled;
    inferPreset();
    return;
  }

  // 新建实例：套用 schema 里的默认值
  form.name = '';
  form.options = {};
  form.secrets = {};
  secretMask.value = {};
  form.enabledCapabilities = [...d.capabilities];
  form.priority = 100;
  form.enabled = true;

  for (const f of d.fields) {
    if (f.defaultValue !== undefined) {
      if (f.secret) form.secrets[f.key] = '';
      else form.options[f.key] = f.defaultValue;
    }
  }

  inferPreset();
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

  // 必填项兜底：el-form-item 的 required 只是星号，不会真的拦保存
  const missing = d.fields
    .filter((f) => {
      if (!f.required) return false;
      // 已存在的配置：密钥留空 = 保持原值，不算缺失
      if (f.secret) return activeConfigId.value ? false : !form.secrets[f.key];
      const v = form.options[f.key];
      return v === undefined || v === null || String(v).trim() === '';
    })
    .map((f) => f.label);
  if (missing.length) {
    ElMessage.warning(`请先填写：${missing.join('、')}`);
    return;
  }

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

    // 同步掩码并清空输入框：避免刚保存的明文留在界面上，
    // 同时立刻看到「已保存」的回显
    const saved = store.configs.find((c) => c.id === id);
    if (saved) secretMask.value = { ...(saved.secretMask ?? {}) };
    for (const k of Object.keys(form.secrets)) form.secrets[k] = '';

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

/* ────────────────── 健康看板与成本统计（D6/D7/D8） ────────────────── */

/**
 * 看板默认收起。
 *
 * 这一页的主线是「配服务商」，看板是旁路信息。
 * 一进来就铺两张表会把配置入口压到屏幕外。
 * 展开时再请求 —— 没人看的时候不该白白查库。
 */
const openBoards = ref<string[]>([]);
/** 运行看板抽屉（旁路能力，不占配置页主流程） */
const boardsDrawerVisible = ref(false);
const boardsLoading = ref(false);
const boardError = ref('');
const healthBoard = ref<HealthBoard | null>(null);
const costReport = ref<CostReport | null>(null);
const costTab = ref<'provider' | 'capability' | 'day'>('provider');
const costDays = ref(7);

async function onBoardChange(names: string[]): Promise<void> {
  boardsLoading.value = true;
  boardError.value = '';
  try {
    if (names.includes('health') && !healthBoard.value) {
      healthBoard.value = await fetchHealthBoard();
    }
    if (names.includes('cost') && !costReport.value) {
      costReport.value = await fetchCostReport(costDays.value);
    }
  } catch (e) {
    boardError.value = e instanceof Error ? e.message : '看板数据加载失败';
  } finally {
    boardsLoading.value = false;
  }
}

/** 刷新看板（两个都重新拉） */
async function refreshBoards(): Promise<void> {
  boardsLoading.value = true;
  boardError.value = '';
  try {
    const [h, c] = await Promise.all([
      fetchHealthBoard(),
      fetchCostReport(costDays.value),
    ]);
    healthBoard.value = h;
    costReport.value = c;
  } catch (e) {
    boardError.value = e instanceof Error ? e.message : '看板数据加载失败';
  } finally {
    boardsLoading.value = false;
  }
}

/** 切换统计天数 */
async function onCostDaysChange(): Promise<void> {
  boardsLoading.value = true;
  try {
    costReport.value = await fetchCostReport(costDays.value);
  } catch (e) {
    toastError(e);
  } finally {
    boardsLoading.value = false;
  }
}

/** 当前成本 Tab 对应的数据 */
const costBuckets = computed<CostBucket[]>(() => {
  const r = costReport.value;
  if (!r) return [];
  if (costTab.value === 'provider') return r.byProvider;
  if (costTab.value === 'capability') return r.byCapability;
  return r.byDay;
});

/** 成本条目的展示名：能力要翻译成中文，服务商取配置里的中文名 */
function costLabel(bucket: CostBucket): string {
  if (costTab.value === 'capability') {
    const meta = CAPABILITY_META[bucket.key as Capability];
    return meta?.label ?? bucket.label;
  }
  if (costTab.value === 'provider') {
    return (
      store.catalog.find((p) => p.id === bucket.key)?.label ?? bucket.label
    );
  }
  return bucket.label;
}

/** 成功率（无调用时显示 -） */
function successRate(ok: number, total: number): string {
  if (!total) return '-';
  return `${Math.round((ok / total) * 100)}%`;
}

/**
 * 进度条按什么量画。
 *
 * 金额全为 0 时（比如热榜这种免费能力、或者 Key 还没配），
 * 按金额画就全是空槽，看起来像「坏了」。
 * 这时退回按调用次数画 —— 至少能看出「哪家调得多」。
 */
const costMax = computed(() =>
  Math.max(...costBuckets.value.map((b) => b.amount), 0),
);
const callMax = computed(() =>
  Math.max(...costBuckets.value.map((b) => b.calls), 0),
);
/** true = 按金额，false = 按次数 */
const useAmountBar = computed(() => costMax.value > 0);

function barWidth(b: CostBucket): string {
  const max = useAmountBar.value ? costMax.value : callMax.value;
  const val = useAmountBar.value ? b.amount : b.calls;
  if (!max || !val) return '0%';
  // 最小 2%：有值但很小的时候也要看得见
  return `${Math.max(2, Math.round((val / max) * 100))}%`;
}
</script>

<template>
  <div class="settings-page">
    <header class="page-head">
      <div>
        <h1 class="title">服务配置</h1>
        <p class="sub">密钥加密存储、接口只回掩码；保存后立即生效，无需重启</p>
      </div>
      <!-- 运行看板是旁路能力，收进抽屉 —— 不再通栏横在页面底部打断主流程 -->
      <el-button class="boards-btn" @click="boardsDrawerVisible = true">
        <el-icon class="boards-btn-icon"><Histogram /></el-icon>
        运行看板
      </el-button>
    </header>

    <!-- 配置完成度：一眼看出哪些能力还不能用，点击直达对应服务商 -->
    <div class="ready-bar">
      <span class="ready-label">配置完成度</span>
      <button
        v-for="r in readiness"
        :key="r.label"
        type="button"
        class="ready-item"
        :class="{ ok: r.ok }"
        @click="gotoProvider(r.providerId)"
      >
        <span class="ready-dot" />
        {{ r.label }}
      </button>
      <span class="ready-hint">绿点=已可用，灰点=未配置（点击直达）</span>
    </div>

    <div class="layout">
      <!-- 左：Provider 目录 -->
      <aside class="catalog">
        <div class="panel-title">服务商</div>
        <button
          v-for="c in catalogEntries"
          :key="c.key"
          class="catalog-item"
          :class="{ active: c.providerIds.includes(activeProviderId) }"
          @click="selectEntry(c)"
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
            {{ activeGroup?.label ?? activeDescriptor.label }} 配置
            <span v-if="activeDescriptor.notes" class="notes">
              {{ activeDescriptor.notes }}
            </span>
          </div>

          <!-- 同一功能多服务商：在菜单内切换，切换即换一套字段与实例 -->
          <div v-if="activeGroup" class="preset-box vendor-box">
            <div class="preset-head">
              <span class="preset-title">服务商</span>
              <span class="preset-hint">{{ activeDescriptor.vendor }}</span>
            </div>
            <el-radio-group
              :model-value="activeProviderId"
              class="preset-group"
              @update:model-value="selectProvider($event as string)"
            >
              <el-radio-button
                v-for="m in groupMembers"
                :key="m.id"
                :value="m.id"
              >
                {{ vendorLabel(m.id) }}
                <span
                  v-if="vendorConfigured(m.id)"
                  class="vendor-dot"
                  title="已配置"
                />
              </el-radio-button>
            </el-radio-group>
          </div>

          <!-- 开通与申请：只给入口和顺序，不写站内文档 -->
          <div
            v-if="
              activeDescriptor.setupSteps?.length || activeDescriptor.applyUrl
            "
            class="setup-box"
          >
            <div class="setup-head">
              <span class="setup-title">开通与申请</span>
              <span class="setup-links">
                <a
                  v-if="activeDescriptor.docsUrl"
                  class="setup-apply"
                  :href="activeDescriptor.docsUrl"
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  接口文档 ↗
                </a>
                <a
                  v-if="applyLink"
                  class="setup-apply"
                  :href="applyLink"
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  去申请 / 开通 ↗
                </a>
              </span>
            </div>
            <ol class="setup-steps">
              <li
                v-for="(step, i) in activeDescriptor.setupSteps ?? []"
                :key="i"
              >
                {{ step }}
              </li>
            </ol>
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
            <el-button v-perm="'settings:write'" size="small" @click="newConfig"
              >新建实例</el-button
            >
            <el-button
              v-if="activeConfigId"
              v-perm="'settings:write'"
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
              <el-input v-model="form.name" :placeholder="namePlaceholder" />
            </el-form-item>

            <!-- 大模型向导：选预设 → 填 Key → 选模型，地址自动带出 -->
            <div v-if="isLlmProvider" class="preset-box">
              <div class="preset-head">
                <span class="preset-title">服务商预设</span>
                <span class="preset-hint">{{
                  activePreset?.hint ?? '选预设自动带出接口地址与推荐模型'
                }}</span>
                <a
                  v-if="activePreset?.applyUrl"
                  class="setup-apply"
                  :href="activePreset.applyUrl"
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  去申请 / 获取 Key ↗
                </a>
              </div>
              <el-radio-group
                v-model="presetKey"
                class="preset-group"
                @change="applyPreset"
              >
                <el-radio-button
                  v-for="p in LLM_PRESETS"
                  :key="p.key"
                  :value="p.key"
                >
                  {{ p.label }}
                </el-radio-button>
              </el-radio-group>
            </div>

            <!-- 基础字段：密钥 + 模型，填完这两类基本就能用 -->
            <el-form-item
              v-for="f in basicFields"
              :key="f.key"
              :label="f.label"
              :required="f.required"
            >
              <SchemaField
                :field="fieldWithOptions(f)"
                :model-value="fieldModel(f)"
                :model-options="f.key === 'model' ? modelOptions : undefined"
                :mask="f.type === 'password' ? secretMask[f.key] : undefined"
                :remote-loading="loadingOptions[f.key]"
                @fetch-options="pullOptions(f)"
                @update:model-value="onFieldChange(f, $event)"
              />
            </el-form-item>

            <!-- 高级设置：接口地址、生成参数、能力与优先级，默认收起 -->
            <el-collapse class="adv-collapse">
              <el-collapse-item name="adv">
                <template #title>
                  <span class="adv-title">高级设置</span>
                  <span class="adv-hint"
                    >接口地址、生成参数、启用能力与优先级</span
                  >
                </template>

                <el-form-item
                  v-for="f in advFields"
                  :key="f.key"
                  :label="f.label"
                  :required="f.required"
                >
                  <SchemaField
                    :field="fieldWithOptions(f)"
                    :model-value="fieldModel(f)"
                    :model-options="
                      f.key === 'model' ? modelOptions : undefined
                    "
                    :mask="
                      f.type === 'password' ? secretMask[f.key] : undefined
                    "
                    :remote-loading="loadingOptions[f.key]"
                    @fetch-options="pullOptions(f)"
                    @update:model-value="onFieldChange(f, $event)"
                  />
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
                  <el-input-number
                    v-model="form.priority"
                    :min="1"
                    :max="999"
                  />
                  <span class="help"
                    >数字越小越优先。配两套 key 时，生产填 10、备用填 20。</span
                  >
                </el-form-item>
              </el-collapse-item>
            </el-collapse>

            <div class="actions">
              <el-button
                v-perm="'settings:write'"
                type="primary"
                :loading="store.saving"
                @click="onSave"
              >
                保存配置
              </el-button>
              <el-button
                v-perm="'settings:write'"
                :loading="testing"
                @click="onTest"
                >连通性测试</el-button
              >
              <div v-if="testResult" class="test-box">
                <el-alert
                  :type="testResult.ok ? 'success' : 'error'"
                  :closable="false"
                  :title="
                    testResult.detail ??
                    (testResult.ok ? '连通正常' : '连接失败')
                  "
                  class="test-alert"
                />
                <div v-if="testResult.actions?.length" class="test-actions">
                  <span class="test-actions-label">去处理：</span>
                  <a
                    v-for="a in testResult.actions"
                    :key="a.url"
                    :href="a.url"
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    {{ a.label }} ↗
                  </a>
                </div>
              </div>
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
        <el-button
          v-perm="'settings:write'"
          type="primary"
          :loading="routeSaving"
          @click="saveRoute"
        >
          保存
        </el-button>
      </template>
    </el-drawer>

    <!-- 运行看板（D6/D7/D8）。抽屉内默认收起，展开时才请求数据 -->
    <el-drawer
      v-model="boardsDrawerVisible"
      size="min(880px, 92vw)"
      class="boards-drawer"
    >
      <template #header>
        <div class="drawer-head">
          <span class="drawer-title">运行看板</span>
          <el-button
            size="small"
            text
            :loading="boardsLoading"
            @click="refreshBoards"
          >
            刷新
          </el-button>
        </div>
      </template>

      <div class="boards-panel">
        <el-alert
          v-if="boardError"
          :title="boardError"
          type="warning"
          :closable="false"
          show-icon
          class="board-error"
        />

        <el-collapse v-model="openBoards" @change="onBoardChange">
          <el-collapse-item name="health">
            <template #title>
              <span class="board-title">健康看板</span>
              <span v-if="healthBoard" class="board-hint">
                {{ healthBoard.summary.healthy }} 正常 ·
                {{ healthBoard.summary.degraded }} 异常 · 24h
                {{ healthBoard.summary.calls24h }} 次调用
              </span>
            </template>

            <div v-if="!healthBoard" class="board-empty">展开后加载…</div>
            <div v-else class="health-list">
              <div
                v-for="c in healthBoard.configs"
                :key="c.id"
                class="health-item"
                :class="{ 'is-bad': !c.ok }"
              >
                <div class="health-main">
                  <span class="dot" :class="c.ok ? 'ok' : 'bad'" />
                  <span class="health-name" :title="c.name">{{ c.name }}</span>
                  <el-tag size="small" effect="plain">{{
                    c.providerLabel
                  }}</el-tag>
                  <el-tag
                    v-if="c.consecutiveFailures > 0"
                    size="small"
                    type="danger"
                    effect="plain"
                  >
                    连续失败 {{ c.consecutiveFailures }}
                  </el-tag>
                  <el-tag
                    v-if="!c.enabled"
                    size="small"
                    type="info"
                    effect="plain"
                  >
                    已停用
                  </el-tag>
                </div>
                <div class="health-stats">
                  <span>24h {{ c.last24h.total }} 次</span>
                  <span
                    >成功率
                    {{ successRate(c.last24h.ok, c.last24h.total) }}</span
                  >
                  <span v-if="c.last24h.avgDurationMs"
                    >均 {{ c.last24h.avgDurationMs }}ms</span
                  >
                  <span
                    v-if="c.lastCall"
                    :class="{ 'text-bad': !c.lastCall.ok }"
                  >
                    最近 {{ c.lastCall.durationMs }}ms<template
                      v-if="!c.lastCall.ok"
                      >· {{ c.lastCall.errorCode }}</template
                    >
                  </span>
                  <span v-else class="muted">暂无调用</span>
                </div>
              </div>
            </div>
          </el-collapse-item>

          <el-collapse-item name="cost">
            <template #title>
              <span class="board-title">成本统计</span>
              <span v-if="costReport" class="board-hint">
                近 {{ costReport.range.days }} 天
                {{ formatCost(costReport.total.amount) }} ·
                {{ costReport.total.calls }} 次调用
              </span>
            </template>

            <div class="cost-toolbar">
              <el-radio-group v-model="costTab" size="small">
                <el-radio-button value="provider">按服务商</el-radio-button>
                <el-radio-button value="capability">按能力</el-radio-button>
                <el-radio-button value="day">按天</el-radio-button>
              </el-radio-group>
              <el-select
                v-model="costDays"
                size="small"
                style="width: 104px"
                @change="onCostDaysChange"
              >
                <el-option :value="1" label="今天" />
                <el-option :value="7" label="近 7 天" />
                <el-option :value="30" label="近 30 天" />
              </el-select>
            </div>

            <el-empty
              v-if="costBuckets.length === 0"
              description="该区间还没有调用记录"
              :image-size="60"
            />
            <div v-else class="cost-list">
              <div v-for="b in costBuckets" :key="b.key" class="cost-item">
                <span class="cost-label" :title="b.key">{{
                  costLabel(b)
                }}</span>
                <span class="cost-bar">
                  <span
                    class="cost-bar-fill"
                    :class="{ 'is-calls': !useAmountBar }"
                    :style="{ width: barWidth(b) }"
                  />
                </span>
                <span class="cost-amount">{{ formatCost(b.amount) }}</span>
                <span class="cost-calls">
                  {{ b.calls }} 次<template v-if="b.failed">
                    · {{ b.failed }} 失败</template
                  >
                </span>
              </div>
            </div>
          </el-collapse-item>
        </el-collapse>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
/**
 * 页面自身不滚动：高度锁死、溢出隐藏，
 * 滚动交给左右两栏各自承担 —— 左栏翻服务商时右栏表单不跟着跑。
 */
.settings-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: 12px;
  overflow: hidden;
  box-sizing: border-box;
}

.page-head {
  flex: 0 0 auto;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
}

.page-head .title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  color: #1f2329;
}

.page-head .sub {
  margin: 6px 0 0;
  font-size: 13px;
  color: #8f959e;
}

.boards-btn {
  flex: 0 0 auto;
}

.boards-btn-icon {
  margin-right: 4px;
}

.layout {
  /* 占满剩余高度；两栏同高、各自滚动 */
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 260px 1fr;
  gap: 12px;
  align-items: stretch;
}

.catalog,
.form-panel {
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
  padding: 14px;
  /* 独立滚动的关键：grid 子项默认 min-height:auto，
     不归零的话内容会把整页撑开 */
  min-height: 0;
  overflow-y: auto;
}

.panel-title {
  font-size: 15px;
  font-weight: 600;
  color: #1f2329;
  margin-bottom: 10px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.notes {
  font-size: 12px;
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
  font-size: 12px;
  color: #8f959e;
  margin-left: 4px;
}

/* ── 服务商预设（大模型向导） ── */
.preset-box {
  margin-bottom: 14px;
  padding: 12px 14px;
  background: #f7f9ff;
  border: 1px solid #e3ebff;
  border-radius: 8px;
}

.preset-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 8px;
}

.preset-title {
  font-size: 13px;
  font-weight: 500;
  color: #1f2329;
  white-space: nowrap;
}

.preset-hint {
  font-size: 12px;
  color: #8f959e;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset-group {
  display: flex;
  flex-wrap: wrap;
}

/* 服务商切换：与预设区同一套视觉，切换按钮上带「已配置」小绿点 */
.vendor-box {
  margin-bottom: 12px;
}

.setup-box {
  margin-bottom: 12px;
  padding: 10px 14px;
  background: #fbfcfd;
  border: 1px solid #eef0f2;
  border-radius: 8px;
}

.setup-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.setup-title {
  font-size: 13px;
  font-weight: 500;
  color: #1f2329;
}

.setup-links {
  display: flex;
  gap: 14px;
}

.setup-apply {
  font-size: 12px;
  color: #2f6bff;
  text-decoration: none;
  white-space: nowrap;
}

.setup-apply:hover {
  text-decoration: underline;
}

.setup-steps {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.7;
  color: #6b7280;
}

.vendor-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-left: 5px;
  vertical-align: middle;
  background: #2f9e6e;
  border-radius: 50%;
}

/* ── 高级设置折叠 ── */
.adv-collapse {
  margin: 4px 0 14px;
  border-top: 1px solid #f0f1f2;
  border-bottom: 1px solid #f0f1f2;
}

.adv-title {
  font-size: 13px;
  font-weight: 500;
  color: #1f2329;
}

.adv-hint {
  margin-left: 10px;
  font-size: 12px;
  color: #8f959e;
}

.adv-collapse :deep(.el-collapse-item__wrap) {
  padding: 12px 4px 4px;
  background: transparent;
}

/* ── 配置完成度 ── */
.ready-bar {
  /* 钉在页面顶部：两栏怎么滚它都不动 */
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-bottom: 12px;
  padding: 10px 14px;
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
}

.ready-label {
  font-size: 13px;
  font-weight: 500;
  color: #1f2329;
}

.ready-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: none;
  background: transparent;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 13px;
  color: #8f959e;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s;
}

.ready-item:hover {
  background: #f2f3f5;
}

.ready-item.ok {
  color: #1f2329;
}

.ready-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #d0d3d9;
}

.ready-item.ok .ready-dot {
  background: #22a06b;
}

.ready-hint {
  margin-left: auto;
  font-size: 12px;
  color: #b6bcc4;
}

.inst-empty {
  flex: 1 0 100%;
  font-size: 12px;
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

/**
 * 侧栏层级：面板标题 15/600 > 条目标题 14/500 > 副标题 12/400。
 * 全站放大字号时这里曾一度并成 15/13，标题和副标题几乎同层级，
 * 扫视时分不清「服务商名」和「厂商说明」，这里专门压一档。
 */
.c-name {
  font-size: 14px;
  color: #1f2329;
  font-weight: 500;
}

.c-vendor {
  font-size: 12px;
  color: #8f959e;
  margin: 3px 0 5px;
  line-height: 1.5;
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
  font-size: 13px;
  color: #1f2329;
  font-weight: 500;
}

.r-chain {
  font-size: 12px;
  color: #8f959e;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.help {
  margin-top: 2px;
  font-size: 13px;
  color: #8f959e;
  line-height: 1.4;
}

/* 密钥已保存的回显行：成功色，但低调 */
.secret-mask {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
  font-size: 12px;
  color: #2f9e6e;
}

.secret-mask-icon {
  font-size: 13px;
}

.caps {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.cap-group-name {
  font-size: 13px;
  color: #8f959e;
  margin-bottom: 2px;
}

.actions {
  /* 吸底：展开高级设置后不用滚到底也能保存 */
  position: sticky;
  bottom: -14px;
  margin: 0 -14px -14px;
  padding: 12px 14px;
  background: #fff;
  border-top: 1px solid #f0f1f2;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 10px;
}

.test-box {
  width: 100%;
}

.test-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  margin-top: 6px;
  font-size: 12px;
}

.test-actions-label {
  color: #8f959e;
}

.test-actions a {
  color: #2f6bff;
  text-decoration: none;
}

.test-actions a:hover {
  text-decoration: underline;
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
  font-size: 15px;
  font-weight: 600;
  color: #1f2329;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.section-hint {
  font-size: 13px;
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
  font-size: 15px;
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
  font-size: 13px;
  font-weight: 600;
}

.chain-name {
  flex: 1;
  min-width: 0;
  font-size: 15px;
  color: #1f2329;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chain-empty {
  padding: 12px;
  border: 1px dashed #dcdfe6;
  border-radius: 6px;
  font-size: 14px;
  color: #8f959e;
  text-align: center;
  line-height: 1.6;
}

.failover {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  color: #646a73;
  padding-top: 4px;
  border-top: 1px solid #f0f1f2;
}

/* ────────────────── 运行看板 ────────────────── */

/* 抽屉里的看板：不再套卡片壳，避免「卡中卡」 */
.boards-panel {
  padding: 0 4px;
}
/* .drawer-head / .drawer-title 在全局 styles/index.css，与选题池抽屉共用 */

.board-title {
  font-size: 15px;
  font-weight: 500;
  color: #1f2329;
}

.board-hint {
  margin-left: 10px;
  font-size: 13px;
  color: #8f959e;
  /* 窄屏时摘要可以先折行，不能把标题顶出去 */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.board-error {
  margin-bottom: 8px;
}

.board-empty {
  padding: 12px;
  font-size: 14px;
  color: #8f959e;
}

/* ---- 健康看板 ---- */

.health-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.health-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border: 1px solid #eef0f3;
  border-radius: 6px;
  background: #fafbfc;
}

/* 异常项左侧描一道红边，扫一眼就能定位问题 */
.health-item.is-bad {
  border-color: #f5c2c0;
  background: #fffafa;
}

.health-main {
  display: flex;
  align-items: center;
  gap: 6px 8px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 380px;
}

/**
 * 配置名要完整展示：管理端看的是「哪套配置出了问题」，
 * 名字被截断等于没信息。允许换行，不加省略号。
 */
.health-name {
  flex: 1 1 100%;
  font-size: 14px;
  line-height: 1.5;
  color: #1f2329;
  word-break: break-word;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: 0 0 auto;
}

.dot.ok {
  background: #22a06b;
}

.dot.bad {
  background: #d93026;
}

.health-stats {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
  color: #8f959e;
}

.text-bad {
  color: #d93026;
}

.muted {
  color: #b6bcc4;
}

/* ---- 成本统计 ---- */

.cost-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.cost-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cost-item {
  display: grid;
  /* 标签列定宽，条子吃剩余空间，金额和次数定宽右对齐 */
  grid-template-columns: minmax(120px, 220px) 1fr auto auto;
  align-items: center;
  gap: 10px;
  font-size: 14px;
}

.cost-label {
  color: #1f2329;
  line-height: 1.5;
  word-break: break-word;
}

.cost-bar {
  height: 8px;
  border-radius: 4px;
  background: #f0f1f2;
  overflow: hidden;
}

.cost-bar-fill {
  display: block;
  height: 100%;
  border-radius: 4px;
  background: #2b5aed;
  transition: width 0.2s;
}

/* 金额全为 0 时条宽代表调用次数，换个颜色避免被误读成「花了这么多钱」 */
.cost-bar-fill.is-calls {
  background: #b6c2d9;
}

.cost-amount {
  min-width: 60px;
  text-align: right;
  color: #1f2329;
  font-variant-numeric: tabular-nums;
}

.cost-calls {
  min-width: 84px;
  text-align: right;
  color: #8f959e;
}
</style>
