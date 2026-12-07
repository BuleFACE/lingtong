#!/usr/bin/env bash
# gen-selfsigned-cert.sh —— 生成内网自签 CA 与服务器证书（TLS 路径 A）。
# 离线运行，不联网；SAN 覆盖 INGRESS_HOST 与 SERVER_NAME。
# 用法: ./gen-selfsigned-cert.sh [env文件]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENVF="$ROOT/config/.env"
[ -f "${1:-}" ] && ENVF="$1"
[ -f "$ENVF" ] && { set -a; . "$ENVF"; set +a; }

HOST="${INGRESS_HOST:-127.0.0.1}"
SERVER="${SERVER_NAME:-$HOST}"
OUT="$ROOT/certs"
mkdir -p "$OUT"
cd "$OUT"

# SAN：HOST 是 IP 就写 IP，是域名就写 DNS；SERVER_NAME 不同时追加。
is_ipv4() { [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; }
if is_ipv4 "$HOST"; then
  SAN="IP:${HOST}"
else
  SAN="DNS:${HOST}"
fi
if [ "$SERVER" != "$HOST" ]; then
  if is_ipv4 "$SERVER"; then
    SAN="${SAN},IP:${SERVER}"
  else
    SAN="${SAN},DNS:${SERVER}"
  fi
fi

# 1) 内网 CA
openssl genrsa -out ca.key 4096
openssl req -x509 -new -nodes -key ca.key -sha256 -days 3650 \
  -subj "/CN=lingtong-internal-ca" -out ca.crt

# 2) 服务器证书请求（SAN 同时含主机名与 IP）
cat > san.cnf <<EOF
[req]
distinguished_name = dn
req_extensions = ext
[dn]
[ext]
subjectAltName = ${SAN}
EOF
openssl genrsa -out server.key 2048
openssl req -new -key server.key -out server.csr -subj "/CN=${HOST}" -config san.cnf
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -days 825 -sha256 -extfile san.cnf -extensions ext -out server.crt

echo "[cert] 生成完成: $OUT"
ls -lh "$OUT"
echo "[cert] 将 server.crt / server.key 导入 Secret:"
echo "  kubectl -n ${NAMESPACE:-matrix} create secret tls matrix-tls --cert=server.crt --key=server.key"
echo "[cert] 浏览器需信任 $OUT/ca.crt（内网自签，仅演示/联调）"
