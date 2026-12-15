#!/usr/bin/env bash
# Codespaces 演示环境初始化（devcontainer postCreateCommand 调用）
#
# 做五件事（幂等，可重复执行）：
#   1. 生成 .env.demo：所有口令 / 主密钥随机（不入库）
#   2. 构建镜像 → 先只起 postgres/redis
#   3. 跑数据库迁移 + 能力路由种子
#   4. 起 api/web（web 映射 8080，外部只能看到这一个端口）
#   5. 建演示账号并打印访问地址
#
# 手动重跑：bash .devcontainer/post-create.sh
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

COMPOSE=(docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml)

log() { printf '\n\033[1;36m[demo] %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31m[demo] %s\033[0m\n' "$*" >&2; exit 1; }

# /dev/urandom 代替 openssl：基础镜像里一定有 coreutils
rand_hex() { head -c "${1:-16}" /dev/urandom | od -An -tx1 | tr -d ' \n'; }
rand_b64() { head -c 32 /dev/urandom | base64 | tr -d '\n' | tr -d '='; }

# ── 1. 生成 .env.demo ────────────────────────────────────────────
if [ ! -f .env.demo ]; then
  log "生成 .env.demo（口令与主密钥随机，已加入 .gitignore）"
  cat > .env.demo <<EOF
# 由 .devcontainer/post-create.sh 自动生成，请勿提交到仓库
WEB_PORT=8080
POSTGRES_USER=shuzi
POSTGRES_PASSWORD=$(rand_hex 16)
POSTGRES_DB=shuzi
REDIS_PASSWORD=$(rand_hex 16)
PROVIDER_MASTER_KEY=$(rand_b64)
SUPER_ADMIN_USERNAME=admin
SUPER_ADMIN_PASSWORD=$(rand_hex 8)
SESSION_IDLE_MINUTES=240
SESSION_TTL_HOURS=12
DEMO_USERNAME=demo
DEMO_PASSWORD=$(rand_hex 6)
DEMO_ROLE=${DEMO_ROLE:-operator}
# 构建源（Codespaces 走默认源即可）
APT_MIRROR=${APT_MIRROR:-deb.debian.org}
NPM_REGISTRY=${NPM_REGISTRY:-https://registry.npmjs.org}
PRISMA_ENGINES_MIRROR=${PRISMA_ENGINES_MIRROR:-https://binaries.prisma.sh}
# 真实服务商 Key：配置 Codespaces Secrets 后运行 bash .devcontainer/sync-secrets.sh 写入
REDFOX_API_KEY=${REDFOX_API_KEY:-}
LLM_BASE_URL=${LLM_BASE_URL:-}
LLM_API_KEY=${LLM_API_KEY:-}
LLM_MODEL=${LLM_MODEL:-}
TTS_BASE_URL=${TTS_BASE_URL:-}
TTS_API_KEY=${TTS_API_KEY:-}
TTS_APPID=${TTS_APPID:-}
VIDEO_BASE_URL=${VIDEO_BASE_URL:-}
VIDEO_API_KEY=${VIDEO_API_KEY:-}
VIDEO_MODEL=${VIDEO_MODEL:-}
STORAGE_ENDPOINT=${STORAGE_ENDPOINT:-}
STORAGE_BUCKET=${STORAGE_BUCKET:-}
STORAGE_ACCESS_KEY=${STORAGE_ACCESS_KEY:-}
STORAGE_SECRET_KEY=${STORAGE_SECRET_KEY:-}
STORAGE_REGION=${STORAGE_REGION:-}
EOF
  chmod 600 .env.demo
else
  log "使用已有 .env.demo（如需重置口令：rm .env.demo 后重跑本脚本）"
fi

# ── 2. 构建镜像 ─────────────────────────────────────────────────
log "构建镜像（首次约 5–8 分钟，之后走缓存）…"
"${COMPOSE[@]}" build

log "先起 postgres / redis…"
"${COMPOSE[@]}" up -d postgres redis

log "等待数据库就绪…"
READY=0
for _ in $(seq 1 60); do
  if "${COMPOSE[@]}" exec -T postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 2
done
[ "$READY" = "1" ] || die "postgres 60 秒内未就绪，查看：${COMPOSE[*]} logs postgres"

# ── 3. 迁移 + 种子 ──────────────────────────────────────────────
# 必须先迁移再起 api：api 启动时会同步菜单/角色并创建超管，表不存在会崩溃重启
log "执行数据库迁移…"
"${COMPOSE[@]}" run --rm --no-deps -w /app/apps/api api npx prisma migrate deploy

log "写入默认能力路由（seed）…"
"${COMPOSE[@]}" run --rm --no-deps api sh -c 'cd /app/apps/api && node prisma/seed.js'

# ── 4. 起 api / web ─────────────────────────────────────────────
log "启动 api / web…"
"${COMPOSE[@]}" up -d

log "等待服务就绪（最长 4 分钟）…"
READY=0
for _ in $(seq 1 120); do
  if curl -fsS http://127.0.0.1:8080/api/v1/health/live >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 2
done
[ "$READY" = "1" ] || die "api 未就绪，查看：${COMPOSE[*]} logs api"

# ── 5. 建演示账号（走管理端接口，不碰密码哈希实现）────────────────
log "创建演示账号…"
"${COMPOSE[@]}" exec -T api node - <<'NODE'
(async () => {
  const base = 'http://127.0.0.1:3000/api/v1';
  const adminUser = process.env.SUPER_ADMIN_USERNAME;
  const adminPass = process.env.SUPER_ADMIN_PASSWORD;
  const demoUser = process.env.DEMO_USERNAME || 'demo';
  const demoPass = process.env.DEMO_PASSWORD || '';
  const roleCode = process.env.DEMO_ROLE || 'operator';

  const parse = async (r) => {
    const t = await r.text();
    try { return JSON.parse(t); } catch { return t; }
  };

  const login = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: adminUser, password: adminPass }),
  });
  if (!login.ok) throw new Error('超管登录失败 ' + login.status + ' ' + JSON.stringify(await parse(login)));
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

  const rolesRes = await fetch(base + '/roles', { headers: { cookie } });
  const rolesJson = await parse(rolesRes);
  const roles = Array.isArray(rolesJson) ? rolesJson : (rolesJson.items || rolesJson.data || []);
  const role = roles.find((r) => r.code === roleCode) || roles.find((r) => r.code === 'operator') || roles[0];
  if (!role) throw new Error('未找到角色：' + roleCode);

  const createRes = await fetch(base + '/users', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      username: demoUser,
      displayName: '演示账号',
      password: demoPass,
      roleIds: [role.id],
      mustChangePassword: false,
    }),
  });
  if (createRes.ok) {
    console.log('  ✓ 已创建演示账号 ' + demoUser + '（角色 ' + role.code + '）');
  } else {
    console.log('  · 演示账号未新建（通常为已存在，不影响演示）：HTTP ' + createRes.status + ' ' + JSON.stringify(await parse(createRes)));
  }
})().catch((e) => {
  console.error('创建演示账号失败：' + e.message);
  process.exit(1);
});
NODE

# ── 6. 打印入口 ────────────────────────────────────────────────
get_env() { grep -E "^$1=" .env.demo | head -1 | cut -d= -f2-; }
DEMO_USER="$(get_env DEMO_USERNAME)"
DEMO_PASS="$(get_env DEMO_PASSWORD)"
DEMO_ROLE="$(get_env DEMO_ROLE)"
if [ -n "${CODESPACE_NAME:-}" ] && [ -n "${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}" ]; then
  URL="https://${CODESPACE_NAME}-8080.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}/"
else
  URL="http://localhost:8080/"
fi

# 尽力自动把 8080 设为 Public；失败就提示手动（PORTS 面板右键 → Port Visibility → Public）
if [ -n "${CODESPACE_NAME:-}" ] && command -v gh >/dev/null 2>&1; then
  gh codespace ports visibility 8080:public -c "$CODESPACE_NAME" >/dev/null 2>&1 || true
fi

cat <<EOF

────────────────────────────────────────────────────────────
  ✓ 演示环境已就绪
────────────────────────────────────────────────────────────
  访问地址   ${URL}
  演示账号   ${DEMO_USER} / ${DEMO_PASS}    （角色：${DEMO_ROLE}）
  超管账号   见 .env.demo（文件内 SUPER_ADMIN_USERNAME / PASSWORD）
  外部访问   请确认 PORTS 面板里 8080 为 Public（右键 → Port Visibility）
────────────────────────────────────────────────────────────
  停止计费   docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml stop
  查看日志   docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml logs -f api
  重置数据   docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml down -v
────────────────────────────────────────────────────────────
EOF
