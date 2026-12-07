#!/usr/bin/env bash
# =====================================================================
# Coturn TURN/STUN + Synapse 下发 —— 幂等部署脚本（可离线复用）
#
# 在测试 VM（192.168.66.10）上以 raticat 执行；需要 sudo 的步骤脚本内自行提权。
# 重复执行安全：密钥不存在才生成；homeserver.yaml 已含 turn_uris 则不重复追加；
# 防火墙规则与 systemd 单元均幂等。
#
# 前置条件（离线口径）：
#   - 容器运行时（Docker/containerd）已装；coturn 镜像须已随 03-服务端-ARM64 离线包导入，
#     运行期不得回公共仓库拉取；本脚本不执行任何包管理器安装命令。
#
# 用法：
#   bash provision-coturn.sh
#
# 目录约定（与本次实测一致，可按环境改）：
#   COTURN_DIR=/home/raticat/matrix/coturn
#   HOMESERVER=/home/raticat/matrix/synapse-data/homeserver.yaml
# =====================================================================
set -euo pipefail

COTURN_DIR="${COTURN_DIR:-/home/raticat/matrix/coturn}"
HOMESERVER="${HOMESERVER:-/home/raticat/matrix/synapse-data/homeserver.yaml}"
TURN_HOST="${TURN_HOST:-192.168.66.10}"
TURN_PORT="${TURN_PORT:-3478}"
TURN_TLS_PORT="${TURN_TLS_PORT:-5349}"
RELAY_MIN="${RELAY_MIN:-49152}"
RELAY_MAX="${RELAY_MAX:-49200}"

# sudo 提权：优先复用本机已缓存的 sudo 时间戳；若非交互环境，按需改成密码管道方式。
SUDO="${SUDO:-sudo}"

log() { echo; echo "===== $1 ====="; date "+%Y-%m-%d %H:%M:%S %Z"; }

# ---------- 0. 备份既有配置 ----------
log "0. 备份 homeserver.yaml 与 Element config.json"
TS="$(date +%Y%m%d-%H%M%S)"
if [ -f "$HOMESERVER" ]; then
  $SUDO cp -a "$HOMESERVER" "${HOMESERVER}.bak-turn-${TS}"
  echo "homeserver.yaml -> ${HOMESERVER}.bak-turn-${TS}"
fi
ELEMENT_CFG=/home/raticat/matrix/element-web/config.json
[ -f "$ELEMENT_CFG" ] && cp -a "$ELEMENT_CFG" "${ELEMENT_CFG}.bak-turn-${TS}" || true

# ---------- 1. 目录与密钥 ----------
log "1. 准备目录与共享密钥"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
mkdir -p "$COTURN_DIR/config" "$COTURN_DIR/secrets" "$COTURN_DIR/logs"
chmod 700 "$COTURN_DIR/secrets"
# 把交付包内的编排文件与配置模板落到部署目录（幂等覆盖）
cp -a "$PKG_DIR/docker-compose.yml" "$COTURN_DIR/docker-compose.yml"
cp -a "$PKG_DIR/config/turnserver.conf.template" "$COTURN_DIR/config/turnserver.conf.template"
SECRET_FILE="$COTURN_DIR/secrets/turn-secret"
if [ ! -s "$SECRET_FILE" ]; then
  openssl rand -hex 32 > "$SECRET_FILE"
  chmod 600 "$SECRET_FILE"
  echo "已生成新的 static-auth-secret（64 位 hex，不落任何仓库文件）"
else
  echo "复用已有 $SECRET_FILE"
fi
SECRET="$(cat "$SECRET_FILE")"

# ---------- 2. 渲染 coturn 配置 ----------
log "2. 渲染 turnserver.conf"
sed "s|__TURN_STATIC_SECRET__|$SECRET|g" \
  "$COTURN_DIR/config/turnserver.conf.template" > "$COTURN_DIR/config/turnserver.conf"
chmod 644 "$COTURN_DIR/config/turnserver.conf"
grep -q '__TURN_STATIC_SECRET__' "$COTURN_DIR/config/turnserver.conf" && { echo "占位符未替换干净，中止"; exit 1; } || true

# ---------- 3. 启动 coturn 容器（host 网络） ----------
log "3. docker compose 启动 coturn"
cd "$COTURN_DIR"
docker compose up -d
# 配置为 bind mount，compose 不会因文件变更自动重建，显式重启一次以加载最新配置
docker restart matrix-coturn
docker ps --filter name=matrix-coturn --format '{{.Names}} | {{.Image}} | {{.Status}}'

# ---------- 4. 防火墙规则（持久化） ----------
log "4. 安装防火墙规则与开机自恢复单元"
$SUDO install -m 755 "$SCRIPT_DIR/coturn-firewall.sh" /usr/local/sbin/coturn-firewall.sh
$SUDO install -m 644 "$SCRIPT_DIR/coturn-firewall.service" /etc/systemd/system/coturn-firewall.service
$SUDO systemctl daemon-reload
$SUDO systemctl enable coturn-firewall.service
$SUDO /usr/local/sbin/coturn-firewall.sh
echo "防火墙规则已生效并设为开机恢复"

# ---------- 5. 写入 Synapse TURN 下发配置 ----------
log "5. 追加 Synapse turn 配置（幂等）"
if grep -q '^turn_uris:' "$HOMESERVER" 2>/dev/null; then
  echo "homeserver.yaml 已存在 turn_uris，跳过追加"
else
  sed "s|__TURN_STATIC_SECRET__|$SECRET|g" \
    "$PKG_DIR/synapse/homeserver-turn-snippet.yaml.template" > /tmp/turn-snippet.yaml
  $SUDO bash -c "cat /tmp/turn-snippet.yaml >> '$HOMESERVER'"
  echo "TURN 片段已追加到 homeserver.yaml"
fi

# ---------- 6. 校验并重启 Synapse（仅 synapse 容器） ----------
log "6. 校验 YAML 并重启 matrix-synapse"
docker exec matrix-synapse python3 -c "import yaml; yaml.safe_load(open('/data/homeserver.yaml')); print('YAML_OK')"
docker restart matrix-synapse

log "部署完成。等待 Synapse 就绪后执行 verify.sh 验证。"
