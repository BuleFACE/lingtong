# 架构与端口

## 1. 总览

```text
┌─────────────────────────────────────────────────────────────┐
│ Windows 客户端（Electron 45.6.1）                            │
│  main: 窗口/托盘/主题/拖拽/IPC                               │
│  preload: 下载提示/进度条/文件缓存/UI 补丁                   │
│  seshat: 加密消息本地索引                                    │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTPS
                           ▼
┌─────────────────────────────────────────────────────────────┐
│ k3s / Traefik Ingress                                       │
│  /             -> matrix-element:8080（Element Web）        │
│  /_matrix      -> matrix-synapse:8008（Synapse）            │
│  /admin        -> matrix-synapse-admin:80（可选）           │
│  /officeserver -> lt-onlyoffice:80（OnlyOffice 9.3，同源）  │
│  /files-api    -> lt-office-files:8090（我的文件服务）      │
└──────────────────────────┬──────────────────────────────────┘
                           │
        ┌──────────────────┼──────────────────┐
        ▼                  ▼                  ▼
┌───────────────┐  ┌───────────────┐  ┌───────────────┐
│ PostgreSQL 16 │  │ Redis 7       │  │ Coturn（可选） │
│ 用户/房间/事件 │  │ OnlyOffice 会话│  │ TURN/STUN     │
└───────────────┘  └───────────────┘  └───────────────┘

┌───────────────────────────────┐  ┌───────────────────────────────┐
│ OnlyOffice 9.3                │  │ 我的文件服务                   │
│ 文档预览 / 编辑 / 保存回调      │  │ 转存 / 列表 / 下载 / 回调落盘   │
│ 经 /officeserver 同源反代暴露   │◄─┤ SQLite 元数据 + PVC 文件卷      │
└───────────────────────────────┘  └───────────────────────────────┘
```

OnlyOffice 与文件服务之间只用集群内地址互调：docservice 从
`http://lt-office-files:8090/files-api/office/download/...` 拉取原文，保存时回调
`.../files-api/office/callback/...`（status=2/6 下载新文件覆盖原文件），
不经过 Ingress 与 TLS。浏览器只访问同源 `/officeserver/` 与 `/files-api/`。

## 2. 组件职责

| 组件 | 职责 | 是否定制 |
|---|---|---|
| Synapse | Matrix homeserver：登录、房间、事件、媒体、联邦 | 只改配置，不改源码 |
| Element Web | Web 客户端：聊天界面、设置、加密 | 官方镜像 + CSS/DOM/模板 overlay |
| Element 壳 | Windows 桌面容器：窗口、托盘、下载、主题 | 自研 Electron 源码 |
| PostgreSQL | Synapse 主库 | 官方镜像 |
| Redis | 缓存/推送（可选） | 官方镜像 |
| Coturn | TURN/STUN 中继（可选） | 官方镜像 + 配置 |
| Synapse Admin | 管理后台（可选） | 官方镜像 |
| OnlyOffice 9.3 | 聊天/我的文件里的 Office 文档预览与编辑 | 官方 arm64 镜像 + 环境变量/数据卷 |
| 我的文件服务 | 聊天附件转存、文件列表、编辑器配置、保存回调 | 自研（Python 标准库） |
| Traefik | k3s 自带 Ingress；OnlyOffice 路径需 StripPrefix + X-Forwarded-Host | 加 Middleware |

## 3. 端口

| 端口 | 组件 | 说明 |
|---|---|---|
| 6443 | k3s API | 集群管理 |
| 30080 | Traefik HTTP NodePort | 默认 HTTP 入口 |
| 30443 | Traefik HTTPS NodePort | 默认 HTTPS 入口 |
| 30180 | 现场映射 | 正式安装器当前使用；必须确认接的是 web 还是 websecure |
| 8080 | Element Web | 集群内 |
| 8008 | Synapse | 集群内 |
| 5432 | PostgreSQL | 集群内 |
| 6379 | Redis | 集群内；OnlyOffice 协同会话依赖，`OFFICE_ENABLED=true` 时自动拉起 |
| 80 | OnlyOffice docservice | 集群内 `lt-onlyoffice`，对外只经 `/officeserver` 同源反代 |
| 8090 | 我的文件服务 | 集群内 `lt-office-files`，对外只经 `/files-api` 同源反代 |
| 3478/5349 | Coturn | UDP/TCP，可选 |
| 19090 | Synapse metrics | 集群内，可选 |

## 4. 身份与地址

Matrix 里有两个容易混淆的概念：

- `SERVER_NAME`：身份域，例如 `lingtong.intra`。用户 ID 是 `@alice:lingtong.intra`。**建号后不可改**。
- `HOMESERVER_URL` / `ELEMENT_URL`：浏览器实际访问的地址，例如 `https://lingtong.intra`。可以换 IP、换端口、加反代，但不能和 `SERVER_NAME` 冲突到让客户端无法解析。

Element Web 的 `config.json` 里：

```json
{
  "default_server_config": {
    "m.homeserver": {
      "base_url": "https://lingtong.intra",
      "server_name": "lingtong.intra"
    }
  }
}
```

`base_url` 是客户端请求地址，`server_name` 是身份域。两者可以相同，也可以不同；不同时证书和 `.well-known` 要配套。

## 5. 定制分层

### 5.1 服务端配置层

- `server/matrix/config/env.example`：命名空间、域名、镜像 tag、开关；
- `server/matrix/manifests/*.yaml`：Deployment/StatefulSet/Service/Ingress/PVC；
- `server/matrix/scripts/*.sh`：导入、部署、升级、回滚、巡检、备份、自签证书。

### 5.2 Element Web overlay 层

- `context/branding/branding.css`：品牌化、登录页、主题、隐藏入口；
- `context/branding/patch.js`：DOM 级菜单/页签/头像/消息操作栏改造；
- `context/branding/translations-zh.json`：中文文案；
- `templates/*.tpl`：`config.json`、`index.html`、`manifest.json`；
- `Dockerfile`：把 overlay COPY 进官方镜像。

### 5.3 Element 壳层

- 主进程：窗口、托盘、主题、拖拽、IPC、深链、自启；
- preload：下载提示、进度条、文件缓存、页面补丁、平台桥；
- 原生模块：matrix-seshat 加密索引；
- 资源：图标、托盘图、回落 `element-config.json`。

### 5.4 安装器层

- Inno Setup 脚本：安装路径、快捷方式、自启、VC++ 检测、卸载；
- 品牌图：`wizard.bmp`、`wizard-small.bmp`。

## 6. 数据与备份

| 数据 | 位置 | 备份 |
|---|---|---|
| PostgreSQL | PVC `matrix-postgres-data` | `pg_dump` |
| Synapse 媒体/签名密钥 | PVC `matrix-synapse-data` | `media_store` + `*.signing.key` |
| Element Web 配置 | ConfigMap | 渲染后的 yaml |
| 客户端本地数据 | `%LOCALAPPDATA%\LingTong\data` | 可选，含登录 token 和缓存 |

签名密钥（`*.signing.key`）丢失会导致房间状态校验失效；换机器恢复时，数据库和签名密钥必须一起恢复。

## 7. 安全边界

- 服务端只暴露 Traefik 的 HTTP/HTTPS 端口；PostgreSQL、Redis、Synapse 不暴露到宿主机。
- `.env`、`certs/`、`data/`、`backups/` 不入库。
- 客户端安装器未签名，内网需白名单或后续补签名。
- 自签证书只适合内网联调；生产建议内网 CA，并把根证书导入客户端。
- `ENABLE_REGISTRATION` 创建完管理员后应关闭。

## 8. 已知限制

- 当前 Element Web 定制是 CSS/DOM overlay，不是 React 源码 fork；Element 升级后需要回归补丁。
- `HOMESERVER_URL` 在壳的 `config.js` 里是硬编码，换服务端要改代码或加环境变量。
- `02-deploy.sh` 不自动创建 `matrix-tls` Secret，TLS 需手工创建。
- `30180` 的入口语义取决于现场 Traefik 配置，部署前必须确认。
- Synapse 未做源码级定制；如果后续要改 Python 代码，需要引入 fork 和自定义镜像。
