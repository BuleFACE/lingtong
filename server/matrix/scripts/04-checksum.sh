#!/usr/bin/env bash
# 04-checksum.sh —— 为 images/ 下所有 .tar.gz 生成 sha256 清单 SHA256SUMS。
# 在 03-pull-and-save.sh / 品牌镜像 save 完成后执行。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/images"

shopt -s nullglob
tars=(*.tar.gz)
shopt -u nullglob
[ ${#tars[@]} -gt 0 ] || { echo "images/ 下无 .tar.gz" >&2; exit 1; }

sha256sum *.tar.gz > SHA256SUMS
echo "[checksum] 已生成 images/SHA256SUMS:"
cat SHA256SUMS
