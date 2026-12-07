'use strict';

/**
 * Element Shell —— 壳体 CSS 生成器（shell-core 所有权）。
 *
 * 注入通道：主进程 `webContents.insertCSS()`（与 preload 写入的 CSS 变量互补，
 * 见 docs/SHELL-CORE.md「CSS 注入通道」一节，避免与 preload 打架）。
 *
 * 实测裁决（spike + 真实 app，见 docs/SHELL-CORE.md）：
 *  - 圆角：`clip-path` 必须挂在 **html** 上。挂在 body 上裁不到 position: fixed 的
 *    后代（Element 主布局几乎全是 fixed），这就是早先“CSS 裁不出圆角”的真实原因。
 *    html 上的 clip-path 会成为 fixed 后代的包含块，整页一起被裁，实测有效；
 *    因此不再依赖 OS 的 roundedCorners（Win10 本来也没有）。路径由 squircle.js 动态写入。
 *  - 阴影：html 被 clip 后 box-shadow 会一并被裁掉，改用 `filter: drop-shadow`，
 *    作用在裁剪结果上；非最大化时四周留 SHADOW_MARGIN 透明边距给它呼吸，
 *    最大化时边距/阴影/圆角一起归零。
 */

const config = require('./config');

/**
 * 依据当前调色板与最大化状态生成注入 CSS。
 * @param {{palette: object, maximized: boolean}} opts
 * @returns {string}
 */
function buildChromeCss({ palette /* , maximized */ }) {
  const pal = palette || {};

  return `
:root {
  --shell-window-bg: ${pal.windowBg || '#ffffff'};
  --shell-topbar-bg: ${pal.topbarBg || '#ffffff'};
  --shell-frame-border: ${pal.frameBorder || 'rgba(27,29,34,0.12)'};
  --shell-fg: ${pal.fg || '#1b1d22'};
  --shell-overlay-color: ${pal.overlayColor || '#ffffff'};
  --shell-symbol-color: ${pal.symbolColor || '#1b1d22'};
}

html, body {
  height: 100%;
  background: transparent !important;
}

/* 外形分工（实测裁决，见 evidence\clip-order）：
   filter 与 clip-path 落在同一个元素上时，Chromium 先 filter 后 clip，阴影会被裁掉。
   因此 html 只负责画阴影，body 负责裁形；body 加 contain: paint 后成为 fixed 后代的
   包含块，Element 满屏的 position: fixed 才会被 body 的 clip-path 裁到、并且按 body
   的内缩尺寸排版（而不是被切掉 20px 内容）。 */
html {
  filter: var(--lt-shadow, none);
}

/* 拖窗口尺寸时临时关阴影：避免每帧重栅格化 */
html.lt-resizing {
  filter: none !important;
}

body {
  position: fixed !important;
  inset: var(--shell-margin, 0px) !important;
  margin: 0 !important;
  height: auto !important;
  contain: paint;
}

/* 【根因修复】Element 的右键菜单 / 对话框等弹层打开时，会给 <body> 加 data-scroll-locked，
   并注入一条 body[data-scroll-locked] { position: relative !important }（scroll-lock）。
   这条规则的选择器优先级比上面的 body 规则高，于是 body 被从 fixed 打回 relative；
   而 body 的 height 是 auto，relative 下高度由内容决定，#matrixchat 的 height:100% 又反过来
   依赖 body 高度 → 互相等成 0 → 整页高度 0，再被 contain:paint + clip-path 裁掉 →
   整个窗口被画成全透明。表现就是"点一下房间选项/新建/更多/通知/消息列，窗口就消失"，
   点到别处把菜单关掉，body 恢复 fixed，窗口又"冒出来"。
   这里用更高优先级的选择器把 fixed 顶回去，并给 body 一个视口高度兜底。 */
html body,
html body[data-scroll-locked] {
  position: fixed !important;
  inset: var(--shell-margin, 0px) !important;
  /* 必须是确定高度：auto 时 #matrixchat 的 height:100% 会退化成"按内容撑"，
     两者互相等，任何一次 focus/scrollIntoView 都能把整页顶偏或压成 0 高；
     确定高度 + overflow:hidden 后，body 既不可能塌，也不可能被内部滚动顶走。 */
  height: calc(100vh - 2 * var(--shell-margin, 0px)) !important;
  max-height: calc(100vh - 2 * var(--shell-margin, 0px)) !important;
  min-height: 0 !important;
  overflow: hidden !important;
  overscroll-behavior: none !important;
}

/* 页面本体跟着 body 走确定高度，不再依赖百分比传递 */
html body > #matrixchat {
  height: 100% !important;
  max-height: 100% !important;
  overflow: hidden !important;
}

/* 1px 内描边：用与裁形同一条 squircle 路径描边。
   早先用 body::after + border-radius 画，圆角是正圆弧、和超椭圆路径不重合，
   角上会多出一条“里外双弧”，看起来就是圆角不对。 */
#lt-frame {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483000;
  overflow: visible;
}

#lt-frame path {
  stroke: var(--shell-frame-border);
  stroke-width: 1px;
  fill: none;
}

/* 自绘 caption：贴在卡片右上角内（body 已内缩，坐标相对 body） */
#lt-caption {
  position: fixed;
  top: 8px;
  right: 6px;
  height: ${config.TOPBAR_H}px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding-right: 6px;
  z-index: 2147483001;
  -webkit-app-region: no-drag;
}

#lt-caption button {
  width: 38px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 8px;
  background: transparent;
  /* 不用 mix-blend-mode：在“body 裁形 + html 阴影”的上下文里它不参与混合，符号会变白看不见。
     直接按调色板取色；登录页恒为深色底，用 :has 单独提亮。 */
  color: var(--shell-fg);
  opacity: 0.7;
  cursor: default;
}

#lt-caption button:hover {
  background: color-mix(in srgb, var(--shell-fg) 14%, transparent);
  opacity: 1;
}

/* 登录/欢迎页是不跟随主题的深色底，符号与悬停底单独提亮 */
body:has(.mx_AuthPage) #lt-caption button {
  color: #e6eaf0;
}

body:has(.mx_AuthPage) #lt-caption button:hover {
  background: rgba(255, 255, 255, 0.16);
}

/* 深色主题兜底：调色板采样滞后（例如主题还在过渡）时，
   符号不能停在深墨色上，否则在近黑底上完全看不见。 */
body.cpd-theme-dark #lt-caption button {
  color: #e6eaf0;
}

body.cpd-theme-dark #lt-caption button:hover {
  background: rgba(255, 255, 255, 0.14);
}

body.cpd-theme-dark #lt-frame path {
  stroke: rgba(255, 255, 255, 0.09);
}

#lt-caption button[data-act='close']:hover {
  background: #e81123;
  color: #fff;
  opacity: 1;
}

#lt-caption svg {
  width: 11px;
  height: 11px;
  display: block;
}

/* 拖拽区：只保留自绘标题栏这一条。
   早先这里是 #matrixchat / .mx_MatrixChat_wrapper / header / TopBar 全部 drag，
   等于整窗都是拖拽区——鼠标在页面任何空白处按下左键都会变成“拖窗口”，
   点击事件被壳体吞掉（消息列表空白、面板背景都点不动）。
   现在 drag 只挂在 #lt-caption 上（左侧留 56px 抓手），里面的三个按钮单独 no-drag。 */
#lt-caption {
  -webkit-app-region: drag;
  padding-left: 40px;
}

#lt-caption button {
  -webkit-app-region: no-drag;
}

/* 按视图给拖拽区：
   - 登录/欢迎页：整页可拖（页面上除了表单没有别的可点空白）；
   - 房间页：房间标题那一条；
   - 主页：整页可拖（入口卡是 button，已经 no-drag）；
   - 右侧抽屉：卡片头那一条（搜索框/关闭键是 input/button，已 no-drag）。
   不做「整条 40px 顶栏都拖」是因为顶栏里压着搜索框，拖拽层会把点击吃掉。 */
/* 内容区一律 no-drag：只要某块区域被系统当成标题栏，落在里面的控件点击就会被吞，
   表现成"点一下窗口跑掉/最小化"。Element 的容器层级反复重排，靠选择器圈"除了按钮以外的空白"不可靠，
   因此改成：内容区全 no-drag，拖动交给 preload 里的 pointer 拖拽（src/main/drag.js + preload/index.js）。
   唯一保留的系统拖拽是 #lt-caption 自己那 40px 标题条。 */
.mx_AuthPage,
.mx_RoomHeader,
.mx_RightPanel .mx_BaseCard_header,
header[aria-label="房间选项"],
header[aria-label="房间选项"] [class*="_title_"],
header[aria-label="房间选项"] h1 {
  -webkit-app-region: no-drag !important;
}

/* 其余交互控件兜底 no-drag，防止将来有人把 drag 加回上层容器 */
button,
a,
input,
textarea,
select,
[role="button"],
[role="menuitem"],
[role="tab"],
[class*="Button"],
[class*="button"] {
  -webkit-app-region: no-drag;
}

/* 右侧信息卡片（人员 / 消息列 / 文件 / 扩展…）：头部右上角那颗"关闭/收起"按钮直接不要。
   两道保险：
   1) 结构规则——卡片头里"返回键 + 标题 + 第二颗按钮"的，藏掉最后一颗；带搜索框的房间信息根卡不匹配；
   2) 页内脚本打的 data-lt-collapse 兜底（Element 改结构时结构规则会失效）。
   返回上一级仍用左侧的"<"，所以去掉它不丢操作。 */
.mx_RightPanel .mx_BaseCard_header:not(:has(form)):has(> button ~ button) > button:last-of-type,
.mx_RightPanel [data-lt-collapse] {
  display: none !important;
}

/* 拖窗口期间：别选字、别变光标，也别重算整窗阴影（三样都拖慢拖动） */
html.lt-dragging,
html.lt-dragging * {
  user-select: none !important;
  -webkit-user-select: none !important;
}

html.lt-dragging {
  filter: none !important;
}

/* 窗口底色兜底：页面未覆盖处透出壳体底色，而不是纯透明黑 */
#matrixchat,
.mx_MatrixChat_wrapper {
  background: var(--shell-window-bg);
}
`.trim();
}

module.exports = { buildChromeCss };
