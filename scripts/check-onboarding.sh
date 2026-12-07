#!/usr/bin/env bash
# 令通仓库拉取后的只读自检（Linux / Git Bash）。
# 用法:
#   bash scripts/check-onboarding.sh \
#     --expected-host 192.168.11.37 \
#     --expected-server-name 192.168.11.37
#   bash scripts/check-onboarding.sh --full   # 额外校验镜像 SHA256
set -u

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXPECTED_HOST=""
EXPECTED_SERVER_NAME=""
FULL=0

while [ $# -gt 0 ]; do
  case "$1" in
    --expected-host) EXPECTED_HOST="${2:-}"; shift 2 ;;
    --expected-server-name) EXPECTED_SERVER_NAME="${2:-}"; shift 2 ;;
    --full) FULL=1; shift ;;
    -h|--help)
      grep '^#' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      exit 2
      ;;
  esac
done

PASS=0
WARN=0
FAIL=0

pass() { printf '[PASS] %s\n' "$1"; PASS=$((PASS + 1)); }
warn() { printf '[WARN] %s\n' "$1"; WARN=$((WARN + 1)); }
fail() { printf '[FAIL] %s\n' "$1"; FAIL=$((FAIL + 1)); }

check_file() {
  if [ -f "$REPO_ROOT/$1" ]; then pass "存在 $1"; else fail "缺少 $1"; fi
}
check_dir() {
  if [ -d "$REPO_ROOT/$1" ]; then pass "存在 $1/"; else fail "缺少 $1/"; fi
}

env_get() {
  local key="$1" line value
  [ -f "$ENV_FILE" ] || return 0
  line="$(grep -E "^[[:space:]]*${key}[[:space:]]*=" "$ENV_FILE" | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  value="${line#*=}"
  value="${value%$'\r'}"
  value="${value%\"}"; value="${value#\"}"
  value="${value%\'}"; value="${value#\'}"
  printf '%s' "$value"
}

url_host() {
  printf '%s' "$1" | sed -E 's#^[a-z]+://##; s#[:/].*$##'
}

echo
echo "令通仓库接手自检（只读）"
echo "仓库: $REPO_ROOT"
echo

if [ ! -d "$REPO_ROOT" ]; then
  fail "仓库目录不存在: $REPO_ROOT"
  echo
  echo "PASS=$PASS WARN=$WARN FAIL=$FAIL"
  exit 1
fi

echo "== 1. 目录结构 =="
for rel in \
  README.md \
  VERSION.lock \
  docs/DEPLOYMENT.md \
  docs/HTTPS.md \
  docs/SOURCE-INVENTORY.md \
  server/matrix/config/env.example \
  server/matrix/scripts/02-deploy.sh \
  server/matrix/scripts/05-healthcheck.sh \
  server/matrix/dockerfiles/element-web/Dockerfile \
  server/matrix/dockerfiles/element-web/context/branding/branding.css \
  server/matrix/dockerfiles/element-web/context/branding/patch.js \
  client/element-shell/package.json \
  client/element-shell/src/main/config.js \
  client/element-shell/src/preload/index.js \
  installer/formal-installer/build/installer-formal.iss
do
  check_file "$rel"
done
for rel in server/matrix/manifests server/matrix/images client/element-shell/src; do
  check_dir "$rel"
done

echo
echo "== 2. Git 状态 =="
if ! command -v git >/dev/null 2>&1; then
  fail "未找到 git"
else
  if [ -d "$REPO_ROOT/.git" ]; then pass ".git 存在"; else fail "不是 Git 仓库（缺少 .git）"; fi

  remote="$(git -C "$REPO_ROOT" remote -v 2>/dev/null || true)"
  if [ -n "$remote" ]; then
    pass "已配置 remote"
    printf '%s\n' "$remote" | sed 's/^/       /'
  else
    warn "没有 remote；只能本地提交，或用 bundle 离线克隆"
  fi

  status="$(git -C "$REPO_ROOT" status --porcelain 2>/dev/null || true)"
  if [ -n "$status" ]; then
    warn "工作区有未提交改动（$(printf '%s\n' "$status" | wc -l | tr -d ' ') 项）"
  else
    pass "工作区干净"
  fi

  tracked="$(git -C "$REPO_ROOT" ls-files 2>/dev/null || true)"
  forbidden="$(printf '%s\n' "$tracked" | grep -E '(^|/)\.env$|(^|/)certs/|\.tar\.gz$|\.exe$|\.7z$|(^|/)node_modules/|(^|/)app-build/stage/' || true)"
  if [ -n "$forbidden" ]; then
    fail "Git 跟踪了敏感或大文件: $(printf '%s' "$forbidden" | tr '\n' ' ')"
  else
    pass "没有跟踪 .env/certs/镜像/exe/7z/node_modules/stage"
  fi
fi

echo
echo "== 3. 服务端部署材料 =="
IMAGE_DIR="$REPO_ROOT/server/matrix/images"
if [ -d "$IMAGE_DIR" ]; then
  count="$(find "$IMAGE_DIR" -maxdepth 1 -type f -name '*.tar.gz' | wc -l | tr -d ' ')"
  if [ "$count" -ge 6 ]; then
    pass "镜像 tar.gz 数量: $count"
  else
    warn "镜像 tar.gz 只有 $count 个，部署需要 6 个（从离线包带入 images/）"
  fi

  if [ -f "$IMAGE_DIR/SHA256SUMS" ]; then
    pass "存在 images/SHA256SUMS"
    missing=""
    while read -r hash name; do
      [ -n "${name:-}" ] || continue
      name="${name%$'\r'}"
      name="${name#\*}"
      if [ ! -f "$IMAGE_DIR/$name" ]; then
        missing="$missing $name"
      fi
    done < "$IMAGE_DIR/SHA256SUMS"
    if [ -n "$missing" ]; then
      warn "SHA256SUMS 引用但当前不存在:$missing"
    else
      pass "SHA256SUMS 引用的文件都存在"
    fi
    if [ "$FULL" -eq 1 ]; then
      if (cd "$IMAGE_DIR" && sha256sum -c SHA256SUMS); then
        pass "SHA256SUMS 校验通过"
      else
        fail "SHA256SUMS 校验失败"
      fi
    fi
  else
    warn "缺少 images/SHA256SUMS"
  fi
else
  fail "缺少 server/matrix/images/"
fi

ENV_FILE="$REPO_ROOT/server/matrix/config/.env"
if [ -f "$ENV_FILE" ]; then
  pass "存在 config/.env"
  for key in SERVER_NAME HOMESERVER_URL ELEMENT_URL INGRESS_HOST; do
    value="$(env_get "$key")"
    if [ -z "$value" ]; then
      fail ".env 缺少 $key"
    elif printf '%s' "$value" | grep -q 'CHANGE_ME'; then
      fail ".env 的 $key 仍是 CHANGE_ME"
    else
      pass ".env $key=$value"
    fi
  done
  env_host="$(env_get INGRESS_HOST)"
  env_server_name="$(env_get SERVER_NAME)"
  if [ -n "$EXPECTED_HOST" ] && [ -n "$env_host" ] && [ "$env_host" != "$EXPECTED_HOST" ]; then
    warn "INGRESS_HOST=$env_host，与期望 $EXPECTED_HOST 不一致"
  fi
  if [ -n "$EXPECTED_SERVER_NAME" ] && [ -n "$env_server_name" ] && [ "$env_server_name" != "$EXPECTED_SERVER_NAME" ]; then
    warn "SERVER_NAME=$env_server_name，与期望 $EXPECTED_SERVER_NAME 不一致（建号后不可改）"
  fi
else
  warn "没有 config/.env；部署前执行 cp config/env.example config/.env 并填值"
fi

for tool in kubectl k3s ctr openssl; do
  if command -v "$tool" >/dev/null 2>&1; then
    pass "找到 $tool"
  else
    warn "未找到 $tool（Linux 部署机才需要）"
  fi
done

echo
echo "== 4. 客户端开发材料 =="
CLIENT_DIR="$REPO_ROOT/client/element-shell"
CONFIG_PATH="$CLIENT_DIR/src/main/config.js"
ELEMENT_CONFIG_PATH="$CLIENT_DIR/assets/element-config.json"
CLIENT_ELEMENT_URL=""
CLIENT_HOME_URL=""
JSON_BASE_URL=""
JSON_SERVER_NAME=""

if [ -f "$CONFIG_PATH" ]; then
  CLIENT_ELEMENT_URL="$(grep -E "ELEMENT_URL.*'http" "$CONFIG_PATH" | head -n 1 | sed -E "s/.*'(http[^']+)'.*/\1/" || true)"
  CLIENT_HOME_URL="$(grep -E "HOMESERVER_URL.*'http" "$CONFIG_PATH" | head -n 1 | sed -E "s/.*'(http[^']+)'.*/\1/" || true)"
  [ -n "$CLIENT_ELEMENT_URL" ] && pass "config.js ELEMENT_URL=$CLIENT_ELEMENT_URL" || warn "config.js 未解析到 ELEMENT_URL"
  [ -n "$CLIENT_HOME_URL" ] && pass "config.js HOMESERVER_URL=$CLIENT_HOME_URL" || warn "config.js 未解析到 HOMESERVER_URL"
fi

if [ -f "$ELEMENT_CONFIG_PATH" ]; then
  JSON_BASE_URL="$(grep -E '"base_url"' "$ELEMENT_CONFIG_PATH" | head -n 1 | sed -E 's/.*"base_url"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true)"
  JSON_SERVER_NAME="$(grep -E '"server_name"' "$ELEMENT_CONFIG_PATH" | head -n 1 | sed -E 's/.*"server_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true)"
  [ -n "$JSON_BASE_URL" ] && pass "element-config.json base_url=$JSON_BASE_URL" || warn "element-config.json 缺少 base_url"
  [ -n "$JSON_SERVER_NAME" ] && pass "element-config.json server_name=$JSON_SERVER_NAME" || warn "element-config.json 缺少 server_name"
fi

if [ -n "$EXPECTED_HOST" ]; then
  for url in "$CLIENT_ELEMENT_URL" "$CLIENT_HOME_URL" "$JSON_BASE_URL"; do
    [ -n "$url" ] || continue
    h="$(url_host "$url")"
    if [ -n "$h" ] && [ "$h" != "$EXPECTED_HOST" ]; then
      warn "客户端地址 $url 的 host=$h，与期望 $EXPECTED_HOST 不一致"
    fi
  done
fi
if [ -n "$EXPECTED_SERVER_NAME" ] && [ -n "$JSON_SERVER_NAME" ] && [ "$JSON_SERVER_NAME" != "$EXPECTED_SERVER_NAME" ]; then
  warn "element-config.json server_name=$JSON_SERVER_NAME，与期望 $EXPECTED_SERVER_NAME 不一致"
fi

if [ -f "$CLIENT_DIR/node_modules/electron/dist/electron.exe" ] || [ -f "$CLIENT_DIR/node_modules/electron/dist/electron" ]; then
  pass "存在 Electron 运行时"
else
  warn "没有 Electron 运行时；先在能联网的机器 npm ci，或带入 node_modules/npm 缓存"
fi
if [ -f "$CLIENT_DIR/node_modules/rcedit/bin/rcedit-x64.exe" ]; then
  pass "存在 rcedit"
else
  warn "没有 rcedit；便携版仍可打包，但图标/版本信息不会写入"
fi
for tool in node npm; do
  if command -v "$tool" >/dev/null 2>&1; then
    pass "找到 $tool $("$tool" --version 2>/dev/null | head -n 1)"
  else
    warn "未找到 $tool（客户端开发机需要 Node 22.x）"
  fi
done

echo
echo "== 5. 安装器构建材料 =="
if command -v ISCC.exe >/dev/null 2>&1; then
  pass "找到 ISCC.exe"
elif [ -f "/c/Program Files (x86)/Inno Setup 6/ISCC.exe" ] || [ -f "/c/Program Files/Inno Setup 6/ISCC.exe" ]; then
  pass "在 Inno Setup 6 默认目录找到 ISCC.exe"
else
  warn "未找到 Inno Setup 6 的 ISCC.exe；安装器构建机需要（Windows）"
fi
if [ -f "$REPO_ROOT/installer/formal-installer/redist/vc_redist.x64.exe" ]; then
  pass "存在 redist/vc_redist.x64.exe"
else
  warn "缺少 redist/vc_redist.x64.exe；安装器构建前需从微软官方带入"
fi
if [ -d "$REPO_ROOT/installer/formal-installer/app-build/stage" ]; then
  pass "存在 app-build/stage"
else
  warn "缺少 app-build/stage；先打便携版并复制为 stage"
fi

echo
echo "== 6. 结论 =="
echo "PASS=$PASS  WARN=$WARN  FAIL=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  echo "存在 FAIL：先处理 [FAIL] 项，再部署或开发。"
  exit 1
fi
echo "没有 FAIL；WARN 项按 docs/ONBOARDING.md 补齐即可。"
exit 0
