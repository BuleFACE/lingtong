'use strict';

/**
 * Element Shell —— 主题联动桥（preload 侧）
 *
 * 运行环境：contextIsolation: true / nodeIntegration: false / sandbox: false。
 * 本脚本运行在 isolated world，不接触页面 Node 能力；只通过 contextBridge 暴露最小 API。
 *
 * 双通道检测：
 *   通道①（结构/属性通道）：MutationObserver 观察 html/body 的 data-theme / class / style，
 *        以及 <head> 下 link[data-mx-theme] 的 disabled 属性（Element 1.12.36 靠启用/禁用
 *        主题 stylesheet 切换主题，见 docs/THEME.md 实测结论）。
 *   通道②（计算样式兜底）：300ms 轮询 getComputedStyle 采样背景色亮度（luminance）判定
 *        light/dark；通道①失效（属性不变但换肤）时兜底。
 *
 * IPC 契约（CONTRACT.md 5.4，通道名固定）：
 *   shell:theme-changed  preload → main，载荷 themeState
 *   shell:theme-request  preload → main（invoke），返回当前 themeState
 *   shell:theme-applied  main → preload，载荷 { kind, palette }
 */

const { contextBridge, ipcRenderer } = require('electron');
const fs = require('fs');

// ---- Desktop 平台桥（必须在页面脚本之前注入）----
// Element 的 bundle 里内置 ElectronPlatform / Seshat，只认 window.electron。
// 这里在 preload 顶层同步注入，早于 init.js；开关关闭时本函数直接返回，行为与旧版一致。
// 注意：必须放在其它逻辑之前，任何延迟都会让 Element 以 WebPlatform 启动。
require('./desktop/electron-bridge').installElectronBridge({ contextBridge, ipcRenderer });

/**
 * 可选界面挂件（通知角标/通话窗口按钮等）。模块不存在时静默跳过，
 * 保证 P0 单独可跑，不被 P1/P2 的进度卡住。
 */
function softInstall(modulePath, exportName) {
  try {
    // eslint-disable-next-line global-require, import/no-dynamic-require
    const mod = require(modulePath);
    if (mod && typeof mod[exportName] === 'function') {
      mod[exportName]({ ipcRenderer, contextBridge });
    }
  } catch (_err) {
    /* 模块还没到位：忽略 */
  }
}

const CH = {
  changed: 'shell:theme-changed',
  request: 'shell:theme-request',
  applied: 'shell:theme-applied',
};

// 与 main/palette.js 对应的本地兜底值（仅在 main 尚未回推 shell:theme-applied 前使用；
// 正式色值以 main 采样调色板为准，见 docs/THEME.md）。色值取自真实 Element UI 采样。
const FALLBACK_PALETTE = {
  light: {
    overlayColor: '#ffffff',
    symbolColor: '#1b1d22',
    windowBg: '#ffffff',
    frameBorder: 'rgba(27, 29, 34, 0.12)',
    topbarBg: '#ffffff',
    fg: '#1b1d22',
  },
  dark: {
    overlayColor: '#101317',
    symbolColor: '#ebeef2',
    windowBg: '#101317',
    frameBorder: 'rgba(235, 238, 242, 0.10)',
    topbarBg: '#101317',
    fg: '#ebeef2',
  },
};

/** 解析 rgb()/rgba() 为 {r,g,b,a}；解析失败返回 null。 */
function parseRgb(str) {
  if (!str) return null;
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([0-9.]+)\s*)?\)/.exec(String(str).trim());
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
}

/** WCAG 相对亮度（0~1）。 */
function relativeLuminance(rgb) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(rgb.r) + 0.7152 * f(rgb.g) + 0.0722 * f(rgb.b);
}

/** 读取当前未被禁用的 Element 主题 stylesheet（data-mx-theme）。 */
function readEnabledThemeLink() {
  const links = document.querySelectorAll('link[data-mx-theme]');
  for (const link of links) {
    if (!link.disabled) {
      return link.getAttribute('data-mx-theme') || link.title || null;
    }
  }
  return null;
}

function readAttrTheme() {
  const html = document.documentElement;
  const body = document.body;
  const datasetTheme =
    (html && html.dataset && html.dataset.theme) ||
    (body && body.dataset && body.dataset.theme) ||
    (html && html.dataset && html.dataset.themeKind) ||
    (body && body.dataset && body.dataset.themeKind) ||
    null;
  if (datasetTheme) return datasetTheme;
  // Element 1.12.36 运行时把 Compound 主题类挂在 body 上：cpd-theme-light / cpd-theme-dark。
  const bodyClass = body && body.className ? String(body.className) : '';
  if (/cpd-theme-dark/.test(bodyClass)) return 'dark';
  if (/cpd-theme-light/.test(bodyClass)) return 'light';
  return null;
}

/** 采集一次主题状态（themeState 形状严格按 CONTRACT.md 5.1）。 */
function collectThemeState() {
  const html = document.documentElement;
  const body = document.body;

  const themeLink = readEnabledThemeLink();
  const attrTheme = readAttrTheme();

  let bg = '';
  let fg = '';
  let colorScheme = '';
  if (body) {
    const cs = getComputedStyle(body);
    bg = cs.backgroundColor || '';
    fg = cs.color || '';
    colorScheme = cs.colorScheme || '';
  }
  // body 背景透明时，回退到 #matrixchat 容器再回退到 html。
  if ((!bg || bg === 'rgba(0, 0, 0, 0)') || bg === 'transparent') {
    const chat = document.getElementById('matrixchat');
    if (chat) bg = getComputedStyle(chat).backgroundColor || bg;
    if ((!bg || bg === 'rgba(0, 0, 0, 0)') && html) bg = getComputedStyle(html).backgroundColor || bg;
  }
  if (!fg && body) fg = getComputedStyle(html).color || '';

  let kind = 'unknown';
  let source = 'default';

  if (themeLink) {
    source = 'attr';
    kind = /dark/i.test(themeLink) ? 'dark' : 'light';
  } else if (colorScheme === 'dark' || colorScheme === 'light') {
    source = 'attr';
    kind = colorScheme === 'dark' ? 'dark' : 'light';
  } else if (attrTheme) {
    source = 'attr';
    kind = /dark/i.test(attrTheme) ? 'dark' : 'light';
  }

  if (kind === 'unknown') {
    const rgb = parseRgb(bg);
    if (rgb) {
      const lum = relativeLuminance(rgb);
      kind = lum < 0.4 ? 'dark' : 'light';
      source = 'computed';
    }
  }

  return {
    kind,
    source,
    themeName: themeLink || attrTheme || null,
    bg,
    fg,
    sampledAt: Date.now(),
  };
}

/** 把主题结果回写到页面 CSS 变量，供壳体边框/底色/顶栏使用。 */
function writeShellCssVars(state, paletteOverride) {
  const root = document.documentElement;
  if (!root) return;
  const pal = paletteOverride || FALLBACK_PALETTE[state.kind] || FALLBACK_PALETTE.light;

  root.style.setProperty('--shell-color-scheme', state.kind === 'dark' ? 'dark' : 'light');
  root.style.setProperty('--shell-window-bg', pal.windowBg);
  root.style.setProperty('--shell-topbar-bg', pal.topbarBg);
  root.style.setProperty('--shell-frame-border', pal.frameBorder);
  root.style.setProperty('--shell-fg', pal.fg || FALLBACK_PALETTE[state.kind].fg);
  root.style.setProperty('--shell-overlay-color', pal.overlayColor);
  root.style.setProperty('--shell-symbol-color', pal.symbolColor);
}

let lastState = null;
let lastAppliedPalette = null;

function report(force) {
  let state;
  try {
    state = collectThemeState();
  } catch (err) {
    console.error('[element-shell] theme collect failed:', err);
    return;
  }
  const unchanged =
    lastState &&
    state.kind === lastState.kind &&
    state.bg === lastState.bg &&
    state.fg === lastState.fg &&
    state.themeName === lastState.themeName;

  if (!force && unchanged) return;

  lastState = state;
  writeShellCssVars(state, lastAppliedPalette);
  try {
    ipcRenderer.send(CH.changed, state);
  } catch (err) {
    console.error('[element-shell] send theme-changed failed:', err);
  }
}

function attachObservers() {
  const observer = new MutationObserver(() => report(false));

  const attrOpts = {
    attributes: true,
    attributeFilter: ['data-theme', 'data-theme-kind', 'data-mx-theme', 'class', 'style', 'disabled'],
  };

  if (document.documentElement) observer.observe(document.documentElement, attrOpts);
  if (document.body) observer.observe(document.body, attrOpts);

  // Element 主题切换的关键信号在 <head> 的 link[data-mx-theme] disabled 属性上。
  if (document.head) observer.observe(document.head, { subtree: true, attributes: true, attributeFilter: ['disabled', 'title', 'data-mx-theme'] });
}

// ---- 内容区自绘拖拽 ----
// 拖动策略（按用户的圈选）：
//   可拖：中间房间标题条、左侧会话列顶部、各面板/页面的空白底 —— "红色框以外的区域"。
//   不可拖：左侧细栏（.mx_SpacePanel）、右侧房间信息卡片（.mx_RightPanel）、
//           会话列那行"所有聊天 … +"（.mx_RoomListPanel header）、消息区与输入框。
//   早先用"白名单 + 排除所有 button"，结果 Element 把整个房间名都包在一个 button 里，
//   标题条几乎全被排除、根本拖不动。现在改成"黑名单区域"，靠 5px 阈值 + 吞掉紧随的 click
//   来保证按钮单击不受影响（按下去不动就是点击，动了才是拖窗口）。
const NO_DRAG_ZONES = [
  '#lt-caption',
  // 截图选区遮罩：这里的拖拽是在画选区，不能被当成"拖动窗口"
  '.lt-shot-mask',
  '.mx_SpacePanel',
  '.mx_RightPanel',
  '.mx_RoomListPanel header',
  '.mx_RoomView_timeline',
  '.mx_MessageComposer',
  '.mx_EventTile',
  '.mx_ReplyChain',
  // 面板之间的拖拽分隔线：Element 自己用它们调宽窄，不能被窗口拖拽抢走
  '[class*="ResizeHandle"]',
  '[role="separator"]',
  '.mx_Separator',
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[role="dialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[draggable="true"]',
];
const DRAG_THRESHOLD = 5;

function installDrag() {
  let pending = null;
  let dragging = false;

  function reset() {
    pending = null;
    dragging = false;
  }

  function stopNextClick() {
    const stop = (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    window.addEventListener('click', stop, true);
    setTimeout(() => window.removeEventListener('click', stop, true), 0);
  }

  function canStartDrag(target) {
    if (!target || typeof target.closest !== 'function') return false;
    if (NO_DRAG_ZONES.some((sel) => target.closest(sel))) return false;
    // 正在选中文字时不抢拖拽
    const sel = window.getSelection && window.getSelection();
    if (sel && String(sel).length > 0) return false;
    return true;
  }

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0) return;
      // 给主进程一个"刚在内容区按过鼠标"的时间锚点（误最小化护栏用）
      ipcRenderer.send('lt:content-down', { where: 'content' });
      if (!canStartDrag(e.target)) return;
      pending = { x: e.screenX, y: e.screenY };
      dragging = false;
    },
    true,
  );

  document.addEventListener(
    'pointermove',
    (e) => {
      if (!pending || dragging) return;
      if (e.buttons === 0) {
        reset();
        return;
      }
      const dx = e.screenX - pending.x;
      const dy = e.screenY - pending.y;
      if (Math.sqrt(dx * dx + dy * dy) < DRAG_THRESHOLD) return;
      dragging = true;
      // 拖之前先清掉残留的文字选区：否则上一次拖动顺带选中的文字会让
      // canStartDrag 一直返回 false（表现为"拖一次以后再也拖不动了"）
      try {
        const s = window.getSelection && window.getSelection();
        if (s && s.removeAllRanges) s.removeAllRanges();
      } catch (_e) {
        /* ignore */
      }
      try {
        document.documentElement.classList.add('lt-dragging');
      } catch (_e) {
        /* ignore */
      }
      ipcRenderer.send('lt:drag', { phase: 'start' });
    },
    true,
  );

  function endDrag() {
    if (dragging) {
      ipcRenderer.send('lt:drag', { phase: 'end' });
      stopNextClick();
    }
    try {
      document.documentElement.classList.remove('lt-dragging');
    } catch (_e) {
      /* ignore */
    }
    reset();
  }

  document.addEventListener('pointerup', endDrag, true);

  document.addEventListener(
    'pointercancel',
    () => {
      if (dragging) ipcRenderer.send('lt:drag', { phase: 'end' });
      try {
        document.documentElement.classList.remove('lt-dragging');
      } catch (_e) {
        /* ignore */
      }
      reset();
    },
    true,
  );
  window.addEventListener('blur', () => {
    if (dragging) ipcRenderer.send('lt:drag', { phase: 'end' });
    try {
      document.documentElement.classList.remove('lt-dragging');
    } catch (_e) {
      /* ignore */
    }
    reset();
  });
}
// ---- 最小化 / 还原的缩放动画 ----
// 透明窗口在 Windows 上是分层窗口，DWM 不给它做系统的最小化动画，
// 表现就是"窗口啪一下没了、啪一下又回来"。这里用 Web Animations 自己补一段
// 缩放+淡出（朝窗口底部收），main 侧等动画播完再真正 minimize()。
let windowAnim = null;

function playWindowAnim(kind) {
  const el = document.getElementById('matrixchat');
  if (!el || typeof el.animate !== 'function') return;
  // 最小化动画播完后窗口是"透明"状态（fill forwards 停在 opacity 0）。
  // 还原时据此决定起点：从 0 放大回来；若没播过最小化动画，就从一个较弱的起点起，避免硬闪。
  const fromHidden = !!(windowAnim && windowAnim.playState === 'finished');
  try {
    if (windowAnim) windowAnim.cancel();
  } catch (_e) {
    /* ignore */
  }
  windowAnim = null;
  try {
    el.style.transformOrigin = '50% 100%';
    if (kind === 'minimize') {
      windowAnim = el.animate(
        [
          { transform: 'scale(1)', opacity: 1 },
          { transform: 'scale(0.9)', opacity: 0 },
        ],
        { duration: 150, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
      );
    } else if (kind === 'restore') {
      const from = fromHidden
        ? { transform: 'scale(0.9)', opacity: 0 }
        : { transform: 'scale(0.96)', opacity: 0.55 };
      const anim = el.animate([from, { transform: 'scale(1)', opacity: 1 }], {
        duration: 200,
        easing: 'cubic-bezier(0, 0, 0.2, 1)',
        fill: 'both',
      });
      anim.onfinish = () => {
        try {
          anim.cancel();
        } catch (_e) {
          /* ignore */
        }
        if (windowAnim === anim) windowAnim = null;
      };
      windowAnim = anim;
    }
  } catch (_e) {
    /* 动画失败不影响功能 */
  }
}

ipcRenderer.on('lt:anim', (_event, kind) => {
  if (kind === 'restore') {
    // 还原时渲染进程刚从后台恢复，等窗口真正开始出帧再播，否则动画会在不可见时被"跑完"
    requestAnimationFrame(() => {
      requestAnimationFrame(() => playWindowAnim('restore'));
    });
  } else {
    playWindowAnim(kind);
  }
});

// ---- 文件下载完成提示 ----
// Electron 里没有浏览器的下载架，下载完如果毫无反馈，用户会以为"点了没反应"。
// 这里用一粒轻提示告诉文件名和落盘位置，并提供"打开"和"打开文件夹"。
const LT_DL_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M12 15.575q-.2 0-.375-.062a.9.9 0 0 1-.325-.213l-3.6-3.6a.95.95 0 0 1-.275-.7q0-.425.275-.7.274-.275.712-.288t.713.263L11 12.15V5q0-.424.287-.713A.97.97 0 0 1 12 4q.424 0 .713.287Q13 4.576 13 5v7.15l1.875-1.875q.275-.275.7-.275t.7.275q.3.3.3.713 0 .412-.3.712l-3.6 3.6a.9.9 0 0 1-.325.213q-.175.062-.35.062M6 20q-.824 0-1.412-.587A1.93 1.93 0 0 1 4 18v-2q0-.424.287-.712A.97.97 0 0 1 5 15q.424 0 .713.288Q6 15.576 6 16v2h12v-2q0-.424.287-.712A.97.97 0 0 1 19 15q.424 0 .713.288Q20 15.576 20 16v2q0 .824-.587 1.413A1.93 1.93 0 0 1 18 20z"/></svg>';
const LT_DL_STYLE = `
#lt-dl-toast{position:fixed;right:20px;bottom:20px;z-index:2147483000;display:flex;flex-direction:column;gap:8px;width:330px;padding:12px 14px;border-radius:12px;background:var(--cpd-color-bg-subtle-primary,#fff);color:var(--cpd-color-text-primary,#1b1d22);border:1px solid var(--cpd-color-border-interactive-secondary,rgba(27,29,34,.12));box-shadow:0 12px 32px rgba(6,12,22,.18);font-size:13px;line-height:1.35;opacity:0;transform:translateY(8px);transition:opacity .18s ease,transform .18s ease;pointer-events:none}
#lt-dl-toast.lt-dl-show{opacity:1;transform:none;pointer-events:auto}
#lt-dl-toast .lt-dl-main{display:flex;align-items:center;gap:10px;min-width:0}
#lt-dl-toast .lt-dl-icon{flex:none;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:rgba(77,107,254,.12);color:#4d6bfe}
#lt-dl-toast .lt-dl-body{min-width:0;flex:1;cursor:pointer}
#lt-dl-toast .lt-dl-title{font-weight:600;font-size:13px}
#lt-dl-toast .lt-dl-sub{margin-top:2px;opacity:.72;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#lt-dl-toast .lt-dl-actions{display:flex;justify-content:flex-end;gap:8px;align-items:center}
#lt-dl-toast button{font:inherit;border:none;background:none;cursor:pointer;border-radius:8px}
#lt-dl-toast .lt-dl-open{color:#4d6bfe;background:rgba(77,107,254,.12);font-weight:600;padding:5px 14px;white-space:nowrap}
#lt-dl-toast .lt-dl-open:hover{background:rgba(77,107,254,.20)}
#lt-dl-toast .lt-dl-folder{color:#4d6bfe;font-weight:500;padding:5px 10px;white-space:nowrap}
#lt-dl-toast .lt-dl-folder:hover{background:rgba(77,107,254,.10)}
#lt-dl-toast .lt-dl-close{color:inherit;opacity:.45;font-size:15px;line-height:1;padding:2px 4px}
#lt-dl-toast .lt-dl-close:hover{opacity:.8}
`;
let dlToastTimer = 0;

function hideDownloadToast() {
  const t = document.getElementById('lt-dl-toast');
  if (!t) return;
  clearTimeout(dlToastTimer);
  t.classList.remove('lt-dl-show');
  setTimeout(() => {
    if (!t.classList.contains('lt-dl-show')) t.remove();
  }, 240);
}

function showDownloadToast(info) {
  if (!document.body || !info) return;
  if (!document.getElementById('lt-dl-style')) {
    const style = document.createElement('style');
    style.id = 'lt-dl-style';
    style.textContent = LT_DL_STYLE;
    document.head.appendChild(style);
  }
  let toast = document.getElementById('lt-dl-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'lt-dl-toast';
    toast.innerHTML =
      '<div class="lt-dl-main">' +
      '<div class="lt-dl-icon">' + LT_DL_ICON + '</div>' +
      '<div class="lt-dl-body"><div class="lt-dl-title">文件已下载</div><div class="lt-dl-sub"></div></div>' +
      '<button class="lt-dl-close" type="button" aria-label="关闭">✕</button>' +
      '</div>' +
      '<div class="lt-dl-actions">' +
      '<button class="lt-dl-open" type="button">打开</button>' +
      '<button class="lt-dl-folder" type="button">打开文件夹</button>' +
      '</div>';
    document.body.appendChild(toast);
    const action = (kind) => {
      try {
        ipcRenderer.send('lt:open-download', toast.dataset.path, kind);
      } catch (_e) {
        /* ignore */
      }
      hideDownloadToast();
    };
    toast.querySelector('.lt-dl-open').addEventListener('click', () => action('open'));
    toast.querySelector('.lt-dl-body').addEventListener('click', () => action('open'));
    toast.querySelector('.lt-dl-folder').addEventListener('click', () => action('folder'));
    toast.querySelector('.lt-dl-close').addEventListener('click', hideDownloadToast);
  }
  toast.dataset.path = info.path || '';
  const sub = toast.querySelector('.lt-dl-sub');
  if (sub) sub.textContent = `${info.name || '文件'} · 已保存到「下载」文件夹`;
  clearTimeout(dlToastTimer);
  requestAnimationFrame(() => toast.classList.add('lt-dl-show'));
  dlToastTimer = setTimeout(hideDownloadToast, 6000);
}

// ---- 已下载文件缓存 + 卡片内进度条 ----
// 1) 下载完成后把"事件 ID → 本地绝对路径"记在 localStorage；下次渲染时下载按钮隐藏，
//    点文件卡片直接用默认程序打开。
// 2) 如果路径被用户挪走/删掉（existsSync 为假），自动把下载按钮放回来。
// 3) 点下载时在文件卡片下方插一条进度条，显示百分比和实时速度（数据由 main 的 will-download 推来）。
const DL_CACHE_KEY = 'lt.dl.cache.v1';
const DL_PROGRESS_STYLE = `
.lt-dl-prog{margin:6px 0 2px;width:100%;font-size:11px;line-height:1.3;color:var(--cpd-color-text-secondary,#6b7280)}
.lt-dl-prog-meta{display:flex;justify-content:space-between;gap:8px;margin-bottom:4px}
.lt-dl-prog-speed{opacity:.85;white-space:nowrap}
.lt-dl-prog-track{height:3px;border-radius:999px;background:rgba(77,107,254,.14);overflow:hidden}
.lt-dl-prog-fill{height:100%;width:0;background:#4d6bfe;border-radius:999px;transition:width .18s linear}
.lt-dl-prog.is-indeterminate .lt-dl-prog-fill{width:35%;animation:lt-dl-indet 1.1s ease-in-out infinite}
@keyframes lt-dl-indet{0%{transform:translateX(-110%)}100%{transform:translateX(310%)}}
.lt-dl-openable{cursor:pointer}
`;
const dlPendings = [];
let dlCache = {};
try {
  const fromDisk = ipcRenderer.sendSync('lt:dl-cache-load');
  if (fromDisk) dlCache = JSON.parse(fromDisk) || {};
} catch (_e) {
  dlCache = {};
}
try {
  // 旧版本写在 localStorage 里的缓存并进来，避免升级后已下载的卡片又出现下载按钮。
  const fromLs = JSON.parse(localStorage.getItem(DL_CACHE_KEY) || '{}') || {};
  dlCache = Object.assign({}, fromLs, dlCache);
} catch (_e) {
  /* ignore */
}
const dlExistCache = new Map();
// 文件"暂时看不到"不等于被挪走：杀毒/索引/网络盘都可能让 existsSync 瞬时报 false。
// 先立刻把下载按钮放回来，但缓存保留 10 秒；这期间文件重新可见就再次隐藏按钮。
const dlMissingSince = new Map();

function saveDlCache() {
  try {
    localStorage.setItem(DL_CACHE_KEY, JSON.stringify(dlCache));
  } catch (_e) {
    /* ignore */
  }
  try {
    ipcRenderer.send('lt:dl-cache-save', dlCache);
  } catch (_e) {
    /* ignore */
  }
}

function fmtBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let x = v;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  return `${x >= 100 || i === 0 ? Math.round(x) : x.toFixed(1)} ${units[i]}`;
}

function dlExists(key, filePath) {
  const hit = dlExistCache.get(key);
  if (hit && hit.path === filePath && Date.now() - hit.at < 2000) return hit.ok;
  let ok = false;
  try {
    ok = !!filePath && fs.existsSync(filePath);
  } catch (_e) {
    ok = false;
  }
  dlExistCache.set(key, { path: filePath, at: Date.now(), ok });
  return ok;
}

function fileTileFor(btn) {
  return btn.closest('[class*="_tile_"]') || (btn.parentElement && btn.parentElement.parentElement && btn.parentElement.parentElement.parentElement) || btn;
}

function dlKeyFor(tile, btn) {
  const ev = btn.closest('[data-event-id]');
  const id = ev && ev.getAttribute('data-event-id');
  if (id) return id;
  return 't:' + String(tile.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100);
}

function makeProgressEl(tile) {
  const container = tile.parentElement || tile;
  let bar = container.querySelector(':scope > .lt-dl-prog');
  if (bar) return bar;
  bar = document.createElement('div');
  bar.className = 'lt-dl-prog is-indeterminate';
  bar.innerHTML =
    '<div class="lt-dl-prog-meta"><span class="lt-dl-prog-label">准备下载…</span><span class="lt-dl-prog-speed"></span></div>' +
    '<div class="lt-dl-prog-track"><div class="lt-dl-prog-fill"></div></div>';
  container.appendChild(bar);
  return bar;
}

function updateProgressEl(bar, data) {
  if (!bar || !bar.isConnected) return;
  const label = bar.querySelector('.lt-dl-prog-label');
  const speedEl = bar.querySelector('.lt-dl-prog-speed');
  const fill = bar.querySelector('.lt-dl-prog-fill');
  const total = Number(data.total) || 0;
  const received = Number(data.received) || 0;
  if (data.state === 'completed') {
    bar.classList.remove('is-indeterminate');
    if (fill) fill.style.width = '100%';
    if (label) label.textContent = '下载完成';
    if (speedEl) speedEl.textContent = '';
    return;
  }
  if (data.state === 'cancelled' || data.state === 'interrupted') {
    bar.classList.remove('is-indeterminate');
    if (label) label.textContent = '下载失败';
    if (speedEl) speedEl.textContent = '';
    return;
  }
  if (total > 0) {
    const pct = Math.max(0, Math.min(100, Math.round((received / total) * 100)));
    bar.classList.remove('is-indeterminate');
    if (fill) fill.style.width = pct + '%';
    if (label) label.textContent = `下载中 ${pct}%`;
    if (speedEl) speedEl.textContent = Number(data.speed) > 0 ? fmtBytes(data.speed) + '/s' : `${fmtBytes(received)} / ${fmtBytes(total)}`;
  } else {
    bar.classList.add('is-indeterminate');
    if (label) label.textContent = received > 0 ? `已下载 ${fmtBytes(received)}` : '准备下载…';
    if (speedEl) speedEl.textContent = Number(data.speed) > 0 ? fmtBytes(data.speed) + '/s' : '';
  }
}

function beginProgress(btn) {
  const tile = fileTileFor(btn);
  if (!tile || tile.dataset.ltDlPath) return;
  const key = dlKeyFor(tile, btn);
  if (dlPendings.some((p) => !p.done && p.key === key)) return;
  if (!document.getElementById('lt-dl-prog-style')) {
    const style = document.createElement('style');
    style.id = 'lt-dl-prog-style';
    style.textContent = DL_PROGRESS_STYLE;
    document.head.appendChild(style);
  }
  const bar = makeProgressEl(tile);
  const rec = { key, tile, bar, name: '', done: false };
  dlPendings.push(rec);
  // 兜底：点完迟迟没有 will-download（被策略拦截等），30 秒后收掉进度条，避免一直挂着
  setTimeout(() => {
    if (rec.done) return;
    rec.done = true;
    try {
      rec.bar.remove();
    } catch (_e) {
      /* ignore */
    }
    const i = dlPendings.indexOf(rec);
    if (i >= 0) dlPendings.splice(i, 1);
  }, 30000);
}

function pendingFor(name) {
  const alive = dlPendings.filter((p) => !p.done);
  const lower = String(name || '').toLowerCase();
  return (
    alive.find((p) => p.name && p.name.toLowerCase() === lower) ||
    alive.find((p) => !p.name && String(p.tile.textContent || '').toLowerCase().includes(lower)) ||
    alive.find((p) => !p.name) ||
    alive[0] ||
    null
  );
}

function finishProgress(info) {
  const rec = pendingFor(info.name);
  if (!rec) return;
  rec.done = true;
  if (rec.name === '') rec.name = info.name || '';
  updateProgressEl(rec.bar, { state: 'completed', received: 1, total: 1 });
  setTimeout(() => {
    try {
      rec.bar.remove();
    } catch (_e) {
      /* ignore */
    }
  }, 2500);
  const idx = dlPendings.indexOf(rec);
  if (idx >= 0) dlPendings.splice(idx, 1);
  if (info.path) {
    dlCache[rec.key] = { path: info.path, name: info.name || '', ts: Date.now() };
    dlMissingSince.delete(rec.key);
    saveDlCache();
    dlExistCache.delete(rec.key);
  }
  decorateDownloadCards();
}

function decorateDownloadCards() {
  document.querySelectorAll('button[aria-label="下载"]').forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    const tile = fileTileFor(btn);
    if (!tile || !(tile instanceof HTMLElement)) return;
    const key = dlKeyFor(tile, btn);
    const entry = dlCache[key];
    if (entry && dlExists(key, entry.path)) {
      dlMissingSince.delete(key);
      if (btn.style.display !== 'none') btn.style.display = 'none';
      tile.dataset.ltDlPath = entry.path;
      tile.classList.add('lt-dl-openable');
      if (!tile.dataset.ltDlBound) {
        tile.dataset.ltDlBound = '1';
        tile.addEventListener(
          'click',
          (ev) => {
            if (ev.button !== 0) return;
            const target = ev.target;
            if (target && target.closest && target.closest('button, a, input, textarea, [role="button"], [contenteditable="true"]')) return;
            const p = tile.dataset.ltDlPath;
            if (!p) return;
            ev.preventDefault();
            ev.stopPropagation();
            try {
              ipcRenderer.send('lt:open-download', p, 'open');
            } catch (_e) {
              /* ignore */
            }
          },
          true,
        );
      }
    } else {
      if (entry) {
        const since = dlMissingSince.get(key);
        if (!since) {
          dlMissingSince.set(key, Date.now());
        } else if (Date.now() - since > 10000) {
          delete dlCache[key];
          dlMissingSince.delete(key);
          saveDlCache();
        }
      }
      if (btn.style.display === 'none') btn.style.removeProperty('display');
      delete tile.dataset.ltDlPath;
      tile.classList.remove('lt-dl-openable');
    }
  });
}

// 点下载按钮时立刻起进度条（Element 先取 blob 再触发保存，这段时间显示"准备下载…"）
document.addEventListener(
  'click',
  (e) => {
    const t = e.target;
    const btn = t && t.closest ? t.closest('button[aria-label="下载"]') : null;
    if (btn) beginProgress(btn);
  },
  true,
);

ipcRenderer.on('lt:download-progress', (_event, data) => {
  if (!data) return;
  const rec = pendingFor(data.name);
  if (!rec) return;
  if (!rec.name && data.name) rec.name = data.name;
  updateProgressEl(rec.bar, data);
  if (data.state === 'cancelled' || data.state === 'interrupted') {
    rec.done = true;
    setTimeout(() => {
      try {
        rec.bar.remove();
      } catch (_e) {
        /* ignore */
      }
    }, 2000);
    const i = dlPendings.indexOf(rec);
    if (i >= 0) dlPendings.splice(i, 1);
  }
});

ipcRenderer.on('lt:download-done', (_event, info) => {
  finishProgress(info);
  showDownloadToast(info);
});

setInterval(decorateDownloadCards, 800);
// 列表/时间线滚动、面板切换都会重建卡片节点，800ms 轮询之外再用 MutationObserver 抢一拍，
// 避免"已经下载过"的卡片短暂露出下载按钮。
let dlDecorateTimer = 0;
try {
  new MutationObserver(() => {
    if (dlDecorateTimer) return;
    dlDecorateTimer = setTimeout(() => {
      dlDecorateTimer = 0;
      decorateDownloadCards();
    }, 120);
  }).observe(document.documentElement, { childList: true, subtree: true });
} catch (_e) {
  /* ignore */
}

function bootstrap() {
  installDrag();
  attachObservers();
  report(true);
  // 300ms 计算样式兜底轮询。
  setInterval(() => report(false), 300);
  // 每次导航/加载完成后重新观测并强制上报一次。
  window.addEventListener('load', () => report(true));
  document.addEventListener('DOMContentLoaded', () => report(true));
}

// main 回推的正式调色板：覆盖本地兜底值并刷新 CSS 变量。
ipcRenderer.on(CH.applied, (_event, payload) => {
  if (!payload) return;
  lastAppliedPalette = payload.palette || null;
  if (lastState) writeShellCssVars(lastState, lastAppliedPalette);
});

contextBridge.exposeInMainWorld('elementShell', {
  /** 读取 preload 缓存的最近一次主题状态（不触发 IPC）。 */
  getTheme: () => lastState,
  /** 向 main 请求当前缓存主题状态（invoke）。 */
  requestTheme: () => ipcRenderer.invoke(CH.request),
  /** 订阅 main 回推的 { kind, palette }。 */
  onApplied: (callback) => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on(CH.applied, (_event, payload) => callback(payload));
  },
  /** 窗口动作：'minimize' | 'maximize-toggle' | 'close' | 'reload'（自绘 caption 用）。 */
  windowAction: (action) => ipcRenderer.send('shell:window-action', action),
  /** 订阅最大化状态变化。 */
  onMaximized: (callback) => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('shell:maximized-changed', (_event, payload) => callback(payload));
  },
  /** 截取主屏，返回 { dataUrl, width, height } 或 { error }（截图发送用）。 */
  captureScreen: () => ipcRenderer.invoke('lt:screenshot-capture'),
});

bootstrap();

// 可选能力（各自独立文件，缺失不影响 P0）：
//   notify-ui：通知点击定位到房间、任务栏未读角标联动 —— 始终安装
//   call-ui：通话独立窗口入口 / 屏幕共享选择器兜底提示 —— 本期默认关闭，
//            只有显式 `LINGTONG_MEDIA=1` 时才注入（用户决策：本期不交付通话）
softInstall('./desktop/notify-ui', 'installNotifyUi');
if (process.env.LINGTONG_MEDIA === '1') {
  softInstall('./desktop/call-ui', 'installCallUi');
}
