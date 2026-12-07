# Desktop 能力实现说明（维护者手册）

> 面向后来接手的维护者：讲清每个壳侧模块的职责、对外通道、落盘位置、开关与降级路径，以及常见故障的排查入口。方案主线与验收结论见 `DESKTOP-CAPABILITY-PLAN.md`；本文件只讲"代码怎么组织、出问题去哪看"。
>
> 运行基线：Electron 45.6.1 / Node 22 系 / Windows x64；`contextIsolation: true`、`nodeIntegration: false`。所有桌面模块在 `src/main/index.js` 中以软依赖方式装配：单个模块文件缺失或抛错，只影响对应能力，不阻塞窗口启动。

## 1. 模块职责与 IPC 通道

### 1.1 主进程（`src/main/desktop/` 与 `src/main/tray.js`）

| 文件 | 一行职责 | 关键 IPC 通道 / 方法 |
| --- | --- | --- |
| `desktop/platform-service.js` | Desktop 平台通道分发：版本、面包屑、窗口聚焦、pickle key 三件套、缓存清理、语言与拼写检查、角标、前后导航；替 webapp 拉一次 `config.json` | 上行 `ipcCall`，下行 `ipcReply`；invoke `lt:app-initialise`、`lt:setting-get`、`lt:settings-all`、`lt:setting-set`；监听 `setBadgeCount`。白名单方法：`getAppVersion`、`getUpdateFeedUrl`（固定回 `null`）、`breadcrumbs`、`focusWindow`、`getPickleKey` / `createPickleKey` / `destroyPickleKey`、`clearStorage`、`setLanguage`、`setSpellCheckEnabled` / `getSpellCheckEnabled` / `setSpellCheckLanguages` / `getSpellCheckLanguages` / `getAvailableSpellCheckLanguages`、`getDesktopCapturerSources`、`callDisplayMediaCallback`、`navigateBack` / `navigateForward`。忽略通道：`check_updates`、`install_update`、`app_onAction`、`loudNotification`、`userAccessToken`、`homeserverUrl`、`serverSupportedVersions`、`userDownloadAction` |
| `desktop/seshat-service.js` | 加密消息本地索引生命周期：建库 / 写事件 / 强制提交 / 搜索 / 历史回填 / 统计 / 关闭删除；native 缺失自动降级 | 上行 `seshat`，下行 `seshatReply`。方法：`supportsEventIndexing`、`initEventIndex`、`closeEventIndex`、`deleteEventIndex`、`isEventIndexEmpty`、`isRoomIndexed`、`addEventToIndex`、`deleteEvent`、`commitLiveEvents`、`searchEventIndex`、`addHistoricEvents`、`addCrawlerCheckpoint`、`removeCrawlerCheckpoint`、`loadFileEvents`、`loadCheckpoints`、`getStats`、`getUserVersion`、`setUserVersion` |
| `desktop/deeplink.js` | `lingtong://` 深链解析与房间 / 消息定位；冷启动 argv 与 `second-instance` argv 双入口；hash 优先、`mxDispatcher.dispatch(view_room)` 兜底；1.5s 幂等去重 | 协议 `lingtong`；`app.on('open-url')`；导出 `handleArgv` / `handleUrl` / `locate` / `dispose`。`LT_TEST=1` 时经 platform 注册探针 `__ltTestHide`、`__ltTestWinState`；另监听 `setBadgeCount` 落一条角标日志 |
| `desktop/autostart.js` | 开机自启：meta 持久化 + 注册表 `Run` 项同步；`--autostart` 启动弹出后立刻收进托盘；启动时按 meta 对齐一次注册表 | `lt:autostart-get`（同步 `returnValue`）、`lt:autostart-set`；platform 注册 `getAutoStart` / `setAutoStart`；meta 键 `autoStart`；启动参数 `--autostart` |
| `desktop/media.js` | 屏幕共享：源列表、选择器回调、`setDisplayMediaRequestHandler` 挂起请求与 15s 超时；通话独立窗口骨架；TURN/STUN 探测 | `lt:call-window-open`、`lt:call-window-close`、`lt:call-window-top`；下行推送 `openDesktopCapturerSourcePicker`；经 platform 转发 `getDesktopCapturerSources` / `callDisplayMediaCallback`；取消与超时均 `callback(null)` |
| `tray.js` | 系统托盘：左键 / 双击显示窗口；右键菜单「设置」「开机自启」（勾选）「最近会话」（≤5 条子菜单）「退出」；右键弹出前重建菜单刷新状态 | 复用 `autostart.isEnabled()`、`platform.getLastBreadcrumbs()`、`deeplink.locate(roomId, eventId)`，不复制第二份定位实现 |

### 1.2 预加载脚本（`src/preload/desktop/` 与 `src/preload/index.js`）

| 文件 | 一行职责 | 关键 IPC 通道 / 暴露对象 |
| --- | --- | --- |
| `desktop/electron-bridge.js` | 在页面脚本执行前注入 `window.electron`；通道白名单过滤，未知名丢弃并记日志，不抛异常打断 Element | 暴露 `send` / `on` / `removeListener` / `initialise` / `getSettingValue` / `setSettingValue`。同步查询 `lt:platform-enabled`；日志 `lt:bridge-log`。上行白名单：`ipcCall`、`seshat`、`userAccessToken`、`homeserverUrl`、`serverSupportedVersions`、`userDownloadAction`、`app_onAction`、`setBadgeCount`、`loudNotification`、`check_updates`、`install_update`；下行白名单：`ipcReply`、`seshatReply`、`check_updates`、`update-downloaded`、`before-quit`、`preferences`、`userDownloadCompleted`、`openDesktopCapturerSourcePicker`、`showToast`、`userAccessToken`、`homeserverUrl`、`serverSupportedVersions` |
| `desktop/notify-ui.js` | 通知点击兜底：包裹页面 `Notification` 构造器，点击时补一次 `ipcCall('focusWindow')`（幂等） | 经 `ipcCall` → `focusWindow`；`contextIsolation` 下为 best-effort，主路径仍是 Element 自身 onclick |
| `desktop/call-ui.js` | 房间页标题条注入「独立窗口」按钮（非房间页自动摘除）；暴露可编程入口 | 发送 `lt:call-window-open`（roomId 从 `location.hash` 解析）、`lt:call-window-close`；`contextBridge` 暴露 `window.ltCallUi.open / close` |
| `preload/index.js` | 先装 electron-bridge（必须早于其它逻辑），再软装 notify-ui / call-ui；主题联动、拖拽、下载卡片等既有逻辑不变 | 主题通道 `shell:theme-changed` / `shell:theme-request` / `shell:theme-applied` 等见 `CONTRACT.md` 第 5.4 节 |

### 1.3 装配顺序（`src/main/index.js`）

1. `store.setupUserData()` 先定 userData（便携态重定向到目录内 `data\`）。
2. `app.whenReady()` 后：下载缓存 / 下载接管 → 清旧品牌缓存 → `setupDesktopPlatform()` → 建主窗口 → 冷启动深链路由。
3. `setupDesktopPlatform()` 内顺序：media → platform-service → seshat → deeplink → autostart；platform 的 `callDisplayMediaCallback` 要转给 media，故 media 先装。
4. `before-quit` 时先 `seshat.close()` 关索引（避免 SQLite WAL 残留），再销毁托盘。

## 2. 落盘位置

便携态下 `userData` 被重定向到 `<exe目录>\data\`；开发态走 Electron 默认 userData。下表路径均相对 `userData`。

| 内容 | 路径 | 说明 |
| --- | --- | --- |
| 加密消息索引库 | `seshat/<san(userId)>/<san(deviceId)>.<scheme>/` | 两级隔离；目录名带方案后缀 `lt-seshat-v1`。SQLCipher 口令由 safeStorage 保护的 pickle key 派生，`events.db` 与 Tantivy 段文件在磁盘上均为密文；旁置 `.lt-index-meta.json` 记录 `encrypted` / `scheme` / `migratedFrom`。文件名安全化只保留 `[A-Za-z0-9._-]`，其余替换 `_`，空串兜底 `anonymous` |
| pickle key 密文 | `secure/pickle-<san(userId)>-<san(deviceId)>.bin` | `safeStorage.encryptString` 落盘，权限 `0600`；不可用时不落盘、返回 `null` |
| 杂项持久化 | `shell-meta.json` | 键：`autoStart`（自启勾选）、`desktopSettings`（桌面设置读写）、`brandAssetVersion`（品牌缓存版本戳） |
| 下载缓存 | `download-cache.json` | 事件 ID → 本地绝对路径，避免强杀后下载按钮复现 |
| 窗口状态 | `window-state.json` | 位置 / 尺寸 / 最大化 |
| 随包 native 资源（只读） | `resources/app/resources/native/seshat/` | `index.js`（上游包装层）、`index.node`（预编译二进制）、`LICENSE`（Apache-2.0）、`package.json`、`platform-package.json`；`seshat-service.resolveNativeDir()` 优先按 `app.getAppPath()/resources/native/seshat` 定位 |

## 3. 开关与降级路径

### 3.1 开关（`src/main/config.js`）

| 常量 | 默认 | 关闭方式 | 作用范围 |
| --- | --- | --- | --- |
| `DESKTOP_PLATFORM` | 开 | 环境变量 `LINGTONG_DESKTOP_PLATFORM=0`，或启动参数 `--no-desktop-platform` | 总开关：preload 不注入 `window.electron`，主进程不装配桌面模块，Element 回到纯 Web 行为 |
| `SESHAT_ENABLED` | 开（跟随总开关） | 环境变量 `LINGTONG_SESHAT=0` | 跳过 native 加载与索引服务 |
| `SESHAT_ENCRYPT` | 开 | 环境变量 `LINGTONG_SESHAT_ENCRYPT=0` | 索引库不传 SQLCipher 口令（明文库）；仅限排障 / 临时回滚，sidecar 标 `encrypted:false`，不得作生产常态 |
| `MEDIA_ENABLED` | **关**（本期不交付） | 环境变量 `LINGTONG_MEDIA=1` 开启 | 默认不装屏幕共享 / 通话窗模块，preload 也不注入通话窗口入口；开启后行为同旧版 |

### 3.2 降级链（任一环节失败都不崩登录与收发消息）

1. **总开关关闭**：`lt:platform-enabled` 回 `false`，bridge 直接返回，页面无 `window.electron`。
2. **native 缺失或加载失败**：`loadNative` 内部 try/catch 回 `null`，`supportsEventIndexing()` 回 `false`；Element 自动退回纯 Web 搜索行为，主进程不崩、不阻塞登录。
3. **`safeStorage` 不可用**：拒绝启用加密索引——`supportsEventIndexing()` 回 `false`，`initEventIndex` 回 error（`safeStorage unavailable: encrypted event index disabled`），**不退回明文库**；本地搜索不可用不影响登录与消息收发。
4. **模块文件缺失 / require 抛错**：`softModule` 记一条 `desktop.module missing` 日志后置空；托盘等软依赖读取处同样容错。
5. **`config.json` 拉取失败**：先回落随包 `assets/element-config.json`；再失败则 `config=null`，Element 以默认 homeserver 启动，不白屏。
6. **索引 handler 异常**：每个方法包 try/catch，异常只回 error reply，不向主进程冒泡。

## 4. 排障指引

### 4.1 原生索引（seshat）缺失或加载失败

- **现象**：加密房间搜不到历史；日志出现 `seshat.native load failed: ...`，或始终没有 `seshat.native loaded: ...`；`supportsEventIndexing()` 回 `false`。
- **排查**：
  1. 核对包内 `resources/app/resources/native/seshat/index.node` 与 `index.js` 是否存在（打包脚本会校验，缺失只告警不中断）。
  2. 若文件在但加载报 DLL / ABI 错误：先确认机器有 VC++ Redist 2015–2022 (x64)；再核对 Electron 版本与 PoC 基线（N-API 10 / modules 150）是否一致，换大版本后重跑 `tools/poc/seshat-abi-test.js`。
  3. 临时挪走 native 目录可复现降级态：此时应能正常登录，仅搜索不可用。

### 4.2 索引损坏

- **现象**：搜索报错、同一批事件反复触发历史回填、索引目录内 SQLite 文件异常。
- **排查**：关闭客户端后删除 `userData/seshat/<user>/<device>.<scheme>/` 整个目录重新建库；当前未实现 `SeshatRecovery` 自动重建流程（见方案遗留项）。升级前的旧版明文布局目录（无方案后缀）会在首次启动时被识别为 `plaintext-v0`：新库走方案后缀目录重建，旧目录 best-effort 清理；本地搜索待 Element 从 homeserver 回填历史后恢复。索引异常只影响搜索，不影响消息收发；不要手动改 IndexedDB / cookies 来"清索引"，那会连带清掉登录态。

### 4.3 任务栏角标不显示

- **排查**：
  1. 看主进程日志是否有 `badge set count=<n> dataUrl=...`；没有则页面侧 `setBadgeCount` 未发出或被 bridge 白名单丢弃（查 `lt:bridge-log` 的 `drop send channel=setBadgeCount`）。
  2. 有日志但任务栏无叠加：确认任务栏图标与本进程同一 AppUserModelID（`com.lingtong.desktop`）；`dataURL` 为空时主进程只叠文字描述，不画 PNG。
  3. `count=0` 时角标被主动清除属正常行为。

### 4.4 通知不弹 / 点击不回前台

- **排查**：
  1. 先查系统通知权限与勿扰模式；Electron 通知走系统通知通道。
  2. 聚焦主路径：Element 的 `ElectronPlatform.displayNotification` 在通知 onclick 里发 `ipcCall('focusWindow')`；`notify-ui.js` 的构造器包裹在隔离世界下属 best-effort，失效不影响主路径。
  3. 手工验证聚焦链路：先隐藏主窗 → 构造通知并触发点击 → 看 `focusWindow` 回 `true`、窗口 `visible:true`（对照 `evidence/desktop/p1-notification-log.txt`）。
  4. 登录态下真实消息推送的通知链路尚未在离线验收中触发，复测时优先覆盖这条。

### 4.5 屏幕共享黑屏 / 无轨道

- **排查**：
  1. 先调 `getDesktopCapturerSources` 确认源列表能列出屏幕与窗口；列不出先查 `desktopCapturer` 权限与显示器驱动。
  2. 黑屏多为所选窗口被遮挡或缩放异常：改选「整个屏幕」；轨道 `readyState` 应为 `live`，`stop()` 后变 `ended`。
  3. 15s 内未选择源，请求会超时 reject（日志 `picker timeout, reject`），页面侧表现为取消 / 约束错误，不是挂起。
  4. **区分两类问题**：共享画面正常但通话对端看不到 / 连不通，属媒体中继缺失——内网未配置 TURN/STUN，跨网段通话不可用；不要按共享链路排查。音频回环（`loopback`）未在真实通话中验证。

## 5. 调试入口（仅开发 / 验收用）

| 入口 | 作用 |
| --- | --- |
| `LT_CDP=<端口>` | 开 Chromium 远程调试，配合 `scripts/dev/cdp.js` 在后台执行脚本 / 截图 / watch 异常，不抢焦点 |
| `LT_TEST=1` | 验收探针注册（`__ltTestHide` / `__ltTestWinState`）；通话窗置屏幕外、不入任务栏；生产环境不要带 |
| `LT_LOGIN=用户:密码` | 加载后自动填表登录（截真实界面用） |
| `LT_EVAL=<表达式>` | 加载 7s 后在页面主世界执行并打印结果 |
| `--dev` | 开发态标记（开 DevTools / 详细日志，`IS_DEV`） |
