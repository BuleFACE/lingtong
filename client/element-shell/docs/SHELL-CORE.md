# Element Shell — 外壳核心窗口层（shell-core）说明

> 所有权：shell-core。本文记录最终窗口参数、模块职责、spike 实测裁决、验收对照、
> 已知缺陷与遗留问题。只读文件（`theme.js` / `palette.js` / `preload/index.js` /
> `package.json` / `scripts/**` / `README.md`）的改动不在本层范围。

## 1. 范围与主线

本层只做一件事：在用户本地 Windows 上起一个 Electron 主进程窗口，**直载**内网
Element Web（`http://192.168.11.37:30180`），把它做成原生应用观感——无边框圆角透明
窗口、系统原生 caption 按钮、顶部可拖动 / 双击最大化 / 边缘缩放、最大化时圆角与边距
归零、窗口几何持久化、便携模式 `userData` 重定向，并与 theme-bridge 软依赖对接。

不做：登录收发消息的业务逻辑（远端页面 + 后端职责）、打包成品（packaging-docs）、
主题检测算法（theme-bridge）。

## 2. 最终窗口参数

`src/main/window.js` 的 `createWindow()` 构造选项（基线对齐 CONTRACT §3.2，增量项标注）：

| 选项 | 值 | 说明 |
| --- | --- | --- |
| `width` / `height` | 保存值，兜底 `1280` / `820` | 首次启动用默认几何；之后读 `window-state.json` |
| `minWidth` / `minHeight` | `720` / `480` | 最小窗口 |
| `frame` | `false` | 无边框 |
| `transparent` | `true` | 背景透明，四角可透出桌面 |
| `roundedCorners` | `true`（增量） | Win11 DWM 在 OS 层把窗口表面裁成圆角；见 §8 R4 |
| `backgroundColor` | `#00000000` | 透明兜底 |
| `titleBarStyle` | `hidden` | 隐藏原生标题栏，保留 WCO 按钮位 |
| `titleBarOverlay` | `{ color, symbolColor, height: TOPBAR_H }` | 原生 caption 按钮配色，初始取 light 调色板 |
| `show` | `false` | `ready-to-show` 后再 `show()`，避免白框闪现 |
| `resizable` | `true` | 允许缩放 |
| `thickFrame` | `true`（默认） | 保留 `WS_THICKFRAME`、阴影与边缘拖拽缩放能力 |
| `autoHideMenuBar` | `true` | 隐藏菜单栏 |
| `icon` | `path.join(__dirname, '../../assets/icon.ico')`，不存在则 `undefined` 跳过 | 开发态 `element-shell/assets/icon.ico`、便携态 `resources/app/assets/icon.ico`，两种形态相对路径都成立；`fs.existsSync` 守卫，文件缺失不抛错 |
| `webPreferences.preload` | `src/preload/index.js`，不存在则 `undefined` | theme-bridge 提供 |
| `webPreferences.contextIsolation` | `true` | 隔离世界 |
| `webPreferences.nodeIntegration` | `false` | 不开 Node 能力 |
| `webPreferences.sandbox` | `false` | 与 preload 契约一致 |

地址与几何常量集中在 `src/main/config.js`：

- `ELEMENT_URL`：`process.env.ELEMENT_SHELL_URL || 'http://192.168.11.37:30180'`
- `HOMESERVER_URL`：`http://192.168.11.37:30180`
- `RADIUS = 12`（圆角 px）
- `TOPBAR_H = 40`（拖拽 / caption 区高度，与 `titleBarOverlay.height` 对齐）
- `SHADOW_MARGIN = 10`（非最大化四周透明边距，补偿丢失的 DWM 阴影）
- `RESIZE_EDGE = 6`（缩放热区宽度，预留）

## 3. 模块与职责

| 文件 | 职责 |
| --- | --- |
| `src/main/index.js` | 入口装配：`setupUserData()` → 单实例锁 → `createWindow()` → 注册窗口 IPC → 软依赖对接 theme |
| `src/main/window.js` | 建窗口、`chromeController`、最大化 / 还原 / 移动 / 缩放事件、持久化回调、主题 / 调色板软依赖兜底 |
| `src/main/config.js` | 窗口几何 / 地址常量集中定义，全员只读引用 |
| `src/main/store.js` | 便携模式判定 + 窗口几何 fs JSON 持久化（无 electron-store 依赖） |
| `src/main/chrome-css.js` | 依据调色板 / 最大化状态生成注入 CSS（底色、边框、阴影、拖拽区、控件 no-drag） |
| `src/main/ipc-window.js` | `shell:window-action` 四动作：`minimize` / `maximize-toggle` / `close` / `reload` |
| `src/renderer/shell.css` | 给人读的壳体样式约定与 CSS 变量表；实际注入由主进程生成，不由页面直接加载 |

### 3.1 启动装配顺序（`index.js`）

1. `store.setupUserData()` 在 `app.whenReady()` 之前定 `userData`（便携重定向必须前置）。
2. 尝试 `require('./theme')`；缺失置 `null`，不阻塞启动。
3. `app.whenReady()` 后 `createMainWindow()`：建窗口 → `registerWindowIpc()` →
   若 theme 存在则 `registerThemeIpc({ getWindow, getChromeController })`、
   `applyThemeToWindow(...)`、`attachFallbackWatcher(win)`。
4. 单实例锁：第二次启动聚焦已有窗口；`window-all-closed`（非 macOS）退出。

### 3.2 chromeController 形态

供 theme-bridge 调用（CONTRACT §5.1），形状：

```js
{
  setPalette(palette, state),  // 更新调色板并重注入壳体 CSS
  getPalette(),                 // 当前调色板
  setMaximized(bool),           // 切换最大化样式（边距 / 阴影 / 圆角归零）
}
```

内部 `_apply()`：`buildChromeCss({ palette, maximized })` →
`webContents.insertCSS(css)` 得到 Promise 版 key → 移除上一份已注入 CSS。

## 4. 持久化与便携模式

### 4.1 窗口几何（`store.js`）

- 状态文件：`<userData>/window-state.json`，结构 `{ x, y, width, height, maximized }`。
- 读取：文件缺失 / 损坏 / 宽高非有限值 → 返回 `null`，由窗口层用默认几何兜底。
- 落盘：`resize` / `move` / 最大化 / 还原事件触发，300ms 防抖合并一次 `writeFileSync`。
- 不引入 `electron-store` 等额外依赖，只用 `fs` 写 JSON。

### 4.2 便携 `userData` 判定

满足任一即视为便携安装，`userData` 重定向到 `<exe 目录>/data`，整个目录可整体拷走：

- exe 同级目录存在 `portable.marker`；或
- exe 名不是 `electron.exe`（打包后为 `ElementShell.exe` 之类）。

开发态 exe 是 `node_modules/electron/dist/electron.exe`，走默认 `userData`；
便携态在首次 `setupUserData()` 时 `mkdirSync(dataDir)` 后 `app.setPath('userData', dataDir)`。

## 5. 主题对接与 CSS 注入通道

### 5.1 分工（避免与 preload 打架）

- **主进程 `webContents.insertCSS()`**：承担壳体布局 / 外观——透明背景、阴影边距、
  边框圆角兜底、`-webkit-app-region: drag / no-drag`、窗口底色兜底。
- **preload 写 CSS 变量**：只回写 `--shell-*` 变量（`writeShellCssVars`），不改壳体布局。
- 两套通道互补：主进程 CSS 读这些变量取色；preload 不注入布局规则。

### 5.2 软依赖兜底

`window.js` 内 `require('./palette')` 失败时使用内置 `FALLBACK_PALETTE`（light/dark +
`resolve(state)`，unknown 回退 light）。`index.js` 侧 `require('./theme')` 失败仅置空，
窗口用兜底调色板跑通，不报错。

### 5.3 IPC 通道（固定名，CONTRACT §5.4）

| 通道 | 方向 | 载荷 | 本层处理 |
| --- | --- | --- | --- |
| `shell:theme-changed` | preload → main | `themeState` | theme-bridge 注册，驱动 overlay 配色 + `setPalette` |
| `shell:theme-request` | preload → main（invoke） | 无 | theme-bridge 返回当前缓存 |
| `shell:theme-applied` | main → preload | `{ kind, palette }` | 回推 preload 回写变量 |
| `shell:maximized-changed` | main → preload | `{ isMaximized }` | 窗口最大化 / 还原时主动推送 |
| `shell:window-action` | preload → main | `'minimize' \| 'maximize-toggle' \| 'close' \| 'reload'` | `ipc-window.js` 执行对应动作（备用，正常走原生按钮） |

## 6. 壳体 CSS 生成器（`chrome-css.js`）

`buildChromeCss({ palette, maximized })` 输出要点：

- `:root` 写入 `--shell-window-bg / topbar-bg / frame-border / fg / overlay-color / symbol-color`。
- `html, body` 背景透明、高度 100%。
- 非最大化：`body` 四周 `SHADOW_MARGIN` 透明环，`border-radius: RADIUS`，
  `box-shadow: 0 12px 32px rgba(0,0,0,.32), 0 2px 8px rgba(0,0,0,.18)`，`overflow:hidden`。
- 最大化：边距 / 阴影 / 圆角全部归零（`margin:0`、`border-radius:0`、`box-shadow:none`）。
- 顶部 `#matrixchat / .mx_MatrixChat_wrapper / header / [class*=TopBar]` 为拖拽区；
  `button / a / input / textarea / select / [role=button|menuitem|tab] / [class*=Button]` 为 no-drag。
- `#matrixchat / .mx_MatrixChat_wrapper` 兜底底色取 `--shell-window-bg`，避免页面未覆盖处透出纯透明黑。

## 7. spike 实验与实测裁决

实验台：`tools/overlay-spike/app`（`main.js` + `fixture.html`），环境变量
`SPIKE_VARIANT`(A/B/C)、`SPIKE_CLIP`(html/body/root)、`SPIKE_URL`、`SPIKE_TRANSPARENT`、
`SPIKE_FRAME`、`SPIKE_MINIMAL`、`SPIKE_BLANK`、`SPIKE_TITLE`、`SPIKE_OVL_BOOL`、
`SPIKE_OVL_COLOR`、`SPIKE_WCO_FLAG`。启动必须以**应用目录**方式：
`electron.exe tools\overlay-spike\app`（直传 `.js` 内置模块不注入）。

### 7.1 已裁决结论

| 编号 | 问题 | 裁决 |
| --- | --- | --- |
| R1 | 右上角 overlay 不透明矩形盖出方角缺口 | `color` / `symbolColor` 接受 `rgba()` / `hsla()` / `#RRGGBBAA` 透明格式；兜底做法是 overlay 区颜色与页面顶栏同色。变体 B（`#00000000` 全透明 overlay）未单独出图裁决，留作后续 |
| R2 | 透明窗口丢失 DWM 阴影 | 非最大化四周留 `SHADOW_MARGIN=10` 透明环，环内 CSS `box-shadow` 自绘；最大化归零。已落在 `chrome-css.js` |
| R3 | 透明 + frameless 后边缘缩放 | 保留 `thickFrame: true`（`WS_THICKFRAME`）走原生边框缩放；手工 hit-test 方案未启用。边缘拖拽热区尚未手工实测，见 §10 |
| R4 | 圆角裁剪（跨进程内容） | **纯 CSS 方案在本环境裁不出窗口圆角**：`html{clip-path:inset(0 round Npx)}`、`body{overflow:hidden;border-radius}`、根容器 `border-radius` 三种，计算样式均生效，但像素仍是方角（spike 夹具与真实页面一致）。最终采用窗口构造参数 `roundedCorners: true`，由 Win11 DWM 在 OS 层裁窗口表面，fixed 后代（侧栏 / 抽屉 / 弹窗）一并被兜住。body 上的 `border-radius/overflow:hidden` 仅作旧系统兜底 |
| R5 | 最大化露缝 / 圆角溢出 | 监听 `maximize` / `unmaximize` / `restore`，`setMaximized()` 切 CSS：边距、阴影、圆角归零；并推 `shell:maximized-changed` |
| R6 | 主题检测落点 | 属 theme-bridge 职责：preload 双通道（`link[data-mx-theme]` disabled 属性 / body 类 `cpd-theme-light|dark` + computed 亮度兜底），本层只消费回推的调色板 |

### 7.2 环境踩坑（避免重复）

- 父会话环境变量 `ELECTRON_RUN_AS_NODE=1` 会让 `electron.exe` 退化为纯 Node，
  `require('electron')` 解析到 npm 包字符串，解构出 `undefined`，报
  `Cannot read properties of undefined (reading 'whenReady')`。每次启动前必须
  `Remove-Item Env:ELECTRON_RUN_AS_NODE`。
- `.ps1` 脚本里的中文注释会破坏 Windows PowerShell 5.1 解析（报类型加载失败），脚本注释保持纯 ASCII。
- 存在多个同名 / 近似进程（预装 Element Desktop 主进程名 `Element`，其 helper 进程名 `electron`），
  抓图不能按进程名抢窗口，要按窗口标题定位。
- 预装 Element Desktop（只读解包 `app.asar` 对照）在 Win32 用 `titleBarStyle:'default'`、
  不透明、`backgroundColor:#fff`，未用 overlay。

### 7.3 API 实测事实

- `webContents.insertCSS(css)` 返回 `Promise<string>`（key）；移除用
  `removeInsertedCSS(key)`（Promise），**不是** `removeInsertCSS`。
- `thickFrame` 默认 `true`，保留 `WS_THICKFRAME` / 阴影 / 边缘缩放。
- 二进制核实为真 Electron 45.6.1（Chrome 156.0.8078.129 / Node 24.23.0），非错配。

## 8. 真实 app 联调观察

- 启动后 `loadURL` `http://192.168.11.37:30180/`；远端页面自名「令通」，为 Element 1.12.36
  换皮（同 bundle `bundles/8ef499c4bec33a809d7f/bundle.js`、含 `matrixchat`、同一套
  `data-mx-theme` 主题表）。
- 首抓曾见「令通 不支持此浏览器」拦截页（bundle 内特性 / 兼容检测，缺特性时内嵌
  `static/incompatible-browser.html`）；bundle 加载完成后渲染出主界面——侧栏头像 / 首页 /
  未读角标、`Search Ctrl K`、`Home`、`Unread/People/Rooms/Mentions`、`测试房间`、
  Welcome / 卡片。先后观察到深色、浅色两次渲染。
- 白屏加载期约 20–25s（VM / bundle 慢），属远端加载耗时，非壳故障。
- `roundedCorners: true` 后，Win11 左上角圆角可见（证据 `evidence/shell-app-rc.png`）；
  浅色态顶栏 / 底色为白，与 light 调色板一致。
- 启动无主进程报错（`evidence/app-out.log` / `app-err.log` 干净），单窗口、标题「令通」。

## 9. 验收对照（CONTRACT §6）

| 验收项 | 状态 | 证据 / 说明 |
| --- | --- | --- |
| 1. 四角圆角、内容铺到圆角边缘、透明处透出桌面 | **部分通过** | Win11 下 `roundedCorners:true` 左上角圆角可见、透明边可透桌面；四角整轮像素逐条核对受窗口遮挡 / 加载态影响未全部落图；Win10 见 §10 限制 |
| 2. 原生最小化 / 最大化 / 关闭按钮可用、悬停反馈；标题栏可拖动、双击最大化、边缘缩放 | **未在本环境视觉验收** | 按钮为系统 WCO（`titleBarOverlay`）；本会话截图管线采不到非客户区 caption chrome（记事本对照同样抓不到），不能据此判定 WCO 损坏。拖动 / 双击最大化 / 边缘缩放为代码接线，未手工实测 |
| 3. 浅色 ↔ 深色切换，按钮区配色与底色 1s 内同步 | **接线完成，未实测切换时延** | 通道 `shell:theme-changed` → `setTitleBarOverlay` + `setPalette` 已通；浅 / 深两种静态态各观察到一次。切换 1s 内联动需在可交互环境手测 |
| 4. 登录 `:8008` 并收发消息 | **未完成** | 受远端页面兼容检测 / 会话状态影响；壳层不阻断登录。需在可交互环境用现场测试账号验证（密码不入库） |
| 5. Win10 兼容性结论 | **见 §10 已知缺陷** | 给出限制与待办清单，不含糊 |
| 6. 免安装目录 + 快捷方式 | 不在本层 | packaging-docs 职责 |

## 10. 已知缺陷、环境限制与遗留问题

1. **Win10 圆角限制（重点）**：`roundedCorners` 在 Windows 11 Build 22000 之前无效，
   frameless 窗口不圆角；而本环境实测纯 CSS（`clip-path` / `border-radius`）无法裁 OS 窗口
   表面。交付目标机是 Win10 终端机，在不新增原生依赖的前提下无法做到 OS 级圆角。
   可选后续路径：`win.setShape(rects)`（仅支持矩形，无圆角路径）；或引入原生 window-region
   模块按圆角路径设置窗口区域（需新原生依赖，超出本轮 no-new-deps 范围）。**待 packaging-docs
   在 `docs/WIN10-CHECKLIST.md` 落项裁决。**
2. **caption 按钮视觉验收受限**：本会话合成层 / 截图管线不采集非客户区 WCO chrome，
   按钮本身、悬停高亮、按下反馈在此环境无法截图确认；需在真实桌面会话目视验收。
3. **R3 边缘缩放未手工实测**：当前依赖 `thickFrame:true` 原生边框缩放；若实测失效，
   需补手工 hit-test 热区方案（`RESIZE_EDGE` 已预留常量）。
4. **R1 变体 B 未裁决**：全透明 overlay `#00000000` 是否被接受、是否消除右上角方角缺口，
   未单独出图；当前兜底为 overlay 色与顶栏同色。
5. **远端兼容拦截页**：8080 站点从早期「Element 1.12.36」变为换皮「令通」且带浏览器 /
   特性检测拦截；拦截是否可通过 UA 伪装 / 配置绕过，未定位到具体判定代码。属远端页面行为，
   非壳层缺陷，但会阻塞验收项 4。
6. **几何 / 最大化边角归零未手测**：`maximize/unmaximize/restore` → CSS 归零已接线，
   最大化时是否无缝隙 / 无圆角溢出需手工拖动最大化核对。
7. **主题切换时延未量化**：1s 内联动为目标，未在可交互环境实测采样。

## 11. CONTRACT-CHANGE-REQUEST

> 依据 §9 纪律：与契约冲突处在此说明，未自行改契约 / 他人文件。

- **请求变更点**：CONTRACT §3.3「圆角、边框、阴影全部靠 CSS 在页面内自绘（Win10 无
  `roundedCorners`）」的前提，在本环境 Electron 45 / Chromium 156 组合下被实测推翻——
  纯 CSS 无法裁 OS 窗口表面（§7.1 R4）。
- **本层实际做法**：圆角走 OS 层 `roundedCorners: true`（Win11 生效）；CSS 仅保留
  旧系统兜底圆角与阴影 / 边距。
- **需集成者确认**：① Win10 目标机的圆角取舍（接受方角 / 上原生 region 模块 / 其它方案）；
  ② 是否接受「Win11 圆角、Win10 方角」作为阶段性交付基线。

## 12. 复现命令与证据清单

启动（开发态，PowerShell）：

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
node_modules\electron\dist\electron.exe .
```

抓图：

```powershell
powershell -NoProfile -File scripts\capture-window.ps1 -Out evidence\<name>.png -ProcessName electron -Margin 16
```

主要证据（`evidence/`）：

- `shell-app-clean.png` / `shell-app-final2.png`：真实 app 主界面（深色 / 浅色态）。
- `shell-app-rc.png`：`roundedCorners:true` 后左上角圆角。
- `shell-app-1.png`：首抓「不支持此浏览器」拦截页。
- `shell-spike-*.png`：spike 各变体 / 裁剪方案对照。
- `app-out.log` / `app-err.log`：主进程启动日志（干净无报错）。
