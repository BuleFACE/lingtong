#!/usr/bin/env bash
# 01-load-images.sh —— 离线导入镜像到 k3s containerd，并做静态校验。
# 用法: sudo ./01-load-images.sh [tar 目录]
# 前提: 镜像 .tar.gz 已随包放到 images/；目标机有 ctr（k3s 自带）或 docker。
# 说明: 包内为 .tar.gz。ctr images import 对 gzip 的支持随版本而异，本脚本统一
#       用 gunzip -c 解压成 tar 流后导入，不依赖 ctr/docker 直接解 gzip。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARDIR="${1:-$ROOT/images}"
NAMESPACE="${NAMESPACE:-k8s.io}"

log() { echo "[load] $*"; }

if [ ! -d "$TARDIR" ]; then
  echo "错误: 镜像目录不存在: $TARDIR" >&2; exit 1
fi

# 1) 校验 sha256（随包提供 SHA256SUMS，仅覆盖 .tar.gz）
if [ -f "$TARDIR/SHA256SUMS" ]; then
  log "校验 tar.gz 包 sha256 ..."
  # Windows 侧打包可能带 CRLF；sha256sum -c 会把 CR 当成文件名的一部分，先去掉
  ( cd "$TARDIR" && tr -d '\r' < SHA256SUMS | sha256sum -c - )
else
  log "未找到 SHA256SUMS，跳过摘要校验。"
fi

shopt -s nullglob
tars=("$TARDIR"/*.tar.gz)
shopt -u nullglob
if [ ${#tars[@]} -eq 0 ]; then
  echo "错误: $TARDIR 下没有 .tar.gz 镜像包" >&2; exit 1
fi

use_ctr=0
if command -v ctr >/dev/null 2>&1; then use_ctr=1; fi

for tar in "${tars[@]}"; do
  log "导入 $(basename "$tar")"
  if [ "$use_ctr" -eq 1 ]; then
    # 解压后经 stdin 导入；- 表示读标准输入
    gunzip -c "$tar" | sudo ctr -n "$NAMESPACE" images import -
  else
    gunzip -c "$tar" | docker load
  fi
done

# 1.1 归档内原始 tag 重打固定版本 tag（纯本地 retag，不联网）
retag() {
  local src_tag="$1" dst_tag="$2"
  if command -v ctr >/dev/null 2>&1; then
    if sudo ctr -n "$NAMESPACE" images list -q | grep -Fxq "$src_tag"; then
      sudo ctr -n "$NAMESPACE" images tag "$src_tag" "$dst_tag"
      log "retag $src_tag -> $dst_tag"
    fi
  elif command -v docker >/dev/null 2>&1; then
    if docker images -q "$src_tag" | grep -q .; then
      docker tag "$src_tag" "$dst_tag"
      log "retag $src_tag -> $dst_tag"
    fi
  fi
}
retag dsh-matrix/coturn:latest          dsh-matrix/coturn:4.19.2-r0
retag dsh-matrix/synapse-admin:latest   dsh-matrix/synapse-admin:0.11.4
# OnlyOffice 镜像来自 172.28.0.245（docker save onlyoffice:9.3）；
# 归档内 tag 随 docker/ctr 版本可能是 onlyoffice:9.3 或 docker.io/library/onlyoffice:9.3
retag onlyoffice:9.3                    dsh-matrix/onlyoffice:9.3
retag docker.io/library/onlyoffice:9.3  dsh-matrix/onlyoffice:9.3

# 2) 静态校验：列出已导入的 dsh-matrix 镜像
echo
log "===== 已导入镜像（dsh-matrix/*）====="
if [ "$use_ctr" -eq 1 ]; then
  sudo ctr -n "$NAMESPACE" images list | grep -E 'dsh-matrix/' || echo "未发现 dsh-matrix 镜像"
else
  docker images | grep -E 'dsh-matrix/' || echo "未发现 dsh-matrix 镜像"
fi

# 3) 可选架构复核：有 skopeo 时打印 arm64；无则跳过（不伪造结果）
if command -v skopeo >/dev/null 2>&1; then
  echo
  log "===== skopeo 架构复核 ====="
  for img in $(sudo ctr -n "$NAMESPACE" images list -q | grep dsh-matrix/); do
    skopeo inspect "docker-daemon:$img" --override-arch arm64 2>/dev/null \
      | grep -E 'Architecture|Os|Name' || echo "skopeo 未能解析 $img"
  done
else
  echo "提示: 未安装 skopeo，跳过架构复核；归档内 config 已复核 Arch=arm64（见 images/arch-evidence.txt）。"
fi
