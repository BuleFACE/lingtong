# 新机器接手：拉取后自检与开工清单

这份文档给第一次拿到令通仓库的人用。目标不是重复部署手册，而是让你在动手前先确认：

- 仓库拉全了没有；
- Git 远程和工作区是否正常；
- 部署缺哪些镜像/运行时/密钥；
- 客户端开发缺哪些 Node/Electron 依赖；
- 安装器构建缺哪些 Windows 工具；
- 当前地址和 `SERVER_NAME` 是否对得上。

## 1. 先拉仓库

GitHub 公开仓库：

```bash
git clone https://github.com/BuleFACE/lingtong.git
cd lingtong
```

仓库公开可读，可直接 clone；要直接推送代码，先让仓库管理员把你的 GitHub 账号加为 collaborator。

没有远程、只有离线包时，用交付的 Git bundle：

```bash
git clone lingtong-<日期>.bundle lingtong
cd lingtong
```

只拿到源码 zip 时也能看代码，但没有提交历史；要提交/合并请用 Git 仓库或 bundle。

## 2. 先跑自检

### Windows（客户端开发 / 安装器构建）

```powershell
pwsh -NoProfile -File scripts\check-onboarding.ps1 `
  -ExpectedHost 192.168.11.37 `
  -ExpectedServerName 192.168.11.37
```

### Linux（ARM64 服务端部署）

```bash
bash scripts/check-onboarding.sh \
  --expected-host 192.168.11.37 \
  --expected-server-name 192.168.11.37
```

需要额外校验镜像 SHA256 时加 `--full`（Linux）或 `-Full`（Windows）。

输出只有三种：

- `PASS`：已满足；
- `WARN`：不阻塞，但按角色需要补齐；
- `FAIL`：必须先处理，通常是缺关键文件、`.env` 还是 `CHANGE_ME`、或敏感文件被 Git 跟踪。

脚本是只读的，不会改文件、不会装依赖、不会连集群。

## 3. 三类角色，三套材料

| 角色 | 机器 | 仓库里已有 | 仓库外必须补 |
|---|---|---|---|
| 服务端部署 | 麒麟 V10 / 鲲鹏 ARM64 / k3s | 清单、脚本、Element Web 定制、部署文档 | 6 个镜像 tar.gz、k3s 运行时、`.env`、TLS 证书 |
| 客户端开发 | Windows 10/11 x64 | Electron 壳源码、`package-lock.json`、seshat 预编译模块 | Node 22、`npm ci` 的依赖/缓存、Electron 运行时 |
| 安装器构建 | Windows | ISS、品牌图 | Inno Setup 6、`vc_redist.x64.exe`、`app-build/stage` |

一个人如果三件事都做，建议先在 Windows 上跑客户端自检，再在 ARM64 上跑服务端自检。

## 4. 服务端部署前

```bash
cd server/matrix
cp config/env.example config/.env
chmod 600 config/.env
vi config/.env
```

必须确认：

```dotenv
SERVER_NAME=192.168.11.37
HOMESERVER_URL=http://192.168.11.37:30180
ELEMENT_URL=http://192.168.11.37:30180
INGRESS_HOST=192.168.11.37
POSTGRES_PASSWORD=<强口令>
REGISTRATION_SHARED_SECRET=<随机长串>
MACAROON_SECRET=<随机长串>
```

`SERVER_NAME` 是 Matrix 身份，第一次建号后不能再改。换域名/换 IP 时，先想清楚是只换访问地址，还是连身份一起换。

镜像 tar.gz 放进 `server/matrix/images/` 后：

```bash
sudo ./scripts/01-load-images.sh
./scripts/02-deploy.sh --dry-run
sudo ./scripts/02-deploy.sh
./scripts/05-healthcheck.sh
```

完整步骤见 [DEPLOYMENT.md](DEPLOYMENT.md)，HTTPS 和 `30180` 的坑见 [HTTPS.md](HTTPS.md)。

## 5. 客户端开发前

```powershell
cd client\element-shell
npm ci
npm start
```

`npm ci` 需要能访问 npm 源。内网机器没有源时，从联网构建机带：

- 整个 `node_modules`；或
- npm 缓存 + `npm ci --offline`。

检查地址：

```text
client/element-shell/src/main/config.js
client/element-shell/assets/element-config.json
```

当前默认是 `http://192.168.11.37:30180`，`server_name=192.168.11.37`。换环境时三处一起改：

- `ELEMENT_URL`
- `HOMESERVER_URL`
- `base_url`
- `server_name`
- `permalink_prefix`

`HOMESERVER_URL` 目前在 `config.js` 里是硬编码，不是环境变量；只改 `ELEMENT_SHELL_URL` 不够。

## 6. 安装器构建前

需要：

- Inno Setup 6 的 `ISCC.exe` 和 `Languages\ChineseSimplified.isl`；
- `installer/formal-installer/redist/vc_redist.x64.exe`；
- `installer/formal-installer/app-build/stage`（便携版内容，删除 `data`/日志）；
- 两张品牌图已经在 `installer/formal-installer/branding/`。

编译：

```powershell
& "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" `
  .\installer\formal-installer\build\installer-formal.iss
```

`OutputBaseFilename` 里有硬编码的 `192.168.11.37`，换地址时同步改。

## 7. 地址一致性检查

自检脚本会把下面这些值打出来，肉眼再对一遍：

| 位置 | 关键值 |
|---|---|
| `server/matrix/config/.env` | `SERVER_NAME`、`INGRESS_HOST`、`HOMESERVER_URL`、`ELEMENT_URL` |
| `client/element-shell/src/main/config.js` | `ELEMENT_URL`、`HOMESERVER_URL` |
| `client/element-shell/assets/element-config.json` | `base_url`、`server_name`、`permalink_prefix` |
| `installer/formal-installer/build/installer-formal.iss` | `OutputBaseFilename` |

最容易犯的错：

- 服务端上了 HTTPS，客户端还在 `http://`；
- 改了 `SERVER_NAME`，但数据库还是旧账号；
- 只改了 Element Web 的 `base_url`，没改壳的 `HOMESERVER_URL`；
- `30180` 接的是 Traefik `web`，却用 `https://IP:30180` 访问。

## 8. 自检结果怎么处理

| 结果 | 含义 | 处理 |
|---|---|---|
| `FAIL 缺少 server/matrix/...` | 仓库没拉全或目录被裁剪 | 重新 clone，检查 `.gitignore` 是否误伤 |
| `FAIL .env 的 ... 仍是 CHANGE_ME` | 还没填部署参数 | 按第 4 节填 `.env` |
| `FAIL Git 跟踪了敏感或大文件` | 有人把 `.env`、镜像、exe 提交了 | 从 Git 移除并加 `.gitignore`，不要直接 push |
| `WARN 镜像 tar.gz 只有 0 个` | 只拿了源码，没拿离线镜像 | 从离线包带入 `images/` |
| `WARN 没有 remote` | 本地仓库未配置远程 | `git remote add origin ...` 或继续用 bundle |
| `WARN 没有 Electron 运行时` | 没跑过 `npm ci` | 联网机器 `npm ci` 后带入，或配内网 npm 源 |
| `WARN 未找到 ISCC.exe` | 不是安装器构建机 | 装 Inno Setup 6，或用离线构建套件 |
| `WARN 缺少 app-build/stage` | 还没打便携版 | 先跑 `scripts/package-portable.ps1`，再复制为 stage |

## 9. 开工流程

1. 从 `main` 开分支，例如 `feature/xxx` 或 `fix/xxx`；
2. 只改自己负责的层：

   - 服务端 → `server/matrix/`
   - Element Web overlay → `server/matrix/dockerfiles/element-web/`
   - 壳 → `client/element-shell/`
   - 安装器 → `installer/formal-installer/`

3. 改完至少跑：

   ```bash
   bash -n server/matrix/scripts/*.sh
   cd server/matrix && ./scripts/02-deploy.sh --dry-run
   ```

   ```powershell
   cd client\element-shell
   npm start
   ```

4. 提交前再跑一次自检，确认没有新增 `FAIL`；
5. 不要提交 `data/`、`node_modules/`、`certs/`、`.env`、`images/*.tar.gz`、`app-build/stage`、安装器 exe/7z。

## 10. 第一次验收

服务端至少确认：

- `05-healthcheck.sh` 为 `FAIL=0`；
- `https://<入口>/` 能出 Element Web；
- `/_matrix/client/versions` 返回 200；
- 管理员能登录、发消息。

客户端至少确认：

- 登录、退出、重登；
- 加密房间搜索命中，重启后索引还在；
- 文件下载、进度条、下载完成提示；
- 托盘、开机自启、深链；
- 断网启动不请求公网。

更多验收项见根目录 `README.md` 第 7 节和 `client/element-shell/docs/WIN10-CHECKLIST.md`。
