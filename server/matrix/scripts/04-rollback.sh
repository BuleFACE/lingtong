#!/usr/bin/env bash
# 04-rollback.sh —— 回滚到上一修订版本（离线）。
# 默认对各工作负载执行 `kubectl rollout undo`，回退到上一个 ReplicaSet/修订。
# 用法:
#   ./04-rollback.sh                 # 回滚全部核心负载
#   ./04-rollback.sh synapse         # 仅回滚 synapse
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENVF="$ROOT/config/.env"
[ -f "$ENVF" ] && { set -a; . "$ENVF"; set +a; }
NAMESPACE="${NAMESPACE:-matrix}"
TARGET="${1:-all}"

undo_sts() { kubectl -n "$NAMESPACE" rollout undo "statefulset/$1"; }
undo_dep() { kubectl -n "$NAMESPACE" rollout undo "deployment/$1"; }

case "$TARGET" in
  synapse)
    undo_sts matrix-synapse
    ;;
  element)
    undo_dep matrix-element-web
    ;;
  postgres)
    undo_sts matrix-postgres
    ;;
  all)
    undo_sts matrix-postgres
    undo_sts matrix-synapse
    undo_dep matrix-element-web
    [ "${ADMIN_ENABLED:-true}" = "true" ] && undo_dep matrix-synapse-admin
    [ "${REDIS_ENABLED:-false}" = "true" ] && undo_sts matrix-redis
    [ "${COTURN_ENABLED:-false}" = "true" ] && undo_dep matrix-coturn
    ;;
  *)
    echo "未知目标: $TARGET（可选 synapse|element|postgres|all）" >&2; exit 1 ;;
esac

echo "[rollback] 等待回滚完成 ..."
kubectl -n "$NAMESPACE" rollout status statefulset/matrix-synapse --timeout=180s || true
kubectl -n "$NAMESPACE" rollout status deployment/matrix-element-web --timeout=180s || true
kubectl -n "$NAMESPACE" get pods -o wide
