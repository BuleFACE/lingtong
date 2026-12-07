# 升级与复用指南

> 适用：Element Web 部署升级、Electron 运行时升级、本壳自身迭代三种场景。原则：**能换配置就不换代码，能换 `resources\app` 就不重拷运行时；登录态与配置永远留在 `data\`，升级不覆盖。**

## 1. 升级前通用检查

1. 记录当前便携目录版本：`resources\app\package.json` 里的 `version`，以及 `data\` 目录是否保留。
2. 拷贝一份旧便携目录作为回滚备份（整目录压缩）。
3. 升级后按第 6 节回归清单过一遍，重点确认主题联动与登录收发。

---

## 2. 场景 A：只换 Element Web 地址（部署迁移 / Element 小版本升级）

Element Web 站点地址变化，或 Element 发了小版本但页面结构与主题机制未变。

### 做法（二选一）

**方式一：环境变量（不改产物，临时验证优先）**

- 启动前设置环境变量 `ELEMENT_SHELL_URL` 指向新地址：
  - 当前会话：PowerShell 里 `$env:ELEMENT_SHELL_URL='http://新地址:端口'`，再启动 exe。
  - 长期生效：在用户环境变量里添加（不写注册表自启项，只加用户变量）。

**方式二：改配置后重打包（固化到产物）**

1. 改源码 `src/main/config.js` 的 `ELEMENT_URL` / `HOMESERVER_URL`；或直接改便携目录里 `resources\app\src\main\config.js`（不重打包时）。
2. 重新打包：`pwsh -NoProfile -File scripts\package-portable.ps1 -Clean`。
3. 若只在便携目录上热改：替换 `resources\app\src\main\config.js`，保留 `data\`。

### 验证

- 窗口打开新地址；登录 `HOMESERVER_URL` 成功；收发消息正常（对照 `WIN10-CHECKLIST.md` 1.11）。
- 旧地址若已下线，确认无残留直连请求。

## 3. 场景 B：只换 Electron 运行时版本

升级 `node_modules\electron` 版本（安全补丁 / Chromium 升级），壳代码不变。

### 做法

1. 在源码仓库更新 Electron 版本（`package.json` devDependencies），`npm install` 后确认 `node_modules\electron\dist\electron.exe` 就位。
2. 重跑 `scripts/package-portable.ps1 -Clean`，生成新便携目录。
3. **不要**在旧便携目录里单独替换 `resources\app` 就认为升级了 Electron——exe、`*.dll`、`*.pak`、`locales\` 等运行时文件必须随版本整体替换；正确做法是整目录重新打包后拷走。

### 验证

- 冷启动、窗口圆角 / 透明、caption 按钮、主题联动、登录收发按第 6 节回归。
- 记录新版本 Electron / Chromium 版本号到基线表。

### 注意

- Electron 大版本升级后，若 `webPreferences`、`titleBarOverlay` 或透明窗口行为有变动，以官方文档为准并在 Win10 终端机复测；本壳不锁定旧 API 用法。

## 4. 场景 C：Element 大版本升级，主题实现可能变了

Element 改版后，浅色 / 深色主题在 DOM 上的写法可能调整，壳体联动可能失配。先做主题标识检查，再用探针复验。

### 4.1 要检查的三个主题标识

在 Element 页面 DevTools Console（或经 preload 探针）依次核对：

| # | 检查点 | 期望 | 说明 |
| --- | --- | --- | --- |
| 1 | `<html>` 标签主题属性（如 `data-theme`） | 切主题时属性值在 light / dark 间变化 | 主检测来源之一 |
| 2 | `<body>` 标签主题属性（如 `data-theme`） | 同上；与 html 任一存在即可 | 主检测来源之二 |
| 3 | 计算背景色亮度兜底 | 取页面顶栏 / 主体 `computed background-color`，按亮度判深浅 | 属性都缺失时的兜底判断 |

检测顺序与实现见 `src/preload/index.js`、`src/main/theme.js`；调色板采样见 `src/main/palette.js`。

### 4.2 用 theme-probe 复验

1. 在源码仓库运行主题探针工具 `tools/theme-probe/`（由 theme-bridge 侧提供），分别在浅色、深色主题下采集：主题来源、属性值、采样底色 / 文字色、时间戳。
2. 核对探针输出的 `themeState` 形状符合契约：`{ kind, source, themeName, bg, fg, sampledAt }`。
3. 若 Element 改了属性名 / 层级：先改 preload 检测逻辑适配新 DOM 属性，再跑探针确认深浅两态都能被识别；最后回归壳体按钮区配色。

### 4.3 联动回归

- 浅色 ↔ 深色切换，壳体按钮区与底色 **1 秒内**同步；无白底黑字 / 黑底白字错配（验收清单 1.9 / 1.10）。
- 若新 Element 改了顶栏配色：重新采样 `palette.js` 色值（从真实顶栏背景 / 文字色取，不凭空编），证据写入 `docs/THEME.md`。

## 5. 场景 D：本壳自身版本升级（壳代码迭代）

壳的主进程 / preload / renderer / 样式有更新，Element 与 Electron 不动。

### 做法

1. 在源码仓库完成新版本，重新打包 `scripts/package-portable.ps1`。
2. 目标机上升级便携目录：
   - **保留 `data\`**：把新包的 `resources\app\` 整体替换旧目录里的同名目录（`resources\app\package.json`、`src\`、`assets\`）；`data\` 原样保留。
   - 运行时文件（exe、dll、pak、locales）未换 Electron 版本时不需要动。
   - 干净交付也可整目录替换，只把旧 `data\` 拷回去。
3. 不要把旧版本 `resources\app\src` 与新版本混放；替换前清掉旧 `app\src` 再拷新文件。

### 验证

- 启动后版本号为新值（`resources\app\package.json` 的 `version`）；登录态仍在；主题联动与收发正常。

## 6. 升级后回归清单（每次升级至少过一遍）

| # | 检查项 | 通过标准 | 对应验收条目 |
| --- | --- | --- | --- |
| 1 | 启动 | 双击 exe 出窗口，`data\` 可写 | WIN10 1.1 |
| 2 | 圆角 / 透明 | 四角圆角，透明处透桌面 | WIN10 1.2 / 1.3 |
| 3 | 原生按钮 | 悬停反馈、最小化 / 最大化 / 关闭可用 | WIN10 1.4 |
| 4 | 拖动 / 缩放 | 标题栏拖动、双击最大化、边缘缩放、最大化无缝隙 | WIN10 1.5–1.8 |
| 5 | 主题联动 | 深浅切换 1 秒内同步，配色无错配 | WIN10 1.9 / 1.10 |
| 6 | 登录收发 | 登 homeserver，双向收发消息 | WIN10 1.11 |
| 7 | DPI / 多屏 | 125%/150% 与双屏无明显错位 | WIN10 1.12 / 1.13 |

## 7. 回滚方法

1. 用升级前备份的整目录覆盖回便携目录；或把备份里的 `resources\app\` 拷回当前目录（保留现有 `data\`）。
2. 回滚后重跑第 6 节清单第 1、5、6 项确认可用。
3. 若回滚涉及 Electron 版本，必须连运行时文件一起回滚，不能只回 `resources\app`。
