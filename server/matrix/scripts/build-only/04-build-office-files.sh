#!/usr/bin/env bash
# 04-build-office-files.sh —— 构建「我的文件」服务镜像并归档为离线 tar.gz。
#
# 前提：已在本机执行过 01-load-images.sh（或手动导入 arm64 Synapse 镜像）。
# 该服务只用 Python 标准库，Dockerfile 是 COPY-only，可在 x86 构建机上直接复用
# arm64 基础镜像层产出 arm64 镜像，无需 QEMU / buildx / 联网。
#
# 用法: ./04-build-office-files.sh
# 产物: server/matrix/images/dsh-matrix-office-files-1.0.0-arm64.tar.gz
#       归档后把打印的 sha256 追加到 images/SHA256SUMS。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
BASE_IMAGE="${BASE_IMAGE:-dsh-matrix/synapse:1.166.0}"
TAG="${TAG:-dsh-matrix/office-files:1.0.0}"
TAR_NAME="${TAR_NAME:-dsh-matrix-office-files-1.0.0-arm64.tar.gz}"
OUT="$ROOT/server/matrix/images/$TAR_NAME"

echo "[build] 基础镜像: $BASE_IMAGE"
docker image inspect "$BASE_IMAGE" --format 'Arch={{.Architecture}} Os={{.Os}}' \
  | grep -q 'Arch=arm64' || {
    echo "错误: 基础镜像不是 arm64，请先导入 dsh-matrix/synapse:1.166.0" >&2
    exit 1
  }

echo "[build] docker build -> $TAG"
docker build --build-arg "BASE_IMAGE=$BASE_IMAGE" -t "$TAG" "$ROOT/server/office-files"

echo "[build] docker save | gzip -9 -> $OUT"
mkdir -p "$(dirname "$OUT")"
docker save "$TAG" | gzip -9 > "$OUT"

echo "[build] 完成，sha256:"
sha256sum "$OUT"
