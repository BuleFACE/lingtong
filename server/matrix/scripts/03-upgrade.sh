#!/usr/bin/env bash
# 03-upgrade.sh —— 升级镜像版本（离线）。
# 流程: 先由 01-load-images.sh 导入新 tar；再按 .env 的 IMAGE_TAG_* 更新各工作负载并滚动重启。
# 用法: ./03-upgrade.sh [env文件]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENVF="$ROOT/config/.env"
[ -f "${1:-}" ] && ENVF="$1"
set -a; # shellcheck disable=SC1090
. "$ENVF"; set +a

P="${IMAGE_PREFIX:-dsh-matrix}"

echo "[upgrade] postgres -> $P/postgres:$IMAGE_TAG_POSTGRES"
kubectl -n "$NAMESPACE" set image statefulset/matrix-postgres \
  postgres="$P/postgres:$IMAGE_TAG_POSTGRES"

echo "[upgrade] synapse -> $P/synapse:$IMAGE_TAG_SYNAPSE"
kubectl -n "$NAMESPACE" set image statefulset/matrix-synapse \
  synapse="$P/synapse:$IMAGE_TAG_SYNAPSE"

echo "[upgrade] element-web -> $P/element-web-lingtong:$IMAGE_TAG_ELEMENT"
kubectl -n "$NAMESPACE" set image deployment/matrix-element-web \
  element-web="$P/element-web-lingtong:$IMAGE_TAG_ELEMENT"

if [ "${ADMIN_ENABLED:-true}" = "true" ]; then
  echo "[upgrade] synapse-admin -> $P/synapse-admin:$IMAGE_TAG_ADMIN"
  kubectl -n "$NAMESPACE" set image deployment/matrix-synapse-admin \
    synapse-admin="$P/synapse-admin:$IMAGE_TAG_ADMIN"
fi
if [ "${REDIS_ENABLED:-false}" = "true" ]; then
  echo "[upgrade] redis -> $P/redis:$IMAGE_TAG_REDIS"
  kubectl -n "$NAMESPACE" set image statefulset/matrix-redis \
    redis="$P/redis:$IMAGE_TAG_REDIS"
fi
if [ "${COTURN_ENABLED:-false}" = "true" ]; then
  echo "[upgrade] coturn -> $P/coturn:$IMAGE_TAG_COTURN"
  kubectl -n "$NAMESPACE" set image deployment/matrix-coturn \
    coturn="$P/coturn:$IMAGE_TAG_COTURN"
fi

echo "[upgrade] 等待滚动更新 ..."
kubectl -n "$NAMESPACE" rollout status statefulset/matrix-synapse --timeout=180s
kubectl -n "$NAMESPACE" rollout status deployment/matrix-element-web --timeout=180s
kubectl -n "$NAMESPACE" get pods -o wide
