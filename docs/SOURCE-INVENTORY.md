# 源码清单：哪些是自研，哪些是上游

这份清单回答两个问题：

1. 仓库里到底有哪些代码？
2. 哪些是定制前端界面，改的时候应该改哪个文件？

## 1. 四层结构

| 层 | 目录 | 性质 | 是否改源码 |
|---|---|---|---|
| 服务端部署层 | `server/matrix/` | 自研脚本 + K8s 清单 + 配置 | 改脚本/配置，不改 Synapse |
| Element Web overlay | `server/matrix/dockerfiles/element-web/` | 自研 CSS/JS/模板 + 品牌资源 | 改 overlay，不改 React |
| Element 壳 | `client/element-shell/` | 自研 Electron 应用 | 直接改源码 |
| 安装器/发布层 | `installer/formal-installer/` | 自研 Inno 脚本 + 品牌图 | 直接改脚本/图 |

## 2. 服务端部署层

```text
server/matrix/
├─ config/env.example
├─ manifests/00-namespace.yaml
├─ manifests/10-secret.template.yaml
├─ manifests/20-configmap-synapse.yaml
├─ manifests/21-configmap-postgres-init.yaml
├─ manifests/30-postgres.yaml
├─ manifests/31-synapse.yaml
├─ manifests/32-element-web.yaml
├─ manifests/33-redis.yaml
├─ manifests/34-coturn.yaml
├─ manifests/35-synapse-admin.yaml
├─ manifests/40-ingress.yaml
├─ scripts/01-load-images.sh
├─ scripts/02-deploy.sh
├─ scripts/03-upgrade.sh
├─ scripts/04-checksum.sh
├─ scripts/04-rollback.sh
├─ scripts/05-healthcheck.sh
├─ scripts/06-backup.sh
├─ scripts/07-airgap-check.sh
├─ scripts/gen-selfsigned-cert.sh
└─ scripts/build-only/03-pull-and-save.sh
```

这些是自研的部署代码。Synapse 本身是官方镜像，没有 Python 源码改动。

## 3. Element Web overlay（所有 Web 用户可见）

这是“定制前端界面”的第一层，路径固定为：

```text
server/matrix/dockerfiles/element-web/
```

### 3.1 直接改界面外观

| 文件 | 具体定制 |
|---|---|
| `context/branding/branding.css` | 品牌色 `#4d6bfe`/`#7d93ff`；登录页收口；隐藏语言选择器；隐藏 Element/Matrix/GitHub 底链；登录卡片实底；按钮/弹窗/侧栏/深色主题；隐藏视频/语音通话入口；房间头部给自绘标题栏让位 |
| `context/branding/patch.js` | 隐藏输入框“…”菜单里的“语音消息”“位置”；隐藏设置页“无法安全地在本地缓存加密消息”等提示；12 组头像色板；隐藏房间设置“语音与视频”页签和“通话”权限；消息操作栏重排：悬浮条补“转发”、编辑收进“…”菜单、菜单里的“分享/转发”隐藏 |
| `context/branding/translations-zh.json` | 覆盖 `console_dev_note` 中文文案 |
| `context/branding/*.png`、`favicon.ico`、`logo.svg`、`welcome.svg` | 品牌图标、登录背景、多尺寸 favicon |
| `context/branding/vector-icons/*` | Element 图标资源替换 |

### 3.2 改页面结构/配置

| 文件 | 具体定制 |
|---|---|
| `templates/index.html.tpl` | 标题“令通”、图标、CSP、加载 `branding.css?v=33` 和 `patch.js?v=11` |
| `templates/config.json.tpl` | `brand=令通`、`default_server_config`、`base_url=${HOMESERVER_URL}`、`server_name=${SERVER_NAME}`、禁用游客/3PID/自定义 URL、默认 `zh-hans`、`custom_translations_url`、`branding` 资源、`desktop_builds.available=false` |
| `templates/manifest.json.tpl` | PWA manifest |
| `Dockerfile` | 基于 `ghcr.io/element-hq/element-web:v1.12.36`，COPY 品牌资源，运行期不联网 |

### 3.3 没有入库的部分

- Element Web 的 React/TypeScript 源码：当前没有 fork，也没有改组件；
- `node_modules`、`dist`、构建缓存：不入库。

如果以后要改 React 组件本身，必须：

1. 在 `vendor/element-web` 引入上游源码；
2. fork 并改组件；
3. 用自定义 Dockerfile 构建；
4. 保留现在的 overlay 作为品牌层，避免两套改动打架。

## 4. Element 壳（仅 Windows 桌面）

路径：`client/element-shell/`

### 4.1 主进程

| 文件 | 具体定制 |
|---|---|
| `src/main/index.js` | 应用入口；`unsafely-treat-insecure-origin-as-secure`；AUMID `com.lingtong.desktop`；`disable-features=CalculateNativeWinOcclusion`；`LT_CDP` 调试 |
| `src/main/config.js` | 地址；`RADIUS=24`、`SQUIRCLE_N=4`、`TOPBAR_H=40`、`SHADOW_MARGIN=3`、`RESIZE_EDGE=6`；Desktop/Seshat/Media 开关；深链 scheme `lingtong` |
| `src/main/window.js` | 单窗口创建；直载 Element Web；窗口几何持久化；`chromeController`；页面补丁注入 |
| `src/main/chrome-css.js` | 注入壳体 CSS：圆角、阴影、顶栏、边框、CSS 变量 |
| `src/main/squircle.js` | 超椭圆窗口外形路径 |
| `src/main/theme.js`、`palette.js` | preload 检测主题 → IPC → `setTitleBarOverlay` + 页面 CSS 变量；调色板来自真实 Element 1.12.36 采样 |
| `src/main/drag.js` | 主进程 16ms 跟随光标的自绘拖拽，避免 `-webkit-app-region: drag` 吞点击 |
| `src/main/ipc-window.js` | 最小化/最大化/关闭 IPC |
| `src/main/tray.js` | 托盘菜单、开机自启、最近会话、退出 |
| `src/main/page-patch.js` | 桌面端隐藏设置页“实验室/语音与视频”页签、修被裁文字、补省略号/tooltip |
| `src/main/desktop/*` | 桌面平台服务：自启、深链、媒体、seshat、平台桥 |

### 4.2 preload / 页面 UI

| 文件 | 具体定制 |
|---|---|
| `src/preload/index.js` | 壳内最大的定制 UI 层：主题检测/CSS 变量、内容区拖拽、最小化/还原动画、下载完成 toast、下载进度条、已下载文件缓存、文件卡片装饰、窗口动作 IPC、最大化状态、可选通知/通话 UI |
| `src/preload/desktop/call-ui.js` | 通话窗口入口（默认关闭） |
| `src/preload/desktop/electron-bridge.js` | Electron 平台桥 |
| `src/preload/desktop/notify-ui.js` | 通知点击定位 |
| `src/renderer/shell.css` | 壳体样式参考表，不是直接加载的样式；实际 CSS 由 `chrome-css.js` 注入 |

### 4.3 资源与原生模块

| 文件 | 用途 |
|---|---|
| `assets/icon.ico`、`icon-256.png`、`src-144/152/180.png`、`tray-16/32.png` | 应用/托盘图标 |
| `assets/element-config.json` | 页面配置拉取失败时的本地回落 |
| `resources/native/seshat/index.js`、`index.node` | matrix-seshat 加密消息本地索引 |
| `scripts/package-portable.ps1` | 便携版打包 |
| `docs/*`、`CONTRACT.md` | 架构、契约、验收 |

### 4.4 不入库的运行数据

- `data/`：登录态、缓存、IndexedDB、Local Storage；
- `令通-便携版*`：打包产物；
- `evidence/`：验收截图；
- `tools/theme-probe/userData/`：探针的浏览器数据；
- `tools/theme-probe/facts-*.json`、`theme-probe.jsonl`：探针运行记录；
- `*.7z`、`*.log`、`*.pid`。

## 5. 安装器/发布层

| 文件 | 用途 |
|---|---|
| `installer/formal-installer/build/installer-formal.iss` | 中文向导、按用户安装、VC++ 检测、自启种子、卸载清理 |
| `installer/formal-installer/branding/wizard.bmp` | 侧边品牌图 164×314 |
| `installer/formal-installer/branding/wizard-small.bmp` | 右上小图 55×55 |

`vc_redist.x64.exe`、`ISCC.exe`、`app-build/stage`、`installer/*.exe` 都是第三方或构建产物，不入库。

## 6. 上游源码

| 上游 | 当前是否入库 | 说明 |
|---|---|---|
| Synapse | 否 | 用官方镜像，只改配置 |
| Element Web | 否 | 用官方镜像 + overlay，不改 React |
| matrix-seshat | 预编译 `.node` 入库 | 源码在 `resources/native/seshat` 的包装层，二进制是构建依赖 |
| k3s / Node / Inno | 否 | 运行时/构建工具，走离线包 |

## 7. 快速判断改哪里

| 你想改 | 改这里 |
|---|---|
| 登录页背景、品牌色、按钮 | `server/matrix/dockerfiles/element-web/context/branding/branding.css` |
| 隐藏某个菜单/页签/权限 | `.../context/branding/patch.js` |
| 站点标题、CSP、加载版本号 | `.../templates/index.html.tpl` |
| homeserver、server_name、功能开关 | `.../templates/config.json.tpl` |
| 桌面窗口圆角、阴影、标题栏 | `client/element-shell/src/main/chrome-css.js`、`squircle.js` |
| 托盘、自启、最近会话 | `client/element-shell/src/main/tray.js` |
| 下载提示、进度条、文件卡片 | `client/element-shell/src/preload/index.js` |
| 安装器中文文案、任务项、路径 | `installer/formal-installer/build/installer-formal.iss` |
