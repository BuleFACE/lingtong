# Element Shell

> 仓库说明：本文件是壳的原始设计文档；仓库级构建、目录和交付口径以根目录 `README.md` 为准。当前产品名是「令通」，安装器产物是 `LingTong.exe`；文中出现的 `ElementShell.exe` / `ElementShell-portable` 是早期命名，打包脚本和正式交付以实际产物为准。

一个 Electron 外壳，把内网部署的 Element Web 包成**原生应用观感**的桌面程序：单窗口直载、原生系统标题栏按钮、页面内自绘圆角与边框、深浅主题与壳体联动。免安装，整目录拷贝到内网 Windows 10 终端机双击即用，不写注册表、不装服务、不加入开机自启。

> 事实基准：本机开发环境 Win11 26H2（build 26300），Node v22.23.2，npm 10.9.8，Electron 45.6.1；交付目标机为内网 Windows 10 终端机（无系统圆角能力，无管理员权限）。
> 本文所有结论都标注了实测状态：**【已实测·Win11】** 表示已在本机 Win11 跑过；**【待实测】** 表示尚未跑通、需集成阶段或在 Win10 终端机上按步骤验证，文中给出验证方法，不含推测结论。

---

## 1. 这是什么

- 一个 `BrowserWindow` 直接 `loadURL(Element Web 地址)`，不套本地 HTML、不用 webview/iframe 二次包裹。
- 窗口 `frame: false` + `titleBarStyle: 'hidden'` + `titleBarOverlay`，最小化 / 最大化 / 关闭走**系统原生 caption 按钮**，不自己画假按钮。
- 圆角、边框、阴影在页面 CSS 内自绘（Win10 没有系统级窗口圆角，必须自绘）。
- 主题联动：preload 检测 Element 页面深浅主题 → IPC 通知主进程 → 更新标题栏按钮配色与窗口底色，壳体跟随 Element 一起切换。
- 便携数据落在程序目录内 `data\`，不写 `%AppData%`，整目录可搬走。

默认连接（见 `src/main/config.js`）：

| 项 | 值 |
| --- | --- |
| Element Web | `http://192.168.11.37:30180` |
| Matrix homeserver | `http://192.168.11.37:30180` |
| 测试账号 | 由部署管理员创建；密码不入库 |

### 1.1 桌面能力开关

桌面平台桥接、加密消息索引默认开启；**屏幕共享 / 通话窗（P2）本期不交付，默认关闭**，需要时显式 `LINGTONG_MEDIA=1`。需要退回纯 Web 行为时，启动前设置下列环境变量，或加启动参数。关闭后页面不注入 `window.electron`，Element 按 Web 平台运行，登录与收发消息不受影响。

| 变量 / 参数 | 作用 | 默认 |
| --- | --- | --- |
| `LINGTONG_DESKTOP_PLATFORM=0` | 桌面平台总开关：关闭后不注入 `window.electron`，不装配深链 / 自启 / 索引 / 媒体模块 | 开启 |
| `LINGTONG_SESHAT=0` | 关闭加密消息本地索引（matrix-seshat）；native 缺失时本就自动降级 | 开启 |
| `LINGTONG_MEDIA=1` | **开启**屏幕共享源选择与通话独立窗口（P2，本期不交付，默认关闭） | 关闭 |
| `--no-desktop-platform` | 与 `LINGTONG_DESKTOP_PLATFORM=0` 等价的命令行开关（优先级同总开关） | 不带 |

> 模块职责、落盘位置与排障见 `docs/DESKTOP-CAPABILITY-IMPL.md`；实施结果与验收对照见 `docs/DESKTOP-CAPABILITY-PLAN.md` 第四章。

## 2. 与"壳套网页"的区别

| 维度 | 壳套网页（本壳明确避免的做法） | 本壳做法 |
| --- | --- | --- |
| 加载方式 | 本地一个 HTML 用 iframe/webview 嵌 Element | `BrowserWindow` 直载 Element 站点，无中间层 |
| 标题栏 | 自己画一排按钮 / 纯网页标题栏 | 系统原生 caption 按钮（titleBarOverlay），悬停反馈由系统给出 |
| 窗口形状 | 矩形浏览器窗口，露出网页矩形边 | 页面内自绘圆角、边框、margin 内阴影，内容铺到圆角边缘 |
| 主题 | 壳体永远一个色，不跟网页走 | 壳体按钮区 / 底色随 Element 深浅主题联动 |
| 数据位置 | 写用户 AppData，换机带不走 | 数据在程序目录 `data\`，拷目录即迁移 |

## 3. 快速开始

### 3.1 免安装使用（交付形态）

1. 打包产物目录 `ElementShell-portable\`（由 `scripts/package-portable.ps1` 生成）整体拷到目标机任意目录。
2. 双击 `ElementShell.exe` 启动；或运行 `scripts/create-shortcut.ps1` 在桌面建 `Element Shell.lnk`。
3. 首次启动后，登录态与配置写在目录内 `data\`。

### 3.2 从源码运行（开发态）

在仓库根目录：

```powershell
# 开发模式（带 --dev 标记）
& node_modules\electron\dist\electron.exe . --dev

# 或直接（等价于 package.json 里的 start）
& node_modules\electron\dist\electron.exe .
```

前置：`node_modules\electron\dist\electron.exe` 存在。若缺失，在国内镜像下补装：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
node node_modules\electron\install.js
```

### 3.3 重新打包便携版

```powershell
# 默认输出到仓库根目录 ElementShell-portable
pwsh -NoProfile -File scripts\package-portable.ps1

# 先清旧产物、指定输出目录
pwsh -NoProfile -File scripts\package-portable.ps1 -Clean -Target D:\out\ElementShell-portable
```

建 / 删桌面快捷方式：

```powershell
pwsh -NoProfile -File scripts\create-shortcut.ps1            # 创建
pwsh -NoProfile -File scripts\create-shortcut.ps1 -Remove    # 删除
```

## 4. 目录结构

### 4.1 源码仓库 `element-shell\`

```
element-shell\
  package.json                 # 开发态（打包时会生成精简版进 resources\app）
  src\
    main\                      # 主进程（窗口、配置、主题、IPC）
    preload\                   # 预加载脚本（contextBridge，不开 nodeIntegration）
    renderer\                  # 渲染进程内注入的样式/脚本
  assets\
    icon.ico                   # 应用图标（16/24/32/48/64/128/256 七尺寸）
    *.png                      # 图标源图
  scripts\
    package-portable.ps1       # 便携打包（幂等）
    create-shortcut.ps1        # 桌面快捷方式（幂等，支持 -Remove）
    capture-window.ps1         # 截图取证（只读，非本目录维护）
  docs\
    WIN10-CHECKLIST.md         # Win10 终端机验收清单
    UPGRADE.md                 # Element / 本壳升级复用说明
  tools\                        # 探针与实验工具（按归属分目录）
  evidence\                     # 截图证据
```

### 4.2 打包产物 `ElementShell-portable\`

```
ElementShell-portable\
  ElementShell.exe              # 由 electron.exe 复制改名
  *.dll *.pak *.bin *.dat *.json locales\ resources\   # Electron 运行时
  resources\app\
    package.json               # 精简版（无 devDependencies / 开发脚本）
    src\                       # 主进程 / preload / renderer 源码
    assets\                    # 图标等静态资源
  portable.marker              # 空标记文件：主进程据此把 userData 指到 data\
  data\.keep                   # 运行时数据目录（登录态、配置、日志）
  使用说明.txt                  # 简要启动说明
```

## 5. 配置项

### 5.1 环境变量

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `ELEMENT_SHELL_URL` | 覆盖 Element Web 加载地址（便携版启动前在系统/会话环境变量里设置；开发态同效） | `http://192.168.11.37:30180` |

### 5.2 常量表（`src/main/config.js`，只读引用，打包后位于 `resources\app\src\main\config.js`）

| 常量 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `ELEMENT_URL` | string | `http://192.168.11.37:30180` | 加载的 Element Web 地址，可被 `ELEMENT_SHELL_URL` 覆盖 |
| `HOMESERVER_URL` | string | `http://192.168.11.37:30180` | Matrix 服务器地址（登录 / 收发消息使用） |
| `RADIUS` | number | `24` | 窗口圆角半径（px） |
| `TOPBAR_H` | number | `40` | 顶部拖拽 / caption 区高度（px） |
| `IS_DEV` | boolean | `process.argv` 含 `--dev` | 开发态标记（开 DevTools / 详细日志等） |

> 改默认地址的两种方式：临时验证用环境变量 `ELEMENT_SHELL_URL`；固化到产物里就改 `config.js` 后重新打包。

## 6. 主题联动说明

- preload 在页面内检测主题来源：优先读 `<html>` / `<body>` 上的主题属性，其次取计算背景色亮度兜底；主题状态经 IPC 通道 `shell:theme-changed` 送主进程。
- 主进程按状态取调色板（`src/main/palette.js`），调用 `win.setTitleBarOverlay()` 改按钮区底色与符号色，并同步窗口底色 CSS 变量。
- 通道名固定：`shell:theme-changed`、`shell:theme-request`、`shell:theme-applied`、`shell:maximized-changed`、`shell:window-action`（详见 `CONTRACT.md` 第 5.4 节）。
- 联动时序要求：Element 内切浅色 ↔ 深色，壳体配色 **1 秒内**同步，不出现白底黑字错配。**【待实测】** 验证方法见 `docs/WIN10-CHECKLIST.md` 第 10、11 项。

## 7. Win10 与 Win11 差异对照

| 维度 | Win11（本机开发环境） | Win10（交付目标机） | 本壳处理方式 | 状态 |
| --- | --- | --- | --- | --- |
| 窗口圆角 | 系统 DWM 自带圆角 | 无系统圆角能力 | 圆角全部在页面 CSS 内自绘（`clip-path` / `overflow:hidden`，内容铺到圆角边缘） | 自绘方案【已写入代码】；视觉效果【待实测】 |
| 窗口阴影 | 普通窗口有 DWM 阴影；透明 frameless 窗口同样丢 DWM 阴影 | 同左，丢 DWM 阴影 | 窗口留 margin，CSS `box-shadow` 在 margin 内自绘；margin 取值待实测 | 【待实测】 |
| caption 按钮 | titleBarOverlay 原生按钮，悬停系统反馈 | 原生按钮，悬停反馈样式为 Win10 风格 | 直接用系统按钮，不自绘 | 【待实测】 |
| 透明合成性能 | 透明窗口叠加合成器开销，本机未做帧率/内存测量 | 老硬件上合成开销更需关注 | 无额外亚克力/毛玻璃层；高 DPI 与多屏表现列入验收清单 | 【待实测】 |
| 最大化接缝 | 最大化时圆角与 margin 必须归零 | 同左 | 监听 maximize/unmaximize 切 CSS，避免屏幕边缘留缝 | 【待实测】 |

> 逐条可复现步骤见 `docs/WIN10-CHECKLIST.md`。本表不写"应该没问题"类判断。

## 8. 性能

> 下列数字为**待测占位**，不代表实测结果。集成者在 Win11 联调完成后填实测值；Win10 终端机复测后再填一列。测量方法：冷启动从双击 exe 到窗口可交互；常驻内存取稳定运行 10 分钟后的进程私有内存。

| 指标 | Win11 实测 | Win10 实测 | 参考目标（占位） |
| --- | --- | --- | --- |
| 冷启动到可交互 | 待填 | 待填 | < 3 s |
| 常驻内存（稳定后） | 待填 | 待填 | < 200 MB |
| 长时间运行内存漂移 | 待填 | 待填 | 运行 1 小时无持续上涨 |
| 主题切换耗时 | 待填 | 待填 | < 1 s |

## 9. 已知缺陷与取舍

1. **透明窗口边缘缩放热区（R3）**：frameless + transparent 后边缘拖拽缩放可能失效；采用 margin 热区 + `-webkit-app-region` 方案，具体哪种可拖待实测裁决。【待实测】
2. **阴影自绘（R2）**：透明窗口无 DWM 阴影，自绘 `box-shadow` 在 Win10 上的浓度/偏移待实测；margin 取值随圆角一并调。【待实测】
3. **caption 区与圆角冲突（R1）**：titleBarOverlay 右上角可能画不透明矩形盖住圆角形成方角；先用带透明的 overlay 色，不行则让 overlay 区与页面顶栏同色。【待实测】
4. **圆角裁剪实现（R4）**：跨进程内容裁剪三种写法（`html clip-path` / body 包裹 / `overflow:hidden`）取视觉达标者，以实测截图为准。【待实测】
5. **最大化接缝（R5）**：最大化时圆角、margin、自绘阴影必须同时归零。【待实测】
6. **亚克力 / 毛玻璃未做**：本期不实现系统亚克力背景，背景色跟随 Element 主题底色。属于可选增强，不在验收范围。
7. **不写注册表 / 不装服务 / 不自启**：便携形态只放桌面快捷方式；需要开机自启时由用户在系统任务管理器里手动设置，本壳不代劳。

## 10. 跟随 Element 升级

简要说明见下，完整步骤（含主题回归复验方法）见 `docs/UPGRADE.md`。

- **只换 Element 部署地址**：设 `ELEMENT_SHELL_URL` 指向新地址，或改 `config.js` 后重打包；壳体代码不动。
- **只换 Electron 版本**：更新 `node_modules\electron` 后重跑 `package-portable.ps1`；注意运行时与 `resources\app` 的匹配。
- **Element 大版本改了主题实现**：按 `UPGRADE.md` 检查三个主题标识来源（`<html data-theme>`、`<body data-theme>`、计算背景色亮度），用 `tools/theme-probe` 复验联动。
- **本壳自身升级**：替换便携目录里 `resources\app\` 即可，保留 `data\` 中的登录态与配置。

## 11. 故障排查

| 现象 | 排查步骤 |
| --- | --- |
| 启动后白屏 / 一直转圈 | 1. 确认 Element Web 地址可达：浏览器直接打开 `ELEMENT_SHELL_URL`；2. 确认 `data\` 目录可写；3. 从命令行启动 exe 看 stderr / 主进程日志；4. 检查 preload 路径与 `contextIsolation` 配置 |
| 连不上 `30180` 登录失败 | 1. 确认终端机到 `192.168.11.37:30180` 网络可达（防火墙 / 网段）；2. 核对 `config.js` 里 `HOMESERVER_URL`；3. 用测试账号在浏览器端登录对照 |
| 按钮区配色错（白底黑字 / 黑底白字） | 主题联动未生效：1. 看 preload 是否发出 `shell:theme-changed`；2. 核对调色板 `palette.js` 采样色；3. 切换主题后观察 overlay 色是否更新；详见 `docs/THEME.md` |
| 高 DPI 下模糊 / 错位 / 按钮点不准 | 1. 确认系统缩放比例（125% / 150%）；2. 重启应用；3. 多显示器时把窗口拖到主屏再测；该项列入 Win10 验收清单 |
| 拷到另一台机器打不开 | 1. 确认整目录拷贝完整（`ElementShell.exe`、`resources\`、`locales\` 都在）；2. 目标机系统版本 ≥ Win10；3. 杀软拦截时看隔离区；4. 从命令行启动读报错 |
| 快捷方式图标空白 | 1. 确认 `resources\app\assets\icon.ico` 存在；2. 删旧 `.lnk` 重跑 `create-shortcut.ps1`；3. 资源管理器刷新桌面 |

## 12. 实测状态汇总

| 结论 / 能力 | 状态 | 环境 | 证据 / 验证位置 |
| --- | --- | --- | --- |
| 打包脚本生成目录布局（运行时、`resources\app`、marker、data、精简 package.json） | 【已实测·Win11】 | 本机 Win11 26H2 | 临时目录 dry-run 拷贝后逐项核对，结束已清理 |
| 排除 `default_app.asar`、`electron.exe` 残留、`node_modules`、`*.log` | 【已实测·Win11】 | 本机 Win11 | dry-run 残留计数为 0 |
| 桌面快捷方式创建 / 删除 / 图标指向 | 【已实测·Win11】 | 本机 Win11 | 读取 `.lnk` 的 Target / WorkingDirectory / IconLocation 核对 |
| 窗口圆角、透明处透桌面 | 【待实测】 | Win11 联调后；Win10 复测 | `docs/WIN10-CHECKLIST.md` 1–4 项 |
| 原生 caption 按钮悬停 / 拖动 / 双击最大化 / 边缘缩放 | 【待实测】 | 同上 | 清单 5–9 项 |
| 深浅主题 1 秒内同步 | 【待实测】 | 同上 | 清单 10–11 项 |
| 登录 `8008` 收发消息 | 【待实测】 | 同上 | 清单 12 项 |
| DPI 125%/150%、多显示器、长时间内存 | 【待实测】 | Win10 终端机 | 清单 13–15 项 |
| 便携目录拷到另一台机器仍可用 | 【待实测】 | Win10 终端机 | 清单 16 项 |
| 启动时间 / 常驻内存数值 | 【待实测】 | Win11 / Win10 各测一次 | 本文第 8 节占位表 |

> 注：`src/main/*`、`src/preload/*` 由并行开发方交付，端到端联调由集成者在最后完成；本目录脚本与文档不依赖源码是否齐全即可独立验证布局与打包逻辑。
