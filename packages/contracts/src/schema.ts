/**
 * 平台契约 Schema —— 前后端唯一真源。
 *
 * 所有对外数据结构都在这里用 Zod 定义一次：
 *   后端  → schema.parse(input)  运行时校验
 *   前端  → z.infer<typeof x>    静态类型
 * 禁止在 apps/ 下重复定义接口类型（CI 会扫描拦截）。
 */

import { z } from 'zod';

/* ────────────────────────── 能力清单 ────────────────────────── */

/** 平台能力。新增能力必须同时更新前端配置表单的 schema 映射。 */
export const CAPABILITIES = [
  // —— 热点数据 ——
  'hotspot.ranking', // 拉取某平台的每日热榜（带赛道分类维度）
  'hotspot.works', // 拉取某赛道下的作品列表
  'hotspot.categories', // 赛道分类词表（本地词表，不走外部 API）
  'content.extract', // 链接提文案（视频/文章 → 文本）
  'content.rewrite', // 文案改写/仿写
  // —— 生成 ——
  'llm.chat', // 通用对话/生成
  'tts.synthesize', // 文本转语音
  'tts.clone', // 音色克隆
  'asr.transcribe', // 语音转文字
  'image.generate', // 文生图
  'video.generate', // 文生视频 / 图生视频
  // —— 数字人（火山 OmniHuman / 腾讯数智人 / 阿里 ICE，按配置路由）——
  'avatar.render', // 形象渲染（口型驱动）
  // —— 成片 ——
  'video.compose', // 字幕/配乐/合成出片
  // —— 分发 ——
  'publish.video', // 发布到视频号/抖音/小红书等
  'storage.upload', // 对象存储
] as const;

export const capabilitySchema = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof capabilitySchema>;

/** 能力的中文展示名与分组，前端配置页与管线编辑器共用 */
export const CAPABILITY_META = {
  'hotspot.ranking': { label: '每日热榜', group: '热点数据' },
  'hotspot.works': { label: '赛道作品', group: '热点数据' },
  'hotspot.categories': { label: '赛道词表', group: '热点数据' },
  'content.extract': { label: '链接提文案', group: '热点数据' },
  'content.rewrite': { label: '文案改写', group: '热点数据' },
  'llm.chat': { label: '通用生成', group: '生成' },
  'tts.synthesize': { label: '语音合成', group: '生成' },
  'tts.clone': { label: '音色克隆', group: '生成' },
  'asr.transcribe': { label: '语音转写', group: '生成' },
  'image.generate': { label: '文生图', group: '生成' },
  'video.generate': { label: '文生视频', group: '生成' },
  'avatar.render': { label: '数字人渲染', group: '数字人' },
  'video.compose': { label: '合成出片', group: '成片' },
  'publish.video': { label: '视频发布', group: '分发' },
  'storage.upload': { label: '对象存储', group: '分发' },
} as const satisfies Record<Capability, { label: string; group: string }>;

/* ────────────────────────── Provider 契约 ────────────────────────── */

/** 配置表单字段类型 —— 前端按此动态渲染，新增服务商前端零改动 */
export const providerFieldTypeSchema = z.enum([
  'text',
  'password',
  'textarea',
  'select',
  'switch',
  'number',
]);
export type ProviderFieldType = z.infer<typeof providerFieldTypeSchema>;

export const providerFieldSpecSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  type: providerFieldTypeSchema,
  required: z.boolean().optional(),
  placeholder: z.string().optional(),
  helpText: z.string().optional(),
  options: z
    .array(
      z.object({
        label: z.string(),
        value: z.string(),
        /** 该选项对应的申请/控制台入口（多服务商字段专用） */
        link: z.string().url().optional(),
        /** 选中该项时自动带出的其它字段默认值（切换服务商时联动） */
        defaults: z.record(z.string(), z.unknown()).optional(),
        /**
         * 只在另一个字段取到指定值时出现。
         * 用于「音色/模型随服务商过滤」，避免把 A 家的音色选到 B 家上。
         */
        when: z
          .object({
            field: z.string(),
            values: z.array(z.string()),
          })
          .optional(),
      }),
    )
    .optional(),
  /** password 类型：存的是密文，接口永不回传明文 */
  secret: z.boolean().optional(),
  defaultValue: z.unknown().optional(),
  /** 该字段去哪获取（控制台页面），前端渲染成「去获取 →」 */
  link: z.object({ label: z.string(), url: z.string().url() }).optional(),
  /** 候选值可由后端接口实时拉取（如数字人形象、发音人） */
  dynamicOptions: z.boolean().optional(),
  /** 是否允许输入候选项之外的自定义值，默认 true */
  allowCustom: z.boolean().optional(),
});
export type ProviderFieldSpec = z.infer<typeof providerFieldSpecSchema>;

/** 运行时拉取的候选项（数字人形象、发音人、桶…） */
export const providerOptionSchema = z.object({
  label: z.string(),
  value: z.string(),
  /** 补充说明，如形象的分辨率 / 音色的性别 */
  hint: z.string().optional(),
});
export type ProviderOption = z.infer<typeof providerOptionSchema>;

/** 运行时调用上下文 */
export const invokeContextSchema = z.object({
  /** 请求 ID，用于日志/链路追踪 */
  requestId: z.string(),
  userId: z.string(),
  tenantId: z.string().optional(),
  /** 显式指定本次使用哪个 Provider 配置（不传则走路由策略） */
  providerConfigId: z.string().optional(),
  timeoutMs: z.number().int().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type InvokeContext = z.infer<typeof invokeContextSchema>;

export const providerDescriptorSchema = z.object({
  /** 唯一 id，形如 `redfox` / `deepseek` / `nls` */
  id: z.string().min(1),
  label: z.string().min(1),
  vendor: z.string().min(1),
  capabilities: z.array(capabilitySchema),
  /** 同一能力下的细分操作名 */
  operations: z.record(capabilitySchema, z.array(z.string())),
  fields: z.array(providerFieldSpecSchema),
  docsUrl: z.string().url().optional(),
  /** 开通/申请入口：控制台页面，前端渲染成按钮，不在站内重复写文档 */
  applyUrl: z.string().url().optional(),
  /** 三步以内的开通顺序（纯文本提示，不做成长文档） */
  setupSteps: z.array(z.string()).optional(),
  /** 备注：计费方式、限流、是否需要实名 */
  notes: z.string().optional(),
  requiresPaidKey: z.boolean().optional(),
});
export type ProviderDescriptor = z.infer<typeof providerDescriptorSchema>;

export const providerHealthSchema = z.object({
  ok: z.boolean(),
  checkedAt: z.string(),
  detail: z.string().optional(),
  balance: z.string().optional(),
  /** 连续失败次数，达到阈值自动降权 */
  consecutiveFailures: z.number().int().optional(),
});
export type ProviderHealth = z.infer<typeof providerHealthSchema>;

export const providerConfigSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  /** 用户自定义名称，如「红狐-生产」/「红狐-备用」 */
  name: z.string().min(1),
  /** AES-256-GCM 密文，接口永不回传明文 */
  encryptedSecrets: z.string(),
  /** 非敏感配置（baseUrl / model / region）明文存 */
  options: z.record(z.string(), z.unknown()),
  enabledCapabilities: z.array(capabilitySchema),
  /** 同一能力多配置时的优先级，数字越小越优先 */
  priority: z.number().int().default(100),
  enabled: z.boolean().default(true),
  health: providerHealthSchema.optional(),
  updatedAt: z.string(),
});
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

/** 配置接口对外返回的形态：secrets 只给掩码 */
export const providerConfigViewSchema = providerConfigSchema
  .omit({ encryptedSecrets: true })
  .extend({
    /** 每个密钥字段的掩码预览，如 { apiKey: 'ak_****3f2a' } */
    secretMask: z.record(z.string(), z.string()).optional(),
    /** 已配置的密钥字段名列表 */
    secretKeys: z.array(z.string()).optional(),
  });
export type ProviderConfigView = z.infer<typeof providerConfigViewSchema>;

/** 能力路由：某能力 → 降级链 */
export const capabilityRouteSchema = z.object({
  capability: capabilitySchema,
  /** 依次尝试的 providerConfigId 列表 */
  chain: z.array(z.string()),
  failoverEnabled: z.boolean().default(true),
});
export type CapabilityRoute = z.infer<typeof capabilityRouteSchema>;

/* ────────────────────────── 错误码 ────────────────────────── */

export const PROVIDER_ERROR_CODES = [
  'CONFIG_MISSING', // 未配置该能力的 Provider
  'AUTH_FAILED', // key 无效/过期
  'QUOTA_EXHAUSTED', // 额度用尽
  'RATE_LIMITED', // 被限流
  'UPSTREAM_ERROR', // 上游 5xx
  'TIMEOUT',
  'INVALID_ARGUMENT',
  'NOT_FOUND',
  'UNKNOWN',
  /*
   * 管理端鉴权专用错误码。
   *
   * 为什么不复用 AUTH_FAILED：那个码表示「上游服务商的 Key 无效」，
   * 前端会提示「请到服务配置检查 Key」。登录态失效是另一回事 ——
   * 前端要去登录页，混淆了会让用户一头雾水。
   */
  'UNAUTHENTICATED', // 未登录 / 会话过期 / 已被踢下线
  'FORBIDDEN', // 已登录但没有该操作权限
] as const;

export const providerErrorCodeSchema = z.enum(PROVIDER_ERROR_CODES);
export type ProviderErrorCode = z.infer<typeof providerErrorCodeSchema>;

/** 统一错误响应体 —— 后端 filter 产出，前端拦截器消费 */
export const apiErrorSchema = z.object({
  code: providerErrorCodeSchema,
  message: z.string(),
  /** 上游原始错误，仅在非生产环境返回，便于调试 */
  detail: z.unknown().optional(),
  requestId: z.string().optional(),
  /** 降级链中实际命中的配置，用于提示用户「已切到备用」 */
  failoverTo: z.string().optional(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

/* ────────────────────────── 热点追踪 ────────────────────────── */

export const trackNodeSchema: z.ZodType<{
  name: string;
  label: string;
  children?: Array<{ name: string; label: string; children?: unknown[] }>;
}> = z.lazy(() =>
  z.object({
    name: z.string(),
    label: z.string(),
    children: z.array(trackNodeSchema).optional(),
  }),
);
export type TrackNode = z.infer<typeof trackNodeSchema>;

/**
 * 互动指标全部 optional。
 *
 * 上游并非每个平台都返回全部指标（视频号/抖音的作品流都没有收藏数和浏览数），
 * **不能用 default(0) 兜底**：那样前端无法区分「真实为 0」和「上游没给」，
 * 会把缺失显示成 0 这种假数据。留 undefined 让渲染层决定是否展示。
 */
export const workSchema = z.object({
  id: z.string(),
  platform: z.string(),
  track: z.string(),
  title: z.string(),
  author: z.string(),
  authorFans: z.number().optional(),
  coverUrl: z.string().optional(),
  workUrl: z.string().optional(),
  likeCount: z.number().int().optional(),
  commentCount: z.number().int().optional(),
  collectCount: z.number().int().optional(),
  shareCount: z.number().int().optional(),
  viewCount: z.number().int().optional(),
  topics: z.array(z.string()).default([]),
  publishedAt: z.string().optional(),
});
export type Work = z.infer<typeof workSchema>;

export const rankItemSchema = z.object({
  rank: z.number().int(),
  title: z.string(),
  author: z.string(),
  authorFans: z.number().optional(),
  /** 同上：上游没返回就不填，前端不展示该指标 */
  likeCount: z.number().int().optional(),
  commentCount: z.number().int().optional(),
  shareCount: z.number().int().optional(),
  /** 封面图（部分上游/降级源不返回） */
  coverUrl: z.string().optional(),
  workUrl: z.string().optional(),
  /**
   * 数据来源标识。
   *
   * 同一个能力可能有多个服务商（主源 + 降级源），
   * 前端需要据此标注「这条是降级数据」，避免用户把
   * 全网热搜误当成所选赛道的抖音榜单。
   */
  source: z.string().optional(),
});
export type RankItem = z.infer<typeof rankItemSchema>;

export const WORK_SORT_MODES = [
  'comprehensive',
  'latest',
  'most_liked',
  'most_collected',
] as const;
export const workSortModeSchema = z.enum(WORK_SORT_MODES);
export type WorkSortMode = z.infer<typeof workSortModeSchema>;

/**
 * query 参数专用的数字 schema。
 *
 * HTTP 的 query string 值永远是字符串 —— `?pageSize=3` 传进来是 `"3"`。
 * 直接用 z.number() 会全部校验失败，所以这里做一次强制转换。
 *
 * 两种非法情况要区别对待：
 *   - **格式非法**（空串、'abc'）→ 走默认值。用户手滑填错不该整个请求失败。
 *   - **越界**（pageSize=999）→ 报错。数值本身合法但超出业务范围，要让调用方知道。
 *
 * 实现要点：默认值必须在 preprocess **内部**生效。
 * Zod 4 的 .default() 放在 pipe 之后不生效 —— undefined 会在进入 pipe 时
 * 就被 number 校验拦下，压根到不了 default。
 *
 * 用法：`page: intFromQuery(1)`
 */
const intFromQuery = (
  fallback: number,
  bounds?: { min?: number; max?: number },
) =>
  z.preprocess(
    (v) => {
      // key 完全缺失
      if (v === undefined) return fallback;
      if (typeof v === 'string') {
        const n = Number(v);
        // 格式非法 → 默认值
        if (v.trim() === '' || Number.isNaN(n)) return fallback;
        return n;
      }
      return v;
    },
    z
      .number()
      .int()
      .refine((n) => bounds?.min === undefined || n >= bounds.min, {
        message: `不能小于 ${bounds?.min}`,
      })
      .refine((n) => bounds?.max === undefined || n <= bounds.max, {
        message: `不能大于 ${bounds?.max}`,
      }),
  );

export const worksQuerySchema = z.object({
  track: z.string().min(1),
  platform: z.string().default('shipinhao'),
  sort: workSortModeSchema.default('comprehensive'),
  keyword: z.string().optional(),
  page: intFromQuery(1, { min: 1 }),
  pageSize: intFromQuery(20, { min: 1, max: 100 }),
});
export type WorksQuery = z.infer<typeof worksQuerySchema>;

export const rankQuerySchema = z.object({
  /**
   * 热榜平台。默认抖音 —— 红狐目前未开放视频号热榜端点
   * （实测 /story/api/sph/search/likesRank 返回 404）。
   */
  platform: z.string().default('douyin'),
  track: z.string().default(''),
  rankDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
export type RankQuery = z.infer<typeof rankQuerySchema>;

/** AI 解析生成文案：原文 → 结构拆解 → 改写稿 */
/**
 * AI 解析生成文案请求。
 *
 * `original` 是可选的：前端已经拿到作品 description 时直接传过来，
 * 省一次上游提文案调用（也省红狐积分）。
 * `workUrl` 在部分平台上拿不到真实链接，所以也放宽为可选。
 */
export const extractRequestSchema = z.object({
  workUrl: z.string().optional(),
  title: z.string().optional(),
  original: z.string().optional(),
});
export type ExtractRequest = z.infer<typeof extractRequestSchema>;

export const scriptSegmentSchema = z.object({
  role: z.string(), // 钩子 / 痛点 / 观点 / 论证 / 升华 / 钩尾
  text: z.string(),
});
export type ScriptSegment = z.infer<typeof scriptSegmentSchema>;

export const extractResultSchema = z.object({
  original: z.string(),
  segments: z.array(scriptSegmentSchema),
  rewritten: z.string(),
  providerId: z.string().optional(),
  cost: z.number().optional(),
});
export type ExtractResult = z.infer<typeof extractResultSchema>;

/* ────────────────────────── 管线与生成 ────────────────────────── */

export const pipelineStepSchema = z.object({
  id: z.string().min(1),
  /** 该步骤需要的能力，由路由链决定具体服务商 */
  capability: capabilitySchema,
  operation: z.string().min(1),
  label: z.string().min(1),
  input: z.record(z.string(), z.unknown()).default({}),
  depends: z.array(z.string()).default([]),
  /** 失败不阻断整条管线 */
  optional: z.boolean().default(false),
  /**
   * 分段执行：把上游文本切段后逐段调用再拼接。
   * 云端视频模型单次只出 5-10 秒，靠这个才能拼成长视频。
   */
  segment: z
    .object({
      /** 从哪个上游取文本，格式 {{steps.x.output}} */
      from: z.string(),
      splitBy: z.enum(['sentence', 'char']),
      maxChars: z.number().int().optional(),
      operation: z.string().optional(),
    })
    .optional(),
});
export type PipelineStep = z.infer<typeof pipelineStepSchema>;

export const pipelineSchema = z.object({
  id: z.string().min(1),
  /** 展示名 */
  label: z.string().min(1),
  description: z.string().default(''),
  /** 成本区间（元），用于前端展示与提交前预估 */
  costRange: z.tuple([z.number(), z.number()]).optional(),
  params: z.array(providerFieldSpecSchema).default([]),
  steps: z.array(pipelineStepSchema).min(1),
});
export type Pipeline = z.infer<typeof pipelineSchema>;

export const runPipelineRequestSchema = z.object({
  pipelineId: z.string().min(1),
  params: z.record(z.string(), z.unknown()).default({}),
});
export type RunPipelineRequest = z.infer<typeof runPipelineRequestSchema>;

export const RUN_STATUSES = [
  'pending',
  'running',
  'success',
  /** 完成但部分可选步骤失败（如字幕识别降级） */
  'partial',
  'failed',
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const stepProgressSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: runStatusSchema,
  /** 实际命中的服务商配置名 */
  providerLabel: z.string().optional(),
  detail: z.string().optional(),
  /** 分段生成进度，如 12/18 */
  progress: z.number().int().optional(),
  total: z.number().int().optional(),
});
export type StepProgress = z.infer<typeof stepProgressSchema>;

export const runSchema = z.object({
  runId: z.string(),
  pipelineId: z.string(),
  status: runStatusSchema,
  steps: z.array(stepProgressSchema),
  outputUrl: z.string().optional(),
  error: apiErrorSchema.optional(),
  cost: z.number().optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
});
export type Run = z.infer<typeof runSchema>;

export const estimateRequestSchema = z.object({
  pipelineId: z.string().min(1),
  params: z.record(z.string(), z.unknown()).default({}),
});
export type EstimateRequest = z.infer<typeof estimateRequestSchema>;

export const estimateResultSchema = z.object({
  /** 预估成本（元） */
  amount: z.number(),
  /** 预估耗时（秒） */
  durationSec: z.number(),
  breakdown: z
    .array(
      z.object({
        stepId: z.string(),
        label: z.string(),
        amount: z.number(),
        note: z.string().optional(),
      }),
    )
    .default([]),
});
export type EstimateResult = z.infer<typeof estimateResultSchema>;

/* ────────────────────── 选题池（A7） ────────────────────── */

export const TOPIC_STATUSES = ['draft', 'ready', 'used', 'archived'] as const;
export const topicStatusSchema = z.enum(TOPIC_STATUSES);
export type TopicStatus = z.infer<typeof topicStatusSchema>;

/** 状态的中文名与配色，前端列表与筛选共用 */
export const TOPIC_STATUS_META: Record<
  TopicStatus,
  { label: string; tagType: 'info' | 'warning' | 'success' | 'danger' }
> = {
  draft: { label: '草稿', tagType: 'info' },
  ready: { label: '待做', tagType: 'warning' },
  used: { label: '已用', tagType: 'success' },
  archived: { label: '归档', tagType: 'info' },
};

/** 选题来源 */
export const TOPIC_SOURCES = ['hotspot', 'manual', 'generation'] as const;
export const topicSourceSchema = z.enum(TOPIC_SOURCES);
export type TopicSource = z.infer<typeof topicSourceSchema>;

export const TOPIC_SOURCE_LABEL: Record<TopicSource, string> = {
  hotspot: '热点收藏',
  manual: '手动录入',
  generation: '生成结果',
};

export const topicSchema = z.object({
  id: z.string(),
  title: z.string(),
  source: topicSourceSchema,
  sourceTitle: z.string().optional(),
  sourceUrl: z.string().optional(),
  platform: z.string().optional(),
  track: z.string().optional(),
  script: z.string().optional(),
  tags: z.array(z.string()),
  status: topicStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Topic = z.infer<typeof topicSchema>;

export const createTopicRequestSchema = z.object({
  title: z.string().min(1).max(200),
  source: topicSourceSchema.default('manual'),
  sourceTitle: z.string().optional(),
  sourceUrl: z.string().optional(),
  platform: z.string().optional(),
  track: z.string().optional(),
  script: z.string().optional(),
  tags: z.array(z.string()).default([]),
  status: topicStatusSchema.default('draft'),
});
export type CreateTopicRequest = z.infer<typeof createTopicRequestSchema>;

export const updateTopicRequestSchema = createTopicRequestSchema.partial();
export type UpdateTopicRequest = z.infer<typeof updateTopicRequestSchema>;

/* ────────────────────── 分发（C4） ────────────────────── */

/**
 * 支持的发布平台。
 *
 * ## 为什么有的平台只能「导出包」
 *
 * 视频号和小红书**没有面向开发者的公开投稿 API**（视频号助手只有 Web 端，
 * 小红书开放平台不做内容发布）。B 站的开放平台也把稿件投递划进企业权限。
 * 声称「一键自动发布全平台」的实现，八成是在用模拟点击这类脆弱手段。
 *
 * 所以这里如实分成两种模式：
 * - `auto`   —— 调平台开放接口真实发布（抖音 / TikTok）
 * - `export` —— 生成带文案的发布包，用户手动上传（视频号 / 小红书 / B站）
 *
 * 前端据 `autoPublish` 展示不同的操作路径，不假装都能自动发。
 */
export const PUBLISH_PLATFORMS = [
  'douyin',
  'tiktok',
  'bilibili',
  'xiaohongshu',
  'shipinhao',
] as const;
export const publishPlatformSchema = z.enum(PUBLISH_PLATFORMS);
export type PublishPlatform = z.infer<typeof publishPlatformSchema>;

export const PUBLISH_PLATFORM_META: Record<
  PublishPlatform,
  {
    label: string;
    autoPublish: boolean;
    /** 配置凭证时的说明 */
    credentialHint: string;
    /** 手动发布时的入口 */
    manualUrl?: string;
  }
> = {
  douyin: {
    label: '抖音',
    autoPublish: true,
    credentialHint:
      '抖音开放平台：client_key + access_token + open_id（需企业资质并申请视频发布权限）',
  },
  tiktok: {
    label: 'TikTok',
    autoPublish: true,
    credentialHint: 'TikTok Content Posting API 的 access_token',
  },
  bilibili: {
    label: 'B站',
    autoPublish: false,
    credentialHint: '开放平台稿件投递属企业权限，当前用导出包手动投稿',
    manualUrl: 'https://member.bilibili.com/platform/upload/video/frame',
  },
  xiaohongshu: {
    label: '小红书',
    autoPublish: false,
    credentialHint: '暂无公开投稿 API，当前用导出包手动发布',
    manualUrl: 'https://creator.xiaohongshu.com/publish/publish',
  },
  shipinhao: {
    label: '视频号',
    autoPublish: false,
    credentialHint: '暂无公开投稿 API，当前用导出包手动发布',
    manualUrl: 'https://channels.weixin.qq.com/platform/post/create',
  },
};

/** 发布请求 */
export const publishRequestSchema = z.object({
  platforms: z.array(publishPlatformSchema).min(1),
  title: z.string().min(1).max(100),
  description: z.string().default(''),
  /** 话题标签，不带 # 前缀 */
  tags: z.array(z.string()).default([]),
});
export type PublishRequest = z.infer<typeof publishRequestSchema>;

/** 单条发布记录 */
export const publishRecordSchema = z.object({
  id: z.string(),
  renderJobId: z.string(),
  platform: publishPlatformSchema,
  platformLabel: z.string(),
  /** auto = 调接口真实发布；export = 生成发布包 */
  mode: z.enum(['auto', 'export']),
  status: runStatusSchema,
  title: z.string(),
  /** 平台侧的视频标识 */
  platformVideoId: z.string().optional(),
  /** 平台侧可访问链接 */
  url: z.string().optional(),
  /** 导出包路径（export 模式才有） */
  exportPath: z.string().optional(),
  errorMessage: z.string().optional(),
  createdAt: z.string(),
  finishedAt: z.string().optional(),
});
export type PublishRecord = z.infer<typeof publishRecordSchema>;

/* ────────────────────────── 成片任务 ────────────────────────── */ /**
 * 成片任务（对应 render_jobs 表）。
 *
 * 字段映射说明：
 * - `title` / `pipelineId` / `script` 来自 `input` JSON
 * - `videoUrl` / `durationSec` / `coverUrl` / `steps` / `cost` 来自 `output` JSON
 * - 原始表结构保持精简（只存 Json），避免每加一个展示字段就改表
 */
export const composeJobSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: runStatusSchema,
  /** 成片时长（秒），来自 ffprobe 探测 */
  durationSec: z.number().optional(),
  coverUrl: z.string().optional(),
  videoUrl: z.string().optional(),
  /** 实际产生的费用（元） */
  cost: z.number().optional(),
  pipelineId: z.string().optional(),
  /** 文案正文（详情页展示 + 打包下载用） */
  script: z.string().optional(),
  /** 失败原因（人可读） */
  errorMessage: z.string().optional(),
  /** 错误码，便于前端区分「配置缺失」与「上游故障」 */
  errorCode: z.string().optional(),
  /** 各步骤执行明细 */
  steps: z.array(stepProgressSchema).default([]),
  /** 重试次数 */
  attempts: z.number().int().default(0),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  /** 总耗时（毫秒），后端算好省得前端再算 */
  durationMs: z.number().int().optional(),
  createdAt: z.string(),
});
export type ComposeJob = z.infer<typeof composeJobSchema>;

/** 成片任务列表查询 */
export const COMPOSE_JOB_STATUS_FILTERS = [
  'all',
  'pending',
  'running',
  'success',
  'failed',
] as const;
export const composeJobStatusFilterSchema = z.enum(COMPOSE_JOB_STATUS_FILTERS);
export type ComposeJobStatusFilter = z.infer<
  typeof composeJobStatusFilterSchema
>;

/* ────────────────────── 健康看板与成本统计（D6/D7/D8） ────────────────────── */

/** 单个配置实例的健康视图 */
export const providerHealthViewSchema = z.object({
  /** 配置实例 id */
  id: z.string(),
  providerId: z.string(),
  providerLabel: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  priority: z.number().int(),
  capabilities: z.array(capabilitySchema),
  /** 注册表里记录的健康状态（来自最近一次调用或健康检查） */
  ok: z.boolean(),
  checkedAt: z.string().optional(),
  consecutiveFailures: z.number().int().default(0),
  /** 最近 24 小时调用统计 */
  last24h: z.object({
    total: z.number().int(),
    ok: z.number().int(),
    failed: z.number().int(),
    avgDurationMs: z.number().int(),
  }),
  /** 最近一次调用（没有则缺省） */
  lastCall: z
    .object({
      at: z.string(),
      ok: z.boolean(),
      durationMs: z.number().int(),
      errorCode: z.string().optional(),
    })
    .optional(),
});
export type ProviderHealthView = z.infer<typeof providerHealthViewSchema>;

export const healthBoardSchema = z.object({
  generatedAt: z.string(),
  /** 汇总，便于页面顶部出概览数字 */
  summary: z.object({
    totalConfigs: z.number().int(),
    healthy: z.number().int(),
    degraded: z.number().int(),
    disabled: z.number().int(),
    calls24h: z.number().int(),
    failed24h: z.number().int(),
  }),
  configs: z.array(providerHealthViewSchema),
});
export type HealthBoard = z.infer<typeof healthBoardSchema>;

/** 成本统计的分组维度 */
export const COST_GROUP_BY = ['provider', 'capability', 'day'] as const;
export const costGroupBySchema = z.enum(COST_GROUP_BY);
export type CostGroupBy = z.infer<typeof costGroupBySchema>;

export const costBucketSchema = z.object({
  /** 分组键：providerId / capability / 日期(YYYY-MM-DD) */
  key: z.string(),
  /** 展示名（能力与 provider 会翻译成中文，日期原样） */
  label: z.string(),
  amount: z.number(),
  calls: z.number().int(),
  failed: z.number().int(),
});
export type CostBucket = z.infer<typeof costBucketSchema>;

export const costReportSchema = z.object({
  range: z.object({
    from: z.string(),
    to: z.string(),
    days: z.number().int(),
  }),
  total: z.object({
    amount: z.number(),
    calls: z.number().int(),
    failed: z.number().int(),
  }),
  byProvider: z.array(costBucketSchema),
  byCapability: z.array(costBucketSchema),
  byDay: z.array(costBucketSchema),
});
export type CostReport = z.infer<typeof costReportSchema>;

/* ────────────────────────── SSE 事件 ────────────────────────── */

export const sseEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('run.started'), runId: z.string() }),
  z.object({
    type: z.literal('step.progress'),
    runId: z.string(),
    step: stepProgressSchema,
  }),
  z.object({
    type: z.literal('run.finished'),
    runId: z.string(),
    run: runSchema,
  }),
  z.object({ type: z.literal('ping'), ts: z.string() }),
]);
export type SseEvent = z.infer<typeof sseEventSchema>;

/* ────────────────────────── 通用分页 ────────────────────────── */

export const paginationSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  total: z.number().int().min(0),
});
export type Pagination = z.infer<typeof paginationSchema>;

export const pagedSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    items: z.array(item),
    pagination: paginationSchema,
  });
export type Paged<T> = { items: z.infer<T>[]; pagination: Pagination };

/**
 * 已推导过的分页结果。
 *
 * Paged<T> 的 T 是 Zod schema，接口层拿到的是推导后的数据模型，
 * 直接写 Paged<UserView> 会得到 unknown[] —— 所以单独给一个数据类型。
 */
export type PagedResult<T> = { items: T[]; pagination: Pagination };

/* ────────────────────────── 管理端鉴权 ────────────────────────── */

/**
 * 权限码。
 *
 * 与后端菜单种子（apps/api/src/modules/auth/menu-seed.ts）一一对应，
 * 前端只用于「按权限显隐」，真正的校验在后端守卫。
 */
export const PERMISSIONS = [
  'hotspot:view',
  'hotspot:analyze',
  'generation:run',
  'compose:view',
  'compose:run',
  'settings:view',
  'settings:write',
  'system:user',
  'system:role',
  'system:audit',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const loginInputSchema = z.object({
  username: z.string().trim().min(1, '请输入账号').max(64),
  password: z.string().min(1, '请输入密码').max(128),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

export const changePasswordInputSchema = z.object({
  oldPassword: z.string().min(1),
  newPassword: z.string().min(12, '新密码至少 12 位').max(128),
});
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>;

/** 菜单节点 —— 同时承载页面与按钮权限 */
export interface MenuNode {
  id: string;
  code: string;
  name: string;
  path: string;
  icon: string;
  sort: number;
  type: 'menu' | 'action';
  children?: MenuNode[];
}

export const menuNodeSchema: z.ZodType<MenuNode> = z.lazy(() =>
  z.object({
    id: z.string(),
    code: z.string(),
    name: z.string(),
    path: z.string().default(''),
    icon: z.string().default(''),
    sort: z.number().int().default(0),
    type: z.enum(['menu', 'action']).default('menu'),
    children: z.array(menuNodeSchema).optional(),
  }),
);

export const roleBriefSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
});
export type RoleBrief = z.infer<typeof roleBriefSchema>;

/** 当前登录人 —— /auth/me 的主体 */
export const authUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  mustChangePassword: z.boolean().default(false),
  roles: z.array(roleBriefSchema).default([]),
  permissions: z.array(z.string()).default([]),
  lastLoginAt: z.string().optional(),
});
export type AuthUser = z.infer<typeof authUserSchema>;

export const loginResultSchema = z.object({
  user: authUserSchema,
  menus: z.array(menuNodeSchema),
});
export type LoginResult = z.infer<typeof loginResultSchema>;

/** 会话列表项（本人设备管理 / 超管踢下线） */
export const sessionViewSchema = z.object({
  id: z.string(),
  ip: z.string().default(''),
  userAgent: z.string().default(''),
  lastSeenAt: z.string(),
  expiresAt: z.string(),
  current: z.boolean().default(false),
});
export type SessionView = z.infer<typeof sessionViewSchema>;

/** 账号管理列表项 */
export const userViewSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  status: z.enum(['active', 'disabled']),
  mustChangePassword: z.boolean(),
  roles: z.array(roleBriefSchema).default([]),
  lastLoginAt: z.string().optional(),
  lastLoginIp: z.string().optional(),
  createdAt: z.string(),
});
export type UserView = z.infer<typeof userViewSchema>;

export const createUserInputSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, '账号至少 3 位')
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/, '账号只能包含字母、数字、下划线、点、短横线'),
  displayName: z.string().trim().min(1, '请填写姓名').max(64),
  password: z.string().min(12, '初始密码至少 12 位').max(128),
  roleIds: z.array(z.string()).min(1, '至少分配一个角色'),
  mustChangePassword: z.boolean().default(true),
});
export type CreateUserInput = z.infer<typeof createUserInputSchema>;

export const updateUserInputSchema = z.object({
  displayName: z.string().trim().min(1).max(64).optional(),
  roleIds: z.array(z.string()).optional(),
  status: z.enum(['active', 'disabled']).optional(),
});
export type UpdateUserInput = z.infer<typeof updateUserInputSchema>;

export const resetPasswordInputSchema = z.object({
  newPassword: z.string().min(12, '密码至少 12 位').max(128),
});
export type ResetPasswordInput = z.infer<typeof resetPasswordInputSchema>;

/** 角色管理 */
export const roleViewSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  description: z.string().default(''),
  isBuiltin: z.boolean().default(false),
  userCount: z.number().int().default(0),
  menuCodes: z.array(z.string()).default([]),
});
export type RoleView = z.infer<typeof roleViewSchema>;

export const createRoleInputSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .regex(/^[a-z0-9_]+$/, '角色标识只能用小写字母、数字、下划线'),
  name: z.string().trim().min(1, '请填写角色名称').max(32),
  description: z.string().trim().max(200).default(''),
  menuCodes: z.array(z.string()).default([]),
});
export type CreateRoleInput = z.infer<typeof createRoleInputSchema>;

export const updateRoleInputSchema = z.object({
  name: z.string().trim().min(1).max(32).optional(),
  description: z.string().trim().max(200).optional(),
  menuCodes: z.array(z.string()).optional(),
});
export type UpdateRoleInput = z.infer<typeof updateRoleInputSchema>;

/** 操作日志 */
export const auditLogViewSchema = z.object({
  id: z.string(),
  actorId: z.string().optional(),
  actorName: z.string().default(''),
  action: z.string(),
  targetType: z.string().default(''),
  targetId: z.string().default(''),
  ip: z.string().default(''),
  detail: z.unknown().optional(),
  createdAt: z.string(),
});
export type AuditLogView = z.infer<typeof auditLogViewSchema>;
