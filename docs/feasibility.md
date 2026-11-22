# 可行性方案 · 智能工作台

> 目标：验证「热点追踪 → 一站式生成 → 成片」全链路平台的技术可行性。
> **MVP 范围调整（2026-11-18 晚）：取消数字人模块。** 画面来源改为云端文生视频 API 或本地素材库。
> 原则：**能直接采纳现成高星项目的不自研**，只自研「配置中枢 + 编排引擎 + 前端工作台」三块。
> 工程路径：`E:\Desktop\shuzi`

---

## 〇、MVP 范围调整说明

**变更**：移除数字人（`avatar.render`）模块。

**原因**（基于开发机实测）：

| 项 | 实测值 | 对数字人的影响 |
|---|---|---|
| 显卡 | RTX 2060 **6GB**（Thunderobot 911MT，i7-9750H，16GB 内存） | Duix-Avatar 需 1080Ti+（8GB+）；MuseTalk 需 3080Ti+；LatentSync 需 24GB。**全部跑不动** |
| D 盘剩余 | 114.5 GB | Duix 要求 C/D 各留 130GB，**不满足** |
| 虚拟化 | BIOS VT-x 未开（`VirtualizationFirmwareEnabled: False`） | 装不了 Docker Desktop 的 WSL2 后端；已有第三方虚拟化层冲突 |

**变更后的收益**：

| 项 | 变更前 | 变更后 |
|---|---|---|
| 本机 GPU 需求 | 8GB+ 独显 | **零 GPU 依赖**，纯 CPU + 云端 API |
| Docker 依赖 | 需 nvidia-container-toolkit | **纯 CPU 容器**，WSL2 即可 |
| 磁盘需求 | C+D 各 130GB | 几十 GB |
| 单条出片成本 | GPU 电费/租卡费 | **只付云端 API 费**，可精确预估 |
| 能力可恢复性 | — | `avatar.render` 能力定义**保留在契约中**，后期接回零改动 |

**画面来源替代方案**（三条，均已实现为 Provider）：

| 方案 | 能力 | 成本 | 适用 |
|---|---|---|---|
| 云端文生视频 | `video.generate` → Seedance / 通义万相 / MiniMax | 按秒计费，5 秒约 1-2 元 | 需要动态画面、质感优先 |
| 本地素材库混剪 | `video.compose.matchClips` | 近乎为零 | 批量产量、成本敏感 |
| 图文转视频 | `video.compose.composeFromImages` | 仅生图费 | 知识类、长文转视频 |

---

## 一、结论先行

| 维度 | 结论 |
|---|---|
| **技术可行性** | ✅ 高。去掉数字人后**全部依赖云端 API 或纯 CPU**，无 GPU 门槛 |
| **最大风险** | ⚠️ 热点数据源（红狐按积分计费）。必须同时准备自建采集兜底 |
| **最大依赖** | ⚠️ 云端 API 成本。单条出片成本需实测后定价 |
| **自研工作量占比** | 约 30%（配置中枢 + 编排引擎 + 工作台 UI），70% 直接采纳 |
| **本机可行性** | ✅ 完全可行。RTX 2060 6GB 足够跑通全部非数字人功能 |
| **最小可用版（MVP）** | **3-4 周，3 人**（比原计划少 1.5 周） |
| **完整版** | 8-10 周，5-6 人 |

---

## 二、采纳清单：每个模块直接用哪个项目

### 2.1 选型结果

| 平台模块 | **直接采纳** | Star | 许可 | 采纳方式 | 自研补充 |
|---|---|---|---|---|---|
| **桌面壳 / 工作台** | [vbenjs/vue-vben-admin](https://github.com/vbenjs/vue-vben-admin) | 33.8k | MIT | 作为管理后台底座 | 工作台首页改造 |
| | [buqiyuan/vue3-antdv-admin](https://github.com/buqiyuan/vue3-antdv-admin) | 4.1k | MIT | 备选（Ant Design Vue 生态） | — |
| **热点追踪 · 数据** | [redfox-data/redfox-community](https://github.com/redfox-data/redfox-community) | 467 | 无（脚本免费/API 付费） | 直接用 skill 脚本 | 赛道词表映射层 |
| | [NanmiCoder/MediaCrawler](https://github.com/NanmiCoder/MediaCrawler) | 70.7k | 自定义非商用 | **自建采集兜底** | 部署 + 定时任务 |
| | [sansan0/TrendRadar](https://github.com/sansan0/TrendRadar) | 63.7k | GPL-3.0 | 跨平台热榜聚合 | 视频号维度扩展 |
| **热点追踪 · 工作台** | [yikart/AiToEarn](https://github.com/yikart/AiToEarn) | 28.3k | MIT | **直接抄 trending 视图** | 赛道树 UI |
| | [coracoo/insprira](https://github.com/coracoo/insprira) | 191 | AGPL-3.0 | 热榜 Tab 交互参考 | — |
| **视频画面** | *（云端 API，无开源项目可直接采纳）* | — | — | **Provider 封装 Seedance / 通义万相 / MiniMax / Replicate 聚合** | 已实现 `cloud-video.provider.ts` |
| | [zhouxiaoka/autoclip](https://github.com/zhouxiaoka/autoclip) | 10.7k | MIT | 素材库高光提取（替代文生视频） | 混入画面的素材来源 |
| **（后期可选）数字人** | [duixcom/Duix-Avatar](https://github.com/duixcom/Duix-Avatar) | 16.4k | 自定义（免费商用） | **MVP 不启用**，能力定义已预留 | 需 8GB+ 独显 |
| | [KlingAIResearch/LivePortrait](https://github.com/KlingAIResearch/LivePortrait) | 19.5k | MIT | 肖像驱动基座 | — |
| **一站式生成** | [OpenMontageInc/OpenMontage](https://github.com/OpenMontageInc/OpenMontage) | 81.5k | AGPL-3.0 | **12 条生产管线，采纳其编排范式** | 接入我们的 Provider 层 |
| | [harry0703/MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo) | 144.3k | MIT | 主题→成片流水线 | — |
| | [ATH-MaaS/Pixelle-Video](https://github.com/ATH-MaaS/Pixelle-Video) | 30.2k | Apache-2.0 | 文案→配图→配音→BGM | — |
| | [hypit-ai/hypit](https://github.com/hypit-ai/hypit) | 30.5k | 非标 | **爆款视频克隆，.svml 声明式编排** | — |
| | [JuneYaooo/rea-video](https://github.com/JuneYaooo/rea-video) | 10.5k | Apache-2.0 | 逐镜头逆向解析 | — |
| **语音** | [RVC-Boss/GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS) | 65.3k | MIT | 音色克隆 + TTS | — |
| | [QwenAudio/CosyVoice](https://github.com/QwenAudio/CosyVoice) | 24.4k | Apache-2.0 | 商用友好 TTS | — |
| **识别** | [modelscope/FunASR](https://github.com/modelscope/FunASR) | 21.1k | MIT | 本地 ASR + 时间戳 | — |
| **剪辑** | [zhouxiaoka/autoclip](https://github.com/zhouxiaoka/autoclip) | 10.7k | MIT | 高光提取 | — |
| | [modelscope/FunClip](https://github.com/modelscope/FunClip) | 6.6k | MIT | 按字选段剪辑 | — |
| **封面/图** | [krillinai/OpenCreator](https://github.com/krillinai/OpenCreator) | 14.4k | Apache-2.0 | 多语言配音 + 工作台 | — |
| **发布** | [dreammis/social-auto-upload](https://github.com/dreammis/social-auto-upload) | 16.7k | MIT | 多平台自动发布 | 视频号适配验证 |
| | [putyy/res-downloader](https://github.com/putyy/res-downloader) | 21.3k | Apache-2.0 | 素材下载 | — |
| **社媒 Agent 参考** | [ZJU-REAL/Easel](https://github.com/ZJU-REAL/Easel) | 4.8k | Apache-2.0 | 113 skills 编排范式 | — |
| | [Jamailar/Beav](https://github.com/Jamailar/Beav) | 2.4k | MIT 非商用 | 热点页 + 拆解爆款交互 | 仅参考交互 |
| | [2961799660/sanqian_ai](https://github.com/2961799660/sanqian_ai) | 21 | 商业授权 | 商业产品形态参照 | 仅参考 |
| **队列** | [taskforcesh/bullmq](https://github.com/taskforcesh/bullmq) | 9.6k | MIT | 渲染任务队列 | — |
| **可观测** | [langfuse/langfuse](https://github.com/langfuse/langfuse) | 37.6k | 非标(可自托管) | LLM 调用链追踪 | 成本统计 |

> 数据来源：GitHub API 实测 2026-11-18。

### 2.2 许可风险分级

| 级别 | 项目 | 影响 | 处理 |
|---|---|---|---|
| 🟢 **可自由商用** | MoneyPrinterTurbo(MIT)、FunASR(MIT)、GPT-SoVITS(MIT)、CosyVoice(Apache-2.0)、AutoClip(MIT)、FunClip(MIT)、social-auto-upload(MIT)、res-downloader(Apache-2.0)、Pixelle-Video(Apache-2.0)、rea-video(Apache-2.0)、OpenCreator(Apache-2.0)、OpenMontage(AGPL 见下) | — | 直接用 |
| 🟡 **有条件** | TrendRadar(GPL-3.0)、MediaCrawler(自定义非商用)、Beav(MIT 非商用)、hypit(NOASSERTION) | 传染性 / 商用限制 | TrendRadar **独立进程调用，不链接**；MediaCrawler **仅内部自用，不外发**；Beav **只参考交互不抄代码** |
| 🔴 **需谨慎** | OpenMontage(AGPL-3.0)、insprira(AGPL-3.0) | AGPL 网络服务传染 | **只采纳设计思路，不复制代码**；独立部署 + HTTP 调用 |
| ⚪ **付费** | 红狐 API、Seedance/通义万相/MiniMax（文生视频）、阿里云 NLS（TTS）、HeyGen、蝉妈妈 | 成本 | 做成 Provider 可切换 |

**红线**：AGPL 项目（OpenMontage / insprira）**只看架构不搬代码**。这是团队规模小、但要能商业化的必要约束。

---

## 三、整体架构

```
┌─────────────────────── 桌面端 / Web 端 ───────────────────────┐
│  vue-vben-admin (33.8k★, MIT)  ← 采纳为后台底座                 │
│  ┌──────────┬───────────────┬──────────┐                       │
│  │ 热点追踪  │  一站式生成     │  成片     │  ← 自研工作台       │
│  └──────────┴───────────────┴──────────┘                       │
│  ┌────────────────────────────────────────────┐               │
│  │ 服务配置页（动态表单）← 自研，唯一新增 UI    │               │
│  └────────────────────────────────────────────┘               │
└────────────────────────────┬───────────────────────────────────┘
                             │ REST + SSE
┌────────────────────────────▼───────────────────────────────────┐
│  apps/api  NestJS                                              │
│  ┌──────────────────────────────────────────────┐              │
│  │ ★ Provider Registry  ← 唯一核心自研模块       │              │
│  │   能力路由链 / 自动降级 / 密钥加解密 / 成本统计 │              │
│  └──────────────────────────────────────────────┘              │
│  hotspot │ generation（编排引擎 + 管线）│ compose │ publish     │
└────┬──────────┬──────────────────────┬─────────────┬──────────┘
     │          │                      │             │
┌────▼─────┐ ┌──▼──────────┐ ┌────────▼────────┐ ┌▼────────────┐
│ 采纳服务  │ │ 采纳服务      │ │ 采纳/自研        │ │ 采纳服务     │
│ redfox   │ │ GPT-SoVITS   │ │ 云端文生视频 API  │ │ social-auto-│
│ MediaCrawler│ CosyVoice  │ │ Seedance/万相    │ │ upload      │
│ TrendRadar│ FunASR     │ │ (Provider 封装)  │ │ autoclip    │
│ (兜底)    │ │ MoneyPrinter │ │ 本地素材库混剪    │ │ FunClip     │
│           │ │ Turbo(范式) │ │                  │ │             │
└──────────┘ └─────────────┘ └─────────────────┘ └────────────┘
     │            │                      │             │
     └────────────┴──────┬───────────────┴─────────────┘
                        ▼
        Postgres(配置/任务/素材) + Redis/BullMQ(渲染队列)
                        │
        Langfuse（LLM 调用链与成本追踪）

注：★ 数字人（avatar.render）能力定义保留在契约中，MVP 不注册任何 Provider，
   不影响其他能力。后期接回只需新增 Provider + 一条管线，零改动。
```

---

## 四、三个自研模块（其余全部采纳）

### 4.1 Provider Registry —— 唯一必须自研的核心

**为什么不能采纳现成**：没有一个开源项目能同时抽象「热榜数据源 + LLM + TTS + 数字人引擎 + 发布渠道」这 5 类异构能力，还要带密钥托管和降级。这是本项目的护城河，不能省。

**产出**（已落地骨架）：

```
packages/contracts/src/index.ts            15 个能力定义 + Provider 基类 + 错误码
apps/api/src/providers/provider.registry.ts  路由链 + 自动降级 + 超时 + 健康状态
apps/api/src/providers/secret.store.ts     AES-256-GCM 加密 + 掩码
```

**能力清单**（16 个，其中 `avatar.render` 为预留）：

| 组 | 能力 | 采纳的服务商 |
|---|---|---|
| 热点 | `hotspot.ranking` `hotspot.works` `hotspot.categories` | redfox / MediaCrawler / TrendRadar |
| 内容 | `content.extract` `content.rewrite` | redfox 提文案 / DeepSeek·Qwen |
| 生成 | `llm.chat` `image.generate` `video.generate` | OpenAI 兼容端点 / Seedream / **Seedance·通义万相·MiniMax** |
| 语音 | `tts.synthesize` `tts.clone` `asr.transcribe` | 阿里云 NLS / CosyVoice / GPT-SoVITS / FunASR |
| 成片 | `video.compose` `publish.video` `storage.upload` | FFmpeg / Remotion / social-auto-upload / OSS |
| 数字人（预留） | `avatar.render` | MVP 不注册 Provider，后期接回零改动 |

**为什么这样设计能「后期灵活配置」**：

```
业务代码永远只写  →  registry.invoke('video.generate', 'textToVideo', {...})
                        ↓ 路由链自动降级
        [Seedance-生产] → [通义万相-备用] → [Replicate-聚合兜底]
```

换服务商 = 后端加一个 Provider 类 + 数据库改一条配置，**前端和业务代码零改动**。

### 4.2 编排引擎（薄层）

采纳 OpenMontage 的管线思路，但不搬它的 AGPL 代码。我们实现**声明式步骤链 + 分段执行**：

```yaml
# 一站式生成管线（已实现，见 apps/api/src/modules/generation/pipelines.ts）
id: one_stop_speech
steps:
  - id: script
    capability: llm.chat
    operation: generate_script
    input: { topic: "{{ctx.topic}}", track: "{{ctx.track}}" }
  - id: voice
    capability: tts.synthesize
    operation: synthesize
    input: { text: "{{steps.script.output}}", voiceId: "{{ctx.voiceId}}" }
    dependsOn: [script]
  - id: visual
    capability: video.generate
    operation: textToVideo
    # 云端模型单次只出 5-10 秒，按句分段生成后拼接
    segment: { from: "{{steps.script.output}}", splitBy: sentence }
    dependsOn: [script]
  - id: subtitle
    capability: asr.transcribe
    operation: transcribe
    input: { audioUrl: "{{steps.voice.output.url}}" }
    dependsOn: [voice]
    optional: true          # ASR 失败不阻断，可用脚本原文兜底
  - id: compose
    capability: video.compose
    operation: compose
    input: { audioUrl: "{{steps.voice.output.url}}", visuals: "{{steps.visual.output}}" }
    dependsOn: [voice, visual]
```

**关键设计**：`segment` 字段解决云端模型时长限制——按句切分后逐段生成，编排引擎自动拼接。这是替代数字人后能产出长视频的关键。

每步只声明「要什么能力」，具体走哪个服务商由路由决定。所以「文案用 DeepSeek、配音用阿里云 NLS、画面用 Seedance」可以自由组合。

已内置 4 条管线：

| 管线 | id | 用途 | 画面来源 |
|---|---|---|---|
| 一键口播成片 | `one_stop_speech` | 选题直接出片 | 云端文生视频 |
| 爆款复刻成片 | `replicate_viral` | 粘链接复刻对标视频 | 云端文生视频 |
| 素材混剪批量出片 | `mixcut_batch` | 批量产量 | 本地素材库（最省） |
| 图文转视频 | `article_to_video` | 长文/公众号转视频 | 文生图 |

### 4.3 工作台前端

基于 vue-vben-admin 改造。左侧赛道树、右侧每日热榜、作品卡片这三块**布局与交互参考** AiToEarn 的 trending 视图（MIT）+ redfox 的 skill 输出格式，**代码自行实现**。

---

## 五、模块可行性逐项评估

### M1 热点追踪 —— ✅ 高可行

| 项 | 评估 |
|---|---|
| 技术难度 | 低。热榜是成熟的 API 聚合，现成 skill 有 133 个 |
| 采纳度 | 高。redfox-community 的 `douyin-daily-hot`（28 赛道）、`wechat-channels-crawler`（视频号作品 + 点赞/评论/收藏/转发 + 话题标签）、`trending-hub`（7 平台聚合）直接可用 |
| 关键点 | 赛道词表本地维护 + 平台↔上游映射层（平台「身体健康」→上游「身体锻炼」等 6 处改名） |
| 兜底 | MediaCrawler 自建采集（70.7k★，但**非商用许可，仅内部自用**） |
| 成本 | 红狐按积分计费，热榜+作品查询每次消耗积分，需估算日调用量 |
| 风险 | ⚠️ 上游改版导致取不到数 → 必须配 2 家 |

**验证任务（1 周内可完成）**：
1. 申请红狐 API Key，跑通 `douyin-daily-hot` 拿到 28 赛道热榜
2. 跑通 `wechat-channels-crawler`，确认返回字段能覆盖卡片上「点赞/互动量/评论/收藏/分享/浏览」
3. 验证 `sphExtractCopy` 能否实现「AI解析生成文案」
4. 部署 MediaCrawler 兜底通道，确认视频号采集可行性

### M2 一站式生成（替代数字人）—— ✅ 高可行

**画面来源三选一**（按成本/质量权衡）：

| 方案 | 实现 | 单条成本（60 秒） | 质量 | 适用 |
|---|---|---|---|---|
| **A. 云端文生视频** | `video.generate` → Seedance 2.0 / 通义万相 2.5 / MiniMax | 约 12-36 元（按句分段 × 每段 5 秒） | 高，动态画面 | 精品内容、IP 账号 |
| **B. 本地素材库混剪** | `video.compose.matchClips` + autoclip/FunClip 提素材 | **接近 0**（仅 TTS + LLM） | 中，素材复用 | **批量矩阵号，成本敏感** |
| **C. 图文转视频** | `video.compose.composeFromImages` + `image.generate` | 约 1-3 元（仅生图） | 中，图文动效 | 知识科普、长文转视频 |

**建议**：默认走 B（混剪）保证成本可控，遇到精品需求切 A。两条管线都已内置。

**采纳的高星项目**：

| 采纳 | Star | 许可 | 采纳内容 |
|---|---|---|---|
| MoneyPrinterTurbo | 144.3k | MIT | 主题→脚本→素材→配音→字幕→成片全链路，940+ 音色 |
| Pixelle-Video | 30.2k | Apache-2.0 | 文案→配图→语音→BGM→合成，ComfyUI 集成 |
| hypit | 30.5k | 非标 | 爆款视频克隆，`.svml` 声明式编排，1 条命令 100 个变体 |
| OpenMontage | 81.5k | AGPL-3.0 | **只借鉴管线设计思路，不搬代码** |

**自研点**：把这些能力接进 Provider 层，用 YAML 步骤链编排（已实现）。

**成本预估接口已实现**：`POST /api/v1/generation/pipelines/:id/estimate`，前端提交前先算钱，避免点了才发现余额不足。

### M3 成片 —— ✅ 高可行

| 采纳 | Star | 许可 | 用途 |
|---|---|---|---|
| autoclip | 10.7k | MIT | 长视频高光提取，素材来源 |
| FunClip | 6.6k | MIT | 按文字选段、Parformer 转写 |
| social-auto-upload | 16.7k | MIT | 抖音/小红书/视频号/B站/TikTok 发布 |
| OpenCreator | 14.4k | Apache-2.0 | 多语言配音、封面模板 |

渲染走 BullMQ 队列（9.6k★，MIT）+ Redis，任务状态机 `pending→running→success/failed`。

---

## 六、采纳方式的三种形态

| 形态 | 适用 | 例子 | 集成成本 |
|---|---|---|---|
| **A. Docker 化自托管** | 重依赖、可 CPU 跑 | MediaCrawler、FunASR（profile: local-ai） | 低（纯 CPU，无需 GPU） |
| **B. npm 依赖 / 源码 fork** | 纯前端库、工具链 | vue-vben-admin、BullMQ、FunClip 工具、FFmpeg | 低 |
| **C. HTTP 服务调用** | 第三方 API、云服务 | 红狐、DeepSeek、阿里 NLS、Seedance、阿里 OSS | 最低（Provider 里包一层） |

**MVP 阶段全部走 B + C**，无 GPU 自托管。这正是取消数字人带来的最大工程简化。

**不采用的形态**：直接把 AGPL 项目源码拷进我们仓库。风险是传染 + 后续无法闭源。

---

## 七、数据库与基础设施

```sql
-- 服务商实例（一套 key + 一组参数）
provider_configs(id, provider_id, name, encrypted_secrets, options JSONB,
                 enabled_capabilities TEXT[], priority INT, enabled BOOL,
                 health JSONB, updated_at)

-- 能力路由链
capability_routes(capability PK, chain TEXT[], failover_enabled BOOL)

-- 渲染任务
render_jobs(id, user_id, capability, provider_config_id, status,
            input JSONB, output JSONB, error JSONB, created_at)

-- 素材与成片
assets(id, user_id, kind, url, meta JSONB, created_at)

-- 内容作品（热点追踪的卡片源）
contents(id, platform, track, title, author, cover_url, work_url,
         like_count, comment_count, collect_count, share_count, view_count,
         topics TEXT[], published_at, fetched_at)
```

基础设施：PostgreSQL 16 + Redis 7 + MinIO（对象存储）+ BullMQ。

---

## 八、里程碑与验收

| 阶段 | 周期 | 人力 | 交付 | **可验证的验收标准** |
|---|---|---|---|---|
| **M0 可行性验证** | 1 周 | 2 人 | 跑通红狐 API + 一条完整成片管线 | ① 拿到真实热榜 JSON，赛道映射表对齐 ② `one_stop_speech` 管线跑通，产出可播放 mp4 ③ **记录每个环节的真实耗时与费用**（这是后续报价的依据） |
| **M1 热点追踪** | 2 周 | 2 人 | 赛道树 + 每日热榜 + 作品卡片 + AI解析生成文案 | 赛道分组与截图一致；热榜可按日期回溯 30 天；卡片字段完整覆盖 6 个指标 |
| **M2 一站式生成 + 成片** | 2 周 | 2-3 人 | 编排引擎 + 4 条管线 + 队列 + 预览导出 | 60 秒成片从提交到可下载 < 10 分钟（含云端生成）；失败可重试；**连续 20 条无字幕错位、无音画不同步** |
| **M3 分发与运营** | 1.5 周 | 1-2 人 | 多平台发布 + 配额 + 审计 + 监控 | 额度耗尽自动降级并告警；发布链路端到端跑通 3 个平台 |

**M0 是真正的可行性关卡** —— 它的产出（真实耗时、真实费用、成片质量）直接决定后面 7 周的排期是否成立。建议先做 M0，不要先写代码。

**M0 的具体验证任务**（全部本机可做，无 GPU 门槛）：

```bash
# 1. 热榜链路
git clone https://github.com/redfox-data/redfox-community.git
cd redfox-community/skills/douyin-daily-hot
export REDFOX_API_KEY=ak_xxx
python scripts/douyin_daily_hot.py --list_categories    # 验证 28 赛道

# 2. 视频号作品字段
cd ../wechat-channels-crawler
python3 scripts/search_wechat_channels.py "美食" --sort 最多点赞
# 核对 like_count/comment_count/share_count/collect_count/topics 能否填满卡片

# 3. 提文案（AI解析生成文案）
# 4. 一条完整管线：DeepSeek 写稿 → 阿里云 NLS 配音 → Seedance 生画面 → FFmpeg 合成
# 5. 记录耗时与费用，填《实测数据表》
```

---

## 九、团队分工（8 人混合技术栈）

混合栈最大的坑是「每人按自己习惯写」。三条硬规范 + 明确分工：

### 硬规范

| 规范 | 落地 |
|---|---|
| **契约先行** | `packages/contracts` 是唯一真源，前后端都从这里 import，禁止各自定义类型 |
| **能力调用必须走 Registry** | ESLint 拦截业务模块直接 import 第三方 SDK 或裸写 `fetch('https://xxx')` |
| **新增服务商只能加文件** | CI 检查 `modules/**` 外的改动，涉及 Provider 逻辑时强制 review |

### 分工

| 人员 | 模块 | 技能要求 |
|---|---|---|
| A×2 | Provider Registry + 配置中心 + SecretStore | senior，最需要统一视角 |
| B×2 | M1 热点追踪（前端 + 后端） | 中级，前端为主 |
| C×2 | M2 编排引擎 + 管线 + 渲染队列 | 中级，能调 FFmpeg 与云端 API |
| D×1-2 | M3 发布 + 监控 | 中级 |
| E | QA + 验收标准执行 | 需耐心，可兼职 |

**风险提示**：A 角色是单点。若无合适人选，务必让 A 兼任架构评审，避免 C 组各自发明调用方式。

**取消数字人后的分工变化**：不再需要能处理 CUDA 环境的成员（C 组门槛下降），但 C 组需要熟悉云端视频 API 的计费与分段逻辑。

---

## 十、风险登记册

| 风险 | 等级 | 触发信号 | 应对 |
|---|---|---|---|
| **红狐 API 成本失控** | 高 | 日积分消耗超预算 | ① 配置 2 套 Key 分流 ② MediaCrawler 自建兜底 ③ 热点数据做 Redis 缓存，同赛道 30 分钟不重复拉 |
| **云端 API 成本失控** | 高 | 单条出片成本 > 5 元 | ① 默认走素材混剪管线（近乎零成本）② 文生视频仅用于精品内容 ③ 提交前调 estimate 接口展示预估费用 ④ Provider 层记 `provider_call_logs` 做成本归因 |
| **云端视频模型时长限制** | 中 | 成片只有 5-10 秒 | 编排引擎的 `segment` 字段按句切分 + 自动拼接，已实现 |
| **上游改版失效** | 中 | 热榜返回空 | 双数据源 + 自动降级 + 健康检查页 |
| **素材同质化** | 中 | 多条视频画面雷同 | 混剪管线引入素材库轮转策略 + autoclip 提取差异化片段 |
| **团队规范执行走样** | 中 | 出现绕过 Registry 的调用 | ESLint + CI 强制 + code review checklist |
| **平台合规** | 中 | 账号被限流 | AI 生成内容需按平台要求标注；真人定时值守；避开极限词与虚假宣传 |
| **AGPL 污染** | 低 | 有人直接拷 OpenMontage 代码 | 规范明确「只读不拷」，CI 加 license 检查 |

---

## 十一、立即可执行的下一步

**第 1 周（M0）任务清单**：

```bash
# 1. 拉取并跑通红狐 skill
git clone https://github.com/redfox-data/redfox-community.git
cd redfox-community/skills/douyin-daily-hot
export REDFOX_API_KEY=ak_xxx        # https://redfox.hk 注册，新用户有免费积分
python scripts/douyin_daily_hot.py --list_categories   # 验证 28 赛道

# 2. 视频号作品卡片字段验证
cd ../wechat-channels-crawler
python3 scripts/search_wechat_channels.py "美食" --sort 最多点赞
# 核对返回的 like_count/comment_count/share_count/collect_count/topics 是否够填卡片

# 3. 兜底通道（注意：仅内部自用，不可商用）
git clone https://github.com/NanmiCoder/MediaCrawler.git

# 4. 基础设施（纯 CPU，无需 GPU）
cd E:/Desktop/shuzi
docker compose -f deploy/docker-compose.yml up -d

# 5. 申请云端 API Key（各一个即可跑通 M0）
#    - 大模型：https://platform.deepseek.com  （或用已有的 OpenAI 兼容端点）
#    - TTS：https://nls-portal.aliyun.com  阿里云智能语音交互
#    - 文生视频：https://console.volcengine.com/ark  火山方舟 Seedance
```

**M0 产出一份《实测数据表》**：每个环节的真实耗时、单条成本、成片质量评分。这张表是 M1-M3 排期的依据，也是向老板/客户要预算的依据。

---

## 十二、本机环境结论（2026-11-18 实测）

| 项 | 实测值 | 对方案的影响 |
|---|---|---|
| 系统 | Windows 11 家庭版 26200 | 家庭版不支持 Hyper-V/Windows 容器，**必须用 WSL2 后端** |
| 虚拟化固件 | `VirtualizationFirmwareEnabled: False` | BIOS 未开 VT-x，装 WSL2 前需进 BIOS 开启（已有第三方虚拟化层，`HypervisorPresent: True`，可能冲突） |
| Docker | 未安装 | 需装 Docker Desktop 或 WSL2 + Docker Engine，**建议后者**（无 GUI、资源更省） |
| GPU | RTX 2060 **6GB** + Intel UHD 630 | 取消数字人后**不再是瓶颈**；本机可跑通全部功能 |
| 内存 | 15.8 GB | 足够。Docker 三个容器 + Node 进程无压力 |
| 磁盘 | C 244GB / D 114GB / E 171GB / F 182GB | 充足。建议把工程与模型缓存放 E 盘 |
| Node | v22.22.2 | 满足 NestJS 11 要求（≥22） |

**推荐安装路径**（不装 Docker 桌面端）：

```powershell
# 1. 进 BIOS 开 Intel Virtualization Technology (VT-x)，重启
# 2. 管理员 PowerShell
wsl --install -d Ubuntu-22.04

# 3. 在 WSL 内装 Docker Engine
curl -fsSL https://get.docker.com | sh
sudo systemctl enable --now docker
sudo usermod -aG docker $USER

# 4. 启动基础设施
cd /mnt/e/Desktop/shuzi
docker compose -f deploy/docker-compose.yml up -d
```


---

## 十二、工程结构（`E:\Desktop\shuzi`）

```
shuzi/
├─ docs/
│  ├─ architecture.md          架构方案（Provider 抽象详解）
│  └─ feasibility.md           本文档
├─ packages/contracts/        能力契约（前后端唯一真源）
│  └─ src/index.ts             16 个能力 + Provider 基类 + 错误码
├─ apps/api/                  NestJS 后端
│  ├─ prisma/schema.prisma     7 张表
│  └─ src/
│     ├─ providers/            ★ 自研：Registry + SecretStore
│     ├─ modules/hotspot/      热点追踪（redfox Provider + 赛道词表 + Controller）
│     ├─ modules/generation/   ★ 自研：编排引擎 + 4 条管线
│     │                        + llm/tts/cloud-video 三个 Provider
│     ├─ modules/providers/    配置管理 API
│     ├─ modules/compose/      待建：FFmpeg 合成 + BullMQ Worker
│     └─ modules/publish/      待建：social-auto-upload 封装
├─ apps/web/                  vue-vben-admin 改造
│  └─ src/views/settings/Index.vue          ★ 自研：动态表单配置页
├─ deploy/                    docker-compose（postgres/redis/minio，纯 CPU 无 GPU）
└─ vendor/                    采纳项目的 fork（保留原 LICENSE 与上游链接）
```

**`vendor/` 目录规范**：所有采纳项目放这里，**保留原 LICENSE 文件 + 在目录内加 `UPSTREAM.md` 记录来源仓库、commit、采纳原因**。方便后续同步上游更新，也避免许可审计时说不清来源。
