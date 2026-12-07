# Element Shell — 团队共享契约（唯一事实来源）

> 本文件由集成者（OrganizeAgent）维护，所有子智能体开工前必须先读本文件，严格按此实现。
> 任何与本文件冲突的"个人想法"以本文件为准；确实需要改契约的，先在自己产出里写 `CONTRACT-CHANGE-REQUEST` 段说明，不要自行改别人的文件。

## 1. 目标

在用户本地 Windows 上交付一个 Electron 外壳，加载已部署的 Element Web，做成**真原生应用观感**，而不是"窗口里套了个网页"。

关键判据（用户原话）：
- 不要到了 Win10 之后一看就是一个壳里面套了个 html 页面。
- Element Web 切换浅色/深色时，**壳体（窗口按钮区、窗口底色、边框）必须一同切换**。

## 2. 已确认环境事实（不要重新摸索，也不要改动）

| 项 | 值 |
| --- | --- |
| Element Web 静态站 | `http://192.168.11.37:30180` （Element 1.12.36，服务端 Element Web） |
| Matrix homeserver | `http://192.168.11.37:30180` （Synapse 1.166.0，Ingress 同端口） |
| 测试账号 | 由部署管理员创建；密码不入库 |
| 本机 | Win11 26H2 build 26300，Node v22.23.2，npm 10.9.8，**无管理员权限** |
| 交付目标机 | 内网 Windows 10 终端机（无系统圆角能力），所以圆角必须自绘 |
| 仓库 | `D:\DoubaoRepo2\new-chat-20\element-shell` |
| Electron | 45.6.1，二进制在 `node_modules\electron\dist\electron.exe` |

**禁止**：修改 VM 上任何容器/文件；修改 `C:\Users\MR\AppData\Local\element-desktop\` 内容；写注册表自启；装系统服务；改系统主题/DPI；联网拉大文件（C 盘只剩约 4.5GB）。

## 3. 架构决定（不可推翻，除非有实测证据）

1. **单窗口直载**：`BrowserWindow` 直接 `loadURL('http://192.168.11.37:30180')`，**不用 webview/iframe 包一层本地 HTML**。理由：包一层就是用户反感的"壳套网页"，而且跨进程 surface 的圆角裁剪不可靠。
2. 窗口参数基线：
   ```js
   new BrowserWindow({
     width: 1280, height: 820, minWidth: 720, minHeight: 480,
     frame: false,
     transparent: true,
     backgroundColor: '#00000000',
     titleBarStyle: 'hidden',
     titleBarOverlay: { color: <palette>, symbolColor: <palette>, height: <TOPBAR_H> },
     show: false,
     webPreferences: { preload: <src/preload/index.js>, contextIsolation: true, nodeIntegration: false, sandbox: false }
   })
   ```
   窗口控件必须是 **系统原生 caption 按钮**（titleBarOverlay），不允许自己画一排假按钮；也不允许伪造假标题栏菜单。
3. 圆角、边框、阴影全部靠 CSS 在页面内自绘（Win10 无 `roundedCorners`）。
4. 主题联动：preload 检测主题 → IPC → 主进程 `win.setTitleBarOverlay()` + 窗口底色 CSS 变量。

## 4. 文件所有权（严格互斥，只写自己的文件）

| 归属 | 文件 |
| --- | --- |
| OrganizeAgent（集成者） | `package.json`、`CONTRACT.md`、`scripts/capture-window.ps1`、集成阶段的联调修改 |
| **shell-core** | `src/main/index.js`、`src/main/window.js`、`src/main/config.js`、`src/main/store.js`、`src/main/chrome-css.js`、`src/main/ipc-window.js`、`src/renderer/**`、`tools/overlay-spike/**`、`docs/SHELL-CORE.md`、`evidence/shell-*.png` |
| **theme-bridge** | `src/preload/index.js`、`src/main/theme.js`、`src/main/palette.js`、`tools/theme-probe/**`、`docs/THEME.md`、`evidence/theme-*.png` |
| **packaging-docs** | `scripts/package-portable.ps1`、`scripts/create-shortcut.ps1`、`README.md`、`docs/WIN10-CHECKLIST.md`、`docs/UPGRADE.md` |

规则：只能写自己那几行里的文件；别的文件只读。新增文件若不在表内，放进自己的 `docs/`、`tools/<自己的>/`、`evidence/` 前缀下。

## 5. 模块接口（跨 agent 调用点，签名固定）

### 5.1 `src/main/theme.js`（theme-bridge 提供，shell-core 调用）

```js
// 由 index.js 在 createWindow 之后调用一次
module.exports = {
  // 注册所有主题相关 IPC handler（ipcMain.on('shell:theme-changed'...)）
  registerThemeIpc({ getWindow, getChromeController }),

  // 把主题状态应用到窗口：setTitleBarOverlay + 通知 preload/renderer 更新 CSS 变量
  applyThemeToWindow(win, themeState, chromeController),

  // 当前主题状态缓存
  getCurrentTheme(),

  // 主进程侧兜底轮询（preload 失效时）：可选，若实现需自管定时器，窗口关闭要清
  attachFallbackWatcher(win),
};
```

`themeState` 形状（**固定**）：
```js
{
  kind: 'light' | 'dark' | 'unknown',
  source: 'attr' | 'computed' | 'default',
  themeName: 'light' | 'dark' | 'light-custom' | 'dark-custom' | string | null,
  bg: 'rgb(r, g, b)',      // 采样到的应用底色
  fg: 'rgb(r, g, b)',      // 采样到的文字色
  sampledAt: 1699999999999
}
```

### 5.2 `src/main/palette.js`（theme-bridge 提供，shell-core 引用）

```js
module.exports = {
  light: { overlayColor:'#...', symbolColor:'#...', windowBg:'#...', frameBorder:'rgba(...)', topbarBg:'#...' },
  dark:  { ... },
  resolve(state) { /* 返回对应对象，unknown 时回退 light */ }
};
```
**调色板必须从真实 Element UI 采样得到**（取 Element 顶栏实际背景色 / 文字色），不许凭空编；采样方法与证据写进 `docs/THEME.md`。

### 5.3 `src/main/config.js`（shell-core 提供，全员只读引用）

```js
module.exports = {
  ELEMENT_URL: process.env.ELEMENT_SHELL_URL || 'http://192.168.11.37:30180',
  HOMESERVER_URL: 'http://192.168.11.37:30180',
  RADIUS: 12,            // 窗口圆角 px
  TOPBAR_H: 40,          // 顶部拖拽/caption 区高度
  IS_DEV: process.argv.includes('--dev'),
};
```

### 5.4 IPC 通道名（固定，不得改名）

| 通道 | 方向 | 载荷 |
| --- | --- | --- |
| `shell:theme-changed` | preload → main | `themeState`（见上） |
| `shell:theme-request` | preload → main（`invoke`） | 无，返回当前 `themeState` |
| `shell:theme-applied` | main → preload | `{ kind, palette }` |
| `shell:maximized-changed` | main → preload | `{ isMaximized }` |
| `shell:window-action` | preload → main | `'minimize' \| 'maximize-toggle' \| 'close' \| 'reload'`（备用，正常情况走原生按钮） |

preload 通过 `contextBridge.exposeInMainWorld('elementShell', {...})` 暴露最小 API，**不要**开 `nodeIntegration`。

## 6. 验收标准（逐条要证据，缺一不可）

1. 启动后窗口四角是圆的，页面内容铺满到圆角边缘，四周看不到矩形白边/黑边/边框线；背景透明处能透出桌面。
2. 最小化/最大化/关闭按钮原生可用，悬停有系统反馈；标题栏区域可拖动，双击可最大化，边缘可拖拽缩放。
3. 在 Element 内切换浅色↔深色主题，窗口按钮区配色与窗口底色在 **1 秒内**同步变化，不出现白底黑字错配。
4. 能正常登录 `http://192.168.11.37:30180` 并收发消息。
5. Win10 兼容性有明确结论：要么实测通过，要么给出可复现验证清单 + 已知缺陷，不许含糊。
6. 免安装目录 + 桌面快捷方式，双击即用；README 写明启动方式、Element 升级后如何复用。

**证据要求**：任何"看起来对"的结论都必须有截图（PNG，用 `scripts/capture-window.ps1` 抓），并且必须自己 `Read` 图片确认，不许凭代码推断截图内容。

## 7. 已知技术风险（必须实测裁决，不许纸上推演）

| 风险 | 说明 | 处理 |
| --- | --- | --- |
| R1 caption 按钮区 vs 圆角 | titleBarOverlay 在右上角画不透明矩形，可能盖住圆角形成方角缺口 | 实测 `overlayColor` 带 alpha（`#00000000`）是否被接受；不行则让 overlay 区颜色与页面顶栏同色，并调整圆角/内缩 |
| R2 透明窗口丢阴影 | Win10/Win11 透明窗口无 DWM 阴影 | 窗口留出 margin，用 CSS `box-shadow` 在 margin 内自绘；margin 取值实测 |
| R3 边缘缩放 | 透明 + frameless 后边缘缩放可能失效 | 用 margin 热区 + `-webkit-app-region` 或 `win.setResizable` + 手工 hit-test；实测哪种能拖 |
| R4 圆角裁剪 | 跨进程内容裁剪 | 实测 `html { clip-path: inset(0 round Npx) }` / `body` 包裹 / `overflow:hidden` 三种，取视觉达标者 |
| R5 最大化 | 最大化时圆角+margin 必须归零，否则屏幕边缘出现缝 | 监听 maximize/unmaximize 切 CSS |
| R6 主题检测 | Element 1.12.36 把主题写在哪（html/body 的 data-theme？）未知，静态 HTML 里没有 | 运行时 dump 真实 DOM 属性 + computed background 亮度兜底，两者都实现 |

## 8. 交付目录

```
element-shell/                 源码仓库（开发态）
ElementShell-portable/         免安装成品（packaging-docs 生成，放项目根目录）
```

## 9. 通用纪律

- 不要向用户提问，遇到不确定就按契约的"实测裁决"路径自行决策并记录。
- 每个 agent 结束前必须：① 自己的文件能跑通；② 有截图证据；③ 在 `docs/<自己的>.md` 写清做了什么、实测结论、遗留问题。
- 用 `PowerShell`（不是 bash）。不要 `echo >`，用 Write/Edit 工具写文件。
- 抓图：`powershell -File scripts\capture-window.ps1 -Out <png路径>`，抓完用 Read 看。
