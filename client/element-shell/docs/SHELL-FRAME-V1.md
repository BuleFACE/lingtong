# 令通壳 · 窗形 v1（squircle 连续圆角 + 自绘 caption）

状态：已在本机 Windows 11（150% 缩放）实测通过；Win10 结论见「4. Win10 对照」。
最后验收截图：`evidence/v6-verify.png`（浅色主界面）、`v5-dark.png`（深色）、`v4-max.png`（最大化）。

---

## 1. 结论先行

- 窗口四角是**自绘**的超椭圆（n=4，14→26px 连续曲率），不依赖 DWM。
- 阴影、20px 透明内缩留白、1px 内描边三层都在，深浅主题跟随 Element 的 `cpd-theme-*`。
- 原生 caption（`titleBarOverlay`）已删除，换成页面内自绘按钮，走 `shell:window-action` IPC。
- 最大化时圆角 / 留白 / 阴影一起归零，退回来自动恢复。

## 2. 关键实现在哪

| 关注点 | 文件 | 说明 |
| --- | --- | --- |
| 窗形路径与注入 | `src/main/squircle.js` | 超椭圆路径生成 + `install(win)` + `setMaximized(win,bool)` + caption 注入 |
| 外形 CSS | `src/main/chrome-css.js` | `html` 只画阴影，`body` 只裁形，`#lt-caption` 样式 |
| 窗口参数 | `src/main/window.js` | `frame:false`、`transparent:true`、`roundedCorners:false`、无 `titleBarOverlay` |
| 窗口动作 | `src/main/ipc-window.js` + `src/preload/index.js` | `windowAction('minimize'\|'maximize-toggle'\|'close')` |
| 验收截图 | `scripts/capture-desktop.ps1`、`scripts/capture-now.ps1` | DPI 感知 + 置顶抓桌面（透明窗口不能用 capturePage） |

## 3. 三个踩过的硬坑（都已有实证）

**① `filter` 和 `clip-path` 不能放在同一个元素上。**
Chromium 先 filter 后 clip，阴影会被裁掉。早先版本把两者都挂在 `html` 上，截图里留白圈是纯桌面色，一点阴影都没有。
实测：`evidence/clip-order/a.png`（同元素，边上 alpha=0）、`b.png`（分离后 alpha≈32–48）。

**② 裁形必须落在能管住 fixed 后代的那一层。**
Element 主布局几乎全是 `position: fixed`，只有 `html` 或「成为 fixed 包含块的 body」裁得到。
实现用 `body { contain: paint }`：它让 body 变成 fixed 后代的包含块，于是 body 上的 `clip-path` 既裁得住满屏内容，
又让内容按「窗口 − 2×20px」的卡片盒排版——是**内缩**而不是把四周 20px 切掉。

**③ 原生 caption 会顶穿圆角。**
`titleBarOverlay` 是一整块不透明矩形，画在裁切之上，右上角一定会豁一个方口，且不跟深色主题。
改为自绘三个按钮（`#lt-caption`，`aria-label` 用「最小化窗口/最大化窗口/关闭窗口」避免和页面里的「关闭」撞名）。
符号用 `color:#fff + mix-blend-mode: difference`：浅色页面上自动变黑、深色页面上自动变白，不用猜当前底色。

## 4. Win10 对照

圆角、阴影、留白全部是**页面自绘**，与系统版本无关，所以 Win10 上同样是 squircle 圆角；
差异只剩窗口投影由谁合成——Win11 会给透明窗口再叠一层 DWM 阴影，Win10 没有，视觉上 Win10 会略「平」一点，
目前 20px 留白里的自绘阴影就是为这种情况兜底的。

## 5. 尺寸与同心

- 外框圆角 24–26px（`config.RADIUS = 24`，超椭圆 n=4）
- 留白 20px（`SHADOW_MARGIN`），阴影 `drop-shadow(0 16px 34px rgba(6,12,22,.34)) + drop-shadow(0 2px 8px ...)`
- 内层卡片 12–18px 递减，保持同心

## 5.1 第二轮外形复核（2026-12-05 晚）

用户指出三处：圆角「看起来不对」（角上多一条内侧弧）、阴影太宽、两个圆形主操作被实色填满。

| 问题 | 根因 | 处理 | 证据 |
|---|---|---|---|
| 角上双弧 | 描边是 `body::after` + `border-radius`（正圆弧），与裁形的超椭圆路径不重合 | 换成 `#lt-frame` SVG，用**同一条 squircle 路径**内缩 0.5px 描边；深色单独给 `rgba(255,255,255,.09)` | `zoom-corner.png`（3× 放大，单弧） |
| 阴影太宽 | `SHADOW_MARGIN` 20px + `0 16px 34px` | margin 收到 12px，阴影改 `0 5px 12px .26` + `0 1px 2px .14` | `v11-frame2.png` |
| 按钮实色 | 第 7 节原来给浅粉底 + 橘红图标，仍是「一块色」 | 第 7 节改透明底 + 中性图标色（浅 `#5A6472` / 深 `#9AA5B4`），只 hover 给淡底；新增第 8 节用 `[class*="_header_1b9rm_"] [data-kind="primary"]` + `aria-label="房间选项"` 覆盖房间列表两个 28px 圆钮（品牌 CSS `?v=8`） | `v11-frame2.png` / `v11-dark2.png` |

同时补了一条深色兜底：`body.cpd-theme-dark #lt-caption button` 强制 `#e6eaf0`。原因是 caption 颜色取自调色板采样，主题还在过渡（或采样滞后）时会停在深墨色上，在近黑底上完全看不见。

## 6. 已知遗留（下一轮）

1. ~~大面积橘红~~ **已处理**：首页三张入口卡、左栏底部两个图标按钮改成「浅底 + 橘红图标」，规则落在 `令通品牌包\branding.css` 第 6/7 节（远端 `?v=7`）。
   仍有两处保留实色，是有意为之：Element 的「新功能」提示条。~~房间列表右上角「房间选项 / 新建」两个 28px 圆形主操作~~ **已处理**：改成透明底 + 中性图标（`branding.css` 第 8 节，`?v=8`）。
2. **左栏配色**：会话列表仍是纯白/纯黑，与藏青侧栏的品牌设想还差一层。
3. ~~打包~~ **已处理**：便携版出包（`令通-便携版\LingTong.exe`，含图标与版本信息），见 `docs/BUILD.md`。安装包（NSIS/msi）与签名未做。
4. **HTTPS**：内网走 http，靠 `unsafely-treat-insecure-origin-as-secure` 豁免安全上下文；生产要换成反代 + 内网 CA。
5. 白名单 `aria-label="关闭"` 之类的选择器命名，后续要统一加 `lt-` 前缀（已改 caption 为「最小化窗口/最大化窗口/关闭窗口」）。

## 7. 复现命令

```powershell
cd D:\DoubaoRepo2\new-chat-20\element-shell
Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue   # 本机被置位，必须先清
powershell -File scripts\capture-desktop.ps1                          # 重启 + 抓图 → evidence\v2-desktop.png
powershell -File scripts\capture-now.ps1 v6-verify.png                # 只抓当前窗口，不重启
```

调试开关（仅本地验收用，生产不传）：`LT_LOGIN=用户:密码` 自动登录、`LT_CMD=1` 开文件轮询 REPL（`evidence/cmd.txt`）、`--shot=<png>` 走 capturePage（只能看形状，看不到阴影）。
