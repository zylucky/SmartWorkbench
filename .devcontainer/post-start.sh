#!/usr/bin/env bash
# Codespaces 恢复运行（devcontainer postStartCommand 调用）
#
# codespace 停止后再打开，docker 容器是停着的；这里把编排拉起来并等就绪。
# 幂等：已经在跑时相当于空操作。
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [ ! -f .env.demo ]; then
  echo "[demo] 未找到 .env.demo，执行完整初始化…"
  exec bash .devcontainer/post-create.sh
fi

COMPOSE=(docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml)

echo "[demo] 启动容器…"
"${COMPOSE[@]}" up -d

echo "[demo] 等待服务就绪…"
for _ in $(seq 1 90); do
  if curl -fsS http://127.0.0.1:8080/api/v1/health/live >/dev/null 2>&1; then
    echo "[demo] ✓ 演示环境已就绪"
    exit 0
  fi
  sleep 2
done

echo "[demo] 服务启动中，可查看日志：${COMPOSE[*]} logs -f api" >&2
exit 0
