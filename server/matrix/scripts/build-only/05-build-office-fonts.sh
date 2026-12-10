#!/usr/bin/env bash
# 05-build-office-fonts.sh —— 构建 OnlyOffice 中文字体镜像并归档为离线 tar.gz。
#
# 字体文件放在 server/office-fonts/fonts/（取自 172.28.0.245 的 core-fonts/，98MB）。
# 该镜像只做 COPY，可复用已导入的 arm64 Synapse 基础镜像离线构建，无需 QEMU/联网。
#
# 用法: ./05-build-office-fonts.sh
# 产物: server/matrix/images/dsh-matrix-office-fonts-1.0.0-arm64.tar.gz
#       归档后把打印的 sha256 追加到部署机 images/SHA256SUMS（随构建机变化，仓库不固化）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
BASE_IMAGE="${BASE_IMAGE:-dsh-matrix/synapse:1.166.0}"
TAG="${TAG:-dsh-matrix/office-fonts:1.0.0}"
TAR_NAME="${TAR_NAME:-dsh-matrix-office-fonts-1.0.0-arm64.tar.gz}"
FONT_DIR="$ROOT/server/office-fonts/fonts"
OUT="$ROOT/server/matrix/images/$TAR_NAME"

[ -d "$FONT_DIR" ] || { echo "错误: 字体目录不存在: $FONT_DIR" >&2; exit 1; }
font_count=$(find "$FONT_DIR" -type f \( -name '*.ttf' -o -name '*.otf' -o -name '*.ttc' \) | wc -l)
[ "$font_count" -ge 18 ] || {
  echo "错误: 字体文件数量异常（$font_count），期望 18 个以上" >&2
  exit 1
}

echo "[build] 基础镜像: $BASE_IMAGE ；字体文件: $font_count 个"
docker image inspect "$BASE_IMAGE" --format 'Arch={{.Architecture}} Os={{.Os}}' \
  | grep -q 'Arch=arm64' || {
    echo "错误: 基础镜像不是 arm64，请先导入 dsh-matrix/synapse:1.166.0" >&2
    exit 1
  }

echo "[build] docker build -> $TAG"
docker build --build-arg "BASE_IMAGE=$BASE_IMAGE" -t "$TAG" "$ROOT/server/office-fonts"

echo "[build] docker save | gzip -9 -> $OUT"
mkdir -p "$(dirname "$OUT")"
docker save "$TAG" | gzip -9 > "$OUT"

echo "[build] 完成，sha256:"
sha256sum "$OUT"
