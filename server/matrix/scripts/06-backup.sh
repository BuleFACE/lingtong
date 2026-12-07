#!/usr/bin/env bash
# 06-backup.sh —— 备份：Postgres dump + Synapse 媒体/签名密钥/配置 + Element 站点配置。
# 备份落到本机 backups/<时间戳>/；先检查磁盘余量。只读源数据。
# 用法: ./06-backup.sh [env文件]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENVF="$ROOT/config/.env"
[ -f "${1:-}" ] && ENVF="$1"
[ -f "$ENVF" ] && { set -a; . "$ENVF"; set +a; }
NAMESPACE="${NAMESPACE:-matrix}"
POSTGRES_USER="${POSTGRES_USER:-synapse}"
POSTGRES_DB="${POSTGRES_DB:-synapse}"

TS="$(date +%F-%H%M)"
DEST="$ROOT/backups/$TS"
mkdir -p "$DEST"

echo "[backup] 目标目录: $DEST"
avail_kb=$(df -P "$ROOT" | awk 'NR==2{print $4}')
echo "[backup] 可用空间 ${avail_kb} KB"

echo "[backup] 1/3 PostgreSQL dump"
kubectl -n "$NAMESPACE" exec statefulset/matrix-postgres -- \
  pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > "$DEST/pg-dump.sql.gz"

echo "[backup] 2/3 Synapse 媒体目录 / 签名密钥 / 配置"
# media_store 与签名密钥在 PVC；单次打包，避免多段 gzip 拼接
kubectl -n "$NAMESPACE" exec statefulset/matrix-synapse -- \
  sh -c 'cd /data && tar czf - media_store *.signing.key 2>/dev/null' \
  > "$DEST/synapse-data.tgz" || echo "  警告: synapse-data 打包部分失败，检查上方日志"

echo "[backup] 3/3 Element / Admin 站点配置与 ConfigMap"
kubectl -n "$NAMESPACE" get configmap element-config -o yaml > "$DEST/element-config.yaml"
kubectl -n "$NAMESPACE" get configmap synapse-config -o yaml > "$DEST/synapse-config.yaml"

# 校验产物非空
for f in pg-dump.sql.gz synapse-data.tgz element-config.yaml synapse-config.yaml; do
  if [ ! -s "$DEST/$f" ]; then echo "  [WARN] $f 为空" >&2; fi
done

echo "[backup] 完成。清单:"
ls -lh "$DEST"
echo
echo "重要: 签名密钥 (*.signing.key) 丢失会导致房间状态校验失效，请与 pg-dump 分开妥善保管。"
