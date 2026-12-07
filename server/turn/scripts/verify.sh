#!/usr/bin/env bash
# =====================================================================
# TURN/STUN 部署验证清单 —— 在测试 VM（192.168.66.10）上以 raticat 执行。
# 只读探测，不改动配置。需要读 iptables 规则的步骤请用 sudo 运行本脚本。
#
# 用法：
#   TEST_USER=zhangsan TEST_PASS='<测试账号口令>' bash verify.sh
#   sudo -E TEST_USER=... TEST_PASS=... bash verify.sh   # 含 iptables 规则清单
# 环境变量：TEST_USER / TEST_PASS 必填（口令由部署方在目标环境取得，本脚本不内置默认值）；
#           HS_URL / TURN_HOST / BASE 可按目标环境覆盖。
# =====================================================================
set -uo pipefail

BASE="${BASE:-/home/raticat/matrix/coturn}"
HS_URL="${HS_URL:-http://127.0.0.1:8008}"
TURN_HOST="${TURN_HOST:-192.168.66.10}"
TEST_USER="${TEST_USER:-}"
TEST_PASS="${TEST_PASS:-}"
: "${TEST_USER:?请先设置环境变量 TEST_USER}"
: "${TEST_PASS:?请先设置环境变量 TEST_PASS（测试账号口令），不内置默认值}"

section() { echo; echo "===== $1 ====="; date "+%Y-%m-%d %H:%M:%S %Z"; }

section "1. coturn 容器状态"
docker ps --filter name=matrix-coturn --format '{{.Names}} | {{.Image}} | {{.Status}}'

section "2. TURN 相关监听端口（3478/5349/49152-49200）"
ss -tulpn | grep -E ':(3478|5349|4915[2-9]|491[6-9][0-9]|49200)\b' || echo "NO_TURN_PORTS"

section "3. 防火墙 INPUT 规则（需 sudo）"
if command -v iptables >/dev/null 2>&1; then
  iptables -S | grep -E '3478|5349|49152' || echo "NO_MATCHING_RULES"
else
  echo "iptables not found"
fi

section "4. STUN Binding 自测（VM 内 turnutils_stunclient）"
docker exec matrix-coturn turnutils_stunclient "$TURN_HOST"

section "5. TURN 分配自测（按 REST API 派生临时凭据，UDP）"
read -r TURN_USER TURN_PASS < <(python3 -c '
import hmac, hashlib, base64, time, sys
s = open(sys.argv[1]).read().strip()
u = str(int(time.time()) + 3600)
p = base64.b64encode(hmac.new(s.encode(), u.encode(), hashlib.sha1).digest()).decode()
print(u, p)
' "$BASE/secrets/turn-secret")
docker exec -e TURN_USER="$TURN_USER" -e TURN_PASS="$TURN_PASS" matrix-coturn \
  sh -c 'turnutils_uclient -u "$TURN_USER" -w "$TURN_PASS" -y -n 1 '"$TURN_HOST"

section "6. Synapse 下发：GET /_matrix/client/v3/voip/turnServer"
LOGIN_RESP=$(curl -sS -m 8 -X POST "$HS_URL/_matrix/client/v3/login" \
  -H 'Content-Type: application/json' \
  -d "{\"type\":\"m.login.password\",\"user\":\"$TEST_USER\",\"password\":\"$TEST_PASS\"}")
TOKEN=$(printf '%s' "$LOGIN_RESP" | python3 -c 'import sys,json;print(json.load(sys.stdin)["access_token"])')
rm -f /tmp/turn.json
curl -sS -m 8 -H "Authorization: Bearer $TOKEN" \
  "$HS_URL/_matrix/client/v3/voip/turnServer" -o /tmp/turn.json
cat /tmp/turn.json; echo

section "7. 端到端：用 Synapse 下发的凭据回连 coturn 分配中继"
TUSER=$(python3 -c 'import json;print(json.load(open("/tmp/turn.json"))["username"])')
TPASS=$(python3 -c 'import json;print(json.load(open("/tmp/turn.json"))["password"])')
docker exec -e TUSER="$TUSER" -e TPASS="$TPASS" matrix-coturn \
  sh -c 'turnutils_uclient -u "$TUSER" -w "$TPASS" -y -n 1 '"$TURN_HOST"

section "验证结束"
