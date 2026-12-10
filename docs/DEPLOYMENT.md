# 令通内网离线部署教程

> 适用：麒麟 V10 / 鲲鹏 920 / ARM64 / k3s ≤ v1.30 / cgroup v1。
> 目标：在完全断公网的内网环境，从零部署 Synapse + Element Web + PostgreSQL，并让 Windows 客户端登录使用。
>
> 本文用 `lingtong.intra` 作示例域名；当前正式安装器口径是 `192.168.11.37:30180`。实际部署时把 `SERVER_NAME`、`INGRESS_HOST`、`HOMESERVER_URL`、`ELEMENT_URL` 换成你的最终地址，不要混用示例值和正式值。

## 1. 部署拓扑

```text
Windows 客户端（令通 Electron 壳）
        │  https://<INGRESS_HOST>
        ▼
Traefik Ingress（k3s 自带）
   ├─ /            -> matrix-element（Element Web :8080）
   ├─ /_matrix     -> matrix-synapse（Synapse :8008）
   └─ /admin       -> matrix-synapse-admin（:80）
                          │
                          ▼
                    PostgreSQL :5432
                    Synapse media_store（PVC）
```

可选组件：Redis（共享缓存，OnlyOffice 协同会话依赖）、Coturn（TURN/STUN 中继）。
`OFFICE_ENABLED=true`（默认）时部署脚本会自动拉起 Redis、OnlyOffice 9.3 与「我的文件」服务。

## 2. 前置条件

| 项 | 要求 |
|---|---|
| CPU 架构 | `aarch64` |
| 操作系统 | 麒麟 V10，内核 4.19 |
| cgroup | **v1**；`/sys/fs/cgroup/cgroup.controllers` 不存在 |
| k3s | ≤ v1.30.x；禁止 v1.36（4.19 内核缺 cpuset v2，起不来） |
| 磁盘 | 建议 ≥ 100 GB；根分区可用 ≥ 30% |
| 内存 | 建议 ≥ 8 GB |
| 网络 | 部署机与客户端互通；不需要公网 |
| 工具 | `kubectl`、`ctr`、`openssl`、`tar`、`gunzip` |

> 下文 `kubectl` 指 k3s 自带的 kubectl。非 root 用户如果提示 `The connection to the server localhost:8080 was refused`，改用 `sudo k3s kubectl`，或 `export KUBECONFIG=/etc/rancher/k3s/k3s.yaml` 后重试。

检查：

```bash
uname -m
cat /etc/os-release
test ! -f /sys/fs/cgroup/cgroup.controllers && echo "cgroup v1 OK"
df -h /
free -h
```

如果检测到 cgroup v2，先在 grub 追加 `systemd.unified_cgroup_hierarchy=0`，重启后再继续。不要尝试在 4.19 内核上跑 cgroup v2 的 k3s。

## 3. 目录约定

本教程假设：

- 仓库放在 `/opt/lingtong`；
- 离线交付包解压在 `/opt/lingtong-offline`；
- 镜像 tar 放在 `/opt/lingtong/server/matrix/images/`；
- 服务端配置写在 `/opt/lingtong/server/matrix/config/.env`。

实际路径可以不同，命令里的路径跟着改。

## 4. 安装 k3s（离线）

优先使用离线交付包里的脚本：

```bash
cd /opt/lingtong-offline
sudo ./07-脚本/install-k3s.sh
```

脚本做四件事：

1. 校验 `aarch64` 和 cgroup v1；
2. 安装 `06-运行时/k3s-arm64` 到 `/usr/local/bin/k3s`；
3. 把 `06-运行时/k3s-airgap-images-arm64.tar.zst` 放到 `/var/lib/rancher/k3s/agent/images/`；
4. 写 systemd 单元并启动，等待节点 Ready。

验证：

```bash
sudo k3s kubectl get nodes -o wide
sudo k3s --version
```

版本必须是 `v1.30.x`。如果不是，停止，换正确二进制，不要继续。

如果手工安装，至少确认：

```bash
sudo install -m 0755 06-运行时/k3s-arm64 /usr/local/bin/k3s
sudo mkdir -p /var/lib/rancher/k3s/agent/images
sudo cp 06-运行时/k3s-airgap-images-arm64.tar.zst /var/lib/rancher/k3s/agent/images/
```

systemd 单元参考交付包的 `install-k3s.sh`，不要用官方 `install.sh` 联网安装。

## 5. 导入镜像

把 9 个 arm64 镜像 tar.gz 放到：

```text
/opt/lingtong/server/matrix/images/
```

其中 `dsh-matrix-office-files-1.0.0-arm64.tar.gz` 与 `dsh-matrix-office-fonts-1.0.0-arm64.tar.gz`
是本地构建产物（COPY-only，不联网）：先导入原 7 个镜像，再用已导入的 Synapse 基础镜像
构建并归档，最后整体再导一次。字体文件已在仓库 `server/office-fonts/fonts/`，无需现场再传。

```bash
cd /opt/lingtong/server/matrix
sudo ./scripts/01-load-images.sh                    # 先导入 7 个（含 onlyoffice:9.3）
./scripts/build-only/04-build-office-files.sh       # 我的文件服务
./scripts/build-only/05-build-office-fonts.sh       # OnlyOffice 中文字体包
# 把两个脚本打印的 sha256 追加到 images/SHA256SUMS（随构建机变化，仓库不固化）
sudo ./scripts/01-load-images.sh                    # 再导入一次，把两个新镜像也导入
```

脚本会先 `sha256sum -c SHA256SUMS`，再用 `gunzip -c | ctr -n k8s.io images import -` 导入，最后把
`coturn:latest`、`synapse-admin:latest`、`onlyoffice:9.3` 重打成固定版本 tag。

验证：

```bash
sudo ctr -n k8s.io images list | grep dsh-matrix
```

应看到：

```text
dsh-matrix/synapse:1.166.0
dsh-matrix/element-web-lingtong:1.12.36
dsh-matrix/postgres:16-alpine
dsh-matrix/redis:7-alpine
dsh-matrix/coturn:4.19.2-r0
dsh-matrix/synapse-admin:0.11.4
dsh-matrix/onlyoffice:9.3
dsh-matrix/office-files:1.0.0
dsh-matrix/office-fonts:1.0.0
```

如果 `01-load-images.sh` 报 `ctr: content digest ... not found`，先确认 tar.gz 完整，再重试；不要跳过 SHA 校验。

## 6. 配置 `.env`

```bash
cd /opt/lingtong/server/matrix
cp config/env.example config/.env
chmod 600 config/.env
vi config/.env
```

必须改的项：

```dotenv
NAMESPACE=matrix
SERVER_NAME=lingtong.intra
HOMESERVER_URL=https://lingtong.intra
ELEMENT_URL=https://lingtong.intra
INGRESS_HOST=lingtong.intra
POSTGRES_PASSWORD=<强口令>
REGISTRATION_SHARED_SECRET=<随机长串>
MACAROON_SECRET=<随机长串>
ENABLE_REGISTRATION=true
TLS_MODE=selfsigned
TLS_SECRET_EXISTING=false
TLS_SECRET_NAME=matrix-tls
```

说明：

- `SERVER_NAME` 是 Matrix 身份，写进 `@user:<SERVER_NAME>`、房间状态和签名链。**第一次建号后不可改**。
- `HOMESERVER_URL`、`ELEMENT_URL` 必须是客户端浏览器/Electron 能访问的地址；HTTPS 时两个都用 `https://`，不要一个 HTTPS 一个 HTTP，否则会被混合内容拦截。
- `INGRESS_HOST` 必须和证书 SAN、Ingress host 一致。没有内网 DNS 时，可以先用最终 IP，但 IP 变了会很麻烦；推荐内网域名 + hosts/DNS。
- `.env` 不入库，权限设 600。

生成随机口令：

```bash
openssl rand -base64 32
```

## 7. TLS

> 更细的端口、证书 SAN、客户端信任和 `30180` 坑见 [HTTPS.md](HTTPS.md)。

当前 `02-deploy.sh` 只 apply `10-secret.template.yaml`（数据库/注册/宏密钥），**不会自动创建 `matrix-tls`**。TLS Secret 需要先手工创建。

### 7.1 自签 CA（内网联调最快）

```bash
cd /opt/lingtong/server/matrix
kubectl create namespace matrix --dry-run=client -o yaml | kubectl apply -f -
./scripts/gen-selfsigned-cert.sh
```

脚本会在 `certs/` 生成：

```text
ca.crt  ca.key  server.crt  server.key  server.csr  san.cnf
```

创建 Secret：

```bash
kubectl -n matrix create secret tls matrix-tls \
  --cert=certs/server.crt \
  --key=certs/server.key
```

把 `certs/ca.crt` 导入每台 Windows 的“受信任的根证书颁发机构”：

```powershell
certutil -addstore -f Root .\ca.crt
```

### 7.2 内网 CA（推荐生产）

用内网 CA 给 `INGRESS_HOST` 签服务器证书，SAN 必须包含实际访问的域名和/或 IP：

```bash
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -days 825 -sha256 -extfile san.cnf -extensions ext -out server.crt

kubectl -n matrix create secret tls matrix-tls \
  --cert=server.crt --key=server.key
```

客户端机器需要信任内网 CA 根证书。没有 DNS 时，证书 SAN 要包含 IP，客户端用 IP 访问。

### 7.3 入口端口

先看 Traefik：

```bash
kubectl -n kube-system get svc traefik
```

k3s 默认常见：

```text
80:30080/TCP
443:30443/TCP
```

如果 HTTPS 是 `30443`，访问地址就是：

```text
https://<INGRESS_HOST>:30443
```

如果一定要用 `30180`，必须确认这个 NodePort 接的是 `websecure`，不是 `web`。`30180` 如果接的是 HTTP `web`，`https://IP:30180` 不会通。改法：

```bash
kubectl -n kube-system edit svc traefik
# 把 websecure 的 nodePort 改成 30180
# 如果 30180 已被 web 占用，先把 web 挪到其他端口
```

改完确认：

```bash
kubectl -n kube-system get svc traefik -o wide
curl -vk https://<INGRESS_HOST>:30180
```

## 8. 部署

先 dry-run：

```bash
cd /opt/lingtong/server/matrix
./scripts/02-deploy.sh --dry-run
```

看输出里没有未替换的 `${...}`、没有 `CHANGE_ME`，再正式部署：

```bash
sudo ./scripts/02-deploy.sh
```

脚本会：

1. 渲染 `manifests/*.yaml`；
2. 渲染 `dockerfiles/element-web/templates/config.json.tpl`、`index.html.tpl`、`manifest.json.tpl`；
3. apply namespace、secret、configmap；
4. 部署 PostgreSQL、Synapse、Element Web；
5. 按 `REDIS_ENABLED`、`COTURN_ENABLED`、`ADMIN_ENABLED` 部署可选组件；
6. 按 `OFFICE_ENABLED` 部署 OnlyOffice、我的文件服务和同源反代 Middleware/Ingress
   （自动探测 Traefik Middleware CRD group；同时创建 `office-config` ConfigMap，
   由 initContainer 把 `default.json` 与 `core-fonts/` 复制进可写卷后挂载）；
7. apply Ingress；
8. 等待 rollout（OnlyOffice 首次启动初始化较久，单独给 600s）。

部署后：

```bash
kubectl -n matrix get pods -o wide
kubectl -n matrix get ingress
# 文档服务与文件服务的同源入口
curl -k https://<INGRESS_HOST>:30180/officeserver/healthcheck
curl -k https://<INGRESS_HOST>:30180/files-api/health
```

## 9. 创建管理员

```bash
kubectl -n matrix exec -it statefulset/matrix-synapse -- \
  register_new_matrix_user -c /data/homeserver.yaml http://127.0.0.1:8008
```

按提示输入用户名、密码，选择 `yes` 设为管理员。

创建完建议关闭开放注册：

```bash
vi config/.env
# ENABLE_REGISTRATION=false
sudo ./scripts/02-deploy.sh
```

## 10. 验证

```bash
cd /opt/lingtong/server/matrix
./scripts/05-healthcheck.sh
```

应看到 `PASS`，且 `FAIL=0`。再手工验证：

```bash
kubectl -n matrix get pods
kubectl -n matrix logs statefulset/matrix-synapse --tail=100
curl -k https://<INGRESS_HOST>:30443/_matrix/client/versions
curl -k https://<INGRESS_HOST>:30443/
```

如果 `curl` 不通，先看 Ingress 和 Service：

```bash
kubectl -n matrix describe ingress matrix-ingress
kubectl -n matrix get svc
kubectl -n kube-system logs -l app.kubernetes.io/name=traefik --tail=100
```

## 11. Windows 客户端安装

安装器在离线交付包的 `02-客户端-Windows/`，或 `release/` 制品目录。静默安装：

```powershell
.\LingTong-0.1.0-x64-setup-<地址>.exe /VERYSILENT /SUPPRESSMSGBOXES `
  /NORESTART /TASKS="desktopicon,startup" `
  /DIR="$env:LOCALAPPDATA\LingTong" /LOG="$env:TEMP\lingtong-install.log"
```

安装后确认地址：

```text
%LOCALAPPDATA%\LingTong\resources\app\src\main\config.js
%LOCALAPPDATA%\LingTong\resources\app\assets\element-config.json
```

两个文件里的 `ELEMENT_URL`、`HOMESERVER_URL`、`base_url`、`server_name` 必须一致。`server_name` 是 Matrix 身份，不是访问地址；已有账号时不要为了换 IP 改它。

首次登录：

1. 启动令通；
2. 输入管理员创建的用户名/密码；
3. 如果提示证书不受信任，先导入内网 CA 根证书；
4. 进入房间，发一条消息，确认 Element Web 和 Synapse 都正常。

换客户端测试时，不要直接接管日常在用的 `data\`。用独立目录：

```powershell
.\LingTong.exe --user-data-dir="D:\LingTong-test\data"
```

如果旧 `data` 报 `no pickle key found`，那是旧 safeStorage 密钥解不开旧 token；备份后重新登录，或使用全新数据目录。

## 12. 日常运维

### 12.1 巡检

```bash
cd /opt/lingtong/server/matrix
./scripts/05-healthcheck.sh
```

### 12.2 备份

```bash
./scripts/06-backup.sh
```

备份内容：

- `pg-dump.sql.gz`
- `synapse-data.tgz`（`media_store` + `*.signing.key`）
- `element-config.yaml`
- `synapse-config.yaml`

签名密钥丢失会导致房间状态校验失效，`synapse-data.tgz` 和 `pg-dump.sql.gz` 要分开妥善保管。

### 12.3 升级

1. 把新镜像 tar.gz 放到 `images/`；
2. `sudo ./scripts/01-load-images.sh`；
3. 修改 `.env` 里的 `IMAGE_TAG_*`；
4. `sudo ./scripts/03-upgrade.sh`；
5. `./scripts/05-healthcheck.sh`。

升级前先 `06-backup.sh`。

### 12.4 回滚

```bash
./scripts/04-rollback.sh          # 全部核心负载
./scripts/04-rollback.sh synapse  # 仅 Synapse
./scripts/04-rollback.sh element  # 仅 Element Web
```

## 13. 修改 Element Web 后重新出镜像

改 `server/matrix/dockerfiles/element-web/context/branding/*` 或 `templates/*` 后：

```bash
cd /opt/lingtong/server/matrix/dockerfiles/element-web

docker buildx build --platform linux/arm64 \
  -t dsh-matrix/element-web-lingtong:1.12.36 \
  --load --provenance=false .

docker save dsh-matrix/element-web-lingtong:1.12.36 \
  | gzip -9 > dsh-matrix-element-web-lingtong-1.12.36-arm64.tar.gz
```

把新 tar 放回 `images/`，更新 `SHA256SUMS`，再 `01-load-images.sh` 和 `03-upgrade.sh`。

注意：`config.json`、`index.html`、`manifest.json` 是 ConfigMap 挂载的，改模板不需要重打镜像；`branding.css`、`patch.js`、图标是烤进镜像的，必须重打。

## 14. 故障排查

| 现象 | 先看什么 | 处理 |
|---|---|---|
| `ImagePullBackOff` | `ctr images list`、`.env` 的 `IMAGE_TAG_*` | 重新导入镜像，核对 tag |
| `CrashLoopBackOff` | `kubectl logs ... --previous` | 常见是 PG 口令、`SERVER_NAME`、渲染残留 `${...}` |
| Ingress 502 | `kubectl get svc`、`kubectl logs` | Element/Synapse Service 没就绪，或端口不对 |
| `https://IP:30180` 不通 | `kubectl -n kube-system get svc traefik` | 30180 接的是 web，不是 websecure；改用 30443 或改 NodePort |
| 登录提示证书错误 | 客户端根证书 | 导入内网 CA；证书 SAN 必须含访问域名/IP |
| 登录后房间全空 | `SERVER_NAME` 是否被改 | 改回原值；身份不能变 |
| 客户端透明框/白屏 | 安装目录 `debug.log`、`data/shell-events.log` | 确认 `ELEMENT_URL` 可达、没有混用旧 `data` |
| 旧数据 `no pickle key found` | 旧 `data` | 备份后重新登录，或用新数据目录 |
| `register_new_matrix_user` 找不到 | Synapse 镜像 | 在 `statefulset/matrix-synapse` 容器内执行，确认 `homeserver.yaml` 路径 |

## 15. 验收清单

- [ ] `kubectl get nodes` 为 Ready，k3s 版本 ≤ v1.30
- [ ] 9 个 `dsh-matrix/*` 镜像已导入
- [ ] `05-healthcheck.sh` 为 `FAIL=0`
- [ ] `/officeserver/healthcheck` 返回 200，`/files-api/health` 返回 200
- [ ] 聊天里的 Office 文件可预览、可转存；我的文件面板可编辑保存并发送到聊天
- [ ] `https://<INGRESS_HOST>:<端口>/` 返回 Element Web
- [ ] `/_matrix/client/versions` 返回 200
- [ ] 管理员账号可登录
- [ ] 客户端可登录、发消息、收消息
- [ ] 加密房间搜索命中，重启后索引保留
- [ ] 文件下载、进度条、下载完成提示正常
- [ ] 托盘、开机自启、深链正常
- [ ] 断网启动不请求公网
- [ ] 备份、巡检、回滚脚本各跑一次
