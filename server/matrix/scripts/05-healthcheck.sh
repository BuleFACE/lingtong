#!/usr/bin/env bash
# 05-healthcheck.sh —— 巡检：健康状态 + 关键指标。只读，不改集群。
# 用法: ./05-healthcheck.sh [env文件]
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENVF="$ROOT/config/.env"
[ -f "${1:-}" ] && ENVF="$1"
[ -f "$ENVF" ] && { set -a; . "$ENVF"; set +a; }
NAMESPACE="${NAMESPACE:-matrix}"

PASS=0; FAIL=0; WARN=0
ok()   { echo "  [PASS] $*"; PASS=$((PASS+1)); }
bad()  { echo "  [FAIL] $*"; FAIL=$((FAIL+1)); }
warn() { echo "  [WARN] $*"; WARN=$((WARN+1)); }

echo "===== 1. Pod 状态 ====="
kubectl -n "$NAMESPACE" get pods -o wide
notready=$(kubectl -n "$NAMESPACE" get pods --no-headers | awk '$3!="Running" && $3!="Completed" {print $1}')
if [ -z "$notready" ]; then ok "全部 Pod 处于 Running/Completed"; else bad "非就绪 Pod: $notready"; fi

echo "===== 2. Synapse 客户端接口 ====="
# Synapse 镜像内无 wget、有 curl；探针统一用 curl -fsS，并按连接失败 / 超时 / 非 200 区分失败分支。
synapse_resp=$(kubectl -n "$NAMESPACE" exec statefulset/matrix-synapse -- \
  curl -fsS --max-time 5 http://127.0.0.1:8008/_matrix/client/versions 2>&1) && synapse_rc=0 || synapse_rc=$?
if [ "$synapse_rc" -eq 0 ] && echo "$synapse_resp" | grep -q versions; then
  ok "Synapse /_matrix/client/versions 可达"
else
  if echo "$synapse_resp" | grep -qiE 'could not resolve|connection refused|failed to connect|active connection refused'; then
    bad "Synapse 连接被拒/未监听：$synapse_resp"
  elif echo "$synapse_resp" | grep -qiE 'timeout|timed out'; then
    bad "Synapse 探测超时：$synapse_resp"
  else
    bad "Synapse 客户端接口不可达（非 200 或响应异常）：$synapse_resp"
  fi
fi

echo "===== 3. Element Web 静态站点 ====="
code=$(kubectl -n "$NAMESPACE" exec deployment/matrix-element-web -- \
  wget -qO- -S http://127.0.0.1:8080/ 2>/dev/null | head -1 | awk '{print $2}')
if [ "${code:-000}" = "200" ]; then ok "Element Web 返回 200"; else warn "Element Web HTTP 状态: ${code:-无响应}"; fi

echo "===== 4. PostgreSQL 就绪 ====="
if kubectl -n "$NAMESPACE" exec statefulset/matrix-postgres -- \
  pg_isready -U "${POSTGRES_USER:-synapse}" >/dev/null 2>&1; then
  ok "PostgreSQL 就绪"
else
  bad "PostgreSQL 未就绪"
fi

echo "===== 5. 磁盘余量（阈值 <15% 可用告警）====="
avail=$(df -P / | awk 'NR==2{gsub("%","",$5); print $4}')
pct=$(df -P / | awk 'NR==2{print $5}')
echo "  根分区可用 ${avail}，已用 ${pct}%"
if [ "${pct%\"}" -gt 85 ]; then warn "磁盘已用 >85%，注意驱逐风险"; else ok "磁盘余量正常"; fi

echo "===== 6. 媒体目录与数据库体量 ====="
kubectl -n "$NAMESPACE" exec statefulset/matrix-synapse -- \
  du -sh /data/media_store 2>/dev/null || warn "读取 media_store 体量失败"
kubectl -n "$NAMESPACE" exec statefulset/matrix-postgres -- \
  du -sh /var/lib/postgresql/data 2>/dev/null || warn "读取 PG 数据目录失败"

echo "===== 7. 重启次数 ====="
kubectl -n "$NAMESPACE" get pods --no-headers \
  | awk '{print $1, "restarts="$4}'

echo "===== 8. OnlyOffice / 我的文件 ====="
if [ "${OFFICE_ENABLED:-true}" = "true" ]; then
  office_code=$(kubectl -n "$NAMESPACE" exec deployment/matrix-onlyoffice -- \
    curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:80/healthcheck 2>/dev/null)
  if [ "${office_code:-000}" = "200" ]; then
    ok "OnlyOffice /healthcheck 返回 200"
  else
    bad "OnlyOffice /healthcheck 状态: ${office_code:-无响应}"
  fi
  files_resp=$(kubectl -n "$NAMESPACE" exec deployment/matrix-office-files -- \
    python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8090/files-api/health', timeout=3).read().decode())" 2>&1)
  if echo "$files_resp" | grep -q '"ok"'; then
    ok "我的文件服务 /files-api/health 正常"
  else
    bad "我的文件服务不可达: $files_resp"
  fi
else
  echo "  OFFICE_ENABLED=false，跳过"
fi

echo
echo "巡检汇总: PASS=$PASS FAIL=$FAIL WARN=$WARN"
[ "$FAIL" -eq 0 ]
