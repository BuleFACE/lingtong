# 内网 HTTPS 配置

本文只讲 HTTPS 入口，不重复完整部署。完整步骤见 [DEPLOYMENT.md](DEPLOYMENT.md)。

## 1. 先确认端口

```bash
kubectl -n kube-system get svc traefik
```

常见输出：

```text
web        80:30080/TCP
websecure  443:30443/TCP
```

对应关系：

- HTTP：`http://<IP>:30080`
- HTTPS：`https://<IP>:30443`

如果现场用的是 `30180`，先确认它接的是哪个 entrypoint：

```bash
kubectl -n kube-system get svc traefik -o yaml | grep -A3 nodePort
```

`30180` 如果接的是 `web`，`https://IP:30180` 一定不通，因为 `web` 不终止 TLS。要么改用 `30443`，要么把 `websecure` 的 NodePort 改成 `30180`，并确认没有端口冲突。

## 2. 证书方案

### 2.1 自签 CA（内网联调）

```bash
cd server/matrix
kubectl create namespace matrix --dry-run=client -o yaml | kubectl apply -f -
./scripts/gen-selfsigned-cert.sh
```

脚本读取 `.env` 的 `INGRESS_HOST`、`SERVER_NAME` 生成 SAN。要点：

- SAN 必须包含客户端实际访问的域名和/或 IP；
- 只写 `localhost` 没用，客户端用的是 `192.168.11.37` 就必须有该 IP；
- 证书有效期、CA 私钥保管按内网规范。

创建 Secret：

```bash
kubectl -n matrix create secret tls matrix-tls \
  --cert=certs/server.crt \
  --key=certs/server.key
```

### 2.2 内网 CA（推荐生产）

用内网 CA 签发服务器证书，SAN 包含：

```text
DNS.1 = lingtong.intra
IP.1  = 192.168.11.37
```

然后创建同样的 `matrix-tls` Secret。客户端机器导入内网 CA 根证书：

```powershell
certutil -addstore -f Root .\ca.crt
```

## 3. 配置 Ingress

`server/matrix/manifests/40-ingress.yaml` 已经使用：

```yaml
annotations:
  traefik.ingress.kubernetes.io/router.entrypoints: websecure
  traefik.ingress.kubernetes.io/router.tls: "true"
spec:
  tls:
    - hosts:
        - ${INGRESS_HOST}
      secretName: ${TLS_SECRET_NAME}
```

`.env` 里保持：

```dotenv
TLS_MODE=selfsigned
TLS_SECRET_EXISTING=false
TLS_SECRET_NAME=matrix-tls
INGRESS_HOST=192.168.11.37
```

> 当前 `02-deploy.sh` 不会自动创建 `matrix-tls`，只 apply `10-secret.template.yaml`。所以先手工创建 Secret，再部署，或者部署后补 Secret 再等 Ingress 生效。

## 4. 客户端地址

HTTPS 后客户端三处必须一致：

```text
client/element-shell/src/main/config.js
  ELEMENT_URL=https://192.168.11.37:30443
  HOMESERVER_URL=https://192.168.11.37:30443

client/element-shell/assets/element-config.json
  base_url=https://192.168.11.37:30443
  server_name=192.168.11.37

server/matrix/config/.env
  HOMESERVER_URL=https://192.168.11.37:30443
  ELEMENT_URL=https://192.168.11.37:30443
```

如果证书是自签的，Windows 客户端必须先把 CA 根证书导入“受信任的根证书颁发机构”，否则 Electron 会拒绝加载。

## 5. 不要改 `SERVER_NAME`

`SERVER_NAME` 是 Matrix 身份，不是访问地址。已有账号时：

- 可以把 `http://IP:30180` 改成 `https://IP:30443`；
- 不能把 `SERVER_NAME=192.168.11.37` 改成 `lingtong.intra`，否则用户 ID、房间状态、签名链全部对不上。

要换身份域，只能新建一套数据，或做 Matrix 官方的 room/user 迁移，成本很高。

## 6. 验收

```bash
curl -vk https://192.168.11.37:30443/
curl -vk https://192.168.11.37:30443/_matrix/client/versions
```

浏览器/客户端应无证书警告；如果浏览器可以但 Electron 不行，检查客户端机器是否信任了 CA，以及是否用了 `https` 而不是 `http`。

## 7. 常见坑

| 现象 | 原因 | 处理 |
|---|---|---|
| `https://IP:30180` 超时 | 30180 接的是 Traefik `web` | 改用 30443，或把 `websecure` 映射到 30180 |
| 证书警告 | CA 未导入 / SAN 不含访问地址 | 导入 CA，重签含 IP/域名的证书 |
| 登录后空白 | `HOMESERVER_URL` 还是 http，混合内容被拦 | 三处地址统一为 https |
| 登录失败 | `SERVER_NAME` 被改 | 改回原值；身份不能变 |
| Ingress 404 | host 不匹配 | `INGRESS_HOST` 与访问 Host 一致，或加 hosts |
