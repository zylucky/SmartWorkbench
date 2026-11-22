# 智能工作台 · 技术方案

> 目标：实现一个「热点追踪 → 数字人 → 一站式生成 → 成片」全链路的自媒体工作台。
> 所有付费 API / 大模型 Key **预留配置接口**，后期可随时增删改换服务商，业务代码零改动。

---

## 一、总体架构

```
┌─────────────────────────────────────────────────────────────┐
│  前端 apps/web（Vue3 + Vite + Element Plus）                 │
│  ┌────────────┬───────────────┬──────────┐                     │
│  │ 热点追踪    │  一站式生成     │  成片     │                   │
│  │ 赛道树      │  文案→配音     │  渲染队列  │                   │
│  │ 每日热榜    │  →画面→字幕    │  导出/发布  │                   │
│  └────────────┴───────────────┴──────────┘                     │
│  ┌──────────────────────────────────────────────────┐        │
│  │ 服务配置页（动态表单，新增服务商零前端改动）        │        │
│  └──────────────────────────────────────────────────┘        │
└────────────────────────┬────────────────────────────────────┘
                         │ REST /api/v1
┌────────────────────────▼────────────────────────────────────┐
│  后端 apps/api（NestJS）                                      │
│  ┌──────────────────────────────────────────────────┐        │
│  │ Provider Registry  ← 核心：能力路由 + 故障降级     │        │
│  │  capability → [config-A, config-B, config-C]      │        │
│  └──────────────────────────────────────────────────┘        │
│  ┌────────────┬─────────────┬─────────────┬───────────┐      │
│  │ Hotspot    │ DigitalHuman│ Generation  │ Compose   │      │
│  │ Module     │ Module      │ Module      │ Module    │      │
│  └────────────┴─────────────┴─────────────┴───────────┘      │
│  ┌──────────────┐  ┌──────────────┐  ┌────────────────┐    │
│  │ SecretStore  │  │ Queue(BullMQ)│  │ Postgres       │    │
│  │ AES-256-GCM  │  │ Redis        │  │ 配置/素材/任务  │    │
│  └──────────────┘  └──────────────┘  └────────────────┘    │
└────────────────────────┬────────────────────────────────────┘
                         │ 能力调用（可切换厂商）
      ┌──────────────────┼──────────────────┬──────────────┐
      ▼                  ▼                  ▼              ▼
  红狐/热榜API      OpenAI/DeepSeek   云端文生视频API   发布SDK
  (付费Key)         (付费Key)          (付费Key)        (付费Key)
  MediaCrawler      阿里云NLS/GPT-SoVITS  Seedance/万相
  (自建兜底)        FunASR(本地)
```

### 关键决策

| 决策 | 理由 |
|---|---|
| **Provider 抽象层而非直接调 SDK** | 换服务商（红狐→新数据源、DeepSeek→Qwen）只改配置，业务代码零改动。这是「后期灵活配置」的根本保障 |
| **能力路由链 + 自动降级** | 上游额度耗尽/限流时自动切下一个服务商，业务不中断。用户可配「红狐-生产 / 红狐-备用」两套 key |
| **密钥加密存储，接口永不回传明文** | 多人协作、多环境部署时避免 key 泄漏到日志、截图、前端 |
| **赛道词表本地维护 + 上游映射层** | 上游改词表不导致 UI 抖动；换数据源时只改映射表 |
| **MVP 不含数字人，能力定义预留** | 本机 2060 6GB 跑不动数字人模型；`avatar.render` 保留在契约中，后期接回零改动 |
| **配置 schema 驱动前端表单** | 新增服务商只需后端加一个 Provider 实现，前端不用改一行 |
| **渲染类任务走队列**（BullMQ + Redis） | 云端文生视频单次调用几十秒到几分钟，多段串起来更久，不能同步等 |

---

## 二、Provider 抽象（核心）

### 2.1 能力清单

`packages/contracts/src/index.ts` 定义了 16 个能力：

| 能力 | 说明 | 候选服务商 |
|---|---|---|
| `hotspot.ranking` | 每日热榜 | 红狐、蝉妈妈(闭)、自建 |
| `hotspot.works` | 赛道作品列表 | 红狐、MediaCrawler(自建) |
| `hotspot.categories` | 赛道词表 | 本地内置 |
| `content.extract` | 链接提文案 | 红狐、Whisper 自建 |
| `content.rewrite` | 文案改写 | DeepSeek、OpenAI、通义 |
| `llm.chat` | 通用生成 | 任意 OpenAI 兼容端点 |
| `tts.synthesize` | 语音合成 | 阿里 NLS、Edge TTS、MiniMax |
| `tts.clone` | 音色克隆 | 阿里 NLS、FishSpeech |
| `asr.transcribe` | 语音转写 | Whisper、FunASR、阿里 NLS |
| `image.generate` | 文生图 | 即梦、Seedream、Flux |
| `video.generate` | 文生视频 / 图生视频 | Seedance、通义万相、MiniMax、Replicate 聚合 |
| `video.compose` | 合成出片 | FFmpeg、Remotion |
| `publish.video` | 发布 | social-auto-upload、Playwright |
| `storage.upload` | 对象存储 | 阿里 OSS、COS、S3 |
| `avatar.render` | 数字人渲染（**MVP 预留，不注册 Provider**） | Duix-Avatar、LiveTalking+MuseTalk |

### 2.2 接入一个新服务商要写什么

只有 **一个类**，实现 `invoke()` 和可选的 `healthCheck()`：

```ts
// apps/api/src/modules/hotspot/redfox.provider.ts
@Injectable()
export class RedFoxProvider extends BaseProvider {
  readonly descriptor: ProviderDescriptor = {
    id: 'redfox',
    label: '红狐数据',
    capabilities: ['hotspot.ranking', 'hotspot.works', 'content.extract'],
    operations: { 'hotspot.ranking': ['dyDailyHot'], /* ... */ },
    fields: [
      { key: 'apiKey', label: 'API Key', type: 'password', required: true, secret: true },
      { key: 'baseUrl', label: 'API 域名', type: 'text', defaultValue: 'https://redfox.hk' },
    ],
    requiresPaidKey: true,
  };

  async invoke(operation, input, ctx) { /* ... */ }
  async healthCheck(operation, ctx) { /* 用一次真实调用验活 */ }
}
```

注册只需一行：`app.use(RedFoxProvider)`。

**业务代码怎么用**：

```ts
// 模块内调用，不知道背后是红狐还是别家
const ranking = await this.registry.invoke(
  'hotspot.ranking', 'dyDailyHot',
  { category: '财富理财', date: '2026-11-15' },
  { requestId, userId },
);
```

### 2.3 故障降级

Registry 按路由链依次尝试，只在**可重试错误**（限流/超时/5xx/额度耗尽）时降级；配置错误、参数错误直接抛给用户，不做无意义重试。

```
路由链: [红狐-生产, 红狐-备用, 自建爬虫]
  红狐-生产 → QUOTA_EXHAUSTED (可重试) → 切下一个
  红狐-备用 → RATE_LIMITED (可重试)    → 切下一个
  自建爬虫  → 成功
最终结果: 自建爬虫的数据
```

连续失败次数记在 `health.consecutiveFailures`，前端「服务配置」页直接显示红/绿状态。

---

## 三、配置接口设计

### 3.1 管理 API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/providers/catalog` | 所有 Provider 的元信息 + 配置表单 schema |
| GET | `/api/v1/providers/configs` | 已配置实例列表（密钥掩码） |
| PUT | `/api/v1/providers/configs/:id` | 新建/更新（`secrets` 留空 = 保持原密钥不变） |
| POST | `/api/v1/providers/configs/:id/health-check` | 连通性 + 额度探测 |
| DELETE | `/api/v1/providers/configs/:id` | 删除 |
| GET/PUT | `/api/v1/providers/routes/:capability` | 能力路由链配置 |

### 3.2 前端表单自动生成

前端只拿 `fields` schema，按 `type` 渲染对应控件（`password` / `text` / `select` / `switch` / `number` / `textarea`）。
新增服务商时前端**零改动**，只需后端注册 Provider。

### 3.3 密钥安全

| 环节 | 做法 |
|---|---|
| 落库 | AES-256-GCM 加密，每条记录独立 IV，密文存 `provider_configs.encrypted_secrets` |
| 主密钥 | 环境变量 `PROVIDER_MASTER_KEY`（base64 32 字节），**不进代码库**，用 `.env` + K8s Secret 管理 |
| 接口 | GET 只回 `sk-a****wxyz` 掩码；PUT 才写；响应体不含密文 |
| 日志 | 所有 Provider 报错走统一 `ProviderError`，日志只打 code + message，不打 payload |
| 内存 | 解密结果带 TTL 缓存，避免每次调用都解密 |

---

## 四、四个模块的落地路径

### 模块 1：热点追踪

| 子功能 | 实现 | 依赖能力 |
|---|---|---|
| 左侧赛道树 | 本地词表 `apps/api/src/modules/hotspot/tracks.ts` | 无（内置） |
| 每日热榜 | 红狐 `dyDailyHot`，带 `date` 参数回溯 | `hotspot.ranking` |
| 赛道作品卡片 | 红狐 `sphSearchWork`，返回点赞/评论/收藏/转发/话题标签 | `hotspot.works` |
| AI解析生成文案 | 红狐 `sphExtractCopy` | `content.extract` |
| 打开作品 | 前端拼接 `work_url` | — |

赛道词表映射逻辑（平台名 ↔ 上游 category）：

```
平台「身体健康」 → 上游「身体锻炼」
平台「潮流运动」 → 上游「潮流风尚」
平台「情绪造型」 → 上游「颜值造型」
平台「健康医疗」 → 上游「健康医学」
```

### 模块 2：一站式生成

编排引擎用**能力编排**而非硬编码流程，已实现 4 条内置管线：

```
one_stop_speech    选题(llm.chat) → 配音(tts.synthesize) → 画面(video.generate，分段)
                   → 字幕(asr.transcribe) → 配乐/合成(video.compose) → 上传(storage.upload)

replicate_viral    提文案(content.extract) → 改写(content.rewrite) → 配音 → 画面 → 合成

mixcut_batch       选题 → 配音 → 素材匹配(video.compose.matchClips) → 合成

article_to_video   提文案 → 大纲(llm.chat) → 脚本 → 配音 → 图文合成
```

每一步只声明「要什么能力」，具体走哪个服务商由路由决定。这样「文案用 DeepSeek、配音用阿里云 NLS、画面用 Seedance」可以随意组合。

**分段执行**是替代数字人后的关键设计：云端视频模型单次只出 5-10 秒，编排引擎的 `segment` 字段按句切分后逐段生成再拼接。

### 模块 3：成片

- 渲染队列 + 任务状态机：`pending → running → success/failed`，失败可重试
- 产物存对象存储，前端预览 + 下载 + 一键分发
- 发布走 `publish.video` Provider（social-auto-upload 或 Playwright 自研）

### 模块 4：数字人（MVP 预留）

能力定义保留在契约中但**不注册任何 Provider**，管线里也不出现 `avatar.render` 步骤。后期接回时：新增一个 Provider 类 + 新增一条 `one_stop_avatar` 管线即可，**现有管线与前端零改动**。

---

## 五、数据库设计（核心表）

```sql
-- 服务商实例（一条 = 一套 key + 一组参数）
CREATE TABLE provider_configs (
  id                    UUID PRIMARY KEY,
  provider_id           VARCHAR(64)  NOT NULL,   -- redfox / deepseek / duix ...
  name                  VARCHAR(128) NOT NULL,   -- 用户自定义：红狐-生产
  encrypted_secrets     TEXT         NOT NULL,   -- AES-256-GCM 密文
  options               JSONB        NOT NULL DEFAULT '{}',  -- baseUrl/model/region 等非敏感项
  enabled_capabilities  TEXT[]       NOT NULL DEFAULT '{}',
  priority              INT          NOT NULL DEFAULT 100,
  enabled               BOOLEAN      NOT NULL DEFAULT TRUE,
  health                JSONB,                    -- { ok, checkedAt, detail, consecutiveFailures }
  updated_at            TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- 能力路由（某能力 → 降级链）
CREATE TABLE capability_routes (
  capability        VARCHAR(64) PRIMARY KEY,
  chain             TEXT[]      NOT NULL,       -- provider_configs.id 有序数组
  failover_enabled  BOOLEAN     NOT NULL DEFAULT TRUE
);

-- 渲染任务
CREATE TABLE render_jobs (
  id            UUID PRIMARY KEY,
  user_id       VARCHAR(64) NOT NULL,
  capability    VARCHAR(64) NOT NULL,
  provider_config_id VARCHAR(64),
  status        VARCHAR(32) NOT NULL,           -- pending/running/success/failed
  input         JSONB, output JSONB, error JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 素材与成片
CREATE TABLE assets (
  id         UUID PRIMARY KEY,
  user_id    VARCHAR(64) NOT NULL,
  kind       VARCHAR(32) NOT NULL,   -- script/voice/video/cover
  url        TEXT NOT NULL,
  meta       JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 六、环境与配置

```bash
# .env（不入库）
PROVIDER_MASTER_KEY=$(openssl rand -base64 32)   # 32 字节，base64
DATABASE_URL=postgresql://...
REDIS_URL=redis://...
```

**多环境**：开发 / 测试 / 生产各一套 `provider_configs`，用同一套代码，靠环境变量区分。生产环境的前端可以给非管理员隐藏密钥字段。

---

## 七、团队协作规范（8 人以上混合技术栈）

混合技术栈最容易出的问题是「每个人按自己习惯写」。建议强制的三条：

| 规范 | 落地方式 |
|---|---|
| **新增服务商只能加文件，不能改主流程** | CI 检查：`apps/api/src/modules/**` 之外的目录若被改动且 PR 涉及 Provider 逻辑，提示 review |
| **契约先行** | `packages/contracts` 是唯一真源，前后端都从这里 import，禁止各自定义接口类型 |
| **能力调用必须走 Registry** | ESLint 规则禁止业务模块直接 `import` 第三方 SDK（`fetch('https://redfox.hk/...')` 这类要拦截） |

分工建议：

| 人力 | 负责 |
|---|---|
| 2 人 | Provider 层 + 配置中心 + SecretStore（这块最需要统一） |
| 2 人 | 热点追踪模块（前端赛道树 + 热榜 + 作品卡片） |
| 2 人 | 数字人 + 成片渲染队列（含本地 Docker 部署） |
| 1-2 人 | 一站式生成编排 + 前端工作台 |

---

## 八、分期路线

| 阶段 | 周期 | 交付 | 验收标准 |
|---|---|---|---|
| **M0 地基** | 1 周 | contracts 包、Provider Registry、SecretStore、配置页骨架 | 能在页面上配一个假 Provider 并通过健康检查 |
| **M1 热点追踪** | 2 周 | 赛道树、每日热榜、作品卡片、AI解析生成文案 | 赛道树分组与截图一致；热榜能按日期回溯 30 天 |
| **M2 一站式生成+成片** | 2 周 | 编排引擎、4 条管线、字幕配乐、预览导出 | 一条 60 秒视频从提交到可下载 < 10 分钟 |
| **M3 分发与运营** | 1.5 周 | 多平台发布、配额、审计日志、监控面板 | 额度耗尽能告警并自动降级；发布跑通 3 平台 |

---

## 九、风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 上游数据源改版 | 热榜取不到数 | 数据源做成可插拔 Provider，至少配 2 家；准备自建 MediaCrawler 兜底 |
| 额度耗尽 | 流程中断 | 路由链自动降级 + 余额探测 + 低额度告警 |
| 密钥泄漏 | 资金损失 | 加密存储 + 日志脱敏 + 定期轮换（`secret` 字段支持原地替换不重建配置） |
| 云端 API 成本超预算 | 单条成本高 | 默认走混剪管线；提交前调 estimate 接口；`provider_call_logs` 做成本归因 |
| 云端模型时长限制 | 成片只有 5-10 秒 | 编排引擎 `segment` 字段按句切分 + 自动拼接 |
| 团队协作混乱 | 返工 | 契约包单一真源 + ESLint 拦截直连 SDK + Provider 只增不改 |

---

## 十、已产出骨架

```
packages/contracts/src/index.ts          能力契约、Provider 基类、错误码、配置类型
apps/api/src/providers/provider.registry.ts   注册表、能力路由、自动降级、超时、错误映射
apps/api/src/providers/secret.store.ts   AES-256-GCM 加密存储 + 掩码
apps/api/src/modules/hotspot/redfox.provider.ts   红狐 Provider 示例实现
apps/api/src/modules/hotspot/tracks.ts   赛道词表 + 平台↔上游映射
apps/api/src/modules/hotspot/hotspot.controller.ts   热点追踪 API
apps/api/src/modules/providers/providers.controller.ts   配置管理 API
apps/api/src/modules/generation/orchestrator.service.ts   ★ 编排引擎
apps/api/src/modules/generation/pipelines.ts   ★ 4 条内置管线
apps/api/src/modules/generation/llm.provider.ts   OpenAI 兼容大模型 Provider
apps/api/src/modules/generation/tts.provider.ts   云端 TTS Provider
apps/api/src/modules/generation/cloud-video.provider.ts   云端文生视频 Provider
apps/api/src/modules/generation/generation.controller.ts   管线执行 + 成本预估 API
apps/web/src/views/settings/Index.vue   动态表单配置页
```apps/api/src/modules/hotspot/hotspot.controller.ts  热点追踪 API
apps/api/src/modules/providers/providers.controller.ts  配置管理 API
apps/web/src/views/settings/Index.vue     动态表单配置页
```
