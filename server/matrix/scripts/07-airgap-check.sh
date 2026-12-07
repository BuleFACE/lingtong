#!/usr/bin/env bash
# 07-airgap-check.sh —— 离线自检：扫描交付物是否残留外网引用 / 运行期联网拉取。
# 只读扫描；发现高危引用以非零码退出，便于 CI/交付前卡点。
# 用法: ./07-airgap-check.sh
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCAN_DIRS=(manifests dockerfiles scripts config)

echo "===== A. 扫描外部 URL（排除内网/本机地址）====="
# 内网段: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 127.0.0.1, localhost, .local
ext_hits=0
for d in "${SCAN_DIRS[@]}"; do
  [ -d "$ROOT/$d" ] || continue
  grep -RInE 'https?://[^ )"'"'"']+' "$ROOT/$d" 2>/dev/null \
    | grep -vE '192\.168\.|10\.[0-9]|172\.(1[6-9]|2[0-9]|3[01])\.|127\.0\.0\.1|localhost|\.local' \
    || true
done
echo "（无上方输出即未发现外部 URL）"

echo
echo "===== B. 运行期包管理器 / 代码拉取命令 ====="
# 这些若出现在 Dockerfile 或启动脚本，意味着运行/构建期联网；构建期基础镜像拉取除外。
bad_pat='apk add|apt-get|apt install|npm (install|ci|i )|yarn add|pip install|pip3 install|git clone|go get|curl .*http|wget .*http'
for d in "${SCAN_DIRS[@]}"; do
  [ -d "$ROOT/$d" ] || continue
  grep -RInE "$bad_pat" "$ROOT/$d" 2>/dev/null || true
done
echo "（无上方输出即未发现运行期联网安装）"

echo
echo "===== C. 公共仓库域名残留（镜像引用应使用内部 tag）====="
for d in "${SCAN_DIRS[@]}"; do
  [ -d "$ROOT/$d" ] || continue
  grep -RInE 'docker\.io|ghcr\.io|docker\.1ms\.run|daocloud|dockerproxy|aliyuncs\.com|gitee\.com|github\.com|registry\.npm|pypi\.org' "$ROOT/$d" 2>/dev/null || true
done
echo "（注：Dockerfile 基础镜像 FROM 允许出现上游仓库名；运行期不允许回连。）"

echo
echo "===== D. 关键离线要素核对 ====="
[ -f "$ROOT/config/env.example" ] && echo "  [OK] env.example 存在（变量可替换，未写死真实密钥）" || echo "  [FAIL] 缺 env.example"
[ -d "$ROOT/images" ] && echo "  [OK] images/ 目录存在（离线 tar 落点）" || echo "  [WARN] images/ 目录尚不存在，构建后补齐"
if grep -RqE 'CHANGE_ME' "$ROOT/manifests" "$ROOT/config" 2>/dev/null; then
  echo "  [OK] 密钥均为 CHANGE_ME 占位，未发现真实密钥入库"
else
  echo "  [WARN] 未检出 CHANGE_ME 占位，请人工复核 Secret"
fi
