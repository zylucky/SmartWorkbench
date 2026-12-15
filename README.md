# 智能工作台（shuzi）

「热点追踪 → 一站式生成 → 成片」全链路自媒体工作台。

**核心原则：能直接采纳现成高星开源项目的不自研。** 自研仅三块：Provider 配置中枢、YAML 编排引擎、工作台前端。

> **能力边界**：数字人为可选能力（火山 OmniHuman / 腾讯云数智人 / 阿里云 ICE 三选一或做降级链），
> 其余画面来源为云端文生视频 API 或本地素材库混剪。本机零 GPU 依赖。

## 快速开始

**先对号入座** —— 本地开发、服务器部署、在线演示是三套流程：

| 你的情况                          | 走哪条                                                                                         |
| --------------------------------- | ---------------------------------------------------------------------------------------------- |
| 只是想看效果 / 把链接发给别人演示 | [在线演示（GitHub Codespaces）](#在线演示github-codespaces)（免费，约 5–8 分钟起，免本机环境） |
| 本地改代码、调接口、写样式        | [本地开发](#本地开发)（三条路径任选，**都不强制装 Docker**）                                   |
| 部署到阿里云 / 腾讯云服务器       | [生产部署](#生产部署) → 详见 [部署方案](docs/deployment.md)                                    |

---

### 在线演示（GitHub Codespaces）

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/zylucky/SmartWorkbench?quickstart=1)

点上面的徽章（或仓库 Code → Codespaces → Create codespace on main），终端会自动执行
`.devcontainer/post-create.sh`：生成随机口令 → 构建镜像 → 迁移 → 起 postgres/redis/api/web（约 5–8 分钟），
最后打印演示账号和 `https://<codespace>-8080.app.github.dev` 地址。

| 项           | 说明                                                                                   |
| ------------ | -------------------------------------------------------------------------------------- |
| 免费额度     | 个人账号 120 核时/月（2 核机器 ≈ 60 小时），超出直接停用不扣费                         |
| 对外端口     | 只暴露 8080（Postgres / Redis / API 都在内网）；需确认 PORTS 面板里 8080 为 **Public** |
| 演示账号     | `demo`（operator，可演示生成/成片），口令随机生成并打印在终端                          |
| 没配 Key 时  | 热点走免 Key 降级源可正常浏览；生成/成片提示「未配置服务商」                           |
| 注入真实 Key | 仓库 Settings → Codespaces secrets 配好后执行 `bash .devcontainer/sync-secrets.sh`     |
| 停止         | 终端 `gh codespace stop -c "$CODESPACE_NAME"` 或 GitHub Codespaces 列表里 Stop         |

完整步骤、账号说明、额度与排查：[docs/demo.md](docs/demo.md)。

---

### 本地开发

> **不需要装 Docker Desktop。** 下面三条路径是等价的，选最省事的那条：
> 路径 A 适合习惯容器化的；路径 B 适合已经有数据库的；路径 C 适合只想先看看界面。

#### 路径 A：用 Docker 起数据库（最省事）

```bash
pnpm install

# 起 Postgres + Redis
pnpm infra:up
```

Windows 上如果没手动开 Docker Desktop，`scripts\start-docker.ps1` 会帮你启动并等它就绪：

```bash
# scripts\start-docker.ps1（仅 Windows / 仅本地开发用）
```

#### 路径 B：用系统里已有的 Postgres / Redis

```bash
pnpm install

# 改 .env 指向你自己的实例
#   DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/shuzi
#   REDIS_URL=redis://:pass@127.0.0.1:6379
```

#### 路径 C：什么都不装（只想先看界面）

```bash
pnpm install
pnpm dev
```

数据库与 Redis 连不上时后端会**自动降级启动**，不影响看界面：

- 热点追踪走免 Key 的公开热榜（百度热搜 / B 站热门，界面上标注「降级」标签）
- 成片自动生成 6 段示例素材，混剪管线照样跑得通

> 路径 A / B 装好基础设施后初始化一次数据库：
>
> ```bash
> cp .env.example .env
> # 生成主密钥并填进 .env 的 PROVIDER_MASTER_KEY
> node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
> pnpm db:generate
> pnpm db:migrate
> pnpm db:seed
> ```

#### 启动开发服务

```bash
pnpm dev        # 同时起 api :3000 + web :5173
```

浏览器打开 <http://localhost:5173>。

> **服务配置**：把 API Key 填进 `.env`（如 `REDFOX_API_KEY=`），重启后端即可 ——
> 系统会自动创建配置并建立能力路由链。也可以在「服务配置」页手动配置（推荐，改完立即生效）。
> **不配任何 Key 也能用**，降级策略见上。

#### 登录与账号

管理端**没有注册入口**，账号只能由超级管理员创建。首次启动时会按 `.env` 里的
`SUPER_ADMIN_USERNAME` / `SUPER_ADMIN_PASSWORD` 创建一个超管（已有超管则跳过，不会重置密码）：

```bash
SUPER_ADMIN_USERNAME=admin
SUPER_ADMIN_PASSWORD=改成至少 12 位的强密码
```

启动后访问 <http://localhost:5173> 会先跳到登录页。三个内置角色：

| 角色                     | 能做什么                                       |
| ------------------------ | ---------------------------------------------- |
| `super_admin` 超级管理员 | 全部权限，不可删除、权限不可修改               |
| `operator` 运营          | 热点、生成、成片；可看服务配置但**不能改密钥** |
| `viewer` 只读            | 只能浏览热点、成片与配置，不能发起任何写操作   |

- 新建账号与重置密码后，本人首次登录会被强制改密；
- 禁用、删除、重置密码都会立即吊销该账号的全部会话；
- 「系统管理 → 角色权限」勾选菜单即授权，保存后**无需重新登录**即刻生效；
- 「系统管理 → 操作日志」记录登录、账号、角色与配置变更，日志只读不可删。

> 本地开发若不想在 `.env` 里写密码，也可以留空：开发环境会随机生成一个临时密码并打印在启动日志里，
> 首次登录强制改密。生产环境缺失这两项会直接启动失败。

##### 权限码

| 模块       | 权限码                                       |
| ---------- | -------------------------------------------- |
| 热点追踪   | `hotspot:view`、`hotspot:analyze`            |
| 一站式生成 | `generation:run`                             |
| 成片       | `compose:view`、`compose:run`                |
| 服务配置   | `settings:view`、`settings:write`            |
| 系统管理   | `system:user`、`system:role`、`system:audit` |

后端用全局守卫**默认拒绝**所有接口（除 `/health` 与登录），前端隐藏按钮只是体验优化。

---

### 生产部署

运行环境是 **阿里云 ECS / 腾讯云 CVM 等 Linux 云服务器**，
与上面的本地开发流程**完全不同**。

```bash
# 服务器上
cd /opt/shuzi/smart-workbench
cp deploy/.env.production.example .env.production
chmod 600 .env.production
# 填好 PROVIDER_MASTER_KEY / POSTGRES_PASSWORD / REDIS_PASSWORD / SUPER_ADMIN_USERNAME / SUPER_ADMIN_PASSWORD

./scripts/deploy.sh init        # 构建镜像 → 启动 → 迁移数据库 → 写种子
```

完整方案（云主机选型、安全组、防火墙、Nginx 与 HTTPS、
对象存储、备份与回滚、监控、故障排查表）见 **[docs/deployment.md](docs/deployment.md)**。

> 生产环境与本地的关键差别：
>
> - `DB_REQUIRED=true` / `REDIS_REQUIRED=true` —— 依赖挂了进程直接退出交给编排重启，
>   不做「看起来能用、实际数据不对」的降级
> - 数据库与 Redis **不对公网暴露端口**
> - `PROVIDER_MASTER_KEY` 必须是新生成的随机值
> - `SUPER_ADMIN_USERNAME` / `SUPER_ADMIN_PASSWORD` 必填，否则**拒绝启动**（避免默认弱口令）
> - 上线后立刻登录改初始密码，并给团队成员分配最小权限角色
> - 成片产物建议落对象存储（阿里 OSS / 腾讯 COS）而不是本机磁盘

#### 镜像体积与「依赖在线下载」

| 镜像        | 体积    | 说明                                   |
| ----------- | ------- | -------------------------------------- |
| `shuzi/web` | ~80 MB  | nginx + 静态产物，无 Node 攻击面       |
| `shuzi/api` | ~1.7 GB | Node 运行时 + 生产依赖 + FFmpeg 二进制 |

**API 镜像里的大头是 ffmpeg + ffprobe + prisma（约 230 MB）** —— 这是「成片」和
「数据库迁移」两项能力的合理成本，不是浪费。运行镜像**只装生产依赖**，
构建期工具链（typescript / vite / eslint / playwright）和前端依赖一律不进镜像。

**依赖不会在服务器运行时下载**，这是刻意的设计：

| 方式                                           | 服务器要联网 | 结论                       |
| ---------------------------------------------- | ------------ | -------------------------- |
| 服务器上 `docker build`                        | 构建时       | 可行，首次 10+ 分钟        |
| CI 构建 + 私有 registry + 服务器 `docker pull` | 拉取时       | **推荐**，服务器零构建工具 |
| 容器启动时 `npm install`                       | **每次启动** | ❌ 反对                    |

第三种为什么不行的四个硬伤：服务器重启/扩缩容都要重装、启动延迟几十秒到几分钟；
registry 抖动直接让容器起不来（故障点在依赖不在自己的代码）；
服务器上的依赖可能和你本地测过的不是同一份；破坏镜像不可变原则。

**推荐做法**：CI 或开发机构建好 → 推到阿里云 ACR / 腾讯云 TCR → 服务器只管
`docker compose pull && docker compose up -d`。详见
[部署方案 §4.6](docs/deployment.md)。

---

## 代码仓库

**双远端同步** —— Gitee 与 GitHub 保持同一份代码：

| 远端名   | 地址                                            | 用途                     |
| -------- | ----------------------------------------------- | ------------------------ |
| `origin` | <https://gitee.com/zylucky/smart-workbench.git> | 国内访问快，日常开发主用 |
| `github` | <https://github.com/zylucky/SmartWorkbench.git> | GitHub Actions 自动跑 CI |

主分支 `main`，分支约定：`feature/**` 新功能 · `fix/**` 缺陷修复。

### 一次提交到两个远端

**一次推两个远端**，三种方式，任选：

```bash
pnpm push:all      # 脚本：显式推 origin 再推 github
git sync           # 别名：同上（clone 后跑一次 pnpm install 自动注册）
git push origin main github main   # 原生命令：一次指定两个 remote
```

> ⚠️ **别指望裸 `git push` 或 `push.default=matching` 能搞定这件事。**
> `matching` 的语义是「对每个远端推匹配其 refspec 的分支」，但当当前分支设了 upstream
> （`branch.main.remote`）时，Git 会**优先走 upstream 那一个**，另一个远端被静默跳过 ——
> 推完看输出一切正常，实际另一边根本没收到。这是双远端同步最容易踩的坑。
>
> 试过用 pre-push / post-push 钩子自动补推，都有副作用：
> pre-push 会在推送开始前改变远端状态，导致原推送带着过期的 ref 期望值去锁分支，
> 必然报 `cannot lock ref` / `incorrect old value provided`；
> post-push 则需要自己造 husky 不内置的 shim，clone 后还得重新生成。
> **显式推两个 remote 是唯一没有歧义的做法。**

### 新人 clone 后的初始化

```bash
pnpm install    # prepare 钩子会自动配好：husky 钩子路径 / git sync 别名 / 两端 refspec / GitHub 代理
```

`scripts/setup-git.mjs` 还会探测本地代理端口（Clash / Mihomo 常用的 7897 等），
给 GitHub 远端配上 —— 国内直连 GitHub 经常超时，走代理就稳。
**探测不到代理时不会配**（配了反而每次推送都立刻失败），此时 GitHub 走直连。

> **推送报 `CONNECT tunnel failed` / `schannel: server closed abruptly`？**
> 多半是 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量指向了一个已失效的代理。
> 临时绕过：
>
> ```bash
> env -u https_proxy -u HTTPS_PROXY -u http_proxy -u HTTP_PROXY git push github main
> ```
>
> 长期解决：关掉失效的代理软件，或改 `scripts/setup-git.mjs` 的探测端口。

配置脚本做的五件事：

| #   | 配置                      | 作用                                                                                            |
| --- | ------------------------- | ----------------------------------------------------------------------------------------------- |
| 1   | `core.hooksPath = .husky` | 不设的话提交钩子根本不执行（`pre-commit` 形同虚设）                                             |
| 2   | `alias.sync`              | `git sync` 一次推两个远端                                                                       |
| 3   | 两端 `push refspec`       | 让 `matching` 模式能把分支推到每个远端                                                          |
| 4   | `http.*` 稳定性参数       | 直连 GitHub 时 schannel 常报 `server closed abruptly`，关 HTTP/2 + 放宽低速超时能显著提高成功率 |
| 5   | `remote.github.proxy`     | 探测到本地代理才配；探测不到时不配（配了反而每次推送立刻失败）                                  |

原来的显式脚本：

想确认状态：

```bash
pnpm remote:list   # 看两个远端
pnpm remote:sync   # 拉取两个远端的最新状态
git log --oneline --graph --all
```

> **两边内容永远一致** —— 任何一个远端出问题（网络、限流、误删）都能从另一个恢复：
> `git push origin main --force` 即可用 Gitee 的版本覆盖 GitHub，反之亦然。

### 模块索引

新人接手时按这个顺序看，10 分钟能摸清全貌：

| 想了解什么         | 看哪里                                                                          |
| ------------------ | ------------------------------------------------------------------------------- |
| 四个页面长什么样   | `prototype/index.html`（零依赖原型，可直接双击打开）                            |
| 前后端契约         | `packages/contracts/src/schema.ts` —— Zod schema 与类型推断的唯一来源           |
| 能力路由与降级     | `apps/api/src/providers/provider.registry.ts`                                   |
| 密钥加密           | `apps/api/src/providers/secret.store.ts`                                        |
| 热点追踪           | `apps/api/src/modules/hotspot/`（`redfox.provider.ts` + `redfox-normalize.ts`） |
| 管线编排           | `apps/api/src/modules/generation/orchestrator.service.ts` + `pipelines.ts`      |
| 成片合成           | `apps/api/src/modules/compose/ffmpeg.service.ts`                                |
| 队列与进度推送     | `apps/api/src/modules/jobs/render-queue.service.ts`                             |
| 完整技术决策与踩坑 | `docs/tech-plan.md`                                                             |

### 热点数据源现状（重要）

热点模块有两个平台维度（顶部公共筛选条，作品区与热榜同时生效），能力**并不对称**，
接手时先看这张表，避免把数据源限制当成 bug：

| 能力     | 抖音                                                 | 视频号                                                          |
| -------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| 作品流   | `queryDyAiMsgs`（无排序参数）                        | `querySphAiMsgs`（综合）+ `searchWork`（最新/点赞/收藏）        |
| 每日热榜 | `dy/search/likesRank`（官方日榜，50 条带排名）       | **没有官方端点** → 用 `searchWork` 组「推荐位」，栏底注明非官方 |
| 打开作品 | 可用作品号拼 `douyin.com/video/{id}`，直接打开       | 微信侧无公开 web 播放页 → 按钮退化为「复制标题」                |
| 封面     | 上游给的是**临时签名地址**，过期后 403，多数显示占位 | 正常                                                            |

已确认的上游事实（都写在 `hotspot.service.ts` / `redfox-normalize.ts` 注释里）：

- 视频号热榜端点 `/sph/search/likesRank` **不存在**（红狐目录、开源 skill 库、TikHub 均无），长期 404；
- 视频号作品搜索的「最多点赞」会**忽略关键词**给全站最热，所以赛道推荐必须用「综合」排序；
- 关键词传「全部」会被当字面词搜（返回「全部入库 / 全部现车」），「全站热门」赛道用「热门」兜底。

### 提交前必过

```bash
pnpm lint          # ESLint
pnpm format:check  # Prettier
pnpm typecheck     # 类型检查
pnpm test          # 单元 + 集成
pnpm test:e2e      # E2E + 样式回归
```

`husky` 的 `pre-commit` 钩子已接入 `lint-staged`，只对本次改动的文件跑
ESLint + Prettier —— 不会因为改一个文档就全量重扫。

### 换行符

仓库带 `.gitattributes`，**库里统一存 LF**（`.bat` / `.cmd` / `.ps1` 除外）。
这样 Windows 与 Linux 同事互相拉代码不会因为 CRLF/LF 差异产生整文件 diff。

### CI 说明

`.github/workflows/ci.yml` 是 **GitHub Actions** 格式 —— 在 GitHub 上自动执行，在 Gitee 上不会跑。

| 环境   | 状态      | 做法                                                       |
| ------ | --------- | ---------------------------------------------------------- |
| GitHub | ✅ 自动跑 | `github` 远端已配好，push 到 GitHub 即触发 Actions         |
| Gitee  | ⚠️ 需改造 | 改用 Gitee Go 的流水线，或在 Gitee 上手动执行上面 5 条命令 |

Gitee Go 的流水线配置与 GitHub Actions YAML 不同，需要单独写一份
`.workflow`（Gitee Go 的配置目录），不能直接复用。

### 密钥管理

| 文件           | 是否入库        | 说明                                   |
| -------------- | --------------- | -------------------------------------- |
| `.env`         | ❌ 已 gitignore | 你的真实配置，含所有 Key，**绝不提交** |
| `.env.example` | ✅ 入库         | 只有字段名与示例值，无真实密钥         |

团队成员 clone 后执行 `cp .env.example .env`，再按需填自己的 Key。
也可以完全不填 —— 平台在零配置下仍可用（热榜走免 Key 降级源、成片自动生成示例素材）。

## 文档

| 文档                                                   | 内容                                                                                                                                            |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| [技术方案](docs/tech-plan.md)                          | 前端/后端选型、依赖清单、版本策略、实施顺序                                                                                                     |
| [产品需求 PRD](docs/PRD.md)                            | 产品定位、功能清单、页面结构、核心流程、数据模型、成本模型、团队分工                                                                            |
| [可行性方案](docs/feasibility.md)                      | 采纳清单（40+ 项目，含 star/许可/采纳方式）、许可风险分级、里程碑验收标准                                                                       |
| [架构方案](docs/architecture.md)                       | Provider 抽象详解、配置接口设计、数据库设计、团队协作规范                                                                                       |
| **[部署方案](docs/deployment.md)**                     | **阿里云 / 腾讯云服务器部署：云主机选型、安全组、Docker、Compose、                                                                              |
| Nginx 与 HTTPS、对象存储、备份回滚、监控、故障排查表** |
| [产品原型](prototype/index.html)                       | 可交互原型（单文件，双击浏览器打开）· [说明](prototype/README.md)                                                                               |
| **[用户使用手册](docs/user-manual.md)**                | **面向使用者的完整说明（含截图）：登录会话、热点/生成/成片、服务配置、账号角色、FAQ**；`node scripts/build-manual.mjs` 可生成单文件 HTML 阅读版 |
| [测试用例](docs/test-cases.md)                         | 全站功能测试用例（11 模块约 95 条）与缺陷分级                                                                                                   |
| [TikHub 接入方案](docs/tikhub-integration-plan.md)     | 备用数据源适配器设计、端点映射、成本与实施记录                                                                                                  |
| **[在线演示（Codespaces）](docs/demo.md)**             | **GitHub Codespaces 免费起完整演示环境**：一键脚本、public 端口分享、演示账号、真实 Key 注入、额度与排查                                        |

> **手册维护约定**：`docs/user-manual.md` 是功能说明的唯一来源，任何新增/变更功能都要同步更新它，
> 然后执行 `node scripts/build-manual.mjs` 重新生成 `docs/user-manual.html`（图片 base64 内嵌，可直接发人或打印 PDF）。

**快速看原型**：双击 `prototype/index.html` → 热点追踪 → 点任意卡片的「AI解析生成文案」→ 底部「用这条文案去生成」→ 一站式生成 → 「开始生成」→ 成片 → 服务配置。

## 技术栈

| 层   | 选型                      | 版本             | 说明                                       |
| ---- | ------------------------- | ---------------- | ------------------------------------------ |
| 前端 | Vue + Vite + Element Plus | 3.5 / 8.3 / 2.14 | 后台底座采纳 vue-vben-admin（33.8k★, MIT） |
| 后端 | NestJS                    | 11               | 沿用本地已有的 NestJS 工程经验             |
| 契约 | `packages/contracts`      | Zod 4            | 前后端唯一真源，15 个能力定义              |
| 队列 | BullMQ + Redis            | 6 / 7            | 渲染任务异步                               |
| 存储 | PostgreSQL + MinIO        | 16               | 配置/任务/素材/作品数据                    |
| GPU  | **不需要**                | —                | 取消数字人后全部走云端 API 或纯 CPU        |

> **版本策略**：刻意不追 newest。2026-11 的 latest 是 TypeScript 7.0（原生重写）、Vite 8.3、NestJS 12、Prisma 8-rc。本项目用 TS 5.9 / NestJS 11 / Prisma 6，理由见 [技术方案 §5](docs/tech-plan.md)。

## 采纳的高星项目（部分）

| 模块       | 项目                                                                                                       | Star          | 许可                 |
| ---------- | ---------------------------------------------------------------------------------------------------------- | ------------- | -------------------- |
| 热点数据   | [redfox-community](https://github.com/redfox-data/redfox-community)                                        | 467           | 脚本免费/API 付费    |
| 热点兜底   | [MediaCrawler](https://github.com/NanmiCoder/MediaCrawler)                                                 | 70.7k         | 自定义非商用         |
| 跨平台热榜 | [TrendRadar](https://github.com/sansan0/TrendRadar)                                                        | 63.7k         | GPL-3.0              |
| 工作台参考 | [AiToEarn](https://github.com/yikart/AiToEarn)                                                             | 28.3k         | MIT                  |
| 一站式生成 | [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo)                                        | 144.3k        | MIT                  |
| 一站式生成 | [Pixelle-Video](https://github.com/ATH-MaaS/Pixelle-Video)                                                 | 30.2k         | Apache-2.0           |
| 爆款克隆   | [hypit](https://github.com/hypit-ai/hypit)                                                                 | 30.5k         | 非标                 |
| TTS        | [GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS) / [CosyVoice](https://github.com/QwenAudio/CosyVoice) | 65.3k / 24.4k | MIT / Apache-2.0     |
| ASR        | [FunASR](https://github.com/modelscope/FunASR)                                                             | 21.1k         | MIT                  |
| 剪辑       | [AutoClip](https://github.com/zhouxiaoka/autoclip) / [FunClip](https://github.com/modelscope/FunClip)      | 10.7k / 6.6k  | MIT                  |
| 发布       | [social-auto-upload](https://github.com/dreammis/social-auto-upload)                                       | 16.7k         | MIT                  |
| 管线范式   | [OpenMontage](https://github.com/OpenMontageInc/OpenMontage)                                               | 81.5k         | AGPL-3.0（只读架构） |

## 三层结构

| 层                       | 职责                                                                             | 关键文件                                   |
| ------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------ |
| `packages/contracts`     | Zod schema 定义 15 个**能力**、Provider 接口、错误码。业务只依赖能力，不依赖厂商 | `src/schema.ts` / `src/index.ts`           |
| `apps/api/src/providers` | 注册表：能力路由链、故障自动降级、超时、密钥加解密                               | `provider.registry.ts` / `secret.store.ts` |
| `apps/api/src/modules/*` | 业务实现。每个模块调 `registry.invoke('capability', ...)`，不碰 SDK              | `hotspot/` `generation/`                   |

## 目录结构

```
shuzi/
├─ docs/                       方案文档（PRD / 可行性 / 架构 / 技术方案）
├─ packages/contracts/         Zod 契约（唯一真源）
├─ apps/api/                   NestJS 后端
│  ├─ prisma/schema.prisma     7 张表
│  ├─ test/                    集成测试（与 src/**/*.spec.ts 合计 174 条）
│  └─ src/
│     ├─ common/               过滤器/拦截器/管道（错误码归一、审计、trace）
│     ├─ config/env.ts         环境变量校验（启动即失败）
│     ├─ providers/            ★ 自研：Registry + SecretStore + 落库
│     └─ modules/
│         ├─ hotspot/          热点追踪（红狐主源 + TikHub 备用 + 赛道词表 + Redis 缓存）
│         ├─ generation/       ★ 自研：编排引擎 + 5 条管线 + 6 个 Provider
│         ├─ compose/          ★ 自研：字幕生成 + FFmpeg 合成 + 素材库
│         ├─ jobs/             BullMQ Worker + 任务状态机
│         ├─ providers/        配置管理 API（动态表单 + 路由链编辑器）
│         ├─ events/           SSE 事件总线
│         └─ health/           健康检查 + 平台状态快照
├─ apps/web/                   Vue3 工作台
│  ├─ src/api/                 各模块 API 层
│  ├─ src/stores/              4 个 Pinia store
│  ├─ src/views/               5 个页面（热点 / 生成 / 成片 / 配置 / 系统管理）
│  ├─ src/components/          作品卡片 + 解析弹窗
│  └─ e2e/                     45 条端到端 + 样式回归测试
├─ deploy/docker-compose.yml   postgres/redis/minio（纯 CPU）
├─ deploy/docker-compose.demo.yml 演示编排（Codespaces / 小主机，只起 postgres/redis/api/web）
├─ .devcontainer/              Codespaces 演示环境（post-create 自动构建→迁移→起服务→建演示账号）
├─ scripts/setup-windows.ps1   Windows 一键环境准备（WSL2 + Docker + 镜像源）
├─ prototype/                  ★ 可交互产品原型（index.html + 说明）
└─ vendor/                     采纳项目的 fork（含 UPSTREAM.md 规范）
```

## 已实现的 5 条管线

| 管线             | id                     | 用途               | 画面来源                               | 单条成本     |
| ---------------- | ---------------------- | ------------------ | -------------------------------------- | ------------ |
| 一键口播成片     | `one_stop_speech`      | 选题直接出片       | 云端文生视频                           | ¥13 ~ 26     |
| 爆款复刻成片     | `replicate_viral`      | 粘链接复刻对标视频 | 云端文生视频                           | ¥13 ~ 26     |
| 素材混剪批量出片 | `mixcut_batch`         | 批量产量           | 本地素材库                             | **≈ ¥0.07**  |
| 图文转视频       | `article_to_video`     | 长文/公众号转视频  | 文生图                                 | ≈ ¥1.86      |
| 数字人口播成片   | `digital_human_speech` | 数字人出镜口播     | 火山 OmniHuman / 腾讯数智人 / 阿里 ICE | ≈ ¥0.5 ~ 1.2 |

> 数字人三家共用 `avatar.render` 能力，配哪家走哪家：
> 火山只收公网音频 URL（需对象存储）；腾讯数智人、阿里 ICE 支持文本驱动，
> 「音频上传」步骤失败会自动用文案兜底。配置见
> [用户手册 §6.11](docs/user-manual.md) 与 [§6.13 对象存储](docs/user-manual.md)。

## 团队协作规范

三条硬规范，已落地为 ESLint 规则 + CI 检查：

1. **能力调用必须走 Registry** — 业务模块禁止裸 `fetch('https://...')`，只能新增 Provider 实现
2. **契约单一真源** — 接口类型必须定义在 `packages/contracts`，前后端共用同一份 Zod schema
3. **禁止 any** — 用 `unknown` + Zod 收窄替代

## 成片合成（本地 FFmpeg）

画面与配音合成完全在本地跑，**不消耗外部额度**，这是混剪管线成本能到 ¥0.07 的关键。

```bash
# 自动探测 FFmpeg（npm 静态包 → 系统 PATH → 常见安装目录）
# 已随项目安装 @ffmpeg-installer/ffmpeg，无需手动配置
curl http://localhost:3000/api/v1/compose/ffmpeg/status
```

合成流水线（借鉴 MoneyPrinterTurbo 的设计，Node 实现）：

| 阶段 | 动作                     | 关键决策                                                   |
| ---- | ------------------------ | ---------------------------------------------------------- |
| 0    | 无字幕时按口播稿生成 ASS | 字幕样式跟随画布尺寸                                       |
| 1    | 统一每个片段的编码参数   | `scale`+`crop` 铺满、`setsar=1` 修 SAR、BT.709 色彩统一    |
| 2    | concat demuxer 拼接      | `-c copy` 不重编码，只编码一次                             |
| 3    | 烧录字幕                 | 用 ASS 而非 SRT（样式可控、路径转义简单）                  |
| 4    | 混音（配音 + BGM）       | `amix` + BGM 循环铺满 + 末尾淡出；BGM 失败自动降级为纯配音 |
| 5    | 输出                     | H.264 / yuv420p / 30fps / AAC 192k                         |

**字幕生成**：按中文语速（约 4.5 字/秒）分配时间轴，按句分页（每句一条，不会出现整屏长字幕），单行不超过 16 字。

## 测试体系

| 层次           | 工具                   | 数量    | 覆盖                                                                                                 |
| -------------- | ---------------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| 契约单测       | vitest                 | 35      | Zod schema 约束、错误码映射、**网络错误可重试语义**                                                  |
| 后端单测       | vitest                 | 23      | 热点归一化/排序映射/赛道词表、字幕生成、Provider 路由降级                                            |
| 后端集成       | vitest + supertest     | 156     | 真实 Nest 应用跑完整 HTTP 链路、健康检查降级语义、**真实成片**（真 FFmpeg 出 720x1280 / H.264 / 6s） |
| 前端单测       | vitest                 | 16      | 数字与金额格式化                                                                                     |
| **E2E + 样式** | Playwright + 真 Chrome | 45      | 四页面渲染、布局溢出检测、交互、**配置实例管理**                                                     |
| **合计**       |                        | **275** |                                                                                                      |

样式测试不只是截图，而是用断言检测真实布局问题：横向溢出、元素越界、文本硬裁切、容器溢出、尺寸塌陷。

```bash
pnpm test           # 230 个单元 + 集成测试（契约 35 / 后端 179 / 前端 16）
pnpm test:e2e       # 45 个端到端 + 样式回归
```

## 命令速查

```bash
pnpm dev              # 同时启动 api + web
pnpm dev:api          # 只启后端（:3000）
pnpm dev:web          # 只启前端（:5173）
pnpm build            # 构建全部包
pnpm typecheck        # 类型检查
pnpm lint             # ESLint
pnpm format           # Prettier 格式化
pnpm test             # 单元 + 集成测试（230 个）
pnpm test:e2e         # 端到端 + 样式回归（45 个）
pnpm infra:up         # 起本地基础设施（本地开发用）
pnpm infra:down       # 停本地基础设施
pnpm db:migrate       # 数据库迁移
pnpm db:seed          # 种子数据
pnpm db:studio        # Prisma Studio

# ── 服务器部署（Linux 生产环境）──
./scripts/deploy.sh init      # 首次部署：构建 → 启动 → 迁移 → 种子
./scripts/deploy.sh update    # 拉代码 → 重建 → 迁移 → 重启
./scripts/deploy.sh status    # 查看服务与健康状态
./scripts/deploy.sh logs      # 跟踪日志
./scripts/deploy.sh backup    # 备份数据库
git sync                     # 一次推到 Gitee + GitHub 两个远端
```

## 许可红线

GPL / AGPL 项目（TrendRadar、OpenMontage、insprira、MediaCrawler）**只做独立进程调用或只读架构文档，不复制代码进 `apps/`**。CI 里有 license 扫描拦截。详见 `vendor/README.md`。

## 状态

| 阶段                                  | 状态                                                                                      |
| ------------------------------------- | ----------------------------------------------------------------------------------------- |
| 方案与原型                            | ✅ 完成                                                                                   |
| S1 工程基座                           | ✅ 完成（pnpm workspace / TS 严格 / ESLint / CI / 177 个后端测试 + 45 条 E2E）            |
| S2 契约与 Provider 骨架               | ✅ 完成（Zod 契约 / Registry 落库 / 配置 API + 动态表单页 / 路由链编辑器）                |
| S3 热点追踪（真实红狐 API）           | ✅ 完成（抖音/视频号双平台作品流 + 抖音日榜 50 条真实数据 + 视频号推荐位 + 话题标签解析） |
| S4 一站式生成（队列 + SSE）           | ✅ 完成（BullMQ Worker / 任务状态机 / SSE 进度推送 / 失败正确记账）                       |
| S5 成片（本地 FFmpeg 合成）           | ✅ 完成（字幕生成 / concat 拼接 / 字幕烧录 / 混音 / **真实出片已验证**）                  |
| S6 稳定性（降级链 / 健康检查）        | ✅ 完成（免 Key 降级热榜源 / 网络错误可重试 / degraded 语义）                             |
| 基础设施                              | ✅ 完成（Postgres + Redis 容器化 / 迁移与种子已落库）                                     |
| S5 分发（发布到各平台）               | ✅ 完成（抖音/TikTok 自动发布 + 其余平台导出包，共 5 个平台）                             |
| S6 收尾（成本看板 / 密钥轮换 / 部署） | ✅ 完成（健康看板 / 调用审计 / 成本统计 / 密钥轮换脚本 / 生产部署）                       |

### 已完成的功能对照（PRD 编号）

| 模块       | 编号  | 功能                                                                               | 状态        |
| ---------- | ----- | ---------------------------------------------------------------------------------- | ----------- |
| 热点追踪   | A1-A5 | 赛道树 / 平台筛选（抖音·视频号）/ 每日热榜 / 作品卡片 / 打开作品 / AI 解析生成文案 | ✅          |
| 热点追踪   | A6    | 关键词搜索                                                                         | ✅          |
| 热点追踪   | A7    | 选题池（收藏 / 状态流转 / 搜索）                                                   | ✅          |
| 热点追踪   | A8    | Redis 缓存（热榜 30 分钟 / 作品 5–10 分钟 / 推荐位 10 分钟）                       | ✅          |
| 一站式生成 | B1-B6 | 管线选择 / 参数表单 / 成本预估 / 流程可视化 / SSE 进度 / 失败重试                  | ✅          |
| 一站式生成 | B7    | 模板保存                                                                           | ⬜ P2，未做 |
| 成片       | C1-C3 | 任务列表 / 视频预览 / 打包下载                                                     | ✅          |
| 成片       | C4    | 一键分发（自动发布 + 导出包）                                                      | ✅          |
| 成片       | C5    | 内容日历                                                                           | ⬜ P2，未做 |
| 服务配置   | D1-D5 | 目录 / 动态表单 / 多实例 / 连通性测试 / 路由链                                     | ✅          |
| 服务配置   | D6-D8 | 健康看板 / 调用审计 / 成本统计                                                     | ✅          |

> P2 的两项（模板保存、内容日历）是有意留到后续 ——
> 它们不影响主链路走通，先把核心闭环做扎实。

### 降级链：主源挂了也能用

`hotspot.ranking` 能力配了两条链路，按优先级自动切换：

| 优先级 | 服务商                          | 需要 Key | 覆盖范围                       |
| ------ | ------------------------------- | -------- | ------------------------------ |
| 10     | 红狐                            | ✅       | 抖音/小红书/视频号 28 赛道细分 |
| 20     | 公开热榜（百度热搜 / B 站热门） | ❌       | 全网通用热榜，无赛道维度       |

主源故障时自动切到降级源，界面上的条目会带 **「降级 · 哔哩哔哩」** 标签 ——
诚实告诉用户这是兜底数据，不是所选赛道的榜单。

同样地，**成片链路零配置可用**：素材库为空时启动会生成 6 段示例素材
（开场 / 正文 / 结尾三个场景），混剪管线立刻能跑通。换成自己的素材后删掉示例目录即可。

### 服务配置方式

**两种方式，二选一**：

| 方式                 | 怎么做                                       | 适合                     |
| -------------------- | -------------------------------------------- | ------------------------ |
| **页面配置**（推荐） | 「服务配置」页填表单保存                     | 随时改 Key、多服务商实例 |
| **环境变量**         | 改 `.env` 里的 `REDFOX_API_KEY` 等，重启后端 | 部署环境、CI、快速切换   |

**页面上能配什么**（全部字段由后端 schema 驱动，新增服务商前端零改动）：

| 服务商                   | 可配字段                                                                      |
| ------------------------ | ----------------------------------------------------------------------------- |
| 红狐数据                 | API Key、API 域名                                                             |
| 大模型（OpenAI 兼容）    | API Key、Base URL、模型、温度、最大 Token、系统提示词                         |
| 语音合成（云端）         | API Key、AppKey、API 域名、默认音色、语速、音调                               |
| 云端视频生成             | 服务商、API Key、API 域名、模型/接入点、分辨率、默认时长                      |
| 数字人（火山/腾讯/阿里） | 一个菜单内切换服务商；AK/SK、形象（图片或形象 Key）、驱动方式、语速、输出格式 |
| 对象存储（S3 兼容/COS）  | 一个菜单内切换服务商；Endpoint、Region、Bucket、AK/SK、公网域名、权限         |
| 本地合成（FFmpeg）       | 工作目录、FFmpeg 路径、素材库目录、视频编码器                                 |
| 公开热榜                 | 免 Key，无需配置                                                              |

**配置实例**：同一家服务商可以配多份（生产 / 备用），在服务商下方的实例条里切换。

- 改 Key = **原地更新**当前实例，不会多出一条记录
- 密钥输入框留空 = 保持原密钥不变（接口永不回传明文，只给掩码 `sk-t****7890`）
- 「新建实例」可加备用源；「删除当前」删掉不用的
- 优先级数字越小越靠前，生产填 10、备用填 20
- 「连通性测试」会用**当前这份**配置真实调一次上游并回显结果
  （模型名对不上时会直接列出账号实际可用的模型）
- 每个服务商顶部有「开通与申请」：三步说明 + 直达官方控制台，不在站内重复写文档
- 字段级「去创建 / 去查看」直接跳到该字段的获取页（Key、形象、存储桶、AccessKey）
- 能查的字段支持「拉取云端列表」直接选（阿里云数字人形象 / 发音人、腾讯云 COS 桶列表），
  拉取用当前表单里的 Key，**不必先保存**；所有下拉都允许输入自定义值

**本地合成的 4 个字段是真生效的**：改完立刻影响素材库扫描、合成输出目录与编码器，
`GET /api/v1/compose/ffmpeg/status` 的 `effective` 字段会回显当前实际生效的路径。

### 两个付费服务商的实测结论

| 服务商                 | 状态        | 实测                                                                                                                                                                                                                                                |
| ---------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 语音合成（阿里云 NLS） | ✅ 真实可用 | 路径 `/stream/v1/tts`，参数 `appkey` / `token` / `text`（**token 在 body 里，不是请求头**）。假 Key 能正确返回 `ACCESS_DENIED: The token ... is invalid`                                                                                            |
| 云端视频生成           | ✅ 真实可用 | 按厂商分支：火山 `/api/v3/contents/generations/tasks`、阿里 `/api/v1/services/aigc/video-generation/video-synthesis`、智谱 `/api/paas/v4/videos/generations`、Replicate `/v1/predictions`、MiniMax `/v1/video_generation`。异步任务内部轮询直到出片 |

云端视频是**异步任务**（提交后返回 task id，几十秒到几分钟才出片），
Provider 内部会轮询到视频地址再返回，下游合成直接用该地址（FFmpeg 支持 URL 输入）。

**「连通性测试」会真的调一次上游**：
填假 Key 会拿到真实的 401/403 报错，而不是笼统的「配置完整」。

### 唯一不在界面上的两个密钥

| 变量                                        | 为什么不能放界面                                                                                                                    |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `PROVIDER_MASTER_KEY`                       | 它是加密其他服务商 Key 的主密钥。放界面就循环依赖了（要用它解密才能看到界面配置；改它会让所有已存密文失效）。只在 `.env` 里配一次。 |
| `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` | MinIO 对象存储凭据。MinIO 是可选 profile，本地成片走本地文件系统，不需要它。                                                        |

### 环境变量方式（也生效）

`.env` 或系统环境变量里有 Key 时，启动会自动创建对应配置并建立路由链 ——
和页面配置并存，**页面配置优先**（env 不会覆盖你在页面上改过的值）。

| 环境变量                    | 对应服务商            |
| --------------------------- | --------------------- |
| `REDFOX_API_KEY`            | 红狐数据              |
| `LLM_API_KEY`               | 大模型（OpenAI 兼容） |
| `TTS_API_KEY` + `TTS_APPID` | 语音合成（云端）      |
| `VIDEO_API_KEY`             | 云端视频生成          |

### 红狐 API 实测要点

踩过的坑，配置前先知道：

- **成功码是 `2000`**（不是 HTTP 200），积分不足是 `3210`/`3201`
- **视频号热榜端点未开放**（`/sph/search/likesRank` 返回 404），热榜默认走抖音
- **提文案端点已失效**（`/cozeSkill/extractCopy` 404），改用平台自建的六段式拆解 + 改写
- 完整实测记录见 [技术方案 §七之二](docs/tech-plan.md)

### 已从开源项目借鉴的部分

| 项目                                                                | Star   | 许可 | 借鉴内容                                             |
| ------------------------------------------------------------------- | ------ | ---- | ---------------------------------------------------- |
| [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo) | 144.9k | MIT  | concat demuxer 拼接 + BT.709 色彩统一 + 分阶段流水线 |
| [autoclip](https://github.com/zhouxiaoka/autoclip)                  | 12.4k  | MIT  | 字幕按句分页 + 长视频队列重试                        |
| [AiToEarn](https://github.com/yikart/AiToEarn)                      | 28.3k  | MIT  | 能力路由链编辑器 UI                                  |

均为「借鉴设计决策，代码自己实现」，未复制任何源码。

## 许可

本项目以 [MIT](LICENSE) 协议开源，Copyright (c) 2026 zylucky。

- 第三方依赖的许可见各包 `package.json` 与 [可行性方案](docs/feasibility.md) 的采纳清单
- 热点数据来自第三方 API（红狐 / TikHub），使用时需遵守其服务条款；本仓库不附带任何数据
- 生成/分发等功能涉及的平台账号与内容合规，由部署者自行负责
