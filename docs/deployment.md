# 服务器部署方案

> 面向**生产环境**：阿里云 ECS / 腾讯云 CVM 等 Linux 云服务器。
> 本地 Windows 开发请看 [README 快速开始](../README.md#快速开始)，那套流程与生产无关。

## 目录

- [1. 环境规格](#1-环境规格)
- [2. 部署形态](#2-部署形态)
- [3. 准备工作](#3-准备工作)
- [4. 形态 A：Docker Compose（推荐）](#4-形态-adocker-compose推荐)
- [5. 形态 B：Node 直跑 + 系统级数据库](#5-形态-bnode-直跑--系统级数据库)
- [6. Nginx 与 HTTPS](#6-nginx-与-https)
- [7. 服务商配置](#7-服务商配置)
- [8. 对象存储](#8-对象存储)
- [9. 运维](#9-运维)
- [10. 安全清单](#10-安全清单)
- [11. 故障排查](#11-故障排查)

---

## 1. 环境规格

### 硬件

| 项 | 最低 | 推荐 | 说明 |
|---|---|---|---|
| CPU | 2 核 | 4 核 | 成片合成（FFmpeg）是 CPU 密集型，核数直接决定合成速度 |
| 内存 | 2 GB | 4 GB | FFmpeg 编码 1080p 约吃 500MB/任务；4GB 可并发 2 个任务 |
| 系统盘 | 40 GB | 40 GB | 镜像 + 日志 |
| 数据盘 | 100 GB | 200 GB | 成片中间文件与产物，**单独挂盘**，别放系统盘 |

> **本方案不含数字人，不需要 GPU**，也不需要 nvidia-container-toolkit。
> 画面来源是云端文生视频 API 或本地素材库混剪。

### 操作系统

| 发行版 | 版本 | 备注 |
|---|---|---|
| Ubuntu | 22.04 / 24.04 LTS | 首选，社区资料最多 |
| Debian | 12 | 同样可用 |
| Alibaba Cloud Linux | 3 | 与阿里云环境适配最好 |
| TencentOS Server | 3 | 与腾讯云环境适配最好 |
| CentOS | 7 及以上 | 需要额外处理 firewall 与 SELinux |

### 云厂商配置要点

**阿里云 ECS**
- 安全组放行：`22`（SSH，仅限办公 IP）、`80`（HTTP）、`443`（HTTPS）
- 建议用**弹性伸缩 + 负载均衡 SLB**做多实例；单机阶段直接用 EIP
- 对象存储用 **OSS**（同地域内网访问免流量费）

**腾讯云 CVM**
- 安全组放行同上
- 多实例用 **CLB**；对象存储用 **COS**
- 同地域内网访问 COS 走内网 endpoint（`cos.ap-guangzhou.myqcloud.com`）

> **数据库端口（5432）、Redis 端口（6379）绝对不要对公网开放。**
> 容器编排下它们只在内部网络可达；若用形态 B，请把监听地址改成 `127.0.0.1`。

---

## 2. 部署形态

### 形态 A：Docker Compose 全容器（推荐）

```
                    ┌──────────────────────────────┐
   浏览器 ──443──▶ │ 宿主机 Nginx / 云厂商 ALB      │
                    └──────────────┬───────────────┘
                                   │ HTTP
                    ┌──────────────▼───────────────┐
                    │  shuzi-web (nginx 容器)      │  静态资源 + 反代
                    │  shuzi-api (node 容器)       │  :3000
                    └───────┬──────────────┬───────┘
                            │              │
                    ┌───────▼──────┐ ┌─────▼────────┐
                    │ postgres:16  │ │ redis:7      │  仅内部网络
                    └──────────────┘ └──────────────┘
```

优点：环境一致、升级回滚快、依赖隔离；缺点：镜像构建需要几分钟。

### 形态 B：Node 直跑 + 系统级数据库

```
   浏览器 ──443──▶ 宿主机 Nginx ──▶ node (PM2/systemd) :3000
                                   ├──▶ postgres (系统服务) 127.0.0.1:5432
                                   └──▶ redis    (系统服务) 127.0.0.1:6379
```

适合：服务器上已有 Postgres/Redis，或不允许用 Docker 的环境。
构建更快、镜像更小；但环境一致性靠人工保证。

**两种形态的应用代码完全一样**，差别只在基础设施怎么起。

---

## 3. 准备工作

### 3.1 创建云主机

以 Ubuntu 22.04 为例（其他发行版步骤类似）：

```bash
# 用云厂商控制台创建，或用 CLI
# 登录后先做基础加固

# 1. 更新系统
sudo apt update && sudo apt -y upgrade

# 2. 创建部署用户（不要用 root 跑服务）
sudo adduser --system --group --home /opt/shuzi shuzi

# 3. 基础加固
sudo sed -i 's/PasswordAuthentication yes/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo systemctl restart sshd

# 4. 防火墙（云厂商安全组也要放行，两层都要配）
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
```

### 3.2 安装 Docker（仅形态 A 需要）

```bash
# Ubuntu / Debian
sudo apt-get install -y ca-certificates curl gnupg
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://mirrors.aliyun.com/docker-ce/linux/debian/gpg \
  | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
# 注意：上面 URL 按你的发行版替换（ubuntu 用 /ubuntu/）

echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.gpg] \
https://mirrors.aliyun.com/docker-ce/linux/ubuntu $(lsb_release -cs) stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin

# 免 sudo 使用
sudo usermod -aG docker $USER
newgrp docker

# 开机自启
sudo systemctl enable --now docker

# 验证
docker version && docker compose version
```

**服务器在境内时 Docker Hub 直连通常没问题**；若拉取慢，配置镜像加速器：

```bash
sudo mkdir -p /etc/docker
sudo tee /etc/docker/daemon.json > /dev/null <<'EOF'
{
  "registry-mirrors": ["https://docker.m.daocloud.io", "https://docker.1ms.run"],
  "log-driver": "json-file",
  "log-opts": { "max-size": "20m", "max-file": "5" }
}
EOF
sudo systemctl restart docker
```

### 3.3 拉代码

```bash
sudo -u shuzi -H bash
cd /opt/shuzi
git clone https://gitee.com/zylucky/smart-workbench.git
cd smart-workbench

# 双远端仓库，另一个可选
git remote add github https://github.com/zylucky/SmartWorkbench.git

pnpm install          # prepare 会自动配好 git 别名与 refspec
```

> **如果服务器上不能访问 GitHub**，只 clone Gitee 一个远端即可，
> `git remote get-url github` 返回空时，所有脚本都会自动跳过 GitHub。

---

## 4. 形态 A：Docker Compose（推荐）

### 4.1 生成配置

```bash
cd /opt/shuzi/smart-workbench
cp deploy/.env.production.example .env.production
chmod 600 .env.production

# 生成主密钥（务必换掉默认值）
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# 把输出填进 PROVIDER_MASTER_KEY

# 生成数据库与 Redis 口令
openssl rand -base64 24
```

编辑 `.env.production`，至少填这几项：

```ini
PROVIDER_MASTER_KEY=<上面生成的 base64>
POSTGRES_PASSWORD=<随机口令>
REDIS_PASSWORD=<随机口令>
```

### 4.2 部署

```bash
./scripts/deploy.sh init
```

> **国内服务器构建更快**：编辑 `.env.production` 里的这两项
>
> ```ini
> APT_MIRROR=mirrors.aliyun.com
> NPM_REGISTRY=https://registry.npmmirror.com
> ```
>
> 实测差别（同一台机器）：
>
> | 步骤 | 直连 | 走镜像 |
> |---|---|---|
> | `pnpm install` | 12 分钟 | **55 秒** |
> | `prisma generate`（下载引擎） | 卡住数分钟 | **252 毫秒** |
>
> Prisma 引擎的镜像通过 compose 的 build args 传：
> `PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma`。

这个脚本会依次完成：检查前置 → 拉基础镜像 → 构建应用镜像 → 启动服务 →
等待数据库就绪 → 应用迁移 → 写种子数据。

也可以手动分步（便于排查）：

```bash
docker compose --env-file .env.production -f deploy/docker-compose.prod.yml build
docker compose --env-file .env.production -f deploy/docker-compose.prod.yml up -d
docker compose --env-file .env.production -f deploy/docker-compose.prod.yml exec -T api \
  npx prisma migrate deploy
```

### 4.3 验证

```bash
./scripts/deploy.sh status

# 直查健康接口
curl -s http://127.0.0.1:8080/api/v1/health
# 期望：{"status":"ok","checks":[{"name":"database","status":"up",...}]}
```

### 4.4 镜像体积

| 镜像 | 体积 | 说明 |
|---|---|---|
| `shuzi/web` | ~80 MB | nginx + 静态产物，无 Node 攻击面 |
| `shuzi/api` | ~1.5 GB | 见下 |

#### API 镜像里到底装了什么

实测拆解（容器内 `du`）：

| 内容 | 体积 | 运行必需 |
|---|---|---|
| Node 运行时 + 系统库（`/usr`） | 227 MB | ✅ |
| 生产依赖 `node_modules` | 459 MB | ✅ |
| 业务编译产物 + schema | ~1 MB | ✅ |

生产依赖里的大头：

| 包 | 体积 | 用途 |
|---|---|---|
| `@ffprobe-installer/linux-x64` | 76 MB | 探测视频时长/分辨率 |
| `@prisma/client` | 74 MB | 数据库客户端 |
| `@ffmpeg-installer/linux-x64` | 66 MB | 成片合成核心 |
| `prisma`（CLI） | 51 MB | 运行期执行 `migrate deploy` |
| `@prisma/engines` | 36 MB | 查询引擎原生二进制 |
| `effect` | 34 MB | prisma CLI 的传递依赖 |
| `typescript` | 23 MB | prisma 的 peer 依赖 |
| `libphonenumber-js` | 13 MB | class-validator 的传递依赖 |

也就是说：**ffmpeg + ffprobe + prisma 这四块占了 227MB**，是「成片」和「数据库迁移」
两项能力的合理成本，不是浪费。

#### 之前为什么到了 3GB

三个原因叠加，其中两个是纯浪费：

1. **`COPY --from=builder /app/node_modules/.pnpm`** —— 为了让 Prisma CLI 可用，
   把**构建期的全量 pnpm store** 拖进了运行镜像。
   里面 550MB 是运行完全用不到的：前端的 `element-plus` / `echarts` / `vue`，
   构建期的 `typescript` / `vite` / `esbuild` / `eslint` / `prettier` /
   `playwright` / `webpack` / `lightningcss` / `rolldown`。
2. **pnpm 的硬链接在跨阶段 COPY 时展开** —— 同一份文件在多个包版本里各存一份。
3. **依赖分类错误** —— `prisma` / `@ffmpeg-installer/ffmpeg` /
   `@ffprobe-installer/ffprobe` 被放在 `devDependencies`，
   而它们**运行期是必需的**（`pnpm deploy --prod` 会把 devDependencies 全部裁掉）。
   结果是：为了保住它们，只能把整个 store 拖进来。

**修法**（已落地）：

- 把这三个包从 `devDependencies` 移到 `dependencies` —— 运行镜像直接带上它们
- 运行阶段**只拷** `pnpm deploy --prod` 的产物（它自带完整的 `.pnpm` 实体，
  顶层是指向自己 `.pnpm` 的符号链接），不再拷 builder 的全量 store
- 顺手移除 `@nestjs/terminus` —— 健康检查早已改成自实现，这个依赖是死的

**实测：3.06 GB → 1.58 GB（-48%）**，容器内实际文件从 1.1 GB 降到 690 MB。

#### 还能再瘦吗

| 方向 | 能省 | 代价 | 建议 |
|---|---|---|---|
| Prisma CLI 拆到独立的一次性迁移容器 | ~108 MB | 部署脚本多一个容器，多镜像版本要对应 | 服务器磁盘紧张才值得 |
| 换掉 npm 静态 ffmpeg，用系统 `apt install ffmpeg` | 基本持平 | Debian 的包约 150–200MB，且要改探测逻辑 | **不建议**，没省还引入耦合 |
| 只保留 linux 平台的 Prisma 引擎 | ~20 MB | 要改 `schema.prisma` 的 generator 配置 | 收益小、复杂度高 |

结论：**1.5 GB 对这个项目是合理水位**。再往下压就要动架构（拆迁移容器），
收益只有 7%，不值得。

### 4.5 依赖要不要在服务器上在线下载

这是个常见疑问，明确说清楚。

**依赖必须存在于某个地方**，区别只在于「谁负责把它弄到服务器上」：

| 方式 | 做法 | 服务器要联网吗 | 评价 |
|---|---|---|---|
| **A. 服务器上构建镜像** | 服务器跑 `docker build`，依赖在构建期下载 | 构建时需要 | 可行，但首次构建 10+ 分钟，且服务器要能访问 npm |
| **B. 拉预构建镜像**（推荐） | CI 或本地构建好 → 推私有 registry → 服务器 `docker pull` | 拉取时需要 | **生产标准做法**，服务器零构建工具、秒级拉取 |
| **C. 容器启动时在线装依赖** | 容器启动跑 `npm install` | 每次启动都需要 | ❌ **强烈反对** |

**方式 C 为什么不能用于生产**：

1. **每次重启都要联网重装** —— 服务器重启、容器重建、扩缩容，全部要重来一遍，
   几十秒到几分钟的启动延迟。滚动更新时更致命。
2. **registry 抖动 = 服务起不来** —— npm 源偶尔抽风/限流，
   生产容器直接启动失败，而且**故障点在依赖而不是你的代码**，排查成本高。
3. **版本漂移** —— 服务器上实际跑的依赖可能和你本地测过的不是同一份。
   「我本地是好的」这句话就失效了。
4. **破坏镜像不可变原则** —— 容器里要能写 `node_modules`，
   供应链攻击面也打开了（篡改锁文件就能装进恶意包）。
5. **Prisma 引擎是额外的下载大头** —— 还要从 `binaries.prisma.sh`
   拉原生二进制，那才是真正慢的部分。

**推荐做法（方式 B）**：

```bash
# 1. 在 CI 或开发机上构建（用国内镜像源加速）
docker build -f deploy/Dockerfile.api \
  --build-arg APT_MIRROR=mirrors.aliyun.com \
  --build-arg NPM_REGISTRY=https://registry.npmmirror.com \
  --build-arg PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma \
  -t registry.cn-hangzhou.aliyuncs.com/<你的命名空间>/shuzi-api:<tag> .

docker push registry.cn-hangzhou.aliyuncs.com/<你的命名空间>/shuzi-api:<tag>

# 2. 服务器上只管拉
docker compose pull && docker compose up -d
```

服务器上不需要 Node、不需要 pnpm、不需要构建工具，
只有 Docker 和一份 `docker-compose.prod.yml`。
用阿里云 ACR / 腾讯云 TCR 的话，同地域拉取还走内网。

**方式 A 什么时候用**：服务器没有外网、或者只是内网试跑时，
直接在服务器上 `docker build` 即可 —— 记得配 `APT_MIRROR` /
`NPM_REGISTRY` / `PRISMA_ENGINES_MIRROR` 三个参数（见 §4.2）。

### 4.6 目录与卷

| 卷 | 用途 | 位置 |
|---|---|---|
| `shuzi-prod_pgdata` | 数据库 | Docker volume |
| `shuzi-prod_redisdata` | 队列与缓存 | Docker volume |
| `shuzi-prod_appdata` | 成片中间文件与产物 | Docker volume |

**成片产物默认在容器卷里**。要长期留存或跨机访问，见 [§8 对象存储](#8-对象存储)。

---

## 5. 形态 B：Node 直跑 + 系统级数据库

### 5.1 安装系统级依赖

```bash
# PostgreSQL
sudo apt install -y postgresql postgresql-contrib
sudo systemctl enable --now postgresql
sudo -u postgres psql -c "CREATE USER shuzi WITH PASSWORD '你的口令';"
sudo -u postgres psql -c "CREATE DATABASE shuzi OWNER shuzi;"

# Redis
sudo apt install -y redis-server
sudo systemctl enable --now redis-server
# 改 /etc/redis/redis.conf：
#   requirepass 你的口令
#   bind 127.0.0.1        # 关键：不对外网暴露
```

### 5.2 构建与运行

```bash
cd /opt/shuzi/smart-workbench

# 依赖与构建
pnpm install
pnpm --filter @shuzi/contracts build
pnpm --filter @shuzi/api build
pnpm --filter @shuzi/api exec prisma generate

# 配置
cp deploy/.env.production.example .env.production
chmod 600 .env.production
# 编辑 .env.production，把连接串指向本机：
#   DATABASE_URL=postgresql://shuzi:口令@127.0.0.1:5432/shuzi
#   REDIS_URL=redis://:口令@127.0.0.1:6379
#   DB_REQUIRED=true
#   REDIS_REQUIRED=true

# 迁移与种子
pnpm --filter @shuzi/api exec prisma migrate deploy
pnpm --filter @shuzi/api exec prisma db seed
```

### 5.3 进程守护

用 PM2：

```bash
sudo npm install -g pm2
cd /opt/shuzi/smart-workbench/apps/api
pm2 start dist/main.js --name shuzi-api --cwd /opt/shuzi/smart-workbench/apps/api
pm2 save
pm2 startup        # 按提示执行它给出的那条命令
```

或用 systemd（`deploy/systemd/shuzi-api.service`）：

```bash
sudo cp deploy/systemd/shuzi-api.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now shuzi-api
sudo systemctl status shuzi-api
```

### 5.4 前端静态资源

```bash
pnpm --filter @shuzi/web build
# 产物在 apps/web/dist，交给宿主机 Nginx 托管（见 §6）
```

---

## 6. Nginx 与 HTTPS

### 6.1 容器形态（web 容器自带 Nginx）

`deploy/nginx/shuzi.conf` 已经配好，web 容器启动即生效。
宿主机只需再挂一层做 HTTPS 与域名：

```nginx
server {
    listen 80;
    server_name shuzi.example.com;
    # 证书申请需要 80 端口通
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl http2;
    server_name shuzi.example.com;

    ssl_certificate     /etc/letsencrypt/live/shuzi.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/shuzi.example.com/privkey.pem;

    client_max_body_size 200m;

    location / {
        proxy_pass http://127.0.0.1:8080;   # WEB_PORT
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # SSE：进度推送必须关缓冲
        proxy_buffering off;
        proxy_read_timeout 900s;
        proxy_send_timeout 900s;
    }
}
```

### 6.2 证书

**Let's Encrypt**（免费、自动续期）：

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d shuzi.example.com
# certbot 会装成 systemd timer 自动续期，验证：
sudo certbot renew --dry-run
```

**云厂商免费证书**：阿里云证书服务 / 腾讯云 SSL 证书都可申请 DV 免费证书，
手动上传 PEM 即可，更稳定（不受 Let's Encrypt 速率限制影响）。

### 6.3 负载均衡（多实例时）

云厂商 ALB/SLB 监听 443 → 后端服务器组（:8080）。
**必须开启 WebSocket 支持与 SSE 超时**（阿里云 ALB 默认 idle timeout 60 秒，
需调到 900 秒，否则生成进度推送会被中途断开）。

---

## 7. 登录与账号

首次启动会按 `.env.production` 的 `SUPER_ADMIN_USERNAME` / `SUPER_ADMIN_PASSWORD`
创建一个超管账号（库里已有超管则跳过，不会重置密码）。生产环境缺失这两项会直接拒绝启动。

- 管理端没有注册入口，新成员由超管在「系统管理 → 账号管理」创建；
- 会话是 HttpOnly Cookie + 服务端会话表，改密/禁用/删除会立即吊销；
- 权限按角色授予，多个角色取并集，调整后无需重新登录即可生效；
- 上线后请立即登录修改初始密码，并给每位成员分配最小权限角色
  （运营 `operator`、只读 `viewer`，或按需新建角色）。

Nginx 需要把 `Set-Cookie` 正常透传（默认即可），并确保 `Host` 头保留原始域名 ——
后端会用它与 `Origin` 做同源校验，防 CSRF。若前面还有一层 SLB/ALB，请保留 `X-Forwarded-Host`。

---

## 8. 服务商配置

**推荐在「服务配置」页维护**，改完立即生效、无需重启、不落明文。

启动时也可以用 `.env.production` 兜底（`REDFOX_API_KEY` / `LLM_API_KEY` / …），
但优先级低于页面配置 —— 页面存过之后，`.env` 不会覆盖它。

| 服务商 | 页面要填的字段 | 备注 |
|---|---|---|
| 红狐（热点追踪） | API Key、API 域名 | 按积分计费，新账号有免费额度 |
| 大模型 | API Key、Base URL、模型 | 任何 OpenAI 兼容端点 |
| 语音合成 | API Key、AppKey、域名、音色 | 阿里云 NLS 的 AppKey 是项目 AppKey，不是 AppSecret |
| 文生视频 | 服务商、API Key、接入点 ID | 火山引擎填接入点 ID（如 `doubao-seedance-2-0-mini-260615`） |

**不配任何 Key 也能跑**：热点追踪自动降级到免 Key 的公开热榜，
成片自动生成示例素材。生产环境建议至少配一个 LLM + 一个 TTS。

---

## 8. 对象存储

**当前状态**：成片产物默认落在服务器本地磁盘（容器卷或工作目录）。
对象存储相关配置项（`STORAGE_*`）已在环境变量中预留，但
`ComposeProvider` 的 upload 目前是本地实现，**尚未真正对接 S3 协议**。

所以现阶段：

| 场景 | 做法 |
|---|---|
| 单机、产物量不大 | 用本地卷即可，定期备份 |
| 需要长期留存 / 跨机访问 | 从容器卷 rsync 到 OSS/COS，或用生命周期脚本归档 |
| 未来要接 S3 | 在 `apps/api/src/modules/compose/providers/` 下新增一个 S3 Provider |

生产建议**用云厂商对象存储而非自建 MinIO**：同地域内网访问、免运维、
自带生命周期与 CDN，且国内镜像源常常拉不到 `minio/minio` 镜像。

---

## 9. 运维

> 本方案不是纸面设计 —— 四个服务（api / web / postgres / redis）在本地
> 用同一套生产 compose 实测跑通过：迁移与种子成功、健康检查返回
> `status: "ok"`（数据库与 Redis 都是 `required: true`）、
> Nginx 首页 200 且 `/api/` 反代正常。

### 9.0 主密钥轮换

`PROVIDER_MASTER_KEY` 是**所有服务商凭据的加密根**。它一旦泄露
（误提交到仓库、在聊天里贴过、离职同事手里有），数据库里所有 API Key 都等于明文。

轮换步骤（脚本已内建安全设计）：

```bash
cd /opt/shuzi/smart-workbench

# 1. 生成新密钥
NEW=$(docker compose -f deploy/docker-compose.prod.yml exec -T api \
  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" | tr -d '\r')

# 2. 先干跑：只验证「所有密文都能用旧密钥解开」，不改数据库
docker compose -f deploy/docker-compose.prod.yml exec -T api \
  node apps/api/dist/scripts/rotate-key.js \
  --old-key "$OLD_KEY" --new-key "$NEW" --dry-run

# 3. 确认无误后真跑
docker compose -f deploy/docker-compose.prod.yml exec -T api \
  node apps/api/dist/scripts/rotate-key.js \
  --old-key "$OLD_KEY" --new-key "$NEW"

# 4. 把新密钥写进 .env.production，重启
sed -i "s|^PROVIDER_MASTER_KEY=.*|PROVIDER_MASTER_KEY=$NEW|" .env.production
./scripts/deploy.sh update
```

**脚本的安全设计**：先全量解密到内存，**任何一条失败就整体中止、不写库**；
全部成功后再在一个事务里统一更新，最后自检一遍。
避免出现「一半新密钥一半旧密钥」的状态 —— 那时无论用哪把都有一半配置解不开。

轮换后如果忘记改 `.env`，界面上的表现是：配置列表的掩码变空、
连通性测试报「凭据解密失败：主密钥与密文不匹配」。
这时改回 `.env` 即可（数据库里的密文没坏，只是密钥不对）。

### 9.1 备份

```bash
# 手动备份
./scripts/deploy.sh backup

# 定时备份（每天 03:17）
crontab -e
# 17 3 * * * cd /opt/shuzi/smart-workbench && ./scripts/deploy.sh backup >> /var/log/shuzi-backup.log 2>&1
```

备份文件落在 `BACKUP_DIR`（默认 `/var/backups/shuzi`），保留 `BACKUP_KEEP` 份。

**建议再加一层**：把备份同步到 OSS/COS 跨地域保存。

```bash
# 阿里云 OSS 同步示例（用 ossutil）
ossutil cp /var/backups/shuzi/ "oss://your-bucket/backup/" --update
```

> ⚠️ **务必定期演练恢复**。备份没验证过等于没有备份。

### 9.2 升级

```bash
cd /opt/shuzi/smart-workbench
./scripts/deploy.sh update
```

流程：拉代码 → 重建镜像 → 应用迁移 → 重建容器。

**回滚**：改 `.env.production` 里的 `IMAGE_TAG` 回旧版本，再
`docker compose --env-file .env.production -f deploy/docker-compose.prod.yml up -d`。
回滚前先确认该版本的数据库迁移是否向后兼容（新增字段没问题，删列不行）。

### 9.3 日志

```bash
# 实时跟踪
./scripts/deploy.sh logs

# 只看某个服务
docker compose --env-file .env.production -f deploy/docker-compose.prod.yml logs -f api

# 看最近的错误
docker compose --env-file .env.production -f deploy/docker-compose.prod.yml logs --tail=200 api | grep -i error
```

日志轮转已在 compose 里配好（每个容器 20MB × 5 个文件）。

### 9.4 监控

至少监控这三项：

| 指标 | 阈值 | 意义 |
|---|---|---|
| `GET /api/v1/health` 的 status | 非 `ok` | 数据库或 Redis 异常 |
| `GET /api/v1/health/live` | 无响应 | 进程挂了 —— 这是容器存活探针用的 |
| 磁盘使用率 | > 80% | 成片中间文件会持续增长 |

云监控配置：
- 阿里云：云监控自定义指标采集，或用云监控的 HTTP 探测
- 腾讯云：云监控 HTTP 探测
- 简易方案：外部拨测服务每分钟请求一次 `/api/v1/health`

### 9.5 清理磁盘

成片中间文件会持续增长，定期清理：

```bash
# 容器形态
docker compose --env-file .env.production -f deploy/docker-compose.prod.yml exec -T api \
  sh -c "find /app/storage/work -type d -name '.imgjob-*' -mtime +3 -exec rm -rf {} +"

# 系统盘满了先看这几个
docker system df
docker image prune -a --filter "until=168h"    # 清理悬空镜像
docker builder prune -f                          # 清理构建缓存
```

---

## 10. 安全清单

部署完逐项确认：

- [ ] `.env.production` 权限 `600`，属主是部署用户
- [ ] `PROVIDER_MASTER_KEY` 已换成随机值（不是仓库里的默认值）
- [ ] `POSTGRES_PASSWORD` / `REDIS_PASSWORD` 已换成随机值
- [ ] 数据库（5432）、Redis（6379）**未对公网开放**
- [ ] SSH 关闭密码登录，只用密钥
- [ ] SSH 端口 22 仅对办公 IP 开放
- [ ] 已配置 HTTPS，HTTP 自动跳转 HTTPS
- [ ] 安全组只放行 22 / 80 / 443
- [ ] 仓库里没有 `.env`（`git check-ignore .env` 应有输出）
- [ ] 密钥不进日志：应用只输出掩码（`ak_1****80c6`）
- [ ] 定期做数据库备份，且**验证过能恢复**

---

## 11. 故障排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 容器起不来，日志报 `Missing required environment variable: PROVIDER_MASTER_KEY` | `.env.production` 没填或文件名不对 | 确认用 `--env-file .env.production` 启动 |
| 启动即退出，日志有 `数据库连接失败` | 口令不对 / 数据库没起 | `docker compose exec postgres pg_isready` 确认；核对口令 |
| 页面能开但数据全空 | 数据库没迁移 | `docker compose exec -T api npx prisma migrate deploy` |
| 热榜一直显示「降级」标签 | 主源配置缺失或额度耗尽 | 页面上测一下红狐连通性；看 `provider_configs` 的 `health` |
| 提交后页面不刷新进度 | Nginx 缓冲没关 | `proxy_buffering off` + `proxy_read_timeout 900s` |
| 进度推到一半断掉 | 负载均衡 idle timeout 太短 | ALB/SLB 超时调到 900 秒 |
| 生成任务一直 `failed: 0` 看着像成功 | 早期版本队列吞了业务失败（已修） | 确认版本 ≥ `f9549fe`；看 `docker compose logs api` |
| 磁盘写满 | 成片中间文件堆积 | 见 [§9.5](#95-清理磁盘)；给工作目录单独挂盘 |
| 镜像构建卡在 `pnpm install` | 直连 npm registry 太慢 | `NPM_REGISTRY=https://registry.npmmirror.com` |
| 镜像构建卡在 `prisma generate` | Prisma 引擎从 binaries.prisma.sh 下载，慢 | `PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma` |
| 构建报 `ca-certificates has no installation candidate` | 用了 https 镜像源，但基础镜像里没装证书 | Dockerfile 内部统一用 http（已修） |
| 容器里 `prisma: not found` | 运行镜像缺 Prisma CLI | Dockerfile 从构建阶段拷 `apps/api/node_modules`（pnpm 的 bin 是 shim 脚本，不能只拷 `.bin`） |
| 容器反复重启，日志报主密钥长度不对 | `PROVIDER_MASTER_KEY` 不是 32 字节 | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` 重新生成 |
| `prisma db seed` 报要现装 tsx | spawn 出的子进程 PATH 里没有 node_modules/.bin | 直接跑 `./node_modules/.bin/tsx prisma/seed.ts`（deploy.sh 已按此实现） |
| 镜像拉取超时 | 服务器在境外或出口受限 | 配 registry-mirrors（见 [§3.2](#32-安装-docker仅形态-a-需要)） |
| `npm ERR! code ELIFECYCLE ... prisma` | Prisma 引擎被占用 | 停掉正在运行的 API 再 `prisma generate` |

---

## 相关文档

| 文档 | 内容 |
|---|---|
| [技术方案](tech-plan.md) | 选型依据、架构细节、踩坑记录 |
| [架构方案](architecture.md) | Provider 抽象、配置接口、数据库设计 |
| [产品需求 PRD](PRD.md) | 功能清单与成本模型 |
| [README](../README.md) | 本地开发流程 |
