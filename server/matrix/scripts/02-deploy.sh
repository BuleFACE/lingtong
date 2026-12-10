#!/usr/bin/env bash
# 02-deploy.sh —— 渲染模板并离线部署到 k3s。
# 用法:
#   ./02-deploy.sh [--dry-run] [env文件]
# 环境变量从 config/.env 读取；本脚本不联网、不拉取镜像；模板渲染由脚本内置完成，
# 不依赖 envsubst / gettext-base 等外部工具。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DRY_RUN=0
ENVF="$ROOT/config/.env"

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) grep '^#' "$0" | sed 's/^#//'; exit 0 ;;
    *) ENVF="$arg" ;;
  esac
done

[ -f "$ENVF" ] || { echo "错误: 环境文件不存在: $ENVF" >&2; exit 1; }
set -a; # shellcheck disable=SC1090
. "$ENVF"; set +a

# ---- OnlyOffice 同源反代变量推导 ----
# X-Forwarded-Host 必须带端口；.env 留空时从 ELEMENT_URL 推导。
ELEMENT_HOST_PORT="${ELEMENT_URL#*://}"
ELEMENT_HOST_PORT="${ELEMENT_HOST_PORT%%/*}"
export OFFICE_FORWARDED_HOST="${OFFICE_FORWARDED_HOST:-$ELEMENT_HOST_PORT}"

# Traefik Middleware CRD 的 group 随版本变化：v2 早期 traefik.containo.us，
# v2.11+/v3 为 traefik.io。按集群实际注册的 CRD 探测，探测不到就用 .env 的值。
MW_GROUP="${TRAEFIK_MIDDLEWARE_GROUP:-}"
if command -v kubectl >/dev/null 2>&1; then
  if kubectl get crd middlewares.traefik.io >/dev/null 2>&1; then
    MW_GROUP=traefik.io
  elif kubectl get crd middlewares.traefik.containo.us >/dev/null 2>&1; then
    MW_GROUP=traefik.containo.us
  fi
fi
export TRAEFIK_MIDDLEWARE_GROUP="${MW_GROUP:-traefik.containo.us}"

RENDER="$ROOT/render"
rm -rf "$RENDER"; mkdir -p "$RENDER/element-config" "$RENDER/onlyoffice"

# 以 env.example 为默认值基线，再用部署机 .env 覆盖同名项（后面的赋值覆盖前面的）。
# 这样现场已有的旧 .env 缺少本次新增变量时，模板也不会残留 ${...}，无需逐项补默认值。
RENDER_ENV="$RENDER/render.env"
cat "$ROOT/config/env.example" "$ENVF" > "$RENDER_ENV"

# 纯内置渲染：不依赖 envsubst / gettext-base，目标机无需额外安装任何工具。
# 规则：把模板里的 ${KEY} / $KEY 替换为 .env 中对应值；env 未定义的变量原样保留；
# $$ 与 ${KEY:-default} 等 shell 语法不动；模板中普通 $ 字符不被当作变量。
render() {
  local src="$1" dst="$2"
  awk -v envfile="$RENDER_ENV" '
    function esc(s) { gsub(/\\/, "\\\\", s); gsub(/&/, "\\&", s); return s }
    # 只对 .env 里定义过的变量允许进程环境覆盖（部署脚本推导出的值优先），
    # 避免 PATH/HOME 之类的通用环境变量意外替换模板里的 $XXX。
    function lookup(k) {
      if (k in ENVIRON && ENVIRON[k] != "") return ENVIRON[k]
      return env[k]
    }
    BEGIN {
      sq = sprintf("%c", 39)
      while ((getline ln < envfile) > 0) {
        sub(/^[ \t]+/, "", ln); sub(/[ \t]+$/, "", ln)
        if (ln == "" || ln ~ /^#/) continue
        eq = index(ln, "=")
        if (eq == 0) continue
        k = substr(ln, 1, eq-1); v = substr(ln, eq+1)
        if (substr(v,1,1) == "\"" || substr(v,1,1) == sq) v = substr(v,2)
        if (substr(v,length(v),1) == "\"" || substr(v,length(v),1) == sq) v = substr(v,1,length(v)-1)
        env[k] = v
      }
    }
    {
      line = $0; i = 1; n = length(line); out = ""
      while (i <= n) {
        c = substr(line, i, 1)
        if (c != "$") { out = out c; i++; continue }
        nx = (i < n) ? substr(line, i+1, 1) : ""
        if (nx == "$") { out = out "$$"; i += 2; continue }
        if (nx == "{") {
          j = index(substr(line, i+2), "}")
          if (j == 0) { out = out c; i++; continue }
          inner = substr(line, i+2, j-1)
          if (inner ~ /^[A-Za-z_][A-Za-z0-9_]*$/) {
            out = out (inner in env ? esc(lookup(inner)) : "$" "{" inner "}")
          } else {
            out = out "$" "{" inner "}"
          }
          i += 2 + j; continue
        }
        if (nx ~ /[A-Za-z_]/) {
          k = i+1
          while (k <= n && substr(line, k, 1) ~ /[A-Za-z0-9_]/) k++
          name = substr(line, i+1, k-i-1)
          out = out (name in env ? esc(lookup(name)) : "$" name)
          i = k; continue
        }
        out = out c; i++
      }
      print out
    }
  ' "$src" > "$dst"
}

# 1) 渲染所有清单
for f in "$ROOT"/manifests/*.yaml; do
  render "$f" "$RENDER/$(basename "$f")"
done

# 2) 渲染 Element Web 配置/页面模板
render "$ROOT/dockerfiles/element-web/templates/config.json.tpl"  "$RENDER/element-config/config.json"
render "$ROOT/dockerfiles/element-web/templates/index.html.tpl"    "$RENDER/element-config/index.html"
render "$ROOT/dockerfiles/element-web/templates/manifest.json.tpl" "$RENDER/element-config/manifest.json"

# 3) 渲染 OnlyOffice default.json（原样取自 CoorServices，只替换 redis 两个变量）
# 不走上面的 awk render：它会把 JSON 字符串里的 \n 转义成 \\n，改变原配置内容。
sed -e "s|\${REDIS_SERVER_HOST}|${REDIS_SERVER_HOST:-matrix-redis}|g" \
    -e "s|\${REDIS_SERVER_PORT}|${REDIS_SERVER_PORT:-6379}|g" \
    "$ROOT/config/office-default.json.tpl" > "$RENDER/onlyoffice/default.json"

apply() {
  if [ "$DRY_RUN" -eq 1 ]; then
    kubectl apply --dry-run=client -f "$1"
  else
    kubectl apply -f "$1"
  fi
}

echo "[deploy] namespace / secret / configmap"
apply "$RENDER/00-namespace.yaml"
apply "$RENDER/10-secret.template.yaml"
apply "$RENDER/20-configmap-synapse.yaml"
apply "$RENDER/21-configmap-postgres-init.yaml"

# Element Web 站点配置（由渲染后的文件生成 ConfigMap）
if [ "$DRY_RUN" -eq 1 ]; then
  kubectl create configmap element-config --namespace "$NAMESPACE" \
    --from-file=config.json="$RENDER/element-config/config.json" \
    --from-file=index.html="$RENDER/element-config/index.html" \
    --from-file=manifest.json="$RENDER/element-config/manifest.json" \
    --dry-run=client -o yaml
else
  kubectl create configmap element-config --namespace "$NAMESPACE" \
    --from-file=config.json="$RENDER/element-config/config.json" \
    --from-file=index.html="$RENDER/element-config/index.html" \
    --from-file=manifest.json="$RENDER/element-config/manifest.json" \
    --dry-run=client -o yaml | kubectl apply -f -
fi

# OnlyOffice 的 default.json（ConfigMap 只读，由 initContainer 复制到可写卷再挂载）
if [ "$DRY_RUN" -eq 1 ]; then
  kubectl create configmap office-config --namespace "$NAMESPACE" \
    --from-file=default.json="$RENDER/onlyoffice/default.json" \
    --dry-run=client -o yaml
else
  kubectl create configmap office-config --namespace "$NAMESPACE" \
    --from-file=default.json="$RENDER/onlyoffice/default.json" \
    --dry-run=client -o yaml | kubectl apply -f -
fi

echo "[deploy] 基础负载: postgres / synapse / element-web"
apply "$RENDER/30-postgres.yaml"
apply "$RENDER/31-synapse.yaml"
apply "$RENDER/32-element-web.yaml"

# 可选组件按开关部署
# OnlyOffice 的协同会话依赖 Redis，开启 OFFICE 时即使 REDIS_ENABLED=false 也要拉起
if [ "${REDIS_ENABLED:-false}" = "true" ] || [ "${OFFICE_ENABLED:-true}" = "true" ]; then
  echo "[deploy] redis"
  apply "$RENDER/33-redis.yaml"
fi
if [ "${COTURN_ENABLED:-false}" = "true" ]; then
  echo "[deploy] coturn（可选）"
  apply "$RENDER/34-coturn.yaml"
fi
if [ "${ADMIN_ENABLED:-true}" = "true" ]; then
  echo "[deploy] synapse-admin"
  apply "$RENDER/35-synapse-admin.yaml"
fi

if [ "${OFFICE_ENABLED:-true}" = "true" ]; then
  echo "[deploy] onlyoffice / 我的文件 / 同源反代"
  apply "$RENDER/36-onlyoffice.yaml"
  apply "$RENDER/37-office-files.yaml"
  apply "$RENDER/38-office-ingress.yaml"
fi

echo "[deploy] ingress"
apply "$RENDER/40-ingress.yaml"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "[deploy] dry-run 完成，未实际变更集群。"
  exit 0
fi

echo "[deploy] 等待 rollout ..."
kubectl -n "$NAMESPACE" rollout status statefulset/matrix-postgres --timeout=180s
kubectl -n "$NAMESPACE" rollout status statefulset/matrix-synapse --timeout=180s
kubectl -n "$NAMESPACE" rollout status deployment/matrix-element-web --timeout=180s
if [ "${OFFICE_ENABLED:-true}" = "true" ]; then
  kubectl -n "$NAMESPACE" rollout status deployment/matrix-office-files --timeout=180s
  # OnlyOffice 首次启动要初始化内置 PostgreSQL/字体，给足时间
  kubectl -n "$NAMESPACE" rollout status deployment/matrix-onlyoffice --timeout=600s
fi

echo "[deploy] 完成。节点状态："
kubectl -n "$NAMESPACE" get pods -o wide
