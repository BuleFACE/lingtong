#!/usr/bin/env bash
# 03-pull-and-save.sh —— 【联网构建机执行】拉取 arm64 官方变体、重打内部 tag、save 成离线 .tar.gz。
# 不在生产内网运行；运行环境需能访问上游镜像仓库（或经内网镜像代理）。
# 用法: ./03-pull-and-save.sh
# 注意: docker pull --platform linux/arm64 只下载 arm64 层，不在 x86 上执行 arm64 二进制。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/images"
mkdir -p "$OUT"

# 格式: 上游镜像 | 内部镜像:tag | tar.gz 文件名
SPECS=(
  "ghcr.io/element-hq/synapse:latest|dsh-matrix/synapse:1.166.0|dsh-matrix-synapse-1.166.0-arm64.tar.gz"
  "postgres:16-alpine|dsh-matrix/postgres:16-alpine|dsh-matrix-postgres-16-alpine-arm64.tar.gz"
  "redis:7-alpine|dsh-matrix/redis:7-alpine|dsh-matrix-redis-7-alpine-arm64.tar.gz"
  "coturn/coturn:latest|dsh-matrix/coturn:latest|dsh-matrix-coturn-latest-arm64.tar.gz"
  "awesometechnologies/synapse-admin:latest|dsh-matrix/synapse-admin:latest|dsh-matrix-synapse-admin-latest-arm64.tar.gz"
)

for spec in "${SPECS[@]}"; do
  IFS='|' read -r SRC TAG TAR <<< "$spec"
  echo "[save] $SRC -> $TAG"
  docker pull --platform linux/arm64 "$SRC"
  docker tag "$SRC" "$TAG"
  arch="$(docker inspect "$TAG" --format '{{.Architecture}}')"
  [ "$arch" = "arm64" ] || { echo "错误: $TAG 架构=$arch，非 arm64" >&2; exit 1; }
  docker save "$TAG" | gzip -9 > "$OUT/$TAR"
  echo "  -> $TAR ($(du -h "$OUT/$TAR" | awk '{print $1}'))"
done

echo
echo "[save] 品牌化 Element Web（自研镜像）：先在 dockerfiles/element-web 目录构建，再归档："
echo "  docker buildx build --platform linux/arm64 -t dsh-matrix/element-web-lingtong:1.12.36 --load --provenance=false ."
echo "  docker inspect dsh-matrix/element-web-lingtong:1.12.36 --format 'Arch={{.Architecture}}'"
echo "  docker save dsh-matrix/element-web-lingtong:1.12.36 | gzip -9 > images/dsh-matrix-element-web-lingtong-1.12.36-arm64.tar.gz"

echo
echo "[save] 生成校验和: 见 04-checksum.sh"
