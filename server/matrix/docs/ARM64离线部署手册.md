# ARM64 离线部署手册（令通 Matrix）

> 适用：鲲鹏 920 / 麒麟 V10（4.19 内核）/ k3s，cgroup v1，k3s ≤ v1.30。
> 本手册命令在目标内网 Linux 节点执行；所有产物随包，部署期不访问公网。
> 标注「模板值」的地址/口令按 `config/.env` 替换；标注「未验证」的步骤见《未验证项与风险.md》。

## 0. 前置核对（上机第一步）

| 核对项 | 命令 | 预期 / 口径 |
|---|---|---|
| 架构 | `uname -m` | 必须 `aarch64` |
| 内核 | `uname -r` | 4.19.x（麒麟 V10） |
| cgroup | `[ -f /sys/fs/cgroup/cgroup.controllers ] && echo v2 || echo v1` | 生产须 **v1**；若为 v2，按 §0.1 切回 v1 |
| k3s 版本 | `k3s --version`（已装时） | **≤ v1.30**；v1.36 在 4.19 内核起不来，禁止使用 |
| 磁盘 | `df -h /` | 预留 ≥30G 空闲；含镜像 tar、PG 数据、媒体目录 |
| 内存 | `free -h` | 中档建议 ≥16G；小档 ≥8G |

### 0.1 cgroup v1 切换（麒麟 V10）

若节点当前为 cgroup v2，编辑 `/etc/default/grub`，内核行追加：

```
systemd.unified_cgroup_hierarchy=0
```

然后 `grub2-mkconfig -o /boot/grub2/grub.cfg` 并重启。重启后用上面的 cgroup 命令复核为 v1。

> 测试 VM（192.168.66.10）是 Debian 13 / 内核 6.12 / cgroup v2，仅作联调对照，**不能作为麒麟生产内核口径依据**。

## 1. 离线安装 k3s（≤ v1.30）

随包需自备以下离线材料（本轮未在生产机生成，按版本清单补齐）：

- `k3s` arm64 二进制（版本 ≤ v1.30，如 v1.30.x）
- `k3s-airgap-images-arm64.tar`（对应版本）
- `install.sh`（k3s 官方安装脚本，随包拷贝；不在目标机联网下载）

步骤：

```bash
# 1) 放置 airgap 镜像
sudo mkdir -p /var/lib/rancher/k3s/agent/images
sudo cp k3s-airgap-images-arm64.tar /var/lib/rancher/k3s/agent/images/

# 2) 离线安装（锁定版本，不联网拉取）
INSTALL_K3S_VERSION=v1.30.6 K3S_SKIP_DOWNLOAD=true \
  sudo -E bash install.sh server --write-kubeconfig-mode 644
```

> 版本号 `v1.30.6` 为示例；以《版本与许可证清单.md》锁定的 ≤v1.30 版本为准。

验证：

```bash
sudo k3s kubectl get nodes -o wide
# 预期：节点 STATUS=Ready，VERSION 为 v1.30.x，OS 为麒麟 V10，ARCH=aarch64
```

若 `kubectl` 不在 PATH：`export PATH=$PATH:/usr/local/bin`，或用 `k3s kubectl`。

## 2. 拷贝交付包并导入镜像

```bash
# 在交付包根目录（含 images/、manifests/、scripts/、config/）
chmod +x scripts/*.sh

# 导入离线镜像（ctr → k8s.io namespace）；包内为 .tar.gz，脚本自动 gunzip 解压后导入
sudo ./scripts/01-load-images.sh
```

> 镜像包为 `.tar.gz`。`ctr images import` 对 gzip 的支持随 containerd 版本而异，脚本统一走 `gunzip -c` 管道解压后导入，不要求目标机额外工具；导入清单与 sha256 见 `images/镜像清单.md` 与 `images/SHA256SUMS`。

验证：

```bash
sudo ctr -n k8s.io images list | grep dsh-matrix/
# 预期：列出 synapse / element-web-lingtong / postgres / redis(可选) / coturn(可选) / synapse-admin
```

> 镜像 tag 已在 save 阶段固定；导入后无需 `imagePullPolicy` 回源。若 `imagePullPolicy: IfNotPresent` 仍尝试拉取，检查 tag 是否与 `images/镜像清单.md` 一致。

## 3. 填写环境变量

```bash
cp config/env.example config/.env
vi config/.env
```

必须按内网实际修改：

- `SERVER_NAME`：Homeserver 名（内网域名或节点 IP；建号后**不可更改**）
- `HOMESERVER_URL` / `ELEMENT_URL` / `INGRESS_HOST`：浏览器可达的入口地址
- `POSTGRES_PASSWORD`、`REGISTRATION_SHARED_SECRET`、`MACAROON_SECRET`、`TURN_SECRET`：**部署前生成强口令替换**
- `STORAGE_CLASS`：`local-path`（推荐）或 hostPath 方案（见 §6）
- 组件开关：`REDIS_ENABLED` / `COTURN_ENABLED` / `ADMIN_ENABLED`

> `.env` 含敏感值，留在部署机，不入库、不回传。

## 4. 静态渲染与 dry-run

```bash
./scripts/02-deploy.sh --dry-run config/.env
```

预期：所有清单经脚本内置渲染函数渲染到 `render/`（不依赖 envsubst / gettext-base 等外部工具），`kubectl apply --dry-run=client` 无报错；无外部仓库引用。

再跑离线自检：

```bash
./scripts/07-airgap-check.sh
# 预期：A/B/C 段无外部 URL、无运行期包管理器命令；D 段关键要素 OK
```

## 5. 部署

```bash
./scripts/02-deploy.sh config/.env
```

脚本顺序：namespace → Secret → Synapse/PG ConfigMap → element-config ConfigMap → Postgres StatefulSet → Synapse StatefulSet → Element Web Deployment → 可选 Redis/Coturn/Admin → Ingress，随后等待 rollout。

验证：

```bash
kubectl -n matrix get pods -o wide
# 预期：matrix-postgres / matrix-synapse / matrix-element-web 为 Running；可选组件按开关出现

kubectl -n matrix get svc
# 预期：matrix-postgres:5432、matrix-synapse:8008、matrix-element:8080、matrix-synapse-admin:80
```

## 6. 存储方案落地

### 6.1 local-path（推荐）

默认 `STORAGE_CLASS=local-path`，k3s 内置 local-path-provisioner 自动把 PVC 落到节点本地目录。PVC 声明见 `manifests/30-postgres.yaml`、`31-synapse.yaml`。

### 6.2 hostPath（无 local-path-provisioner 时）

1. 节点建目录并授权：
   ```bash
   sudo mkdir -p /data/matrix/pgdata /data/matrix/synapse
   ```
2. 把 PVC 对应卷改为 hostPath（单节点），或使用 `local` PV + nodeAffinity。
3. 目录权限需匹配容器运行用户（PG 999、Synapse 991）。

> 备份必须覆盖：PG 数据目录、`media_store/`、`*.signing.key`、`homeserver.yaml`。签名密钥丢失将导致房间状态校验失效。

## 7. TLS（两条路径二选一）

> 现网测试为 HTTP；非安全上下文下浏览器端 E2EE 不可用。正式内网交付应上 TLS。

### 7.1 路径 A：自签 CA（内网临时/演示）

```bash
# 在交付包目录生成 CA 与服务器证书（openssl 随包或系统自带）
./scripts/gen-selfsigned-cert.sh   # 见下方说明；按 INGRESS_HOST/SERVER_NAME 写 SAN
kubectl -n matrix create secret tls matrix-tls \
  --cert=server.crt --key=server.key
```

- 浏览器需信任内网 CA；自签证书用于演示/联调，不应对外。
- `public_baseurl` / `HOMESERVER_URL`  scheme 改为 `https`。

### 7.2 路径 B：内网 CA 签发证书（推荐生产）

1. 由内网 CA 为 `INGRESS_HOST`（及 Homeserver 域名）签发服务器证书与私钥。
2. 放入 Secret：
   ```bash
   kubectl -n matrix create secret tls matrix-tls --cert=server.crt --key=server.key
   ```
3. `.env` 设 `TLS_MODE=internal`、`TLS_SECRET_EXISTING=true`、`TLS_SECRET_NAME=matrix-tls`。

Ingress 规则见 `manifests/40-ingress.yaml`：`/` → Element，`/_matrix` → Synapse，`/admin` → Admin。

## 8. 初始化账号

Synapse 起来后创建管理员与普通用户（在 Synapse 容器内执行，复用注册共享密钥）：

```bash
# 管理员
kubectl -n matrix exec statefulset/matrix-synapse -- \
  register_new_matrix_user -c /data/homeserver.yaml \
  -u admin -p 'CHANGE_ME_ADMIN_PWD' --no-admin http://localhost:8008

# 普通用户（去掉 --no-admin 即管理员）
kubectl -n matrix exec statefulset/matrix-synapse -- \
  register_new_matrix_user -c /data/homeserver.yaml \
  -u zhangsan -p 'CHANGE_ME_USER_PWD' http://localhost:8008
```

> 上线后建议把 `.env` 的 `ENABLE_REGISTRATION` 置 `false`，关闭开放注册。

## 9. 端到端验证

### 9.1 接口层

```bash
# Synapse 版本接口（集群内；镜像内无 wget，统一用 curl）
kubectl -n matrix exec statefulset/matrix-synapse -- \
  curl -fsS --max-time 5 http://127.0.0.1:8008/_matrix/client/versions
# 预期：JSON 含 "versions" 数组（如 ["v1.4", ...]）

# Element 站点（集群内）
kubectl -n matrix exec deployment/matrix-element-web -- \
  wget -qO- -S http://127.0.0.1:8080/ | head -1
# 预期：HTTP/1.1 200
```

### 9.2 浏览器登录

1. 打开 `ELEMENT_URL`（Ingress 域名/IP，或 NodePort）。
2. 应看到「令通」登录页：藏青底 + 橘红光晕、全中文、无语言下拉、底部无英文外链。
3. 用 §8 创建的账号登录；建一个加密房间，互发消息，确认收发正常。

> 现网对照（测试 VM，HTTP）：浏览器取到 Element 首页；API 侧已完成「登录→建房→发消息」。该记录属 x86 测试环境，不等同 ARM64 真机通过。

## 10. 日常运维

| 操作 | 脚本 | 说明 |
|---|---|---|
| 巡检 | `scripts/05-healthcheck.sh` | Pod 状态、Synapse/Element/PG 可达性、磁盘、媒体/DB 体量、重启次数 |
| 备份 | `scripts/06-backup.sh` | PG dump + 媒体/签名密钥/配置 + ConfigMap，落 `backups/<时间戳>/` |
| 升级 | `scripts/03-upgrade.sh` | 先 `01-load-images.sh` 导入新 tar，再按 `.env` tag 滚动更新 |
| 回滚 | `scripts/04-rollback.sh [synapse|element|postgres|all]` | `kubectl rollout undo` 到上一修订 |
| 离线自检 | `scripts/07-airgap-check.sh` | 扫外部 URL、运行期包管理器、公共仓库域名残留 |

### 备份恢复要点

- 恢复 PG：`gunzip -c pg-dump.sql.gz | kubectl exec -i statefulset/matrix-postgres -- psql -U <user> <db>`
- 恢复媒体/密钥：解包 `synapse-data.tgz` 到 Synapse PVC `/data`，校验 `*.signing.key` 与库归属一致。
- 签名密钥不可与他人/他环境混用；丢失后历史房间状态无法校验。

## 11. 常见问题对照

| 现象 | 排查 |
|---|---|
| Pod ImagePullBackOff | 镜像未导入或 tag 不符；回看 §2 `ctr images list` |
| Synapse 启动报 locale/datctype 错误 | PG 初始化未用 `--locale=C`；需重建库（见清单与风险文档） |
| 浏览器打不开登录页 | 查 Ingress/NodePort、Service selector、Element 容器 8080 端口 |
| 登录提示非 HTTPS、加密不可用 | 走 §7 TLS；HTTP 下浏览器端 E2EE 受限（桌面 Electron 端除外） |
| 媒体上传失败 | 查 Synapse PVC 容量、`max_upload_size`、media_store 权限 |
| 跨网段通话不通 | 未部署 TURN/STUN；启用 Coturn 并放行 3478 UDP，详见风险文档 |
