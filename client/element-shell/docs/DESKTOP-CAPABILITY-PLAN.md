# Desktop 能力迁移方案与实施结果

**范围**：把 Element Desktop 相对自研壳缺失的桌面能力，按优先级逐步搬进「令通」壳。
**结论**：不整包替换 Desktop，也不重打 Element 前端包；先做 P0「加密消息本地索引（matrix-seshat）+ 系统安全存储」，再做 P1 深链 / 自启 / 通知 / 角标，最后评估屏幕共享与通话窗口。P0/P1 已在本机 Win11 实测落地并作为本期交付范围；**P2（屏幕共享 / 通话独立窗口）经决策本期不交付**——代码保留在仓内、默认关闭（`LINGTONG_MEDIA=1` 才装），不计入验收项，见 4.4 说明。在线自动更新、消息多选不在本期范围。

---

## 一、为什么不自研：复用 Element 内置的两个类

内网部署的 Element Web 是 Element Desktop 的 webapp 构建，其 `init.js` 里已经编进了 `ElectronPlatform` 与 `Seshat` 两个类。它们只依赖页面里的 `window.electron`：

- 平台调用通道：`ipcCall` / `ipcReply`
- 索引调用通道：`seshat` / `seshatReply`
- 调用形态：`window.electron.send(channel, { id, name, args })`，主进程回 `window.electron.on(channel, cb)`

也就是说，**不需要改 Element 前端 bundle**，只要壳在页面脚本执行前把 `window.electron` 桥接好，并在主进程实现这两个通道，Element 自己就会启用 Desktop 平台与事件索引。这是本方案成本可控、且不侵入前端的根本原因；自研一套等价的平台抽象与索引层，既重复造轮子，又会在 Element 升级时失去跟随能力。

基于这一判断，本期所有工作都落在壳侧：preload 桥接、主进程服务模块、原生索引二进制随包；Element Web 服务端（`192.168.66.10`）未改动任何文件。

## 二、现状盘点

| 能力 | Desktop 做法 | 当前壳 | 结论 |
| --- | --- | --- | --- |
| 无边框窗口、托盘、单实例 | Electron 主进程 | 已有（`window.js` / `tray.js`） | 不重复做 |
| 文件下载、下载后打开 | 主进程 `will-download` | 已有 | 不重复做 |
| 加密消息本地索引/搜索 | `matrix-seshat` 原生模块 | 已补齐（P0） | 完成 |
| 系统安全存储（pickle key） | Electron `safeStorage` | 已补齐（P0） | 完成 |
| `lingtong://` 深链、SSO 回调 | 协议注册 + 单实例转发 | 已补齐（P1） | 完成 |
| 开机自启、启动最小化 | `setLoginItemSettings` | 已补齐（P1） | 完成 |
| 系统通知、任务栏角标 | 主进程 Notification / overlay | 已补齐（P1） | 完成 |
| 屏幕共享源选择 | `setDisplayMediaRequestHandler` | 已补齐（P2） | 代码在，**默认关闭 / 本期不交付** |
| 通话独立窗口 / PiP | 独立 BrowserWindow | 已补齐（P2） | 代码在，**默认关闭 / 本期不交付** |
| 在线自动更新 | Squirrel | 内网无更新源 | 不做（走离线包） |

## 三、目标架构

```
Element Web (renderer)
  └─ ElectronPlatform / Seshat   ← bundle 自带，不改
        │ window.electron.send/on
        ▼
preload/index.js                 ← electron bridge（contextBridge）
        │ ipcRenderer
        ▼
main/index.js                    ← 注册 ipcMain.handle / ipcMain.on
        ├─ desktop/platform-service.js   ← pickleKey / appVersion / breadcrumbs / 角标 / 聚焦
        ├─ desktop/seshat-service.js     ← matrix-seshat .node，索引生命周期
        ├─ desktop/deeplink.js          ← lingtong:// 深链路由
        ├─ desktop/autostart.js        ← 开机自启
        └─ desktop/media.js             ← 屏幕共享 + 通话独立窗口
              │
              ▼
        %userData%/seshat/<user>/<device>.lt-seshat-v1/   ← 本地索引库（SQLCipher 加密，按 user+device 隔离；旧版明文布局目录只识别不打开）
```

约束：

1. `window.electron` 必须在 Element 初始化前可见。preload 在页面脚本之前执行，用 `contextBridge.exposeInMainWorld('electron', ...)` 注入，不能等 `did-finish-load`。
2. `contextIsolation` 保持 `true`，不打开 `nodeIntegration`；bridge 只暴露 `send` / `on` / `removeListener` / `initialise` / `getSettingValue` / `setSettingValue` 最小方法集。
3. 主进程只接受白名单方法名，未知方法返回 `error` 并记日志，不把任意 IPC 透传给渲染进程。
4. 索引库与登录态绑定：登出 / 切换账号必须关闭索引并按 user+device 目录隔离，禁止跨账号复用。

---

## 四、实施结果（2026-12-06，本机 Win11 26H2 / Electron 45.6.1）

> 本章结论均来自本次真实运行；测量口径、数据与证据文件一一对应。TURN/STUN 相关结论如实记录：**内网未配置媒体中继，跨网段通话不可用**，未做美化。

### 4.1 交付模块清单

| 层 | 文件 | 职责 |
| --- | --- | --- |
| preload | `src/preload/desktop/electron-bridge.js` | 注入 `window.electron`（send / on / removeListener / initialise / getSettingValue / setSettingValue），通道白名单 |
| main | `src/main/desktop/platform-service.js` | `ipcCall` / `ipcReply` 分发：版本、breadcrumbs、聚焦、pickle key 三件套、清缓存、语言与拼写检查、角标、导航 |
| main | `src/main/desktop/seshat-service.js` | 加密消息索引生命周期，`seshat` / `seshatReply` 通道；native 缺失自动降级 |
| main | `src/main/desktop/deeplink.js` | `lingtong://` 房间 / 消息深链，冷启动与第二实例路由 |
| main | `src/main/desktop/autostart.js` | 开机自启持久化与注册表同步，`--autostart` 启动收托盘 |
| main | `src/main/desktop/media.js` | 屏幕共享源选择与回调、`setDisplayMediaRequestHandler`、通话独立窗口骨架 |
| preload | `src/preload/desktop/notify-ui.js` | 通知点击兜底聚焦（best-effort） |
| preload | `src/preload/desktop/call-ui.js` | 房间页注入「独立窗口」按钮 |
| main | `src/main/tray.js` | 托盘追加「开机自启」勾选、「最近会话」子菜单 |
| native | `resources/native/seshat/` | matrix-seshat 6.0.1（N-API，Element Desktop 1.12.36 官方包提取，Apache-2.0 LICENSE 随包） |

### 4.2 P0：加密索引 + 安全存储 —— 总体通过

| 原始验收标准 | 结论 | 实测结果 | 证据 |
| --- | --- | --- | --- |
| 加密房间内搜索历史消息有结果，结果可跳转定位 | **通过** | zhangsan 登录 → 建加密房间（`m.megolm.v1.aes-sha2`）→ 发 12 条含关键词消息 → 搜索「青花瓷」命中 1 条，返回 `body` / `room_id` / `event_id`；permalink 跳转后该事件在时间线可见并高亮 | `evidence/desktop/p0-encrypted-room.png`（命中事件在时间线可见并高亮）、`p0-index-dump.json`（落盘索引 15 事件 / 2 房间，「青花瓷」命中 1 条且 event_id 与跳转目标一致） |
| 索引在重启后保留；同一账号换设备不共享索引 | **通过** | 重启后索引仍在，`getStats` 回 `eventCount=15` / `roomCount=2`；目录按 `user+device` 两级隔离（实测 `_zhangsan_.../MQEMULRKTG` 与 `_lisi_.../WCOXCKCWXL` 各自独立） | `evidence/desktop/p0-index-dump.json`；隔离口径见 `evidence/seshat-poc.md` §5.3 |
| 登出 / 切换账号后索引隔离，无跨账号残留 | **通过** | 同机切到 lisi，索引目录新建 `seshat/_lisi_...`，`stats eventCount=0`、搜索 0 命中；zhangsan 目录原样保留 | 本轮切号实测记录；目录隔离实现见 `evidence/seshat-poc.md` §5.3 |
| `safeStorage` 可用时 pickle key 不以明文落盘；不可用时拒绝启用加密索引且登录不受影响 | **通过** | 可用分支实测通过：pickle key 经 `safeStorage.encryptString` 存 `userData/secure/pickle-<user>-<device>.bin`，75 字节密文。不可用分支已用桩实测：`supportsEventIndexing=false`、`initEventIndex` 回 error，不退回明文库；本地搜索不可用不影响收发。详见 `evidence/desktop/p0-index-encryption.md` | 落盘文件路径见 `src/main/desktop/platform-service.js`；降级探针 `tools/poc/seshat-degrade-rollback-probe.js` |
| 关闭平台开关后，客户端行为与 Web 版一致 | **通过** | `LINGTONG_DESKTOP_PLATFORM=0` 启动：`window.electron=undefined`，页面正常到 `#/welcome`，无 platform / seshat 日志 | 本轮开关关闭实测 |
| 主进程无未捕获异常，索引失败只影响搜索，不影响收发消息 | **通过** | CDP watch 12s：`exceptions=[]`、`consoleErrors=[]`；仅网络层 404 / 证书告警，属既有内网环境，与本模块无关 | 本轮启动观测记录 |

PoC 与底层链路证据：`evidence/seshat-poc.md`（ABI 匹配、require 成功、读写回环、负向对照、force 提交对照、缺 native 降级）；原始 stdout 存档 `evidence/seshat-poc/abi-test-final.json`、`service-smoke-final.json`。

搜索验收口径说明：本内网 Element（1.12）的全局搜索「消息」标签走服务端 `/_matrix/client/v3/search`，加密消息服务端无法解密，必然返回「未找到结果」——该 UI 现象已作对照图归档为 `p0-search-ui-not-found.png`，**不作为命中证据**。加密消息搜索的验收依据是 `getEventIndexingManager().searchEventIndex()`（与房间内搜索视图同一代码路径）的返回值，以及落盘索引 `p0-index-dump.json` 中的事件与正文。这意味着当前版本下用户可用的加密搜索入口是壳侧可挂载的搜索视图 / 深链，而非顶部全局搜索框，属 Element 前端行为，非本壳缺陷。

### 4.3 P1：深链 / 自启 / 通知 / 角标 —— 总体通过（通知真实链路有遗留）

| 能力 | 结论 | 实测结果 | 证据 |
| --- | --- | --- | --- |
| `lingtong://` 深链路由 | **通过** | 三种形态（`/room/<roomId>`、`/room/<roomId>/<eventId>`、简写 `<roomId>`）经第二实例转发，首页 hash 正确定位；第二实例退出，不产生第二个常驻进程；冷启动 argv 同路径 | `evidence/desktop/p1-deeplink-log.txt`、`p1-deeplink-hash.png`；汇总 `p1-report.md` §4.1 |
| 开机自启 | **通过** | 启用写注册表 `HKCU\...\Run` + meta `autoStart:true`；停用注册表项删除干净；`--autostart` 冷启动弹出后立刻 hide 回托盘，CDP 回读 `visible:false` | `p1-autostart-enable-registry.txt`、`p1-autostart-coldstart-log.txt`、`p1-autostart-evidence.txt` |
| 通知点击聚焦回前台 | **部分通过** | 主进程聚焦链路通过：先隐藏主窗，页面构造 `Notification` 并按 ElectronPlatform 约定在 onclick 发 `ipcCall('focusWindow')`，`focusWindow` 回 `true`，窗口恢复 `visible:true`。遗留：本次为手工探针触发；登录态下真实消息推送通知链路未在离线验收中触发；`notify-ui.js` 构造器包裹在 `contextIsolation: true` 下属 best-effort，主路径仍是 Element 自身 onclick → focusWindow | `p1-notification-log.txt`、`p1-notification-focus.png`；限制说明 `p1-report.md` §4.3 |
| 任务栏未读角标 | **通过** | `setBadgeCount(3, 16×16 PNG dataURL)` 落到 `win.setOverlayIcon(image, '3 条未读消息')`；`setBadgeCount(0, null)` 清除角标；无失败日志 | `p1-badge-log.txt` |

### 4.4 P2：屏幕共享 / 通话窗口 —— **本期不交付（默认关闭）**

> **交付口径（2026-12-06 决策）**：P2 不作为交付能力、不作验收项。默认配置下主进程不装 `media.js`（不注册 `setDisplayMediaRequestHandler`，`getDisplayMedia` 直接失败）、preload 不注入通话窗口入口；显式 `LINGTONG_MEDIA=1` 才启用。下表为开发期实测记录，保留作能力已具备的证据与技术储备，**不代表交付验收结论**；跨网段真实通话未验证。

| 能力 | 结论 | 实测结果 | 证据 |
| --- | --- | --- | --- |
| 屏幕共享全链 | **通过** | `getDisplayMedia()` 返回轨道 `label=「整个屏幕」`、`readyState=live`、`3840×2160@30fps`；`track.stop()` 后 `readyState=ended`；源列表 1 屏 + 8 窗，缩略图 dataURL 与中文名正常 | `evidence/desktop/p2-main.png`；轨道数据 `p2-report.md` §3.1–3.2 |
| 超时 / 取消不挂起 | **通过** | 15s 未选择在 **15.542s** 后 reject；取消（`source.id=''`）与超时均走 `callback(null)`；同一时刻仅一个挂起请求，新请求覆盖旧请求 | `p2-report.md` §3.4 |
| 通话独立窗口 | **部分通过** | 占位窗可独立开关，关闭后主窗存活，无 `render-process-gone`；房间 hash 下注入「独立窗口」按钮，非房间页自动摘除。当前为原生标题栏 `frame:true` 骨架，未做与主壳一致的无边框自绘标题栏 | `p2-call-window.png`、`p2-main.png`；`p2-report.md` §3.3 |
| 跨网段 VoIP 通话 | **阻塞（环境限制，非代码缺陷）** | 探测 `config.json`、`.well-known/matrix/client`、`/_matrix/client/voip` 均无 TURN/STUN 下发；**内网未配置媒体中继服务，跨网段通话不可用**。同网段 P2P 直连能否打通本轮未做真实通话验证（验收副本未登录）；音频回环未实测。占位页已给出明确中文提示，未伪造已接通 | `p2-report.md` §4 探测表 |

### 4.5 端到端实测链路

1. zhangsan 登录内网 Element Web，创建加密房间（`m.megolm.v1.aes-sha2`）。
2. 房间内发送 12 条含关键词消息；本地索引落库并强制提交。
3. 搜索「青花瓷」命中 1 条，结果含 `body`、`room_id`、`event_id`；点击 permalink 跳转，目标事件在时间线可见并高亮。
4. 重启客户端，索引保留（`eventCount=15` / `roomCount=2`）。
5. 同机切换 lisi：新账号独立索引目录，0 命中；zhangsan 目录不被读写。
6. 关闭平台开关：`window.electron` 不注入，页面回到纯 Web 行为。
7. 屏幕共享选「整个屏幕」拿到 live 轨道；15.5s 不选择则 reject；通话窗独立开关不影响主窗。
8. 全程 CDP watch 12s，无未捕获异常、无 console error。

---

## 五、边界与明确不做

1. **不整包替换 Element Desktop**：200MB+ asar、品牌化与自动更新剥离成本高，且无 ARM64 预编译；本期只在壳侧补桥接与服务模块。
2. **不重新打包 Element 前端 bundle**：`ElectronPlatform` / `Seshat` 已内置，前端不改动。
3. **不做在线自动更新**：`getUpdateFeedUrl` 固定返回 `null`，`canSelfUpdate()` 为假；内网走离线包 / 共享目录分发。
4. **不做消息多选**：消息多选、批量转发 / 删除属 Element 前端能力，本期壳侧不介入。
5. **不做公网遥测**：无崩溃上报、无使用统计回传。
6. **架构限制：ARM64 无官方 Windows 预编译**。官方 `@matrix-org/seshat-win32-x64` 仅提供 x64；本期交付仅 Windows x64。ARM64（鲲鹏 / 麒麟终端）需另行 Rust 源码编译，单独立项，不阻塞主线。
7. **通话中继不在本期搭建**：TURN/STUN 需服务端部署并在 `config.json` / `.well-known` 下发；在此之前跨网段通话不可用，壳侧不伪造媒体连通。

## 六、风险与遗留

| 项 | 影响 | 现状与应对 |
| --- | --- | --- |
| `.node` ABI 与 Electron 版本匹配 | 加载失败则索引不可用 | 实测 N-API 10，Electron 45.6.1（modules 150）require 成功；换 Electron 大版本后需重跑 `tools/poc/seshat-abi-test.js` 复验 |
| 干净机器缺 VC++ 运行时 | `.node` 加载失败 | 官方包未旁置 `vcruntime140.dll`；离线交付到干净 Win10/11 前，需确认 VC++ Redist 2015–2022 (x64) 存在，或在离线包内附带运行时 DLL（见 `evidence/seshat-poc.md` §3） |
| 索引损坏 | 搜索异常 | 当前把错误回给渲染层由 Element 降级；`SeshatRecovery` 重索引重建流程未实现，留后续批次 |
| 索引库加密口令 | 索引文件落盘保护 | **已补齐**：SQLCipher 口令由 pickle key 派生（base64→32 字节→hex 64 位），`events.db` 与 Tantivy 段文件磁盘密文；`node:sqlite` 读不出表与正文。Reindex 恢复流程留后续。证据：`evidence/desktop/p0-index-encryption.md` |
| 真实通知链路 | 消息推送点击聚焦 | 需在登录态真实消息推送下复验；`notify-ui` 包裹为 best-effort |
| 真实 VoIP 通话 | 双端媒体协商 | 待内网 TURN/STUN 部署后，在真实房间发起 / 接听复验；音频回环一并补测 |
| 官方 Desktop 许可 | 合规 | 只复用 Apache-2.0 的 matrix-seshat 二进制并保留 LICENSE；不拷贝 AGPL 前端代码 |

## 七、原计划排期（归档对照）

| 阶段 | 内容 | 原估人日 | 实际状态 |
| --- | --- | --- | --- |
| P0-0 | 官方包提取、ABI / 注入 PoC | 1 | 完成，`evidence/seshat-poc.md` |
| P0-1 | seshat-service + IPC | 0.5 | 完成 |
| P0-2 | preload bridge + 开关 | 0.5 | 完成 |
| P0-3 | safeStorage pickleKey | 0.5–1 | 完成（不可用分支已用桩实测：拒绝启用加密索引，不回落明文） |
| P0-4 | 生命周期、搜索验证、修复 | 1 | 完成 |
| P0-5 | 打包、离线交付、文档 | 0.5 | 本轮收尾 |
| P1 | 深链、自启、通知 / 角标 | 2–3 | 完成（通知真实链路遗留） |
| P2 | 屏幕共享、通话窗口 | 4–6 | **本期不交付**：代码保留、默认关闭（`LINGTONG_MEDIA=1` 显式开启）；跨网段通话未验证 |

## 八、后续顺序建议

1. 内网部署 TURN/STUN 后，复验真实房间 VoIP 通话与音频回环。
2. 登录态下复验真实消息推送通知的点击聚焦。
3. 离线打包前补 VC++ 运行时依赖核查；ARM64 编译单独立项。
4. 索引损坏重建（`SeshatRecovery`）列入后续批次评估；索引库落盘加密已完成（见 `evidence/desktop/p0-index-encryption.md`）。
