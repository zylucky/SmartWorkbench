#!/usr/bin/env bash
#
# 智能工作台 —— Linux 服务器一键部署脚本
#
# 适用：阿里云 ECS / 腾讯云 CVM / 其他 Linux 主机
# 依赖：Docker + Docker Compose v2 + curl
#
# 用法：
#   ./scripts/deploy.sh init      # 首次部署（生成配置、拉镜像、起服务、初始化库）
#   ./scripts/deploy.sh start     # 启动
#   ./scripts/deploy.sh stop      # 停止
#   ./scripts/deploy.sh restart   # 重启
#   ./scripts/deploy.sh update    # 拉新代码 + 重建镜像 + 滚动重启
#   ./scripts/deploy.sh backup    # 备份数据库
#   ./scripts/deploy.sh restore   # 从备份恢复（restore <文件名>）
#   ./scripts/deploy.sh status    # 查看状态
#   ./scripts/deploy.sh logs      # 跟踪日志
#
# 配置：项目根目录的 .env.production（模板见 deploy/.env.production.example）

set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

COMPOSE_FILE="deploy/docker-compose.prod.yml"
ENV_FILE=".env.production"
IMAGE_TAG="${IMAGE_TAG:-latest}"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
info()  { echo -e "${GREEN}[INFO]${NC} $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*" >&2; }

# ─────────────────────────── 前置检查 ───────────────────────────

check_env() {
  if [ ! -f "$ENV_FILE" ]; then
    error "缺少 $ENV_FILE"
    echo "  先执行：cp deploy/.env.production.example $ENV_FILE，然后填写真实值"
    exit 1
  fi
  # 权限收紧：文件里有主密钥与数据库口令
  chmod 600 "$ENV_FILE"

  # 必填项检查
  local missing=0
  for key in PROVIDER_MASTER_KEY POSTGRES_PASSWORD REDIS_PASSWORD; do
    if ! grep -qE "^${key}=.+" "$ENV_FILE"; then
      error "$ENV_FILE 中缺少 $key"
      missing=1
    fi
  done
  if [ "$missing" -ne 0 ]; then
    error "请补齐上面的必填项后重试"
    exit 1
  fi

  # 主密钥必须是 32 字节 base64，否则 SecretStore 启动即报错
  local key
  key=$(grep -E '^PROVIDER_MASTER_KEY=' "$ENV_FILE" | cut -d= -f2-)
  local len
  len=$(node -e "console.log(Buffer.from(process.argv[1], 'base64').length)" "$key" 2>/dev/null || echo 0)
  if [ "$len" != "32" ]; then
    error "PROVIDER_MASTER_KEY 必须是 base64 编码的 32 字节密钥（当前解码后 ${len} 字节）"
    echo "  生成：node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\""
    exit 1
  fi
}

check_docker() {
  command -v docker >/dev/null 2>&1 || { error "未安装 Docker"; exit 1; }
  docker compose version >/dev/null 2>&1 || { error "需要 Docker Compose v2（docker compose）"; exit 1; }
  docker info >/dev/null 2>&1 || { error "Docker daemon 未运行（systemctl start docker）"; exit 1; }
}

compose() {
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
}

# ─────────────────────────── 各项操作 ───────────────────────────

cmd_init() {
  check_docker
  check_env
  info "拉取基础镜像"
  compose pull postgres redis || warn "基础镜像拉取失败，将使用本地已有镜像"

  info "构建应用镜像（首次较慢）"
  compose build

  info "启动服务"
  compose up -d

  info "等待数据库就绪"
  local i=0
  until compose exec -T postgres pg_isready -U "${POSTGRES_USER:-shuzi}" -d "${POSTGRES_DB:-shuzi}" >/dev/null 2>&1; do
    i=$((i+1))
    [ "$i" -gt 30 ] && { error "数据库 60 秒内未就绪"; compose logs --tail=50 postgres; exit 1; }
    sleep 2
  done

  info "初始化数据库结构"
  compose exec -T -w /app/apps/api api npx prisma migrate deploy \
    || { error "数据库迁移失败"; compose logs --tail=50 api; exit 1; }

  info "写入种子数据"
  # 用编译好的 seed.js，而不是 `prisma db seed`：
  #  - `prisma db seed` 会 spawn `tsx prisma/seed.ts`，那个子进程的 PATH 里
  #    没有 node_modules/.bin，结果是去网上现装一个 tsx，然后失败
  #  - 运行镜像不带 tsx（它在 devDependencies 里），所以直接跑编译产物
  compose exec -T api sh -c "cd /app/apps/api && node prisma/seed.js" \
    || warn "种子数据写入失败（可稍后手动执行）"

  info "完成。访问：http://<服务器IP>:${WEB_PORT:-8080}"
  info "建议：把 80/443 交给宿主机 Nginx 或云厂商 ALB 做 HTTPS（见 docs/deployment.md）"
}

cmd_start()  { check_docker; compose up -d; }
cmd_stop()   { check_docker; compose down; }
cmd_restart(){ check_docker; compose restart; }
cmd_logs()   { check_docker; compose logs -f --tail=100; }

cmd_update() {
  check_docker
  check_env
  info "拉取最新代码"
  git pull --ff-only || { error "git pull 失败（本地有未提交改动？）"; exit 1; }

  info "重新构建镜像（tag=${IMAGE_TAG}）"
  compose build

  info "应用数据库迁移"
  compose up -d
  compose exec -T -w /app/apps/api api npx prisma migrate deploy || warn "迁移失败，请手动检查"

  info "重启服务"
  compose up -d --force-recreate
  info "完成"
}

cmd_status() {
  check_docker
  compose ps
  echo
  info "健康检查："
  compose exec -T api node -e \
    "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>r.text()).then(t=>console.log(' ',t)).catch(e=>console.log(' 不可达:',e.message))" \
    || warn "健康检查失败"
}

cmd_backup() {
  check_docker
  local dir backup keep ts
  dir=$(grep -E '^BACKUP_DIR=' "$ENV_FILE" | cut -d= -f2- || true)
  dir=${dir:-/var/backups/shuzi}
  keep=$(grep -E '^BACKUP_KEEP=' "$ENV_FILE" | cut -d= -f2- || true)
  keep=${keep:-7}
  ts=$(date +%Y%m%d-%H%M%S)

  mkdir -p "$dir"
  backup="$dir/shuzi-$ts.dump"
  info "备份数据库 → $backup"
  compose exec -T postgres pg_dump -U "${POSTGRES_USER:-shuzi}" -d "${POSTGRES_DB:-shuzi}" \
    > "$backup"
  gzip "$backup"

  info "清理 $keep 天前的旧备份"
  ls -1t "$dir"/shuzi-*.dump.gz 2>/dev/null | tail -n "+$((keep+1))" | xargs -r rm -f
  info "完成"
}

cmd_restore() {
  local file="${1:-}"
  [ -z "$file" ] && { error "用法：deploy.sh restore <备份文件>"; exit 1; }
  [ -f "$file" ] || { error "找不到备份文件：$file"; exit 1; }
  check_docker

  warn "这会覆盖当前数据库。确认请输入 yes："
  read -r ans
  [ "$ans" = "yes" ] || { info "已取消"; exit 0; }

  info "恢复中…"
  gunzip -c "$file" | compose exec -T postgres psql -U "${POSTGRES_USER:-shuzi}" -d "${POSTGRES_DB:-shuzi}"
  info "完成"
}

case "${1:-}" in
  init)    cmd_init ;;
  start)   cmd_start ;;
  stop)    cmd_stop ;;
  restart) cmd_restart ;;
  update)  cmd_update ;;
  backup)  cmd_backup ;;
  restore) cmd_restore "${2:-}" ;;
  status)  cmd_status ;;
  logs)    cmd_logs ;;
  *)
    echo "用法：$0 {init|start|stop|restart|update|backup|restore|status|logs}"
    echo
    echo "  init      首次部署（生成配置 → 构建 → 启动 → 初始化数据库）"
    echo "  update    拉代码 → 重建 → 迁移 → 重启"
    echo "  backup    备份数据库到 BACKUP_DIR"
    exit 1
    ;;
esac
