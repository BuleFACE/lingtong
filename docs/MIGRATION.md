# 从旧交付目录迁入本仓库

本文件记录 `lingtong` 仓库里每个目录的来源，避免以后在旧的 `deliver/`、`element-shell/` 目录里改错副本。

## 1. 源目录 → 仓库目录

| 仓库目录 | 来源 | 说明 |
|---|---|---|
| `server/matrix/config/` | `deliver/package/03-服务端-ARM64/config/` | 含 `env.example` |
| `server/matrix/manifests/` | `deliver/package/03-服务端-ARM64/manifests/` | K8s 清单 |
| `server/matrix/scripts/` | `deliver/package/03-服务端-ARM64/scripts/` | 导入/部署/升级/回滚/巡检/备份/证书 |
| `server/matrix/docs/` | `deliver/package/03-服务端-ARM64/docs/` | ARM64 手册、风险清单 |
| `server/matrix/dockerfiles/element-web/` | `deliver/package/03-服务端-ARM64/dockerfiles/element-web/` | **Element Web 定制代码 canonical** |
| `server/matrix/images/` | `deliver/package/03-服务端-ARM64/images/` | 只保留 `SHA256SUMS`、`镜像清单.md`、`arch-evidence.txt`；tar.gz 不入库 |
| `server/turn/` | `deliver/package/04-服务端-TURN/` | 可选 Coturn 源码/配置/脚本 |
| `client/element-shell/` | `element-shell/` | 排除 `node_modules`、便携版目录、`evidence`、缓存、7z |
| `installer/formal-installer/build/` | `deliver/formal-installer/build/` | `installer-formal.iss` |
| `installer/formal-installer/branding/` | `deliver/formal-installer/branding/` | `wizard.bmp`、`wizard-small.bmp` |
| `VERSION.lock` | 新建 | 上游版本与 digest 锁 |

## 2. 没有入库的东西

| 东西 | 原因 | 正确位置 |
|---|---|---|
| `node_modules/` | 体积大、平台相关 | 构建机 `npm ci` 或离线 `node_modules` 包 |
| `client/element-shell/令通-便携版*` | 构建产物、运行数据 | 制品库/离线包 |
| `client/element-shell/evidence/` | 验收截图 | 验收记录/文档附件 |
| `client/element-shell/tools/theme-probe/userData/` | Cookies、Cache、IndexedDB、Local Storage | 本机，绝不入库 |
| `client/element-shell/tools/overlay-spike/*.pid` | 运行期 PID | 本机 |
| `*.7z` | 分发产物 | 制品库/网盘 |
| `server/matrix/images/*.tar.gz` | 大二进制 | 制品库/离线包 |
| `server/matrix/render/` | 部署时生成 | 部署机 |
| `server/matrix/backups/` | 含数据 | 备份机 |
| `server/matrix/certs/` | 含私钥 | 密钥管理 |
| `server/matrix/config/.env` | 含口令 | 部署机 |
| `installer/formal-installer/app-build/stage/` | 约 368 MB 构建产物 | 构建机 |
| `installer/formal-installer/installer/*.exe` | 安装器产物 | `release/`/制品库 |
| `installer/formal-installer/redist/vc_redist.x64.exe` | 第三方运行库 | 构建机/离线包 |
| `installer/formal-installer/tools/inno-setup/` | 第三方编译器 | 构建机/离线包 |

## 3. 重复副本与 canonical 选择

旧目录里有多份品牌包，容易改错：

| 副本 | 状态 |
|---|---|
| `deliver/package/03-服务端-ARM64/dockerfiles/element-web/` | **canonical** |
| `deliver/package/05-源码/品牌包/` | 旧副本，不要改 |
| `deliver/arm64/` 下的品牌/构建材料 | 构建证据，不要改 |
| `element-shell/令通-便携版-正式版-192.168.11.37/resources/app/` | 已打包产物，不要改源码 |

以后只改 `lingtong/server/matrix/dockerfiles/element-web/`，再重新出镜像。

## 4. 迁入时做过的清理

- Element 壳复制时排除了 `node_modules`、`evidence`、`令通-便携版*`、`tools/theme-probe/userData`、`*.7z`、`*.pid`、`debug.log`。
- 服务端复制时排除了 `images/*.tar.gz`、`render`、`backups`、`certs`、`evidence`。
- 安装器只复制了 `installer-formal.iss` 和两张品牌图；`stage`、`vc_redist`、`ISCC` 不入库。

## 5. 以后怎么同步

如果旧目录还有新改动，按下面顺序迁：

1. 先确认改动属于哪一层：

   - 服务端配置/脚本 → `server/matrix/`；
   - Element Web 品牌/补丁 → `server/matrix/dockerfiles/element-web/`；
   - 壳 UI/窗口/托盘 → `client/element-shell/src/`；
   - 安装器 → `installer/formal-installer/`。

2. 用 `robocopy`/`rsync` 只同步对应子目录，不要整目录覆盖，避免把 `data`、`evidence`、`node_modules` 带进来。

3. 改完跑：

   ```bash
   cd server/matrix
   bash -n scripts/*.sh
   ./scripts/02-deploy.sh --dry-run
   ```

   ```powershell
   cd client\element-shell
   npm ci
   npm start
   ```

4. 更新 `VERSION.lock` 和 `docs/` 里的版本/路径说明。

## 6. 重要路径对照

旧文档里常出现的路径：

```text
D:\DoubaoRepo2\new-chat-20\element-shell
D:\DoubaoRepo2\new-chat-20\deliver\package\03-服务端-ARM64
D:\DoubaoRepo2\new-chat-20\deliver\package\04-服务端-TURN
D:\DoubaoRepo2\new-chat-20\deliver\formal-installer
```

在新仓库里对应：

```text
client/element-shell
server/matrix
server/turn
installer/formal-installer
```

旧文档里的 `03-服务端-ARM64/...` 相对路径，在新仓库里统一改成 `server/matrix/...`。`02-deploy.sh` 里的 `ROOT` 仍然是 `server/matrix`，所以脚本不需要改路径。
