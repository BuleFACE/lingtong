# TURN/STUN 中继部署与验证报告（测试 VM 192.168.66.10）

> **本包定位：可选组件。** 默认 `COTURN_ENABLED=false`，不进默认部署路径、不作任何依赖；不装 TURN 也能完成本期验收。跨网段通话能力本期不交付。

> 交付时间：2026-12-06（CST）
> 范围：在测试 VM 上部署 coturn 中继，打通 Synapse → Element 客户端的 TURN 下发链路，并完成 STUN/TURN 分配的真实连通性验证。
> 边界：未重启整台 VM；未停止 Harbor / NATS / k3s 及既有 DSH、Matrix 容器；只动 coturn 与 Synapse 相关配置。

---

## 一、结论摘要

- **coturn 已部署并运行**：Docker host-network 模式，容器名 `matrix-coturn`，镜像 `coturn/coturn:latest`（coturn 4.19.2 "Gorst"），监听 `192.168.66.10:3478`（TCP+UDP），relay 端口段 `49152-49200/udp`。
- **Synapse 下发链路已打通**：`/_matrix/client/v3/voip/turnServer` 返回 200，携带 `uris`（UDP/TCP 两条 turn URI）、`username`、`password`、`ttl=3600`。
- **端到端验证通过**：用 Synapse 下发的临时凭据回连 coturn，TURN 分配成功，收发 4/4 报文、丢包 0。
- **跨机 STUN 可达**：Windows 主机（192.168.66.12）经 node UDP 脚本对 192.168.66.10:3478 发起 STUN Binding，收到成功响应（0x0101），RTT 5ms。
- **未覆盖**：双端真实音视频通话、TCP relay 传输、5349 TLS/DTLS、跨网段 NAT 穿越场景，见第九章「未验证项」。

---

## 二、部署前环境事实清单（实测，非推测）

| 项 | 实测结果 | 证据 |
| --- | --- | --- |
| 操作系统 | Debian GNU/Linux 13 (trixie) 13.7；内核 6.12.113+deb13-amd64；x86_64 | `evidence/baseline-vm-facts.log` |
| 内存 | 总 15Gi，可用 9.2Gi；swap 7.7Gi（已用 3.0Mi） | 同上 |
| 根盘 | `/dev/sda2` 139G，已用 107G，可用 25G（82%）；单盘承载 docker/containerd/Harbor | 同上 |
| Docker | Docker 26.1.5+dfsg1；Compose v5.7.1 | 同上 |
| 镜像加速 | 测试机 Docker 已配置公网镜像加速源（具体地址属历史环境记录，不在本交付包留存） | 同上 |
| 待占端口 | 3478 / 5349 / 49152-49200 部署前均无监听 | 同上 |
| 防火墙 | **未安装 ufw**；iptables v1.8.11（nf_tables 后端）；策略 INPUT ACCEPT、FORWARD DROP；已有 docker / k3s 链 | 同上 |
| apt 联网 | 正常；coturn apt 候选 4.6.1-2（清华源 trixie/main） | 同上 |
| coturn 现状 | 未安装；无 `turnserver` / `turnutils_stunclient` / `turnutils_uclient` | 同上 |
| 网络地址 | eth0 `192.168.66.10/24`，默认网关 `192.168.66.1` | 同上 |
| Synapse | 容器 `matrix-synapse`，镜像 `ghcr.io/element-hq/synapse:latest`（1.166.0），网络 `matrix-net`，挂载 `synapse-data:/data`；配置 `/home/raticat/matrix/synapse-data/homeserver.yaml` | 同上 / 本次排查 |
| Element Web | 容器 `matrix-element`，静态服务 `static-server.js`，根目录 `element-web`，端口 8080；品牌「令通」 | 同上 |
| 部署前 TURN 状态 | `/_matrix/client/voip/turnServer` 返回 404 `M_UNRECOGNIZED`；`.well-known/matrix/client` 仅含 `m.homeserver`；`config.json` 无 `voip` / `ice_servers` | 本次排查 |

既有在跑容器（部署前后均未停止）：`dsh-nats`(2.15-alpine)、`dsh-platform-core`、`dsh-engine-bridge`、`dsh-runtime`、`dsh-mcp-demo`、`matrix-admin`、`dsh-postgres`、`dsh-mongo`、`b30-pg`、`matrix-element`、`matrix-synapse`、`matrix-db`、`buildx_buildkit`。

---

## 三、部署架构与方式

### 3.1 链路

```
Element / 客户端壳
   │  登录后调用
   ▼
Synapse homeserver (192.168.66.10:8008)
   │  GET /_matrix/client/v3/voip/turnServer
   │  用 turn_shared_secret 派生临时 TURN 凭据下发
   ▼
coturn matrix-coturn (host network)
   ├─ 3478/TCP+UDP   STUN/TURN 明文
   ├─ 5349/TCP+UDP   TLS/DTLS（本次未启用，无证书）
   └─ 49152-49200/UDP  TURN relay 端点（按需分配）
```

TURN 凭据采用 **TURN REST API 共享密钥**机制：Synapse 持共享密钥按 `用户名=过期时间:用户ID` 做 HMAC-SHA1 派生口令；coturn 用同一密钥校验。两端密钥必须一致。

### 3.2 部署方式选型

- **主方案（已采用）**：Docker，host 网络。relay 整段 UDP 端口无法经 bridge 端口映射转发，故用 `network_mode: host`；镜像走 VM 已配的 docker.io 加速源，拉取一次成功。
- **备选（未采用）**：若 Docker 镜像拉取不可用，可 `apt install -y coturn`（候选 4.6.1-2，tuna 源可达），配置项与 `config/turnserver.conf.template` 一一对应；apt 方案自带 `turnutils_*` 自测工具。

### 3.3 coturn 配置要点（`config/turnserver.conf.template`）

| 配置项 | 值 | 说明 |
| --- | --- | --- |
| `listening-port` | `3478` | STUN/TURN 明文端口，TCP+UDP |
| `tls-listening-port` | （注释）`5349` | 内网无证书，暂不启用；启用前需备 PEM 证书/私钥 |
| `listening-ip` / `external-ip` / `relay-ip` | `192.168.66.10` | 本机 eth0 地址；NAT 场景下按实际做 external-ip 映射 |
| `min-port` / `max-port` | `49152` / `49200` | relay 端点 UDP 段 |
| `use-auth-secret` | 开启 | REST API 共享密钥认证 |
| `static-auth-secret` | 占位符，部署时注入 | 与 Synapse `turn_shared_secret` 一致；不入仓库 |
| `realm` | `192.168.66.10` | 默认域 |
| `fingerprint` / `lt-cred-mech` | 开启 | 指纹与长期凭据机制 |
| `no-multicast-peers` | 开启 | 禁止组播/广播地址作为 peer |
| `stale-nonce` | `600` | nonce 有效期 600 秒 |
| CLI 管理端口 | 默认关闭 | coturn 4.19 起 `--cli` 默认 OFF，无需 `no-cli`（旧版该选项已废弃） |

> 说明：日志中 `lt-cred-mech` 与 `use-auth-secret` 并用会有一条告警，提示共享密钥覆盖用户名/口令方式；实测不影响 REST 密钥认证，属预期。

### 3.4 防火墙规则（持久化）

VM 无 ufw，采用 iptables（nf_tables）+ systemd oneshot 单元持久化：

- 脚本：`scripts/coturn-firewall.sh`（幂等：`-C` 检查不存在才 `-I INPUT` 插入）
- 单元：`scripts/coturn-firewall.service`，`After=network.target docker.service`，`WantedBy=multi-user.target`，已 `enable` 并启动
- 规则（`iptables -S` 实测）：

```
-A INPUT -p udp -m udp --dport 49152:49200 -j ACCEPT
-A INPUT -p tcp -m tcp --dport 5349 -j ACCEPT
-A INPUT -p udp -m udp --dport 3478 -j ACCEPT
-A INPUT -p tcp -m tcp --dport 3478 -j ACCEPT
```

---

## 四、端口与服务对照表

| 端口 | 协议 | 用途 | 本次状态 |
| --- | --- | --- | --- |
| 3478 | TCP | STUN/TURN 明文控制信道 | 监听中 |
| 3478 | UDP | STUN/TURN 明文控制信道 | 监听中 |
| 5349 | TCP | TURN over TLS | 预留，未启用（无证书）；规则已放行 |
| 5349 | UDP | TURN over DTLS | 预留，未启用；规则已放行 |
| 49152-49200 | UDP | TURN relay 端点，按需分配 | 分配时可见（实测出现 49154…49199 等） |
| 8008 | TCP | Synapse Client API（既有，未改端口） | 健康 |
| 8080 | TCP | Element Web 静态站（既有，未改端口） | 正常 |

---

## 五、密钥保管

| 项 | 位置 | 是否入库 |
| --- | --- | --- |
| coturn 共享密钥 | VM：`/home/raticat/matrix/coturn/secrets/turn-secret`（权限 600，属主 raticat） | 否 |
| Synapse 引用 | `homeserver.yaml` → `turn_shared_secret`（与上值一致，VM 本地注入） | 否 |
| 交付仓模板 | `config/turnserver.conf.template`、`synapse/homeserver-turn-snippet.yaml.template` 仅含占位符 `__TURN_STATIC_SECRET__` | 是 |
| 本地交付密钥目录 | `deliver/turn/secrets/`，含 `README.md` 与 `turn-secret.example`；真实 `turn-secret` 被 `.gitignore` 忽略 | — |

**交付/换机时**：在目标环境用 `openssl rand -hex 32` 重新生成密钥，重新渲染两份配置，重启 coturn 与 synapse；不复用旧环境密钥。禁止把密钥写进文档、日志、工单、镜像层。

---

## 六、Synapse 下发配置

`homeserver.yaml` 末尾追加（模板见 `synapse/homeserver-turn-snippet.yaml.template`）：

```yaml
turn_uris:
  - "turn:192.168.66.10:3478?transport=udp"
  - "turn:192.168.66.10:3478?transport=tcp"
turn_shared_secret: "__TURN_STATIC_SECRET__"   # 部署时注入，与 coturn 一致
turn_user_lifetime: "3600s"
turn_allow_guests: false
```

- `turn_user_lifetime`：临时凭据有效期 3600 秒（1 小时）。
- `turn_allow_guests: false`：访客不可使用中继。
- **无需改 Element `config.json`**：Element 登录后自行调用 `turnServer` 接口取 ICE/TURN 列表，不走 `config.json` 的 `ice_servers`。
- **无需改 `.well-known/matrix/client`**：按 Matrix 规范，TURN 服务器列表由 `turnServer` 客户端接口下发，`well-known/client` 只声明 homeserver 地址；本次保持原样。
- 备注：旧路径 `/_matrix/client/voip/turnServer` 返回 404，客户端须走 v3 路径 `/_matrix/client/v3/voip/turnServer`（Element 1.12 即如此）。

### 备份记录

- `homeserver.yaml` 改前备份：`homeserver.yaml.bak-turn-20261206-054526`、`homeserver.yaml.bak-turn2-20261206-055030`（VM 上）。
- Element `config.json` 改前备份：`config.json.bak-turn-20261206-054526`（本次未实际修改该文件）。
- 未触碰 nginx / well-known 文件（本环境 Element 由 `static-server.js` 直出，无 nginx）。

---

## 七、验证命令清单与实测结果

### 7.1 VM 内 STUN Binding（coturn 自带工具）

命令：

```bash
docker exec matrix-coturn turnutils_stunclient 192.168.66.10
```

实测输出（最近一次，`evidence/verify-final-vm.log` 第 4 节）：

```
2026-12-05T21:55:53.806+0000 INFO IPv4. UDP reflexive addr: 192.168.66.10:56250
```

结论：STUN Binding 成功，反射地址返回正常。

### 7.2 VM 内 TURN 分配（派生 REST 凭据，UDP）

命令（脚本 `scripts/verify.sh` 第 5 节）：用共享密钥按 HMAC-SHA1 派生临时用户名/口令，再交 `turnutils_uclient` 分配中继。

实测输出：

```
start_mclient: tot_send_msgs=4, tot_recv_msgs=4
start_mclient: tot_send_bytes ~ 400, tot_recv_bytes ~ 400
Total lost packets 0 (0.000000%)
```

结论：TURN 分配成功，4/4 报文收发，丢包 0。

### 7.3 Windows 主机跨机 STUN 探测（node UDP 脚本）

脚本：`scripts/stun-probe.js`（零依赖，构造 RFC5389 Binding Request，解析 MAPPED / XOR-MAPPED-ADDRESS）。

命令：

```powershell
node scripts/stun-probe.js 192.168.66.10 3478
```

实测输出（`evidence/stun-probe-windows.log`）：

```
STUN Binding request -> 192.168.66.10:3478
STUN Binding response from 192.168.66.10:3478
  message type    : 0x0101
  reflexive addr  : 192.168.66.12:52329
  RTT             : 5 ms
EXIT=0
```

结论：跨机（Windows 主机 → VM）STUN 可达，响应类型 0x0101（Binding Success Response）。

### 7.4 Synapse 下发 `turnServer` 接口

先登录取 `access_token`，再请求：

```bash
TOKEN=$(curl -sS -X POST http://127.0.0.1:8008/_matrix/client/v3/login \
  -H 'Content-Type: application/json' \
  -d '{"type":"m.login.password","user":"zhangsan","password":"__TEST_PASS__"}' \
  | python3 -c 'import sys,json;print(json.load(sys.stdin)["access_token"])')

curl -sS -H "Authorization: Bearer $TOKEN" \
  http://127.0.0.1:8008/_matrix/client/v3/voip/turnServer
```

实测返回 JSON（`evidence/turnServer-response.json`）：

```json
{"username":"1796511372:@zhangsan:192.168.66.10","password":"<redacted>","ttl":3600,"uris":["turn:192.168.66.10:3478?transport=udp","turn:192.168.66.10:3478?transport=tcp"]}
```

字段核对：`uris` 含 UDP/TCP 两条；`username` 为 `过期戳:用户ID`；`password` 为 HMAC 派生口令；`ttl=3600`。

### 7.5 端到端：下发凭据回连 coturn

用 7.4 返回的 `username/password` 直接交 `turnutils_uclient` 分配中继：

实测输出（`evidence/verify-final-vm.log` 第 7 节）：

```
start_mclient: tot_send_msgs=3, tot_recv_msgs=3
start_mclient: tot_send_msgs=4, tot_recv_msgs=4
start_mclient: tot_send_bytes ~ 400, tot_recv_bytes ~ 400
Total lost packets 0 (0.000000%)
```

结论：**Synapse 派生的凭据被 coturn 接受，端到端中继链路贯通。**

### 7.6 端口与规则核对

见 3.4 / 第四章；`evidence/verify-final-vm.log` 第 2、3 节为原始 `ss -tulpn` 与 `iptables -S` 输出。

---

## 八、证据文件索引（`evidence/`）

| 文件 | 内容 |
| --- | --- |
| `baseline-vm-facts.log` | 部署前基线摸底原始输出：OS/内存/磁盘/Docker/端口/防火墙/apt/网络 |
| `containers-and-coturn-boot.log` | 在跑容器清单 + coturn 启动快照（版本、realm、relay 初始化） |
| `verify-final-vm.log` | 最终验证全量原始输出：容器状态、监听端口、防火墙规则、STUN、TURN 分配、turnServer JSON、端到端分配 |
| `turnServer-response.json` | `turnServer` 接口返回的临时 TURN 凭据 JSON |
| `stun-probe-windows.log` | Windows 主机侧 node STUN 探测原始输出 |

---

## 九、回滚步骤

### 9.1 停止并移除 coturn

```bash
cd /home/raticat/matrix/coturn
docker compose down
# 移除防火墙单元
sudo systemctl disable --now coturn-firewall.service
sudo rm -f /etc/systemd/system/coturn-firewall.service /usr/local/sbin/coturn-firewall.sh
sudo systemctl daemon-reload
# 清理已插入的规则（或重启 VM 后由系统链重建；手动删除：）
sudo iptables -D INPUT -p udp --dport 49152:49200 -j ACCEPT
sudo iptables -D INPUT -p tcp --dport 5349 -j ACCEPT
sudo iptables -D INPUT -p udp --dport 3478 -j ACCEPT
sudo iptables -D INPUT -p tcp --dport 3478 -j ACCEPT
```

### 9.2 还原 Synapse 配置

```bash
# 取改前备份（VM 上 synapse-data 目录）
sudo cp -a homeserver.yaml.bak-turn2-20261206-055030 homeserver.yaml
docker restart matrix-synapse
```

### 9.3 校验回滚

```bash
docker ps --filter name=matrix-synapse
curl -sS -o /dev/null -w '%{http_code}\n' \
  -X POST http://127.0.0.1:8008/_matrix/client/v3/login \
  -H 'Content-Type: application/json' \
  -d '{"type":"m.login.password","user":"zhangsan","password":"__TEST_PASS__"}'
```

Element `config.json` 本次未改，无需还原；如曾改动，用 `config.json.bak-turn-20261206-054526` 还原。

---

## 十、未验证项与风险

1. **双端真实音视频通话未测**：本次只验证 STUN Binding、TURN 分配与凭据互通；未在两个真实客户端之间发起/接听语音或视频通话，音频回环、媒体协商质量待通话场景复验。
2. **TCP relay 未单独测**：已验证 UDP 分配；`?transport=tcp` 的 TCP 中继通路未做独立分配测试。
3. **5349 TLS/DTLS 未启用**：内网暂无证书，安全中继端口预留放行；启用前需准备 PEM 证书/私钥并在 `turnserver.conf` 填 `cert`/`key`。
4. **跨网段/NAT 场景未代表**：本次探测双方均在 `192.168.66.0/24`；真实跨网段、多层 NAT 下的反射/中继行为未覆盖。
5. **工具备注**：本版本 coturn 的 `turnutils_uclient -W`（直接传 REST 密钥）派生口令与服务端 HMAC 校验不一致（服务端报 `message integrity does not match any auth secret`）；实测改用 `-u/-w` 手工派生凭据通过。自动化测试请沿用 `verify.sh` 的派生方式。
6. **并发写配置的外部组件**：排查期间观察到外部 appservice（`dsh-matrix-gateway`）向 `homeserver.yaml` 追加 `app_service_config_files` 并重写 `registration.yaml`；该过程与本次变更无关。写入中途曾触发 Synapse 一次配置解析崩溃循环，文件落稳后自动恢复健康。后续若再遇 Synapse 启动失败，先查 `registration.yaml` 与 `homeserver.yaml` 的 YAML 合法性。
7. **磁盘余量**：根盘可用 25G（82%），kubelet 驱逐阈值约 21G；后续拉镜像前先 `df -h /`。

---

## 十一、交付包文件清单

```
deliver/turn/
├── TURN-STUN-部署与验证.md            # 本报告
├── docker-compose.yml                 # coturn 容器编排（host 网络）
├── config/
│   └── turnserver.conf.template       # coturn 配置模板（占位符，无密钥）
├── synapse/
│   └── homeserver-turn-snippet.yaml.template  # Synapse 下发配置片段模板
├── scripts/
│   ├── provision-coturn.sh            # 幂等部署脚本（离线复用）
│   ├── verify.sh                       # 验证命令清单（VM 侧只读探测）
│   ├── coturn-firewall.sh              # 防火墙幂等规则脚本
│   ├── coturn-firewall.service         # 开机自恢复 systemd 单元
│   └── stun-probe.js                   # Windows 侧 STUN Binding 探测（node，零依赖）
├── secrets/
│   ├── README.md                       # 密钥保管与替换说明
│   └── turn-secret.example             # 占位示例（非真实密钥）
├── evidence/                           # 原始证据日志（见第八章索引）
└── .gitignore                          # 忽略真实密钥/证书
```
