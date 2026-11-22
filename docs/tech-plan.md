# 技术方案 · 智能工作台（Smart Workbench）

> 版本 v1.1 · 2026-11-21 · **决策已确认，S1/S2 已落地**
> 范围：热点追踪 / 一站式生成 / 成片 / 服务配置（不含数字人）
> 工程路径：`E:\Desktop\shuzi`

---

## 〇、决策点（已全部确认）

本方案共 6 个关键决策，**已按推荐项落地**（D1–D6 全部采纳推荐）：

| # | 决策点 | 采用 | 影响面 |
|---|---|---|---|
| **D1** | 前端框架 | **Vue 3.5 + Vite 8** | 全局 |
| **D2** | UI 组件库 | **Element Plus 2.14** | 全局 |
| **D3** | 包管理 | **pnpm workspace 10.14** | 依赖安装速度、幽灵依赖防护 |
| **D4** | 后端框架 | **NestJS 11** | 已落地，22 条路由注册成功 |
| **D5** | 数据库 ORM | **Prisma 6.19** | schema 已落地，7 张表 |
| **D6** | 契约定义 | **Zod 4 + 推断类型** | 前后端类型安全 + 运行时校验 |

信息缺口的默认处理：Q1 = Vue、Q2 = 按原型还原（无既有设计稿）、Q3 = 自建库（保留 compose 的 postgres）。

---

## 一、总体技术选型

### 1.1 全栈一览

```
┌───────────────────────────────────────────────────────────────┐
│ 前端 apps/web                                                    │
│  Vue 3.5 + Vite 8 + TypeScript 5.9                             │
│  Element Plus 2.14  ·  Pinia 4  ·  Vue Router 4  ·  Axios 1.21 │
│  ECharts（成本图表） · dayjs                                      │
└───────────────────────────┬───────────────────────────────────┘
                            │ HTTP /api/v1  +  SSE  /events
┌───────────────────────────▼───────────────────────────────────┐
│ 后端 apps/api  (NestJS 11)                                       │
│  @nestjs/core|common|config|schedule|platform-express          │
│  Prisma 6 (ORM)  ·  BullMQ 6 (队列)  ·  Zod 4 (校验)           │
│  ioredis 5  ·  nanoid 5  ·  class-validator                   │
│                                                                  │
│  ┌────────────────────────────────────────────────────────┐    │
│  │ packages/contracts  ← Zod schema，导出 TS 类型           │    │
│  │ 前端 import 类型 + 后端 import 校验器，同一份真源          │    │
│  └────────────────────────────────────────────────────────┘    │
└──────────┬──────────────────────────────────┬────────────────┘
           │                                  │
┌──────────▼───────────┐        ┌─────────────▼──────────────┐
│ PostgreSQL 16 (主库)  │        │ Redis 7 (缓存 + 队列)       │
│ Prisma Migrate 管理   │        │ BullMQ Worker 进程          │
└──────────┬───────────┘        └─────────────┬──────────────┘
           │                                  │
           └──────────────┬───────────────────┘
                          ▼
              MinIO (S3 兼容对象存储)
              存放：原始素材 / 配音 / 分段视频 / 成片 / 封面

        ── 外部能力（全部走 Provider 层，可随时替换）──
        红狐数据 · DeepSeek/通义 · 阿里云NLS · Seedance · social-auto-upload
```

### 1.2 完整依赖清单

**packages/contracts**（共享契约包）

| 依赖 | 版本 | 用途 |
|---|---|---|
| zod | ^4.6 | Schema 定义 + 运行时校验 |
| typescript | ~5.9 | 类型推导（devDep） |

**apps/api**（NestJS 后端）

| 依赖 | 版本 | 用途 |
|---|---|---|
| @nestjs/core, common, platform-express | ^11.0 | 框架三件套 |
| @nestjs/config | ^4.0 | 环境变量与配置校验 |
| @nestjs/schedule | ^5.0 | 定时任务（热榜刷新、订阅推送） |
| @nestjs/terminus | ^11.0 | 健康检查（Docker/负载均衡探活） |
| @prisma/client | ^6.0 | ORM |
| bullmq | ^6.7 | 任务队列 |
| ioredis | ^5.4 | Redis 客户端 |
| zod | ^4.6 | 请求校验 |
| class-validator, class-transformer | ^0.14 | DTO 校验（NestJS 惯例） |
| nanoid | ^5.0 | ID 生成 |
| fluent-ffmpeg | ^2.1 | FFmpeg 封装 |
| axios | ^1.21 | 调用外部 HTTP API |
| dayjs | ^1.11 | 时间处理 |

**apps/web**（Vue 前端）

| 依赖 | 版本 | 用途 |
|---|---|---|
| vue | ^3.5 | 框架 |
| vue-router | ^4.5 | 路由（**不用 5.x**，5 是新 major，等生态跟上） |
| pinia | ^4.1 | 状态管理（**不用 2.x RC**） |
| element-plus | ^2.14 | UI 组件 |
| @element-plus/icons-vue | ^2.3 | 图标 |
| axios | ^1.21 | HTTP |
| echarts | ^6.0 | 成本/数据图表 |
| dayjs | ^1.11 | 时间 |
| @vueuse/core | ^13.0 | 组合式工具 |

**根目录（工程化）**

| 依赖 | 版本 | 用途 |
|---|---|---|
| typescript | ~5.9 | 全局 |
| eslint + typescript-eslint | ^9 / ^8 | Lint |
| prettier | ^3 | 格式化 |
| turbo | ^2 | 构建编排（可选，见 3.3） |

> **版本说明**：2026-11 实际 latest 为 TypeScript 7.0 / Vite 8.3 / NestJS 12 / Prisma 8-rc。**本方案刻意不追 newest**，理由见 §5「版本策略」。

---

## 二、前端方案

### 2.1 选型理由

| 决策 | 理由 |
|---|---|
| **Vue 3** | ①团队 NestJS Mock 后端 + 本项目原型均 Vue 系，减少心智切换 ②Composition API + `<script setup>` 对 8 人混合技术栈门槛低于 React Hooks ③国内生态（Element Plus / vben-admin）成熟度高 |
| **Vite** | 冷启动 <1s，HMR 毫秒级。本地 `question-fe` 已用 Vite 8，团队有经验 |
| **Element Plus** | ①组件覆盖度足够：Table/Tree/Form/Upload/Steps/Drawer 全有，正好匹配四个模块 ②中文文档与社区案例最多 ③原型已按其视觉规范设计，落地时像素级还原 |
| **Pinia** | Vue 3 官方状态管理，TS 类型推导完善，无 mutation 负担 |
| **Axios** | 团队 `question-fe` 已在用，拦截器机制适合统一处理 token/错误码/traceId |
| **Zod 契约** | 前后端共用一份 schema：后端 `schema.parse()` 校验入参，前端 `z.infer` 拿类型，**不再手写两份 interface** |

### 2.2 目录结构

```
apps/web/src/
├─ api/                       # API 层，按模块分文件
│  ├─ client.ts               # axios 实例：baseURL、拦截器、错误码归一
│  ├─ hotspot.ts              # 热点追踪接口
│  ├─ generation.ts           # 管线执行 + SSE 订阅
│  ├─ compose.ts              # 成片任务
│  └─ providers.ts            # 服务配置
├─ stores/                    # Pinia
│  ├─ hotspot.ts              # 赛道/热榜/作品列表
│  ├─ generation.ts           # 当前管线、参数、步骤进度
│  └─ provider.ts             # Provider 配置列表、路由链
├─ views/
│  ├─ hotspot/Index.vue       # 三栏布局
│  ├─ generation/Index.vue    # 管线选择 + 参数 + 步骤条
│  ├─ compose/Index.vue       # 任务表 + 预览抽屉
│  └─ settings/Index.vue      # Provider + 路由链
├─ components/
│  ├─ work/WorkCard.vue       # 作品卡片
│  ├─ work/ExtractDialog.vue  # AI解析生成文案弹窗
│  ├─ track/TrackTree.vue     # 赛道树
│  ├─ rank/DailyRank.vue      # 每日热榜
│  ├─ gen/PipeCard.vue        # 管线卡片
│  ├─ gen/StepFlow.vue        # 步骤条
│  └─ gen/CostBar.vue         # 成本预估条
├─ composables/
│  ├─ useSSE.ts               # SSE 订阅封装
│  └─ useRequest.ts           # 请求状态机（loading/error/data）
├─ types/                     # 契约包的 Zod 推导类型再导出
├─ router/index.ts
├─ App.vue
└─ main.ts
```

### 2.3 关键交互实现

| 交互 | 方案 |
|---|---|
| 赛道切换 | Pinia `hotspot.track` 变更 → watch 触发作品列表请求 → 骨架屏 |
| 作品卡片 | `WorkCard.vue`，6 项指标用 `MetricItem` 子组件，数字格式化统一 `formatCount()`（≥1w 显示 x.xw） |
| AI解析生成文案 | `ExtractDialog.vue`：打开时并行请求 `content.extract` + `content.rewrite`；展示骨架 → 三段式渲染 → 底部按钮带参数跳转生成页 |
| 管线执行 | `POST /pipelines/:id/run` 立即返回 runId → 建立 SSE 连接 `/events/:runId` → 逐步更新 Pinia `generation.steps` |
| 成本预估 | 参数变化时 debounce 300ms 调 `/estimate`，避免频繁请求 |
| 服务配置 | 表单**完全由后端 schema 驱动**：后端返回 `fields: [{key,label,type,required,options,secret}]`，前端用 `<component :is>` 按 `type` 渲染，**新增服务商前端零改动** |

### 2.4 前端不做的事

| 项 | 原因 |
|---|---|
| SSR / Nuxt | 产品是登录后的工作台，无 SEO 需求，SSF 徒增复杂度 |
| 微前端 | 8 人团队规模不需要，徒增部署与联调成本 |
| 状态管理复杂化（Pinia + 持久化插件） | 数据以服务端为准，本地只需存 UI 偏好 |
| 自建请求层（不封装 Axios） | 团队已有 Axios 经验，直接用 |

---

## 三、后端方案

### 3.1 选型理由

| 决策 | 理由 |
|---|---|
| **NestJS 11** | ①与前端 TypeScript 同构，契约包可共享 ②DI + 模块化天然适合「多 Provider 可插拔」架构 ③团队 Mock 后端已是 NestJS，学习成本为零 ④内置 Guard/Interceptor/Pipe，正好承载「密钥解密」「错误码归一」「审计日志」横切逻辑 |
| **Prisma 6** | ①schema 可读、迁移工具成熟 ②类型安全查询 ③Prisma Studio 便于非开发人员查数据（8 人团队里有产品/运营角色） |
| **BullMQ 6** | ①基于 Redis，无额外中间件 ②支持重试、延迟、并发控制、优先级 ③失败任务可查可重放，比自建轮询表可靠 |
| **PostgreSQL 16** | ①JSONB 存 options/health/payload 极方便 ②全文检索后期做选题搜索可直接用 tsvector ③比 MySQL 更适合存「半结构化 Provider 配置」 |
| **MinIO** | S3 兼容，可平迁到阿里 OSS / COS / 腾讯 COS，不锁定 |

### 3.2 后端模块划分

```
apps/api/src/
├─ main.ts                     # 启动：ConfigModule 全局校验
├─ app.module.ts
├─ common/
│  ├─ filters/AllExceptionsFilter.ts   # 统一错误响应
│  ├─ interceptors/AuditInterceptor.ts  # 调用审计（耗时/服务商/费用）
│  ├─ interceptors/TraceInterceptor.ts  # requestId 透传
│  ├─ decorators/Public.ts             # 免鉴权标记
│  └─ guards/                          # 预留鉴权（MVP 可关）
├─ providers/                  # ★ 核心：Provider 抽象层
│  ├─ provider.registry.ts     # 注册表 + 路由链 + 自动降级
│  ├─ secret.store.ts          # AES-256-GCM 加解密
│  ├─ provider.module.ts
│  └─ dto/                     # 配置管理 API 的 DTO
├─ modules/
│  ├─ hotspot/                 # 热点追踪
│  │  ├─ hotspot.controller.ts
│  │  ├─ hotspot.service.ts     # 业务逻辑 + Redis 缓存
│  │  ├─ tracks.ts             # 赛道词表 + 上游映射
│  │  └─ providers/redfox.provider.ts
│  ├─ generation/              # 一站式生成
│  │  ├─ generation.controller.ts
│  │  ├─ orchestrator.service.ts     # ★ 编排引擎
│  │  ├─ pipelines.ts                # 4 条内置管线
│  │  ├─ providers/{llm,tts,cloud-video}.provider.ts
│  │  └─ dto/
│  ├─ compose/                 # 成片
│  │  ├─ compose.controller.ts
│  │  ├─ compose.service.ts
│  │  ├─ ffmpeg.service.ts      # FFmpeg 合成
│  │  └─ providers/publish.provider.ts
│  ├─ providers/               # 配置管理 API
│  ├─ jobs/                    # BullMQ Worker
│  │  ├─ render.worker.ts
│  │  └─ processors/{render,publish}.processor.ts
│  └─ events/                  # SSE 事件总线
│     └─ events.service.ts
├─ prisma/                     # Prisma schema
└─ config/                     # env 校验
```

### 3.3 三个横切关注点

| 关注点 | 实现位置 | 说明 |
|---|---|---|
| **错误码归一** | `AllExceptionsFilter` | 上游 401→AUTH_FAILED，402→QUOTA_EXHAUSTED，429→RATE_LIMITED，5xx→UPSTREAM_ERROR。前端只需按 `code` 分支，不解析文案 |
| **调用审计** | `AuditInterceptor` + `provider_call_logs` 表 | 每次 `registry.invoke` 记录：能力、服务商、耗时、成功与否、预估费用。前端「成本看板」直接查这张表 |
| **密钥解密** | `SecretStore` | AES-256-GCM，主密钥来自环境变量。解密只发生在调用瞬间，结果内存缓存 TTL 60s |

### 3.4 编排引擎要点（已有骨架）

```ts
// 一站式生成管线（已实现）
one_stop_speech:
  写稿(llm.chat) → 配音(tts.synthesize) → 画面(video.generate，segment 按句切分)
  → 字幕(asr.transcribe，optional) → 合成(video.compose)
```

| 关键设计 | 为什么 |
|---|---|
| `segment` 字段 | 云端视频模型单次只出 5-10 秒，按句切分后逐段生成再拼接 |
| `optional` 字段 | ASR 失败不阻断，可用脚本原文兜底生成字幕 |
| `{{steps.x.output}}` 占位符 | 步骤间数据传递，声明式不写胶水代码 |
| 每步只声明 capability | 具体服务商由路由链决定，**换厂商零改动** |

### 3.5 并发与限流

| 场景 | 策略 |
|---|---|
| 视频生成并发 | BullMQ `concurrency: 2`（云端 API 有 QPS 限制），可配置 |
| 同一 Provider 串行 | BullMQ 按 `providerConfigId` 分队列组，避免单 key 打爆 |
| 热点拉取 | 进程内 + Redis 双重缓存，同赛道 30 分钟 TTL |
| 失败重试 | BullMQ `attempts: 3`，指数退避 `backoff: {type:'exponential', delay: 5000}` |
| 熔断 | 连续失败 5 次标记 `health.consecutiveFailures`，路由链自动跳过 |

---

## 四、工程化与协作

### 4.1 Monorepo

```
shuzi/
├─ packages/contracts/     # 共享契约（Zod schema + TS 类型）
├─ apps/api/               # NestJS 后端
├─ apps/web/               # Vue 前端
├─ deploy/                 # docker-compose
├─ vendor/                 # 采纳的第三方项目 fork
└─ prototype/              # 产品原型
```

| 工具 | 选择 | 理由 |
|---|---|---|
| 包管理 | **pnpm workspace** | ①硬链接安装，8 人团队省磁盘与时间 ②默认严格依赖隔离，杜绝幽灵依赖 ③`pnpm -r` 并行执行脚本 |
| 构建编排 | **pnpm -r**（不引 turbo） | 3 个包用不上 turbo 的增量缓存收益，少一个依赖 |
| 版本管理 | **不装** | 内部应用无需版本发布，直接 `workspace:*` 引用 |

### 4.2 代码规范（8 人混合技术栈的护栏）

| 规范 | 落地方式 |
|---|---|
| 契约单一真源 | `packages/contracts` 导出 Zod schema 与类型，前后端都从这里 import。CI 检查是否有重复定义接口类型 |
| 能力调用必须走 Registry | ESLint 规则 `no-restricted-syntax` 禁止业务模块出现裸 `fetch('http'` 与第三方 SDK import |
| Provider 只增不改 | 新增服务商只能新建文件 + 注册一行；改 `provider.registry.ts` 需双人 review |
| 类型严格 | `tsconfig` 开 `strict` + `noUncheckedIndexedAccess`；禁止 `any`，用 `unknown` + Zod 收窄 |
| 提交前检查 | `lint-staged`：ESLint + Prettier + `tsc --noEmit` |
| 分支与提交 | Git Flow 简化版：`main` / `feature/*` / `fix/*`；Conventional Commits |

### 4.3 CI 流水线

```
lint      → ESLint + Prettier check + typecheck（3 包并行）
test      → 单元测试（Registry 路由降级、SecretStore 加解密、编排引擎解析器）
build     → 3 包构建产物
security  → npm audit + license 扫描（拦截 GPL/AGPL 进 apps/）
docker    → 构建 api/web 镜像推 registry
deploy    → staging 自动，production 手动审批
```

### 4.4 环境与部署

| 环境 | 基础设施 | 部署方式 |
|---|---|---|
| 本地 | Docker Compose：postgres + redis + minio | `pnpm infra:up` |
| 开发/测试 | 同上，单机 | docker-compose + `.env.staging` |
| 生产 | 云厂商托管 RDS + Redis + OSS；ECS 跑 api/web/worker | Docker Compose 或 K8s |

**容器拆分**：

| 服务 | 说明 | 副本 |
|---|---|---|
| `api` | NestJS HTTP | 2+ |
| `worker` | BullMQ 消费者 | 1-2（可水平扩） |
| `web` | Nginx 托管静态资源 | 2+ |

---

## 五、版本策略（重要）

**不追 newest，用「够用且生态稳」的版本。** 理由：8 人团队，版本激进升级的排查成本远高于收益。

| 包 | 用 | 不用 | 原因 |
|---|---|---|---|
| TypeScript | ~5.9 | 7.0 | TS 7 是原生重写版，生态（Prisma/NestJS 插件）尚未完全验证 |
| Vue Router | ^4.5 | 5.x | 5 是新 major，Element Plus 与部分插件仍以 4 为基线 |
| Pinia | ^4.1 | 2.x RC | 4 是当前稳定线 |
| Prisma | ^6 | 8.0-rc | 8 还在 RC，迁移工具链有 breaking change |
| NestJS | ^11 | 12 | 12 太新，第三方适配包（terminus/schedule）跟进版本需验证 |
| Vite | ^8 | — | 与团队现有 `question-fe` 一致 |

**升级节奏**：季度统一评估一次，走 PR + 回归测试，不在业务需求里夹带升级。

---

## 六、目录与文件落地清单

需要新建/修改的文件（确认后我按此实施）：

```
新增 packages/contracts/
  src/schema.ts              Zod schema（能力、Provider 描述、配置、管线定义）
  src/index.ts               导出 schema + 推导类型
  package.json               zod + typescript

改造 apps/api/
  package.json               依赖按 §1.2 更新
  src/main.ts                启动入口（当前缺失）
  src/app.module.ts          根模块（当前缺失）
  src/common/**              过滤器、拦截器、装饰器（新建）
  src/providers/**           已有，补 dto + module
  src/modules/hotspot/**     补 service.ts（缓存逻辑）
  src/modules/generation/**  已有，补 module 注册
  src/modules/compose/**     新建（FFmpeg 合成 + 发布 Provider）
  src/modules/jobs/**        新建（BullMQ Worker）
  src/modules/events/**      新建（SSE 事件总线）
  prisma/schema.prisma       已有，按 Zod 契约补字段
  prisma/seed.ts             赛道词表 + 默认管线 seed

新建 apps/web/
  package.json               依赖按 §1.2
  vite.config.ts             路径别名 @/ → src/
  tsconfig.json
  index.html
  src/main.ts  App.vue  router/
  src/api/**                 5 个文件
  src/stores/**              3 个文件
  src/views/**               4 个页面
  src/components/**          8 个组件
  src/composables/**         2 个

新建工程化
  package.json               pnpm workspace 根
  pnpm-workspace.yaml
  .npmrc
  tsconfig.base.json
  eslint.config.js  .prettierrc
  .github/workflows/ci.yml
```

---

## 七、实施顺序与当前进度

| 阶段 | 内容 | 状态 | 产出 |
|---|---|---|---|
| **S1 工程基座** | pnpm workspace、TS 严格模式、ESLint、CI | ✅ **已完成** | `pnpm i && pnpm build && pnpm dev` 全绿；lint/typecheck/test/build 四条命令零错误 |
| **S2 契约与 Provider 骨架** | Zod 契约包、Registry 落库、SecretStore、配置管理 API + 前端页 | ✅ **已完成** | 22 条路由已注册；密钥加密 + 掩码验证通过；路由链可配 |
| **S3 热点追踪** | 赛道树、热榜、作品卡片、AI解析生成文案 | ✅ **已接真实红狐 API** | 抖音热榜 50 条真实数据；视频号作品列表真实数据（含话题标签）；健康检查连通 |
| **S4 一站式生成** | 编排引擎接队列、SSE 进度、成本预估、前端步骤条 | 🟡 编排引擎与成本预估已通，**待接队列** | 4 条管线可用；成本预估返回逐环节 breakdown |
| **S5 成片与分发** | FFmpeg 合成、任务列表、预览下载、发布 Provider | ⬜ 未开始 | 成片可下载可发布 |
| **S6 收尾** | 成本看板、审计查询、密钥轮换、部署脚本 | ⬜ 未开始 | 生产可用 |

### S1/S2 实际落地情况（2026-11-21）
**验证结果**：

```
pnpm lint       → 0 errors
pnpm typecheck  → 3 packages Done
pnpm test       → 105 tests passed (27 contracts + 16 web + 62 api)
pnpm test:e2e   → 31 tests passed（真实 Chrome，样式 + 功能）
pnpm build      → contracts/api/web 全绿
```

**运行时冒烟测试**：

| 检查项 | 结果 |
|---|---|
| 前端首页 | HTTP 200 |
| 前端代理 → 后端 | HTTP 200 |
| 后端健康检查 | `{"status":"ok"}` |
| 赛道树 | 5 组 / 28 赛道 |
| Provider 目录 | 5 个（redfox / llm-openai-compat / cloud-tts / cloud-video / local-compose） |
| 管线列表 | 4 条（one_stop_speech / replicate_viral / mixcut_batch / article_to_video） |
| 成本预估 | 口播管线 ¥13.60 / 15 段 / 55s |
| 密钥加密 | `ak_test_secret_123456` → `ak_t****3456`，明文零泄漏 |
| 密钥原地轮换 | PUT 不带 secrets 时原密钥保持不变 |
| 参数校验 | 非法日期 → `INVALID_ARGUMENT`（400） |
| **真实成片** | FFmpeg 产出 720x1280 / 30fps / H.264+AAC / 6 秒可播放视频 |

---

## 七之二、S3~S5 的开源借鉴与实现（2026-11-21 补充）

### 红狐 API 实测结论（踩坑换来的，务必先看）

用真实 Key 实测 + 对照官方 skill 源码（redfox-community）后确认的事实：

| 项 | 结论 | 踩过的坑 |
|---|---|---|
| **成功码** | `code = 2000` | 早前按 HTTP 200 判断 → 健康检查永远失败 |
| **积分不足** | `code = 3210 / 3201`，`data.cashierUrl` 是充值链接 | 不处理会被当成普通错误，用户看不到充值入口 |
| **请求参数** | 作品搜索用 `keyword`（不是 `key_word`） | — |
| **赛道词表** | 官方 28 个：`全部/小剧场/财富理财/二次元/身体锻炼/居家装修/数码科技/科学普及/旅行/美食/动物/明星娱乐/汽车/亲子/人文/三农/潮流风尚/游戏/生活记录/体育/舞蹈才艺/学习教育/休闲玩乐/影视/音乐/颜值造型/健康医学/综艺/个人成长` | 早前凭印象写的 `情感/个人才艺/生活vlog/化妆美容` **上游不存在** → 调用返回空 |
| **抖音热榜** | `POST /story/api/dy/search/likesRank` ✅ 可用，返回 50 条 | 条目里**没有排名字段**，排名就是数组顺序，要用下标补 |
| **视频号热榜** | `POST /story/api/sph/search/likesRank` ❌ **404**，红狐未开放该端点 | 默认走抖音，前端加平台切换 |
| **视频号作品** | `POST /story/api/parseWork/querySphAiMsgs` ✅ 字段最全（title/userName/shareCount/topic/gmtCreate） | `topic` 是 `#空格分隔` 字符串，不是 JSON |
| **视频号作品搜索** | `POST /story/api/sphAllData/searchWork` ✅ 但字段较少 | 字段名是 `description/nickname/favCount/forwardCount`，与抖音完全不同 |
| **提文案** | `POST /story/api/cozeSkill/extractCopy` ❌ **404**（路径已失效） | 改为平台自建：`llm.chat/analyze_script` 做六段式拆解 + `content.rewrite` 改写 |
| **真实视频链接** | `videoUrl` 返回的是占位提示文本，需用 exportId 换 | 当前只展示封面与指标，不下载视频 |

### 上游响应归一化层

红狐各接口字段命名不一致，`redfox-normalize.ts` 统一翻译成契约字段：

| 契约字段 | AI作品流 | 作品搜索 | 抖音热榜 |
|---|---|---|---|
| title | title | description | title |
| author | userName | nickname | accountName |
| collectCount | （无） | favCount | collectCount |
| shareCount | shareCount | forwardCount | shareCount |
| topics | topic（#分隔） | topic（JSON 数组） | （无） |

### 借鉴的高星项目

| 项目 | Star | 许可 | 借鉴了什么 | 怎么用的 |
|---|---|---|---|---|
| [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo) | 144.9k | MIT | `video.py` 的合成流水线 | **concat demuxer 拼接**（不重编码，避免画质劣化）+ **BT.709 色彩统一**（避免拼接后色差）+ 流水线分阶段（每步可独立重试） |
| [autoclip](https://github.com/zhouxiaoka/autoclip) | 12.4k | MIT | 字幕分页 + 长视频队列 | 字幕按句分页（每句一条，不出现整屏长字幕）；队列重试与并发控制 |
| [AiToEarn](https://github.com/yikart/AiToEarn) | 28.3k | MIT | 路由链 UI | 降级链编辑器（候选配置增删 → 有序链 → 故障切换开关） |

**没有直接搬代码** —— MoneyPrinterTurbo 是 Python + MoviePy，我们是 Node + 原生 FFmpeg。
只借鉴设计决策，代码自己实现。

### S5 成片实现

```
apps/api/src/modules/compose/
├─ srt.service.ts             字幕生成（按语速分配时间轴 + 按句分页 + ASS 输出）
├─ ffmpeg.service.ts          FFmpeg 合成（5 阶段流水线）
├─ ffmpeg-path.ts             二进制自动探测（npm 静态包 → PATH → 常见目录）
├─ material-library.service.ts 素材库扫描与关键词匹配
└─ providers/compose.provider.ts  video.compose 能力接入 Registry
```

**合成流水线**（对齐 MoneyPrinterTurbo 的阶段划分）：

| 阶段 | 动作 | 关键决策 |
|---|---|---|
| 0 | 无字幕文件时按口播稿生成 ASS | 字幕样式跟着画布尺寸走 |
| 1 | 统一每个片段的编码参数 | `scale`+`crop` 铺满 + `setsar=1` 修 SAR + BT.709 |
| 2 | concat demuxer 拼接 | `-c copy` 不重编码，只编码一次 |
| 3 | 烧录字幕 | ASS 而非 SRT（样式可控，路径转义简单） |
| 4 | 混音（配音 + BGM） | `amix` + BGM 循环铺满 + 末尾淡出；BGM 失败降级为纯配音 |
| 5 | 输出 | H.264 / yuv420p / 30fps / AAC 192k |

### S4 队列实现

```
apps/api/src/modules/jobs/
├─ render-queue.service.ts   BullMQ Worker + 任务状态机 + SSE 进度推送
├─ jobs.controller.ts        提交/查询/取消接口
└─ jobs.module.ts
```

### 关键修复记录

| 问题 | 根因 | 修复 |
|---|---|---|
| **成本预估偏低 15 倍**（¥0.81 vs ¥13） | 分段数用 `topic.length` 估算，但选题只有十几个字，成片是按目标时长走的 | 改用 `durationSec × 4.5 字/秒 ÷ 18 字/句` |
| 字幕切句吞掉短句 | `splitSentences` 有 `>= 4` 字符门槛 | 去掉门槛，只判空 |
| 英文句号不断句 | `SENTENCE_END` 不含 `.` | 单独处理「句号+空格/结尾」 |
| 音频过短产生负时长 | 时长分配顺序错 | 重排：上限 → 预留后续 → 下限保底 |
| FFmpeg 探测失败 | `env.ts` 里 `FFMPEG_PATH` 默认值 `'ffmpeg'` 覆盖了探测逻辑 | 默认值改空串，空值视为未指定 |
| 编译后探测失败 | `createRequire(__filename)` 在 `dist/` 下找不到根 node_modules | 用 `paths` 显式指定查找位置 |
| 队列接口挂死 | Redis 不可达时 BullMQ 无限重试 | 加 3 秒超时 + 降级返回 |
| 写配置接口阻塞 15 秒 | Prisma 写操作内部重试 | store 层加连接检查，未连接时直接跳过写库 |

### 样式验证方式

**不只截图，而是用断言检测真实布局问题**：

| 检测项 | 判断依据 |
|---|---|
| 横向溢出 | `documentElement.scrollWidth > clientWidth` |
| 元素越界 | 子元素 `getBoundingClientRect().right` 超出视口 |
| 文本硬裁切 | `scrollHeight > clientHeight` 且无 `text-overflow: ellipsis` |
| 容器溢出 | 子元素超出父容器底部 |
| 尺寸塌陷 | 关键区域宽高 < 10px |

已借此发现并修复：服务商 vendor 文字孤字换行、路由链项间距过密、FFmpeg 未安装误用告警红。

---

## 八、信息缺口的默认处理

3 个信息缺口未明确回答，按推荐默认处理，后续可随时调整：

| # | 问题 | 采用的默认 | 调整成本 |
|---|---|---|---|
| **Q1** | 前端框架最终选 Vue 还是 React？ | **Vue**（与 NestJS Mock 后端、原型同构） | 若要改 React，需重写 `apps/web` 全部视图层（契约层与后端不受影响） |
| **Q2** | 有没有现成的 UI 规范/设计稿要遵循？ | **无，按原型还原**（Element Plus 视觉规范） | 若有设计稿，改 `apps/web/src/styles/index.css` 的 CSS 变量即可批量换肤 |
| **Q3** | 数据库用云托管还是自建？ | **自建**（compose 保留 postgres） | 换云托管只改 `DATABASE_URL`，compose 里的 postgres 服务删掉即可 |

---

## 七之三、稳定性加固与降级链（2026-11-21 补充）

这一节记录的不是新功能，而是**在真实故障里暴露出来的三个架构级缺陷**及其修复。
三个问题都指向同一个核心诉求：Provider 中枢的「失败切换」必须真的能切。

### 触发背景

红狐 story API 出现全线 502（上游 nginx/openresty 故障，非本方代码问题）。
本以为中枢会兜住，实际排查发现热榜页面直接空白 —— 中枢根本没切。

### 缺陷 1：热榜能力只有一条链路

`hotspot.ranking` 能力此前只配了红狐一个服务商。路由链虽然写着 `failoverEnabled: true`，
但链上只有一家，没有任何东西可切 —— 「失败切换」在单点场景下形同虚设。

**修复**：新增免 Key 的降级源 `public-hotlist`，同时接两个公开榜：

| 数据源 | 接口 | 说明 |
|---|---|---|
| 百度热搜 | `top.baidu.com/api/board?platform=wise&tab=realtime` | 实时榜，解析路径 `data.cards[0].content[0].content[]` |
| 哔哩哔哩热门 | `api.bilibili.com/x/web-interface/popular` | 解析路径 `data.list[]` |

两个源并发拉取，任一成功即返回；全部失败才抛错（标记为可重试，继续沿链往后走）。

**语义差异必须诚实告知用户**：公开榜是**全网通用热榜，没有赛道维度**，
无法按 28 赛道过滤。所以契约的 `RankItem` 增加了可选的 `source` 字段，
降级数据在界面上带「降级 · 百度热搜 / 哔哩哔哩」标签，不会让用户误以为是所选赛道的抖音榜单。

优先级安排：红狐 `priority=10`，降级源 `priority=20`，路由链按 priority 升序 ——
主源正常时永远先走主源，只有主源失败才切换。

### 缺陷 2：网络层错误没被标记为可重试

这是**最关键的一个**。`toProviderError` 只认 HTTP 状态码：

```
401/403 → AUTH_FAILED（不可重试）
429/402/5xx → 可重试
其余 → UNKNOWN，retryable = false
```

而 DNS 解析失败、连接被拒这类错误**根本没有 HTTP 状态码**。
Node 18+ 的 `fetch` 抛的是 `TypeError: fetch failed`，真正的错误码（`ENOTFOUND` 等）
藏在 `cause` 里 —— 不往下挖就识别不出来。

结果就是：主源域名挂了 → 归类成 `UNKNOWN` + 不可重试 → 中枢**直接中断降级链**，
把错误原样抛给用户。中枢最核心的能力在最需要的时候失灵了。

**修复**（`packages/contracts/src/index.ts`）：

1. 递归收集 `cause` 链上的错误码（最多 6 层）
2. 识别网络层错误码：`ECONNREFUSED` `ECONNRESET` `ENOTFOUND` `EAI_AGAIN`
   `EHOSTUNREACH` `ENETUNREACH` `EPIPE` `ETIMEDOUT` `EHOSTDOWN` `UND_ERR_*`
3. 命中即归类为 `UPSTREAM_ERROR` + **可重试** → 降级链继续
4. 裸 `fetch failed`（cause 里也没拿到具体码）同样按可重试处理

契约层新增 5 条测试用例锁死这个行为，防止以后回退。

### 缺陷 3：免密钥配置被当成「凭据解密失败」

降级源不需要 Key，`encryptedSecrets` 是空字符串。
而 `SecretStore.decrypt('')` 会走 base64 解码 → 长度不足 28 → 抛「密文格式非法」→
中枢包装成 `CONFIG_MISSING`「凭据解密失败」→ 降级源永远调不通。

**修复**：`decrypt('')` 直接返回 `{}`。空密文的语义是「这条配置本来就没有密钥」，
不是「密文损坏」。

### 顺带修正：健康检查的降级语义

早期版本用 `@nestjs/terminus`，**任何一项依赖 down 就整体 503**。
开发期 Redis 容器还没起就被判定「服务不健康」，排查方向被带偏。

现在自己实现（`apps/api/src/modules/health/infra-health.service.ts`）：

| 状态 | 含义 | HTTP |
|---|---|---|
| `ok` | 全部依赖正常 | 200 |
| `degraded` | 有**可选**依赖不可用（Redis 挂 → 队列降级、缓存直连上游，核心链路不受影响） | 200 |
| `error` | 有**必需**依赖不可用（`DB_REQUIRED=true` 时数据库挂） | 503 |

Redis 探活用手写的 RESP `PING`（TCP + `*1\r\n$4\r\nPING\r\n`），
不新建 ioredis 长连接 —— 每次健康检查都建长连接是不可接受的。
新增环境变量 `REDIS_REQUIRED`（默认 false）。

### 顺带修正：E2E 等待策略

E2E 原来用 `waitUntil: 'networkidle'` 等所有网络请求结束。
热点页首屏要等红狐接口（5~12 秒），导致：

- 测试频繁超时，失败集合每次都不一样
- 单次全量 E2E 要跑 7.3 分钟

改成 `waitUntil: 'domcontentloaded'` + 显式等待关键元素（`.track-group` / `.catalog-item` / `.pipe-card`）后：

- 31 项全通过，耗时降到 **1.7 分钟**
- 慢上游不再影响 UI 回归测试的稳定性

### 上游超时收紧

红狐 Provider 的 fetch 超时从 30 秒降到 **12 秒**。
30 秒太长：主源卡住时用户要干等 30 秒才等到降级源结果。
12 秒足够正常调用返回，又能让降级链及时接管（热榜接口总预算 25 秒 = 12 秒主源 + 8 秒降级源）。

### 本轮新增文件

| 文件 | 作用 |
|---|---|
| `apps/api/src/modules/hotspot/public-hotlist.provider.ts` | 免 Key 降级热榜源 + 两个解析器 |
| `apps/api/src/modules/health/infra-health.service.ts` | 数据库 / Redis 探活，必需与可选分离 |
| `apps/api/test/health.spec.ts` | 健康检查降级语义（7 项） |
| `apps/api/test/public-hotlist.spec.ts` | 降级源解析 + 空密文（10 项） |

### 本轮修复清单

| # | 问题 | 根因 | 修复 |
|---|---|---|---|
| 1 | 热榜上游故障时页面空白 | 能力只有一条链路 | 新增免 Key 降级源 + 优先级路由链 |
| 2 | 主源 DNS 失败时降级链断裂 | 网络层错误未标记可重试 | `toProviderError` 递归解析 `cause` 链 |
| 3 | 降级源永远调不通 | 空密文被当成解密失败 | `SecretStore.decrypt('')` 返回 `{}` |
| 4 | 可选依赖挂掉被判定服务已死 | terminus 语义过严 | 自实现 health，区分 `degraded` / `error` |
| 5 | E2E 频繁超时、耗时 7.3 分钟 | 用 networkidle 等慢上游 | 改 domcontentloaded + 显式等待 |
| 6 | 主源卡住要等 30 秒才降级 | 上游超时过长 | 红狐超时 30s → 12s |
| 7 | Playwright 配置无法加载 | ESM 作用域用了 `__dirname` | 改 `fileURLToPath(import.meta.url)` |
| 8 | E2E 找不到浏览器 | 未装 Playwright 自带 Chromium | 自动探测系统 Edge / Chrome |
| 9 | Redis 探活误报「不可用」 | PING 前没发 AUTH | 探活改为 AUTH → PING 两步 |
| 10 | 混剪管线零配置下无法成片 | 素材库为空 | 启动时自动生成 6 段示例素材 |
| 11 | 队列失败任务显示为「成功」 | worker 吞掉了业务失败 | 失败即抛异常，BullMQ 正确记 failed |
| 12 | 没配 Key 也要重试 3 次 | 重试策略不区分错误类型 | `UnrecoverableError` 跳过配置类错误 |
| 13 | `prisma migrate` 找不到 DATABASE_URL | Prisma 6+ 不再自动读 .env | prisma.config.ts 向上查找并加载 .env |
| 14 | 素材散落在 apps/storage | 相对路径取决于进程 cwd | 素材根改为仓库根绝对路径 |
| 15 | 改一次 Key 就多一条配置 | 前端每次用时间戳当新 id | 表单回填 + 原地更新 + 实例切换/删除 |
| 16 | 路由链里残留已删除的配置 | 删除配置不清理路由链 | 删除时 prune 链，空链按 priority 重组 |
| 17 | 红狐被静默跳过、主源不再被调用 | 链里的配置已删除，invoke 静默跳过 | 加 WARN 日志暴露「链与实际行为不一致」 |
| 18 | 集成测试污染开发库 | 测试直连真库且不恢复路由链 | 用例 try/finally 恢复链 + afterAll 清理残留 |
| 19 | 本地合成的 4 个界面字段全都不生效 | 只在 schema 声明、代码从不读 | 新增 LocalComposeSettings 统一解析并注入 |
| 20 | 图片成片/烧字幕在无系统 FFmpeg 的机器上失败 | 直接 spawn 裸命令 'ffmpeg' | 改用 FfmpegService.exec() 走探测链 |
| 21 | `.env` 里配 LLM/TTS/Video 的 Key 无效 | 变量声明了但没有消费点 | env 自动配置泛化，页面配置优先 |
| 22 | 模型名对不上时只说「未找到模型」 | 健康检查不列可用模型 | 改为列出账号实际可用的模型 |
| 23 | 文生视频对 5 个厂商全都 404 | URL 拼成 `${baseUrl}/v1/videos/generations`，各家路径完全不同 | 按厂商维护 vendor 表：域名/路径/请求体/响应解析 |
| 24 | 视频生成拿到 task id 就结束，没有视频 | 异步任务没人轮询 | Provider 内部轮询（6s 间隔 / 9min 上限）直到出片 |
| 25 | 阿里云 TTS 报 "json format illegal" | 路径错（asr/tts）+ 参数名错（appid→appkey、token 位置错） | 按官方 restful-api-3 文档修正 |
| 26 | TTS 连通性检查只回「配置完整」 | 根本没调上游 | 真实发一次最小合成请求 |
| 27 | 运行镜像带进构建期全量 pnpm store | 为了让 Prisma CLI 可用，把 `.pnpm` 整个拖进镜像 | 依赖分类修正 + 只拷 `deploy --prod` 产物（3.06GB → 1.79GB） |
| 28 | 精简后运行时报 `.prisma/client` 找不到 | `prisma generate` 的产物不是 npm 包，`pnpm deploy` 不带走 | 在部署产物内部再 generate 一次 |
| 29 | 精简后 ffprobe 无执行位（EACCES） | 它的二进制靠 postinstall 解压并 chmod，`deploy` 不跑脚本 | 应用层 ensureExecutable 自愈 + Dockerfile chmod 兜底 |
| 30 | `video.compose` 报「未配置任何服务商」 | 内置的 local-compose 没有配置记录，路由链解析不到 | 补 bootstrapLocalCompose 自动创建配置 |
| 31 | 精简后 seed 跑不起来 | seed 依赖 tsx（在 devDependencies 里被裁掉） | seed.ts 编译成 seed.js，运行时用 node 跑 |

### 配置实例管理（用户核心诉求：随时改 Key，不动代码）

用户明确要求「Key 有操作界面随时可配，不需要动代码」。实测发现这个诉求**之前只做到一半**：

| 能力 | 修复前 | 修复后 |
|---|---|---|
| 页面填写 Key | ✅ | ✅ |
| 保存后生效 | ✅ | ✅ |
| 密钥不落明文 | ✅ | ✅ |
| **改 Key = 更新而不是新增** | ❌ 每次都新建一条 | ✅ 原地更新 |
| **表单回填已有配置** | ❌ 打开是空的 | ✅ 名称/域名/模型/优先级/能力全回填 |
| **同一家配多份（主/备）** | ⚠️ 只能靠后造脏数据 | ✅「新建实例」按钮 |
| **删除不用的配置** | ❌ 无入口 | ✅「删除当前」按钮 |
| **连通性测试测当前那份** | ❌ 测的是该服务商第一条 | ✅ 测正在编辑的实例 |

密钥处理的语义（重要）：

- 后端**永不回传明文**，只给掩码（`sk-t****7890`）
- 表单回填时密钥字段**留空**，语义是「保持原密钥不变」
- 用户要换 Key 时直接输入新值 → 原地替换密文
- 留空 + 保存 = 密文原样不动（有专门的测试用例锁定）

### 配置生效性核查（2026-11-22）

用户追问「Key 是不是都能在界面改」，做了一次系统性核查，
用脚本对比「catalog 声明的字段」与「代码实际读取的字段」：

| Provider | 界面字段 | 代码读取 | 对齐 |
|---|---|---|---|
| redfox | apiKey, baseUrl | apiKey, baseUrl | ✅ |
| llm-openai-compat | apiKey, baseUrl, model, temperature, maxTokens, systemPrompt | 同上 | ✅ |
| cloud-tts | apiKey, appId, baseUrl, defaultVoice, speed, pitch | 同上 | ✅ |
| cloud-video | apiKey, baseUrl, model, resolution, defaultDuration | 同上 | ✅ |
| local-compose | workDir, ffmpegPath, materialRoot, videoCodec | **（无）** | ❌ |

四个付费 Key 的 Provider 完全对齐；**local-compose 是假配置** ——
界面能填、代码从不读，属于典型的「看起来能配、其实没用」。

修复后新增 `LocalComposeSettings`：

- 从 Registry 取当前生效的 local-compose 配置（按 priority）
- 配置值 > 环境变量 > 内置默认，三级优先级
- 相对路径一律转绝对路径（相对路径按进程 cwd 解析，同一配置在不同启动目录下指向不同位置）
- 解析结果带缓存，配置变更时失效

`GET /api/v1/compose/ffmpeg/status` 新增 `effective` 字段回显当前实际生效的路径，
让「界面上配的」和「实际用的」可对照。

顺带发现更深的问题：`composeFromImages` 与 `burnSubtitle` 直接 spawn 裸命令 `'ffmpeg'`，
**绕过了「npm 静态包 → PATH → 常见安装目录」的探测链** ——
在没装系统 FFmpeg 的机器上必然 spawn ENOENT。
已改为 `FfmpegService.exec()`，统一走已解析的可执行文件。

### 环境变量方式与页面配置的关系

早期只有红狐支持 `.env` 自动配置，`LLM_API_KEY` / `TTS_API_KEY` / `VIDEO_API_KEY`
**声明了但没有消费点** —— 在 `.env` 里填了完全没用。
已泛化为统一的 `bootstrapFromEnv`：

1. 环境变量没值 → 跳过（该能力就是「未配置」状态）
2. 已有该服务商的页面配置 → **不覆盖**（页面优先）
3. 否则创建配置并建立路由链

核查时发现用户的 Windows 系统环境变量里已配了 `LLM_API_KEY`（DeepSeek，35 字符），
平台随即自动识别并接通 —— 实测：

- 连通性测试：认证通过
- 真实管线：mixcut_batch 跑完「生成文案」步骤后才停在 TTS
  （`[CONFIG_MISSING] 能力 tts.synthesize 尚未配置任何服务商`），证明 LLM 环节真实可用
- 该账号可用模型是 `deepseek-flash` / `deepseek-v4-pro`，不是 `deepseek-chat`
  → 健康检查改为在模型不匹配时**列出账号实际可用的模型**

### 两个付费服务商的真实可用性（实测）

用户问「差的两个配置也能在界面配吧」，逐一核实后发现**字段能填 ≠ 能跑通**。

**TTS（阿里云 NLS）** —— 原实现有三处错误，靠官方文档才查出来：

| 项 | 原实现 | 正确 | 后果 |
|---|---|---|---|
| 路径 | `/stream/v1/asr/tts` | `/stream/v1/tts` | 404 → `NAMESPACE_NOT_FOUND` |
| appkey 字段名 | `appid` | `appkey` | `json format illegal` |
| token 位置 | Header `X-Acs-Speech-Token` | **body 里的 `token` 字段** | `json format illegal` |
| 语速/音调 | `speed_ratio` / `pitch_ratio` | `speech_rate` / `pitch_rate`（-500~500） | 参数被忽略 |

网关只回一句 "json format illegal"，看不出是哪错了 —— 定位靠对比官方 RESTful 文档。

**云端视频** —— 原实现把 URL 拼成 `${baseUrl}/v1/videos/generations`，
看着通用，实际上**对每个厂商都是错的**（域名各带路径前缀，再拼就多一层）。
连"账户信息接口" `/v1/account` 也是自造的，谁都没有。

现在按厂商维护一张表（域名 / 路径 / 请求体 / 响应解析 / 轮询路径）：

| 厂商 | 路径 | 轮询 |
|---|---|---|
| 火山引擎 Seedance | `/api/v3/contents/generations/tasks` | `GET /api/v3/contents/generations/tasks/{id}` |
| 阿里云百炼 万相 | `/api/v1/services/aigc/video-generation/video-synthesis` | `GET /api/v1/tasks/{id}` |
| 智谱 CogVideoX | `/api/paas/v4/videos/generations` | 同步返回 |
| Replicate | `/v1/predictions` | `GET /v1/predictions/{id}` |
| MiniMax | `/v1/video_generation` | `GET /v1/query/video_generation?task_id=` |

云端视频是**异步任务**（提交后几十秒到几分钟才出片）。
早期版本拿到 task id 就返回，下游 compose 根本没法用。
现在 Provider 内部轮询（6 秒间隔、最长 9 分钟）直到拿到视频地址才返回；
下游 FFmpeg 直接吃 URL（FFmpeg 支持 http/https 输入），不用先下载再转码。

**实测验证**（用假 Key 确认真打到了上游）：

- 视频：填火山引擎配置 → 连通性测试 → `鉴权失败 (401)：火山引擎 Seedance 拒绝了该 Key` ✓
- TTS：填阿里云配置 → 连通性测试 → `ACCESS_DENIED: The token 'fake-token' is invalid!` ✓

改之前这两个都只会返回笼统的「配置完整」或直接 404 —— 测不出 Key 是否有效。

### 路由链与配置的一致性

「路由链里引用了已删除的配置」是很隐蔽的坑：invoke 遍历时 `getConfig` 返回 undefined 就跳过，
那一环被**静默吃掉**，界面显示的链完全正常，实际调用行为却不是那样。

本次修掉三处：

1. **删除配置时同步 prune 路由链**；链空了就按 priority 用还活着的配置重组
2. **invoke 遇到不存在的配置打 WARN**，不再静默跳过
3. **集成测试用 try/finally 恢复原路由链**，afterAll 清理 `test-*` 残留配置

第 3 条是真实事故：集成测试把 `hotspot.ranking` 的链改成了 `['test-cfg-003']`，
用例结尾删了配置却没恢复链 —— 于是链里残留一个已删除 id，
红狐那一环被静默跳过，线上表现是「热榜一直走降级源，主源再也没被调用过」，
而界面显示的链完全正常，排查毫无线索。

---

## 七之四、基础设施落地与真实数据验证（2026-11-21 晚间）

Docker 起来之后，把整条链路在**真实依赖**上跑通了一遍。

### 基础设施状态

| 组件 | 状态 | 说明 |
|---|---|---|
| Postgres 16-alpine | ✅ 健康 | 端口 5432，`shuzi/shuzi_dev_password/shuzi` |
| Redis 7-alpine | ✅ 健康 | 端口 6379，`requirepass shuzi_redis_pass` |
| MinIO | ⚠️ 降为可选 | 国内镜像代理只代理 `library/*`，第三方命名空间拉不到 |

**MinIO 降级为可选 profile** 的理由：本地成片的 `storage.upload` 是本地实现
（`ComposeProvider` 的 upload 直接返回本地路径），成片产物本来就落在本地工作目录，
对象存储只在「成片归档 / 多机共享」时才需要。所以：

```bash
docker compose up -d                                    # postgres + redis
docker compose --profile object-storage up -d           # 额外起 minio
```

### 数据库迁移

```bash
pnpm db:generate                      # 生成 Prisma Client
npx prisma migrate dev --name init    # 创建并应用初始迁移
npx prisma db seed                    # 写入 11 条能力路由
```

落库结果（已用 psql 验证）：

```
provider_configs
  redfox-env-default     | redfox         | 红狐-默认（环境变量）    | priority 10 | 密钥已 AES 加密
  public-hotlist-default| public-hotlist | 公开热榜-降级源（免费）  | priority 20 | 无密钥

capability_routes
  hotspot.ranking | {redfox-env-default, public-hotlist-default} | failoverEnabled=true
```

密钥落库后接口只回掩码（`ak_ec1****80c6`），明文不出进程。

### 队列真实记账

修复前后的差别：

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 没配 LLM Key | `completed`（假成功） | `failed` + 错误码 `[CONFIG_MISSING]` |
| 失败重试 | 无差别重试 3 次 | 配置类错误直接 `UnrecoverableError` 跳过 |
| 前端事件 | 中间失败就上报终态 | 只在最后一次尝试失败时上报 |

### 端到端验证过的接口

| 接口 | 结果 |
|---|---|
| `GET /api/v1/health` | `status: "ok"`，database 6ms / redis 8ms |
| `GET /api/v1/hotspot/daily-ranking` | 红狐正常时返回真实抖音榜单 50 条 |
| 同上（主源 DNS 故障） | 自动切到公开热榜，返回 B 站热门并带 `source` 标记 |
| `GET /api/v1/providers/routes` | 热榜链 `[redfox, public-hotlist]`，failover 开启 |
| `GET /api/v1/providers/configs` | 密钥掩码 `ak_ec1****80c6`，密文字段不回传 |
| `POST /api/v1/jobs/render` | 入队 → Worker 处理 → 队列计数正确 |
| `GET /api/v1/compose/materials/scenes` | 3 个场景 / 6 段示例素材 |

### 镜像拉取的实测（国内网络）

| 现象 | 原因 | 解法 |
|---|---|---|
| `registry-1.docker.io` 连接超时 | 直连被墙 | daemon.json 配 registry-mirrors |
| `minio/minio` 拉取 403 | 国内加速器只代理 `library/*` 官方镜像 | MinIO 降为可选 profile |
| 拉层时 vhdx 零增长 | Docker Desktop 的 WSL2 后端调不到 `wsl.exe` | 放行 wsl.exe 或手动启动 Docker Desktop |
| 单层下载仅 14~46 KB/s | 出口带宽 + 镜像 CDN 限速 | 无解，后台拉取；postgres 实测 7 分 48 秒完成 |

---

## 七之五、生产部署方案（2026-11-22 上午）

项目最终跑在**阿里云 ECS / 腾讯云 CVM** 上，不是本地 Windows。
这一节记录部署形态的取舍与配套产物。

### 两种形态

| | 形态 A：Docker Compose | 形态 B：Node 直跑 |
|---|---|---|
| 应用 | 编译成镜像（api / web） | PM2 或 systemd 托管 |
| 数据库 | compose 内 postgres / redis | 系统级服务，监听 127.0.0.1 |
| 优点 | 环境一致、升级回滚快 | 构建快、无镜像层 |
| 缺点 | 首次构建几分钟 | 环境一致性靠人工保证 |

**两者的应用代码完全一样**，差别只在基础设施怎么起。

### 关键取舍

1. **生产不做「静默降级」** —— 开发环境 `DB_REQUIRED=false`（数据库没起也照常起，
   方便看界面）；生产 `DB_REQUIRED=true` / `REDIS_REQUIRED=true`，
   依赖挂了进程直接退出交给编排重启。**「看起来能用、实际数据不对」比直接挂掉更危险。**

2. **数据库与 Redis 不对外暴露端口** —— 开发 compose 直接映射 5432/6379 到宿主机，
   生产 compose 只用 `expose`（仅内部网络可达）。云安全组也只放行 22/80/443。

3. **口令全部从环境变量读** —— 生产 compose 用 `${POSTGRES_PASSWORD:?必须在 .env.production 中设置}`，
   变量缺失时**在启动阶段就报错**，而不是带着默认口令跑起来。

4. **API 镜像用 bookworm-slim 而非 alpine** —— Prisma 查询引擎在 alpine 上要额外装
   openssl + libc6-compat，容易踩坑；debian 镜像开箱即用。

4.1 **运行镜像只装生产依赖，不带构建期工具链** —— 详见「七之六」。

4.2 **依赖不能放到服务器运行时再下载** —— 生产环境必须在构建期装完，
   运行时联网装依赖会让「registry 抽风」直接变成「服务起不来」，
   而且服务器上跑的依赖可能和你本地测过的不是同一份。

5. **Nginx 必须关缓冲** —— SSE（生成进度推送）在 `proxy_buffering on` 下会被攒到
   响应结束才一次性吐出，前端看不到「实时进度」。同理负载均衡的 idle timeout
   要调到 900 秒，否则长任务推到一半断连。

6. **对象存储用云厂商 OSS/COS 而非自建 MinIO** —— 同地域内网访问免流量、免运维、
   自带生命周期；且国内镜像加速器普遍只代理 `library/*` 官方镜像，`minio/minio`
   拉不到。当前 `storage.upload` 是本地实现，S3 对接是后续工作，文档里如实标注。

### 配套产物

| 文件 | 作用 |
|---|---|
| `deploy/docker-compose.prod.yml` | 生产编排：api / web / postgres / redis，带 healthcheck 依赖 |
| `deploy/Dockerfile.api` | API 多阶段镜像（依赖层独立缓存，运行阶段非 root） |
| `deploy/Dockerfile.web` | 前端构建 + Nginx 运行（镜像无 Node 攻击面） |
| `deploy/nginx/shuzi.conf` | 静态托管 + API 反代 + SSE 配置 |
| `deploy/systemd/shuzi-api.service` | 形态 B 的进程守护单元 |
| `deploy/.env.production.example` | 生产环境变量模板（必填项有说明） |
| `scripts/deploy.sh` | 一键部署：init / update / backup / restore / status / logs |
| `.dockerignore` | 排除 node_modules、密钥、文档、测试产物 |

### 部署脚本的安全检查

`scripts/deploy.sh init` 在动手之前会验三件事：

1. `.env.production` 存在且权限收紧到 600
2. `PROVIDER_MASTER_KEY` / `POSTGRES_PASSWORD` / `REDIS_PASSWORD` 三个必填项非空
3. 主密钥 base64 解码后**恰好 32 字节** —— 长度不对 SecretStore 会在启动时才报错，
   提前在部署阶段拦下来

---

## 七之六、API 镜像瘦身（2026-11-22 下午）

### 起因
用户问「API 镜像 3GB 是为了做什么，能不能在服务器上在线下载依赖」。

### 3GB 的真实构成（实测拆解，不是估算）

用 `docker history` + 容器内 `du` 逐层核对：

| 层 | 体积 | 内容 |
|---|---|---|
| `COPY /app/node_modules/.pnpm` | 918 MB | **构建期全量 pnpm store** |
| `COPY /prod/api/node_modules` | 333 MB | API 生产依赖（真正需要的） |
| runtime 的 apt 层 | （累计显示 482 MB） | Node 运行时 + openssl + tzdata |
| `COPY /app/apps/api/node_modules` | 188 kB（符号链接） | 指向 .pnpm 的软链 |

容器内实际：`/app` 877 MB + `/usr` 227 MB ≈ **1.1 GB 真实文件**。

`.pnpm` 里最大的 12 个包里，**运行完全用不到的占了一多半**：

| 包 | 体积 | 谁需要的 |
|---|---|---|
| element-plus | 65 MB | 前端 |
| echarts | 62 MB | 前端 |
| typescript | 23 MB | 编译期 |
| @rolldown/binding | 21 MB | vite（前端构建） |
| playwright-core | 14 MB | E2E 测试 |
| prettier | 12 MB | 格式化 |
| esbuild + @esbuild | 23 MB | 构建 |
| webpack | 7.8 MB | 构建 |
| lightningcss | 9.7 MB | 构建 |
| effect | 34 MB | prisma CLI 的传递依赖 |

### 三个成因

1. **`COPY --from=builder /app/node_modules/.pnpm`** —— 最初是为了让 Prisma CLI 可用
   （它当时在 devDependencies 里，被 `deploy --prod` 裁掉了），
   结果把**整个构建期 store** 拖进了运行镜像，550 MB 是纯浪费。
2. **pnpm 的硬链接在跨阶段 COPY 时展开** —— 同一份文件在多个包版本里各存一份。
3. **依赖分类错误** —— `prisma` / `@ffmpeg-installer/ffmpeg` / `@ffprobe-installer/ffprobe`
   被放在 `devDependencies`，但它们**运行期必需**（成片 + 迁移）。

### 修法

- 三个包从 `devDependencies` 移到 `dependencies`
- 运行阶段**只拷** `pnpm deploy --prod` 的产物（自带完整 `.pnpm` 实体）
- 移除 `@nestjs/terminus`（健康检查早已自实现，这个依赖是死的）
- **`deploy` 之后再跑一次 `prisma generate`** —— `.prisma/client` 是生成物不是 npm 包，
  `pnpm deploy` 不会带走；不补这一步，运行时会
  `Cannot find module '.prisma/client/default'` 直接崩。
- **seed.ts 编译成 seed.js** —— 运行镜像不带 tsx（devDependency），
  `prisma db seed` 会去网上现装一个 tsx 然后失败。

**实测：3.06 GB → 1.69 GB（-45%）**，容器内真实文件从 1.1 GB 降到 690 MB。

### 为什么不让服务器运行时下载依赖

| 方式 | 服务器要联网 | 评价 |
|---|---|---|
| 服务器上 `docker build` | 构建时 | 可行，首次 10+ 分钟 |
| CI 构建 + 私有 registry + 服务器 pull | 拉取时 | **生产标准做法** |
| 容器启动时 `npm install` | **每次启动** | ❌ 反对 |

运行时下载的四个硬伤：

1. 服务器重启 / 容器重建 / 扩缩容都要重来一遍，启动延迟几十秒到几分钟
2. registry 抖动 = 容器起不来，且故障点在依赖不在自己的代码
3. 版本漂移 —— 服务器上的依赖可能和本地测过的不是同一份
4. 破坏镜像不可变原则，供应链攻击面打开

另外 Prisma 还要从 `binaries.prisma.sh` 单独下载原生引擎，那才是真正的下载大头。

---

## 七之七、增量开发收尾（2026-11-22 傍晚）

按 PRD 编号把剩余模块补完，分四个增量各自验证后提交。

### 增量 1：成片任务闭环（C1-C3）

`render_jobs` 表早就建好但**从没被写过、也没被读过** —— 成片页的任务区是写死的空状态。
补上落库（入队 pending → 开始 running → 终态 success/failed）与
列表/详情/播放/打包下载四组接口。

过程中修掉 3 个真实缺陷：

1. **`UnrecoverableError` 的任务永远卡在 running**
   `isFinalAttempt` 只按 `attemptsMade >= attempts` 判断，
   而不可恢复错误（没配 Key 等）BullMQ 根本不重试 —— 于是终态从不上报：
   前端转圈停不下来，库里一直是 running，队列统计里却已经 failed。
2. **进程重启后 running 任务永远转圈**
   状态存库里、执行者在进程内，重启就没人推进了。新增 `failOrphanJobs()` 启动时清理。
3. **`.env` 里 `COMPOSE_WORK_DIR=`（留空）导致工作目录变成空字符串**
   `config.workDir ?? 默认值` 对空字符串不生效，产物路径拼成 `/out-xxx.mp4`
   直接写根目录，产物路径校验也把正常产物全判成越权。

播放接口必须支持 **Range 请求** —— 不支持的话浏览器不能拖进度条，Safari 还直接不加载。

### 增量 2：调用审计 + 健康看板 + 成本统计（D6-D8）

`provider_call_logs` 同样是「表在、没人写」。接通后：

- `ProviderRegistry.invoke` 每次调用记一条（fire-and-forget，审计不能拖垮业务）
- 给表加 `costAmount Float` 列 —— 原始计费信息留在 `cost` Json 里，
  但 **Json 没法 SUM / GROUP BY**，统计要么全量读内存要么加数值列
- 健康看板合并三份数据（注册表状态 + 24h 聚合 + 最近一次调用），有问题的排前面
- 成本统计一次给全三个维度（服务商/能力/天）

**聚合用 SQL 不用 Prisma groupBy**：后者类型推断不可靠
（`_count` / `_sum` 都是可选联合类型，多个维度放 `Promise.all` 后类型会串），
而且「某维度里有几次失败」还得再查一遍。`COUNT(*) FILTER (WHERE NOT ok)` 一次搞定。

### 增量 3：一键分发（C4）

**核心前提：不假装所有平台都能自动发。**

| 平台 | 模式 | 原因 |
|---|---|---|
| 抖音 / TikTok | 自动发布 | 有开放投稿 API |
| B站 / 小红书 / 视频号 | 导出包 | 无公开投稿 API（B站稿件投递属企业权限） |

导出包给「视频 + 文案 + 发布指引」，文案含标题/简介/话题，用户复制粘贴即可。

联调中发现两个平台特性：

1. **抖音即使 token 无效也返回 HTTP 200**，错误在 body 的
   `err_no`（28001008 = token 过期）/ `data.error_code` 里。
   只看 HTTP 状态会把过期 token 判成「有效」。
2. **抖音用户信息端点不是 `/api/douyin/v1/user/info/`** —— 那个路径返回 HTML 页面。
   正确的是 `POST /oauth/userinfo/`。

另加视频体积守卫：抖音 >128MB 必须分片，当前用一次性上传所以直接拒绝并说明原因。

### 增量 4：选题池（A7）+ 密钥轮换（S6）

**选题池**单独建 `topics` 表，不在 `contents` 上加字段 ——
`contents` 是上游作品的**缓存**（会被刷新覆盖），选题是用户的**产出**（不能丢）。
混在一起最典型的翻车场景是「刷新热点把用户收藏冲掉了」。

**密钥轮换**脚本 `apps/api/src/scripts/rotate-key.ts`，关键是安全设计：
先全量解密到内存，**任何一条失败就整体中止不写库**；全部成功再事务写入 + 自检。
避免「一半新密钥一半旧密钥」—— 那时无论用哪把都有一半配置解不开。

实测：轮换后旧密钥启动 → 掩码变空 + 报解密失败；换新密钥 → 掩码恢复 + 真实调用能发出。
顺带把解密失败的错误提示从 Node 的
`Unsupported state or unable to authenticate data` 改成
「主密钥与密文不匹配，常见原因是轮换过 PROVIDER_MASTER_KEY，请重新填写该服务商的密钥」。

---

## 九、下一步

| 优先级 | 事项 | 说明 |
|---|---|---|
| **P0** | ✅ 启动 Docker 基础设施 | Postgres + Redis 已健康；MinIO 因镜像源限制降为可选 profile |
| **P0** | ✅ 跑数据库迁移 | 初始迁移 `20261121155502_init` 已应用，11 条能力路由已落库 |
| **P1** | 配置付费服务商 | 页面「服务配置」里填 LLM / TTS / 文生视频的 Key（DeepSeek、阿里云、火山引擎均可）。不配也能用：热榜走免 Key 降级源，混剪走示例素材 |
| **P1** | S3 收尾 | 红狐已接通真实 API；降级源已补上；赛道内精细选题仍需红狐恢复 |
| **P2** | CI 补 E2E | 流水线里加 Playwright 步骤（本地已稳定通过 32 项） |
| **P2** | Gitee CI | `.github/workflows/ci.yml` 是 GitHub Actions 格式，Gitee 上不执行。需另写 Gitee Go 的 `.workflow` |

### 当前测试基线

| 包 | 用例数 |
|---|---|
| `packages/contracts` | 35 |
| `apps/web`（单元） | 16 |
| `apps/api`（单元 + 集成 + FFmpeg 端到端） | 79 |
| `apps/web`（Playwright E2E + 样式断言） | 31 |
| **合计** | **164** |

质量门禁：`lint` / `format:check` / `typecheck` / `build` 全绿。

### 环境准备踩坑记录（Windows + 国内网络）

| 坑 | 现象 | 解法 |
|---|---|---|
| **Docker Hub 直连超时** | `registry-1.docker.io` 连接失败 | `~/.docker/daemon.json` 配 `registry-mirrors`（实测可用：daocloud / 1ms.run），compose 另支持 `DOCKER_REGISTRY` 前缀变量 |
| **第三方命名空间拉不到** | `minio/minio` 返回 403 | 国内加速器只代理 `library/*` 官方镜像；MinIO 已降为可选 profile |
| **镜像 CDN 限速 32KB/s** | 拉层很慢但不停 | 属出口带宽限制，无法绕过；后台拉取 + 并行推进开发 |
| **daemon 拉 blob 卡死** | vhdx 零增长，层一个都下不完 | Docker Desktop 的 WSL2 后端需能调用 `wsl.exe`；若被安全策略拦截，手动启动 Docker Desktop 即可 |
| **wsl.exe 被安全策略拦截** | `docker desktop start` 报 PROGRAM BLOCKED | 需在 Security Center → Command Security 里放行 `wsl.exe`，或手动启动 Docker Desktop |
| **Prisma 6 不读 .env** | `Missing required environment variable: DATABASE_URL` | `prisma.config.ts` 向上查找仓库根 .env 并 `process.loadEnvFile()` |
| **Prisma 生成被占用** | `EPERM: rename query_engine-windows.dll.node` | 停掉正在运行的 API 进程再 `pnpm db:generate` |

