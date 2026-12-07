'use strict';

/**
 * Element Shell —— 主题联动桥（main 侧）
 *
 * 接口签名固定（CONTRACT.md 5.1）：
 *   registerThemeIpc({ getWindow, getChromeController })
 *   applyThemeToWindow(win, themeState, chromeController)
 *   getCurrentTheme()
 *   attachFallbackWatcher(win)
 *
 * 流程：preload 检测到主题变化 → IPC shell:theme-changed →
 *   ① win.setTitleBarOverlay({ color, symbolColor, height }) 原生按钮区配色；
 *   ② chromeController.setPalette(palette, state) 通知窗口层改底色/边框；
 *   ③ 向页面推 shell:theme-applied { kind, palette }，preload 回写 CSS 变量。
 */

const { ipcMain } = require('electron');
const palette = require('./palette');

// config.js 由 shell-core 提供（只读引用）；集成前/独立探针里做安全回退。
let TOPBAR_H = 40;
try {
  // eslint-disable-next-line global-require
  const config = require('./config');
  if (Number.isFinite(config.TOPBAR_H)) TOPBAR_H = config.TOPBAR_H;
} catch (_err) {
  TOPBAR_H = 40;
}

/** 当前主题状态缓存（CONTRACT.md 5.1 形状）。 */
let current = {
  kind: 'unknown',
  source: 'default',
  themeName: null,
  bg: '',
  fg: '',
  sampledAt: 0,
};

/** 延迟记录：每次应用主题的实测耗时，供 docs/THEME.md 与探针落盘。 */
const latencyLog = [];

function recordLatency(state, applyMs, detectMs) {
  latencyLog.push({
    at: Date.now(),
    kind: state.kind,
    themeName: state.themeName,
    applyMs: Number(applyMs.toFixed(3)),
    detectMs: detectMs === null ? null : Number(detectMs.toFixed(3)),
    bg: state.bg,
    fg: state.fg,
  });
  // 只保留最近 50 条，避免长跑内存膨胀。
  if (latencyLog.length > 50) latencyLog.shift();
}

/**
 * 把主题状态应用到窗口。
 * @param {import('electron').BrowserWindow} win
 * @param {object} state themeState（5.1 形状）
 * @param {{setPalette?: (palette: object, state: object) => void}} [chromeController]
 */
function applyThemeToWindow(win, state, chromeController) {
  if (!state) return;
  current = state;

  const pal = palette.resolve(state);

  const t0 = process.hrtime.bigint();
  // caption 已改为页面自绘（#lt-caption），配色走 chrome-css 的 --shell-fg；
  // 不再调 setTitleBarOverlay（无 overlay 时该调用无效，且会与圆角裁切冲突）。
  const t1 = process.hrtime.bigint();

  const applyMs = Number(t1 - t0) / 1e6;
  const detectMs = state.sampledAt ? Date.now() - state.sampledAt : null;
  recordLatency(state, applyMs, detectMs);

  if (chromeController && typeof chromeController.setPalette === 'function') {
    try {
      chromeController.setPalette(pal, state);
    } catch (err) {
      console.error('[theme] chromeController.setPalette failed:', err);
    }
  }

  if (win && !win.isDestroyed()) {
    win.webContents.send('shell:theme-applied', { kind: state.kind, palette: pal });
  }
}

/** 注册主题相关 IPC handler。 */
function registerThemeIpc({ getWindow, getChromeController }) {
  ipcMain.on('shell:theme-changed', (_event, state) => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    const chrome = typeof getChromeController === 'function' ? getChromeController() : null;
    applyThemeToWindow(win, state, chrome);
  });

  ipcMain.handle('shell:theme-request', () => current);
}

/** 当前主题状态缓存（返回浅拷贝）。 */
function getCurrentTheme() {
  return { ...current };
}

/** 最近延迟记录的只读副本。 */
function getLatencyLog() {
  return latencyLog.slice();
}

/**
 * 主进程侧兜底轮询（preload 失效时）：每 500ms 用 executeJavaScript 采样一次，
 * 与缓存不一致才应用。窗口关闭时清理定时器。
 * @param {import('electron').BrowserWindow} win
 */
function attachFallbackWatcher(win) {
  if (!win) return () => {};

  const probeExpr = `(() => {
    const link = document.querySelector('link[data-mx-theme]:not([disabled])');
    const body = document.body;
    const cs = body ? getComputedStyle(body) : null;
    const bg = cs ? cs.backgroundColor : '';
    const fg = cs ? cs.color : '';
    const kind = link ? (/dark/i.test(link.getAttribute('data-mx-theme') || '') ? 'dark' : 'light') : 'unknown';
    return { kind, source: 'computed', themeName: link ? link.getAttribute('data-mx-theme') : null, bg, fg, sampledAt: Date.now() };
  })()`;

  const timer = setInterval(() => {
    if (!win || win.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    win.webContents
      .executeJavaScript(probeExpr)
      .then((state) => {
        if (!state) return;
        if (state.kind === current.kind && state.bg === current.bg && state.themeName === current.themeName) return;
        applyThemeToWindow(win, state, null);
      })
      .catch(() => {});
  }, 500);

  win.on('closed', () => clearInterval(timer));
  return () => clearInterval(timer);
}

module.exports = {
  registerThemeIpc,
  applyThemeToWindow,
  getCurrentTheme,
  attachFallbackWatcher,
  getLatencyLog,
};
