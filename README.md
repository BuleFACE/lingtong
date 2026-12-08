# 令通（LingTong）

令通是面向内网私有化部署的 Matrix 协同平台，由三部分组成：

- **服务端**：Synapse + Element Web + PostgreSQL，跑在麒麟 V10 / 鲲鹏 ARM64 / k3s 上；
- **Windows 客户端**：基于 Electron 的「令通」桌面壳，直接加载 Element Web；
- **安装器**：Inno Setup 6 制作的 x64 安装包，按用户安装到 `%LOCALAPPDATA%\LingTong`。

本仓库是源码和部署代码的唯一事实源。离线交付包（7z、镜像 tar、exe）是构建产物，不放进 Git。

> 新机器第一次接手：先读 [docs/ONBOARDING.md](docs/ONBOARDING.md)，跑 `scripts/check-onboarding.ps1`（Windows）或 `scripts/check-onboarding.sh`（Linux/Git Bash），确认缺什么再开工。

## 0. 先明确三个事实

1. **Synapse 没有改源码。** 服务端直接用官方 `ghcr.io/element-hq/synapse` 镜像，定制都在 `homeserver.yaml`、K8s 清单和部署脚本里。
2. **Element Web 没有改 React 源码。** 当前是在官方 `element-web:v1.12.36` 镜像上叠加 `branding.css`、`patch.js`、`translations-zh.json` 和三个页面模板。要改 React 组件本身，必须 fork Element Web 并重新构建，成本高很多。
3. **Element 壳不是 Element Desktop 的 fork。** 它是一个独立 Electron 应用，自己创建透明无边框窗口，用 preload 注入桌面能力和部分 UI 补丁。

## 1. 仓库结构

```text
lingtong/
├─ README.md                     # 本文件：上手、开发、定制地图
├─ VERSION.lock                  # 上游版本与镜像 digest
├─ docs/
│  ├─ ONBOARDING.md              # 新机器拉取后自检与开工清单
│  ├─ DEPLOYMENT.md              # 内网离线部署教程
│  ├─ HTTPS.md                   # 内网 HTTPS / 证书 / 30180 说明
│  ├─ ARCHITECTURE.md            # 组件、端口、数据流
│  ├─ SOURCE-INVENTORY.md        # 哪些是自研、哪些是上游、改哪里
│  └─ MIGRATION.md               # 从旧交付目录迁入本仓库的对照表
├─ scripts/
│  ├─ check-onboarding.ps1       # Windows 接手自检
│  └─ check-onboarding.sh        # Linux / Git Bash 接手自检
├─ server/
│  ├─ matrix/                    # 可部署的 Matrix 服务端包
│  │  ├─ config/env.example
│  │  ├─ manifests/*.yaml
│  │  ├─ scripts/*.sh
│  │  ├─ dockerfiles/element-web/   # Element Web 定制代码（canonical）
│  │  ├─ images/                 # 只放清单和 SHA256，tar.gz 走制品库
│  │  └─ docs/
│  ├─ turn/                      # 可选：Coturn 中继
│  └─ runtime/                   # 只放说明，k3s/node/kubectl 二进制走制品库
├─ client/
│  └─ element-shell/             # Electron 壳完整源码
├─ installer/
│  └─ formal-installer/          # Inno 脚本 + 安装器品牌图
├─ vendor/                       # 可选：synapse / element-web 上游 submodule
└─ release/                      # 制品目录说明，实际文件不入 Git
```

> `server/matrix/dockerfiles/element-web` 没有单独拆到 `server/element-web`，是为了保持 `02-deploy.sh` 里的相对路径不变。它就是 Element Web 定制代码的唯一事实源。

## 2. 版本

完整清单见 `VERSION.lock`，关键版本：

| 组件 | 版本 |
|---|---|
| Synapse | 1.166.0 |
| Element Web | 1.12.36 |
| PostgreSQL | 16-alpine |
| Redis（可选） | 7-alpine |
| Coturn（可选） | 4.19.2-r0 |
| Synapse Admin | 0.11.4 |
| k3s | v1.30.6+k3s1 |
| Node.js | 22.23.2 |
| Electron | 45.6.1 |
| matrix-seshat | 6.0.1 |
| 客户端 | 0.1.0 |

## 3. 客户端开发

### 3.1 环境要求

- Windows 10 / 11 x64
- Node.js 22.23.2（或同大版本）
- PowerShell 7
- Git、7-Zip
- 可选：Inno Setup 6（打安装器时需要）

### 3.2 安装依赖

```powershell
cd client\element-shell
npm ci
```

`node_modules` 不入库。内网机器如果没有 npm 源，先在联网构建机执行 `npm ci`，把整个 `node_modules` 目录带进去；或者把 npm 缓存一起带进去后用 `npm ci --offline`。

### 3.3 运行开发版

```powershell
cd client\element-shell
npm start
```

带调试端口：

```powershell
$env:LT_CDP = "9222"
npm start
# 然后用 Chrome/Edge 打开 http://127.0.0.1:9222
```

改 Element 地址时，当前 `src/main/config.js` 里有两个常量：

```js
const ELEMENT_URL = process.env.ELEMENT_SHELL_URL || 'http://192.168.11.37:30180';
const HOMESERVER_URL = 'http://192.168.11.37:30180';
```

这是正式安装器的口径。`ELEMENT_URL` 可以用 `ELEMENT_SHELL_URL` 覆盖；`HOMESERVER_URL` 目前是写死的，换服务端时要同时改这里，或者后续把它也改成环境变量。`assets/element-config.json` 是页面配置拉取失败时的本地回落副本，也要一起改。

### 3.4 打包便携版

```powershell
cd client\element-shell
pwsh -NoProfile -File scripts\package-portable.ps1 -Clean
```

前置条件：

- `node_modules\electron\dist\electron.exe` 存在；
- 如果要写图标和版本信息，`node_modules\rcedit\bin\rcedit-x64.exe` 存在。

脚本会复制 Electron 运行时、生成精简的 `resources\app`、写入 `portable.marker` 和空 `data\`。产物默认在仓库根目录的 `令通-便携版`。

### 3.5 打包安装器

安装器工程在 `installer/formal-installer`，它期望的目录是：

```text
installer/formal-installer/
├─ app-build/stage/              # 便携版内容去掉 data/日志后的暂存目录
├─ branding/wizard.bmp
├─ branding/wizard-small.bmp
├─ redist/vc_redist.x64.exe      # 第三方运行库，不入 Git
├─ build/installer-formal.iss
└─ installer/                    # 输出目录，不入 Git
```

步骤：

1. 按 3.4 打出便携版；
2. 复制成 `app-build\stage`，删除 `data\`、`debug.log` 等运行期文件，补一个空的 `data\.keep`；
3. 改 `app-build\stage\resources\app\src\main\config.js` 和 `assets\element-config.json` 里的地址；
4. 把 `vc_redist.x64.exe` 放到 `redist\`；
5. 安装 Inno Setup 6，执行：

```powershell
& "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" `
  .\installer\formal-installer\build\installer-formal.iss
```

输出在 `installer\formal-installer\installer\`。`installer-formal.iss` 使用相对路径 `..\app-build\stage`、`..\redist`、`..\branding`，所以必须在 `build\` 目录下执行，或让 ISCC 以 `build\installer-formal.iss` 为入口。

离线构建套件（ISCC + 中文语言包 + stage + redist）不在本仓库，按 `release/README.md` 的约定单独打包。

## 4. 服务端开发

### 4.1 环境要求

- Linux ARM64（鲲鹏 920 / 麒麟 V10）
- k3s ≤ v1.30，cgroup v1
- `kubectl`、`ctr`、`openssl`
- 6 个 arm64 镜像 tar.gz

### 4.2 导入镜像

把镜像 tar.gz 放到 `server/matrix/images/`，然后：

```bash
cd server/matrix
sudo ./scripts/01-load-images.sh
sudo ctr -n k8s.io images list | grep dsh-matrix
```

### 4.3 配置

```bash
cd server/matrix
cp config/env.example config/.env
vi config/.env
```

至少确认：

```dotenv
NAMESPACE=matrix
SERVER_NAME=lingtong.intra
HOMESERVER_URL=https://lingtong.intra
ELEMENT_URL=https://lingtong.intra
INGRESS_HOST=lingtong.intra
POSTGRES_PASSWORD=...
REGISTRATION_SHARED_SECRET=...
MACAROON_SECRET=...
ENABLE_REGISTRATION=true
TLS_MODE=selfsigned
```

`SERVER_NAME` 是 Matrix 身份，写进用户 ID、房间状态和签名链。**已有账号后不能再改**。第一次部署就要用最终域名或最终 IP。

### 4.4 部署

```bash
cd server/matrix
./scripts/02-deploy.sh --dry-run
sudo ./scripts/02-deploy.sh
```

脚本会渲染 `manifests/*.yaml` 和 `dockerfiles/element-web/templates/*.tpl`，然后 `kubectl apply`。它不联网、不拉镜像，模板渲染只用内置 awk。

### 4.5 创建管理员

```bash
kubectl -n matrix exec -it statefulset/matrix-synapse -- \
  register_new_matrix_user -c /data/homeserver.yaml http://127.0.0.1:8008
```

创建完管理员后，建议把 `ENABLE_REGISTRATION` 改成 `false`，重新执行 `02-deploy.sh`。

完整步骤、TLS、端口、验收和故障处理见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 5. 定制前端代码地图

### 5.1 Element Web：所有客户端生效

路径：`server/matrix/dockerfiles/element-web/`

| 文件 | 改什么 |
|---|---|
| `context/branding/branding.css` | 品牌色、登录页、按钮、弹窗、侧栏、深色主题；隐藏通话入口；给自绘标题栏让位 |
| `context/branding/patch.js` | DOM 补丁：隐藏“语音消息/位置”菜单、隐藏本地加密缓存提示、12 色头像、隐藏“语音与视频”房间设置和通话权限、消息操作栏重排（转发提前、编辑收进“…”菜单、分享隐藏） |
| `context/branding/translations-zh.json` | 中文文案覆盖 |
| `templates/index.html.tpl` | 标题“令通”、图标、CSP、加载 `branding.css` 和 `patch.js` |
| `templates/config.json.tpl` | `brand`、homeserver、`server_name`、禁用游客/3PID/自定义 URL、默认中文、功能开关 |
| `templates/manifest.json.tpl` | PWA manifest |
| `context/branding/*.png`、`favicon.ico`、`logo.svg`、`welcome.svg`、`vector-icons/*` | 品牌图标、登录背景、多尺寸站点图标 |
| `Dockerfile` | 基于官方镜像，把品牌资源 COPY 到 `/app`，运行期不联网 |

注意：

- `branding.css`、`patch.js`、图标是烤进镜像的，改了要重打 `dsh-matrix/element-web-lingtong:1.12.36`。
- `config.json`、`index.html`、`manifest.json` 是部署时 ConfigMap 挂载的，改模板后重新执行 `02-deploy.sh` 即可。
- `patch.js` 是 DOM 级补丁，依赖 Element 1.12 的文案和 `aria-label`。升级 Element 后必须重新跑登录、消息菜单、房间设置、头像和移动端点按测试。

### 5.2 Element 壳：仅桌面客户端生效

路径：`client/element-shell/`

| 文件 | 改什么 |
|---|---|
| `src/main/config.js` | 地址、圆角/顶栏/阴影常量、Desktop/Seshat/Media 开关 |
| `src/main/window.js` | 透明无边框窗口、标题栏、窗口几何 |
| `src/main/chrome-css.js` | 注入壳体 CSS：圆角、阴影、顶栏、边框 |
| `src/main/squircle.js` | 超椭圆窗口外形 |
| `src/main/theme.js`、`palette.js` | Element 主题检测、原生标题栏配色、采样调色板 |
| `src/main/drag.js` | 内容区自绘拖拽 |
| `src/main/ipc-window.js` | 最小化/最大化/关闭 IPC |
| `src/main/tray.js` | 托盘菜单、开机自启、最近会话 |
| `src/main/page-patch.js` | 桌面端专属：隐藏“实验室/语音与视频”设置页、修被裁文字 |
| `src/preload/index.js` | 壳内最大的定制 UI 层：主题变量、内容拖拽、最小化动画、下载完成提示、下载进度条、已下载文件缓存、文件卡片装饰、IPC 桥 |
| `src/preload/desktop/*` | 通知点击定位、通话窗口入口（默认关闭）、Electron 平台桥 |
| `src/renderer/shell.css` | 壳体样式参考表，不是直接加载的样式 |
| `assets/*` | 图标、托盘图、`element-config.json` 回落配置 |
| `resources/native/seshat/*` | matrix-seshat 预编译 `.node` 和包装层 |
| `scripts/package-portable.ps1` | 便携版打包 |
| `docs/*`、`CONTRACT.md` | 架构、契约、验收文档 |

### 5.3 安装器界面

| 文件 | 改什么 |
|---|---|
| `installer/formal-installer/build/installer-formal.iss` | 中文向导、按用户安装、VC++ 检测、自启种子、卸载清理 |
| `installer/formal-installer/branding/wizard.bmp` | 侧边品牌图 164×314 |
| `installer/formal-installer/branding/wizard-small.bmp` | 右上小图 55×55 |

### 5.4 改哪里：速查

- 改品牌色 / 登录页 / 按钮 → `branding.css`
- 改菜单项、隐藏页签、头像颜色 → `patch.js`
- 改桌面窗口圆角、阴影、标题栏 → `chrome-css.js`、`squircle.js`
- 改下载提示 / 进度条 / 文件卡片 → `preload/index.js`
- 改托盘、自启、最近会话 → `tray.js`
- 改安装器中文文案 / 任务项 → `installer-formal.iss`
- 改服务端地址 / 域名 → `config/env.example` + `templates/config.json.tpl`，不要改镜像里的 bundle

## 6. 开发约定

1. **不要改上游镜像里的文件。** Element Web 的定制只放在 `dockerfiles/element-web/context` 和 `templates`；Synapse 只改 ConfigMap/Secret/清单。
2. **优先 CSS，谨慎 DOM patch。** 能用 CSS 表达的不要写 `patch.js`；必须写 DOM 补丁时，加 `data-lt-*` 幂等标记，并处理懒渲染和重复节点。
3. **Element 升级必须回归。** 当前补丁按 Element 1.12.36 的文案和 DOM 写死，升级到 1.13+ 要重新核对 `aria-label`、菜单结构和设置页类名。
4. **配置和密钥分离。** `config/.env`、`certs/`、`data/`、`backups/` 不入库；仓库里只保留 `env.example` 和 `CHANGE_ME` 占位。
5. **构建产物不入库。** `node_modules/`、`令通-便携版*`、`app-build/stage`、`installer/*.exe`、`images/*.tar.gz` 都走制品库或离线包。
6. **版本变更同步 `VERSION.lock`。** 改 Synapse、Element Web、Electron、k3s 版本时，同时更新镜像清单和验收记录。
7. **提交前跑验证。** 至少跑 `bash -n`、`02-deploy.sh --dry-run`、`05-healthcheck.sh` 和客户端登录/下载冒烟。

## 7. 验证清单

服务端：

```bash
cd server/matrix
bash -n scripts/*.sh
./scripts/02-deploy.sh --dry-run
sudo ./scripts/02-deploy.sh
./scripts/05-healthcheck.sh
```

客户端：

- 登录、退出、重新登录；
- 进入加密房间，发消息，搜索命中，重启后索引保留；
- 文件卡片下载、进度条、下载完成提示、“打开文件夹”；
- 消息悬浮条：转发、编辑进“…”菜单、分享隐藏；
- 设置页：实验室/语音与视频页签隐藏，文字不被裁；
- 托盘：显示/隐藏、开机自启、最近会话、退出；
- 断网启动不报外网请求。

## 8. 常见问题

**`ImagePullBackOff` / `ErrImageNeverPull`**
镜像没导入或 tag 不一致。先 `sudo ctr -n k8s.io images list | grep dsh-matrix`，再核对 `.env` 的 `IMAGE_TAG_*`。

**`CrashLoopBackOff`**
先看 `kubectl -n matrix logs statefulset/matrix-synapse --previous`。常见原因是 PostgreSQL 口令不一致、`SERVER_NAME` 和证书/访问地址不一致、`homeserver.yaml` 渲染后仍有未替换的 `${...}`。

**`30180` 到底是 HTTP 还是 HTTPS**
`30180` 如果接的是 Traefik 的 `web`，它不会终止 TLS，不能直接把客户端改成 `https://IP:30180`。先 `kubectl -n kube-system get svc traefik`，确认 `web`/`websecure` 的 NodePort；要么改用 `https://IP:30443`，要么把 `websecure` 的 NodePort 改成 `30180`。

**改了 `SERVER_NAME` 后登录不上**
`SERVER_NAME` 是 Matrix 身份，已有账号后不能改。保留旧值，只改访问 URL 和证书；或者接受重建整套数据。

**客户端启动后透明框 / 白屏**
先看 `client/element-shell/data/shell-events.log` 和安装目录下的 `debug.log`；确认 `config.js` 的 `ELEMENT_URL` 可达，且没有混用旧 `data`。换客户端测试时用独立 `--user-data-dir`，不要直接接管日常数据。

**换客户端后提示 `no pickle key found`**
旧 `data` 里的 token 是用旧机器/旧安装的 safeStorage 密钥加密的，新客户端读不了。备份旧 `data` 后重新登录，或给新客户端用全新的数据目录。

**安装器被 SmartScreen 拦截**
安装器未签名，内网可加白名单或后续补代码签名证书。

**`npm ci` 失败**
内网没有 npm 源。用联网构建机的 `node_modules` 整目录带入，或把 npm 缓存带入后 `npm ci --offline`。

## 9. Git 与远程

GitHub 公开仓库：<https://github.com/BuleFACE/lingtong>，默认分支 `main`。仓库已包含完整源码，克隆后按 [docs/ONBOARDING.md](docs/ONBOARDING.md) 自检即可开工。

**新机器拉取**

```bash
git clone https://github.com/BuleFACE/lingtong.git
cd lingtong
```

仓库公开可读，可直接 clone；如果要直接推送代码，需要仓库管理员把你的 GitHub 账号加为 collaborator。

**已有本地仓库**

本地作者副本保留了从 `a636888` 起的本地提交历史；GitHub 首次导入是通过 API 完成的，远程历史与本地提交 SHA 不同，但两边文件树一致（184 个文件，逐文件 blob SHA 相同）。不要把本地 `main` 直接强推到远程覆盖；继续开发建议从 GitHub 重新 clone，未提交改动用 `git diff > my.patch` 带入。

```bash
git remote add origin https://github.com/BuleFACE/lingtong.git
git remote -v
```

内网离线搬运可以打 bundle：

```bash
git bundle create lingtong-20261208.bundle --all
# 目标机
git clone lingtong-20261208.bundle lingtong
```

`release/lingtong-source-20261207.zip` 是 `git archive` 出的源码快照，不含 `.git` 历史；要保留提交历史用 bundle，不要用 zip。该快照生成于 onboarding 文档之前，最新源码以 GitHub `main` 为准。

## 10. 文档索引

- [新机器接手自检](docs/ONBOARDING.md)
- [部署教程](docs/DEPLOYMENT.md)
- [内网 HTTPS 配置](docs/HTTPS.md)
- [架构与端口](docs/ARCHITECTURE.md)
- [源码清单：哪些是自研、哪些是上游](docs/SOURCE-INVENTORY.md)
- [迁移对照表](docs/MIGRATION.md)
- `client/element-shell/CONTRACT.md`：壳的模块契约、IPC 通道、文件所有权
- `client/element-shell/docs/SHELL-CORE.md`：窗口/主题/拖拽实现
- `client/element-shell/docs/DESKTOP-CAPABILITY-PLAN.md`：桌面能力 P0/P1/P2
- `server/matrix/docs/ARM64离线部署手册.md`：原始 ARM64 部署手册
- `server/matrix/docs/未验证项与风险.md`：进内网必须现场闭环的项
