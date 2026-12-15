#!/usr/bin/env bash
# 把 Codespaces Secrets 注入的 API Key 同步进 .env.demo，并重启 api 生效
#
# 用法：在 GitHub 仓库 Settings → Secrets and variables → Codespaces 配好密钥后，
#       在 codespace 终端执行：bash .devcontainer/sync-secrets.sh
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

[ -f .env.demo ] || { echo "请先运行：bash .devcontainer/post-create.sh"; exit 1; }

CHANGED=0
sync_one() {
  local k="$1" v="${!1:-}"
  [ -z "$v" ] && return 0
  if grep -q "^${k}=" .env.demo; then
    # 用 | 作分隔符；密钥通常是字母数字，不含 |
    sed -i "s|^${k}=.*|${k}=${v}|" .env.demo
  else
    echo "${k}=${v}" >> .env.demo
  fi
  CHANGED=1
}

for k in \
  REDFOX_API_KEY \
  LLM_BASE_URL LLM_API_KEY LLM_MODEL \
  TTS_BASE_URL TTS_API_KEY TTS_APPID \
  VIDEO_BASE_URL VIDEO_API_KEY VIDEO_MODEL \
  STORAGE_ENDPOINT STORAGE_BUCKET STORAGE_ACCESS_KEY STORAGE_SECRET_KEY STORAGE_REGION; do
  sync_one "$k"
done

if [ "$CHANGED" = "1" ]; then
  docker compose --env-file .env.demo -f deploy/docker-compose.demo.yml up -d api
  echo "✓ 已写入 .env.demo 并重启 api（稍等十几秒生效）"
else
  echo "· 当前环境没有可同步的 Key。请先在仓库 Settings → Codespaces secrets 配置，再重新打开本终端。"
fi
