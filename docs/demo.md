# 在线演示（GitHub Codespaces）

用 GitHub Codespaces 免费额度起一套完整演示环境：**零成本、零改造、不用本机装 Docker**，
开完得到一个 `https://<codespace>-8080.app.github.dev` 的公开地址，对方浏览器直接打开即可。

> Gitee 侧的 Pages 已于 2024-05 下线，无法托管本站；GitHub Pages 只能托管静态前端（后端跑不了）。
> 所以演示统一走 Codespaces。

## 一、启动（约 5–8 分钟）

1. 打开仓库 → 绿色 **Code** 按钮 → **Codespaces** 标签 → **Create codespace on main**
   （或直接点 README 顶部的 *Open in GitHub Codespaces* 徽章）
2. 浏览器打开一个 VS Code，终端自动执行 `.devcontainer/post-create.sh`：
   - 生成 `.env.demo`（数据库/Redis 口令、主密钥、演示账号口令全部随机）
   - `docker compose build` → 起 postgres/redis → 迁移 → 起 api/web
   - 建演示账号并打印访问地址
3. 等终端出现 **`✓ 演示环境已就绪`** 就完成了

首次构建要拉基础镜像、装依赖、构建前后端，约 5–8 分钟；之后打开 codespace 走 post-start，几十秒内恢复。

## 二、拿到可分享的链接

1. 左侧 **PORTS** 面板找到 `8080`（标签「智能工作台（演示入口）」）
2. 右键 → **Port Visibility** → **Public**
   （脚本会尝试用 `gh` 自动设成 Public；如果没成功就手动点一下）
3. 右键 → **Copy Local Address**，得到类似 `https://xxxx-8080.app.github.dev` 的地址

- **对方不需要 GitHub 账号**，浏览器打开直接进登录页
- 只要 codespace 在运行，链接一直有效；codespace 停止后链接失效，重新启动后地址不变

## 三、账号

| 账号 | 角色 | 用途 |
|---|---|---|
| `demo`（口令随机，见启动输出） | operator（运营） | 默认演示账号。可看热点、AI 解析、生成、成片；**不能改服务配置的密钥** |
| `admin`（超管） | super_admin | 管理员，口令在 `.env.demo` 里（`SUPER_ADMIN_PASSWORD`） |

系统没有注册入口，账号只能由管理员在「系统管理 → 账号管理」创建。

## 四、两种演示档位

| 档位 | 需要什么 | 能演示什么 |
|---|---|---|
| 零成本（默认） | 不需要 Key | 热点追踪可用（走免 Key 降级源：百度热搜 / B 站热门）；点 AI 解析/生成会明确提示「未配置服务商」 |
| 完整 | 注入真实 API Key | 热点、AI 解析、生成、成片全链路 |

### 注入真实 Key（可选）

1. GitHub 仓库 Settings → **Secrets and variables → Codespaces**，新增 Secret：
   `REDFOX_API_KEY`、`LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`、`TTS_*`、`VIDEO_*` 等（变量名同 `.env.production.example`）
2. 在 codespace 终端执行：

```bash
bash .devcontainer/sync-secrets.sh
```

脚本会把当前环境里的 Key 写进 `.env.demo` 并重启 api。**Key 不写入仓库，也不进镜像。**

## 五、常见操作

```bash
# 查看服务状态
docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml ps

# 查看日志
docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml logs -f api

# 只停容器（保留数据）
docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml stop

# 重置数据（清空数据库与成片产物）
docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml down -v

# 完全重建（重新生成口令与演示账号）
rm .env.demo && bash .devcontainer/post-create.sh

# 换演示账号角色（operator ↔ viewer）
sed -i 's/^DEMO_ROLE=.*/DEMO_ROLE=viewer/' .env.demo
```

停止方式：GitHub 页面 [Codespaces 列表](https://github.com/codespaces) → 对应条目 `...` → **Stop codespace**；
或终端执行 `gh codespace stop -c "$CODESPACE_NAME"`。停止后不计计算时长。

## 六、额度与计费

| 项 | 免费额度 | 折算 |
|---|---|---|
| 计算 | 120 核时/月 | 2 核机器 ≈ 60 小时/月 |
| 存储 | 15 GB-月 | 本项目镜像约 1–2GB，够用 |
| 端口 Public | 免费 | — |

- 没绑付款方式：额度用完直接停用，**不会扣费**
- 绑了付款方式：超出后 2 核约 $0.18/小时
- 忘记停 = 持续计时；codespace 默认 30 分钟无操作自动停止（可在 GitHub 设置里调整）

## 七、排查

| 现象 | 原因 / 处理 |
|---|---|
| 终端报 `postgres 未就绪` | `docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml logs postgres` |
| 终端报 `api 未就绪` | 同上查 `logs api`；常见是迁移没跑成功，可重跑 `bash .devcontainer/post-create.sh` |
| 页面能打开但数据全空 | 迁移没成功：`docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml run --rm --no-deps -w /app/apps/api api npx prisma migrate deploy` |
| 点了「AI 解析」提示未配置服务商 | 默认零成本档没有 Key，见第四节注入 |
| 链接打开 404 / 无法访问 | PORTS 面板里 8080 的 Visibility 还是 Private，右键改 Public |
| `演示账号未新建` | 二次执行脚本时账号已存在，属正常；要重置口令见第五节「完全重建」 |
| 出片慢 / 失败 | 2 核机器 FFmpeg 合成 6–15 秒视频约 30–90 秒；`container log` 有内存限制 1.5G，过长视频可能 OOM |

## 八、安全提示

- 公开链接 = 全网可访问：默认演示账号是 `operator`（可发起生成，会消耗真实 Key 的额度）；
  **不要默认注入高额 Key**，需要时临时注入、用完 `sync-secrets` 清空或停止 codespace
- 只要只读演示，把 `DEMO_ROLE` 改为 `viewer` 并 `down -v` 重建
- 链接只发给你信任的人；每次重建 codespace 都会换新地址和新口令
