'use strict';

/**
 * Element Shell —— 主窗口层（shell-core 所有权）。
 *
 * 职责：
 *  - 按契约基线创建单窗口，直载 Element Web（不套本地 HTML/webview）；
 *  - 提供 chromeController 供 theme-bridge 改底色/边框/主题变量；
 *  - 监听最大化/还原/移动/缩放，持久化窗口几何；
 *  - 与 theme.js / palette.js 软依赖对接：缺失时用内置兜底调色板跑通。
 */

const path = require('path');
const fs = require('fs');
const { BrowserWindow, app, dialog, screen } = require('electron');
const { logEvent } = require('./log');
const guard = require('./guard');
const config = require('./config');
const { buildChromeCss } = require('./chrome-css');
const { PAGE_PATCH_JS } = require('./page-patch');
const squircle = require('./squircle');

// ---- 软依赖：theme-bridge 提供的 palette；缺失时用内置兜底（CONTRACT 5.2） ----
let palette = null;
try {
  // eslint-disable-next-line global-require
  palette = require('./palette');
} catch (_err) {
  palette = null;
}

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
  resolve(state) {
    return state && state.kind === 'dark' ? this.dark : this.light;
  },
};

function resolvePalette(state) {
  if (palette && typeof palette.resolve === 'function') {
    try {
      return palette.resolve(state || {});
    } catch (_err) {
      return FALLBACK_PALETTE.resolve(state || {});
    }
  }
  return FALLBACK_PALETTE.resolve(state || {});
}

function resolveIcon() {
  const p = path.join(__dirname, '../../assets/icon.ico');
  return fs.existsSync(p) ? p : undefined;
}

function resolvePreload() {
  const p = path.join(__dirname, '../preload/index.js');
  return fs.existsSync(p) ? p : undefined;
}

/**
 * 把持久化的窗口几何夹回"当前屏幕的可用区域"。
 *
 * 为什么必须有：窗口一旦被存成比屏幕还大（例如 1850×1389 DIP 落在 1707×960 的桌面上），
 * 之后每次启动都是这个畸形尺寸——右/下边缘被推到屏幕外，标题栏按钮点不到，
 * 拖拽时鼠标又会撞到屏幕外的边框被判成缩放，表现就是"越拖越大、点哪都能出事"。
 * 显示器换过、缩放过、拔过外接屏都会留下这种脏数据，所以启动时必须夹一次。
 *
 * @param {{x?: number, y?: number, width?: number, height?: number} | null} saved
 * @param {number} minWidth
 * @param {number} minHeight
 * @returns {{x: number, y: number, width: number, height: number}}
 */
function clampBounds(saved, minWidth, minHeight) {
  const primary = screen.getPrimaryDisplay();
  const all = screen.getAllDisplays();
  // 优先选"离上次位置最近"的那块屏，找不到就用主屏
  let target = primary;
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const hit = all.find((d) => {
      const a = d.workArea;
      return saved.x >= a.x - 40 && saved.x < a.x + a.width && saved.y >= a.y - 40 && saved.y < a.y + a.height;
    });
    if (hit) target = hit;
  }
  const area = target.workArea;
  // 偶数吸附：150% 缩放下奇数 DIP 会落到半个物理像素，读回来 +1、写回去再 +1，
  // 窗口会一次比一次胖（用户看到的"拖一拖就变大"）。偶数 DIP × 1.5 必是整数物理像素。
  const snapEven = (n, min) => Math.max(min, Math.round(n / 2) * 2);
  const width = snapEven(Math.min(Math.max(saved?.width || 1280, minWidth), area.width), minWidth);
  const height = snapEven(Math.min(Math.max(saved?.height || 820, minHeight), area.height), minHeight);

  const clampAxis = (value, areaStart, areaSize, size) => {
    if (!Number.isFinite(value)) return areaStart + Math.round((areaSize - size) / 2);
    return Math.round(Math.min(Math.max(value, areaStart), areaStart + areaSize - size));
  };

  return {
    width,
    height,
    x: clampAxis(saved?.x, area.x, area.width, width),
    y: clampAxis(saved?.y, area.y, area.height, height),
  };
}

/**
 * 创建主窗口。
 * @param {{store: import('./store')}} deps
 * @returns {{win: BrowserWindow, chromeController: object, getWindow: () => BrowserWindow}}
 */
function createWindow({ store }) {
  const saved = store.loadState();
  const initialPalette = resolvePalette({ kind: 'light' });
  const bounds = clampBounds(saved, 720, 480);

  // 透明阴影边距变了就补窗口外框，保证内容区尺寸不缩水。
  // 只在边距版本变化时补一次，否则每次启动都会胖一圈。
  try {
    const prevRaw = Number(store.loadMeta('shadowMargin'));
    const prevMargin = Number.isFinite(prevRaw) && prevRaw > 0 ? prevRaw : 4;
    if (prevMargin !== config.SHADOW_MARGIN) {
      const grow = (config.SHADOW_MARGIN - prevMargin) * 2;
      const grown = clampBounds(
        { x: bounds.x, y: bounds.y, width: bounds.width + grow, height: bounds.height + grow },
        720,
        480
      );
      Object.assign(bounds, grown);
      store.saveMeta('shadowMargin', config.SHADOW_MARGIN);
      logEvent(`win.shadow-margin grow=${grow} -> ${bounds.width}x${bounds.height}@${bounds.x},${bounds.y}`);
    }
  } catch (_err) {
    /* 补不了就按原尺寸跑 */
  }

  const options = {
    width: bounds.width,
    height: bounds.height,
    minWidth: 720,
    minHeight: 480,
    x: bounds.x,
    y: bounds.y,
    frame: false,
    transparent: true,
    // 关掉 DWM 给系统窗口画的矩形投影：透明窗上它会露出一圈直角灰边，
    // 阴影统一由页面内的 squircle 轮廓自己画（见 squircle.js）。
    hasShadow: false,
    // 圆角自绘（html 级 clip-path，见 squircle.js）。交给 DWM 会与自绘打架：
    // Win11 会按系统半径再裁一次，Win10 则完全没有。
    roundedCorners: false,
    backgroundColor: '#00000000',
    // 不用 titleBarOverlay：原生 caption 是一整块不透明矩形，会顶穿圆角且不跟主题。
    // 改为页面内自绘 caption（squircle.js 注入，走 shell:window-action IPC）。
    show: false,
    resizable: true,
    thickFrame: true,
    autoHideMenuBar: true,
    icon: resolveIcon(),
    webPreferences: {
      preload: resolvePreload(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // 验收副本常驻后台（不显示），关掉后台节流，保证定时器/渲染不停摆
      backgroundThrottling: process.env.LT_TEST !== '1',
    },
  };
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    // 位置已在 clampBounds 里夹过，这里不再覆盖
  }

  const win = new BrowserWindow(options);

  logEvent(
    `win.create ${bounds.width}x${bounds.height} @${bounds.x},${bounds.y} ` +
      `(saved ${saved?.width || '-'}x${saved?.height || '-'} @${saved?.x ?? '-'},${saved?.y ?? '-'})`,
  );

  // ---- 窗口状态日志：排查"点某个按钮窗口就跑掉/最小化"这类问题 ----
  // 只记状态变化，不记内容；文件落在 userData 下，便于出问题后回溯是谁把窗口收起来的。
  let forceQuit = false;
  let promptingClose = false;

  win.on('minimize', () => {
    const fromCaption = guard.consumeCaptionMinimize();
    const recent = guard.recentContentDown();
    logEvent(`win.minimize caption=${fromCaption} afterContentClick=${recent}`);
    // 既不是标题栏那颗「—」、又是刚点过内容区 → 判定为误最小化，立刻拉回来
    if (!fromCaption && recent) {
      logEvent('win.minimize SUPPRESSED');
      setImmediate(() => {
        try {
          if (win && !win.isDestroyed() && win.isMinimized()) win.restore();
        } catch (_err) {
          /* ignore */
        }
      });
    }
  });
  win.on('restore', () => logEvent('win.restore'));
  win.on('hide', () => logEvent('win.hide'));
  win.on('blur', () => logEvent('win.blur'));

  // 隐藏到托盘后再 show()，透明窗口的分层表面有时不会重绘，结果窗口"活着但全透明"
  // （截图里能直接看到桌面背后的内容）。show/restore 后主动要一次全量重绘即可。
  const nudgeRepaint = () => {
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.invalidate();
    } catch (_err) {
      /* ignore */
    }
  };
  // 分几次补刷：透明窗口 hide→show 后合成表面有时不会立刻重绘
  let nudgeTimers = [];
  const scheduleNudge = (why) => {
    logEvent(`repaint.nudge ${why}`);
    nudgeTimers.forEach(clearTimeout);
    nudgeTimers = [0, 150, 600].map((ms) => setTimeout(nudgeRepaint, ms));
  };

  // 透明 + thickFrame 的窗口在 show/restore 之后会被 Windows 按"边框+阴影"再算大一圈
  // （每次约 +8~14 DIP，两个方向都有）。用户看到的就是"窗口自己越来越胖"。
  // 这里记住一个"正常尺寸"，发现只是小幅长大（不是用户拖边框）就按回去。
  let goodSize = { width: bounds.width, height: bounds.height };
  // 规范尺寸：拖动窗口时始终按它写回，避免 Windows 的半像素补偿一点点把窗子撑大
  win.__ltSize = { width: bounds.width, height: bounds.height };
  const enforceSize = () => {
    if (!win || win.isDestroyed() || win.isMaximized() || win.isMinimized()) return;
    const b = win.getBounds();
    const dw = b.width - goodSize.width;
    const dh = b.height - goodSize.height;
    if (dw > 0 && dw <= 18 && dh > 0 && dh <= 18) {
      logEvent(`win.size-creep ${b.width}x${b.height} -> ${goodSize.width}x${goodSize.height}`);
      win.setBounds({ x: Math.min(b.x, b.x + (b.width - goodSize.width)), y: b.y, width: goodSize.width, height: goodSize.height });
    } else if (dw !== 0 || dh !== 0) {
      // 真·用户改尺寸：更新基准
      goodSize = { width: b.width, height: b.height };
    }
  };

  win.on('show', () => {
    logEvent('win.show');
    scheduleNudge('show');
    setTimeout(enforceSize, 260);
  });
  win.on('restore', () => {
    scheduleNudge('restore');
    setTimeout(enforceSize, 260);
    // 透明窗口没有系统还原动画，让页面补一段从 0.9 放大回 1 的淡入
    try {
      win.webContents.send('lt:anim', 'restore');
    } catch (_err) {
      /* ignore */
    }
  });
  win.on('focus', () => logEvent('win.focus'));
  win.webContents.on('render-process-gone', (_e, d) => logEvent(`render-process-gone ${JSON.stringify(d)}`));
  win.webContents.on('unresponsive', () => logEvent('renderer.unresponsive'));

  // ---- chromeController：供 theme-bridge 调用改壳体外观（CONTRACT 5.1/5.4） ----
  const chromeController = {
    _palette: initialPalette,
    _maximized: false,
    _cssKey: null,

    setPalette(nextPalette /* , state */) {
      if (nextPalette) this._palette = nextPalette;
      this._apply();
    },

    getPalette() {
      return this._palette;
    },

    setMaximized(bool) {
      this._maximized = !!bool;
      this._apply();
    },

    _apply() {
      if (!win || win.isDestroyed()) return;
      const css = buildChromeCss({ palette: this._palette, maximized: this._maximized });
      const prevKey = this._cssKey;
      this._cssKey = null;
      Promise.resolve(win.webContents.insertCSS(css))
        .then((key) => {
          this._cssKey = key;
          if (prevKey) {
            Promise.resolve(win.webContents.removeInsertedCSS(prevKey)).catch(() => {});
          }
        })
        .catch(() => {});
    },
  };

  function persist() {
    if (win.isDestroyed()) return;
    // 验收副本故意停在屏幕外，禁止几何纠偏把它拉回可视区
    if (process.env.LT_TEST === '1') return;
    // 拖动过程中不写盘：每帧 setBounds 都会触发 move，写 window-state.json 会直接拖慢拖动
    if (win.__ltDragging) return;
    if (win.isMaximized() || win.isMinimized() || win.isFullScreen()) return;
    const b = win.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    // 只在"明显越界"时才纠偏：普通的贴边缩放不动它，避免和用户抢手
    const tooBig = b.width > area.width + 2 || b.height > area.height + 2;
    const wayOut = b.x < area.x - 40 || b.y < area.y - 40;
    if (tooBig || wayOut) {
      const safe = clampBounds(b, 720, 480);
      logEvent(`win.bounds clamp ${b.width}x${b.height}@${b.x},${b.y} -> ${safe.width}x${safe.height}@${safe.x},${safe.y}`);
      win.setBounds(safe);
      store.saveState({ ...safe, maximized: false });
      return;
    }
    store.saveState({ x: b.x, y: b.y, width: b.width, height: b.height, maximized: false });
  }

  // move/resize 会高频触发，攒 400ms 再落盘
  let persistTimer = null;
  function persistSoon() {
    if (win.__ltDragging) return;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persist();
    }, 400);
  }

  // 页面导航/重载后重新注入壳体 CSS（insertCSS 不跨文档保留）+ 重装外形。
  win.webContents.on('did-finish-load', () => {
    chromeController._apply();
    squircle.install(win);
    // 页面级补丁（按文案隐藏设置项、修被裁的用户名）。失败不影响窗口本身。
    win.webContents.executeJavaScript(PAGE_PATCH_JS).catch((err) => {
      console.error('[element-shell] page patch failed:', err);
    });
  });

  win.once('ready-to-show', () => {
    // LT_TEST=1：验收副本不打扰用户——移出可视区 + 不进任务栏 + 不抢焦点。
    // 保持"已显示"状态是为了让合成器出帧（后台隐藏窗口截不到图）。
    if (process.env.LT_TEST === '1') {
      try {
        win.setSkipTaskbar(true);
        win.setPosition(-4000, -4000);
        win.showInactive();
      } catch (err) {
        logEvent(`win.test-mode failed: ${err && err.message}`);
      }
      logEvent('win.test-mode offscreen');
      return;
    }
    win.show();
    win.focus();
  });

  win.on('maximize', () => {
    chromeController.setMaximized(true);
    squircle.setMaximized(win, true);
    win.webContents.send('shell:maximized-changed', { isMaximized: true });
    persist();
  });

  win.on('unmaximize', () => {
    chromeController.setMaximized(false);
    squircle.setMaximized(win, false);
    win.webContents.send('shell:maximized-changed', { isMaximized: false });
    persist();
  });

  win.on('restore', () => {
    chromeController.setMaximized(win.isMaximized());
    persist();
  });

  win.on('resize', () => {
    // 规范尺寸：只有"用户真去拖边框"才更新；拖动窗口/系统的半像素补偿都不算。
    if (
      !win.__ltDragging &&
      !win.isMaximized() &&
      !win.isMinimized() &&
      Date.now() > (win.__ltSkipSizeSync || 0)
    ) {
      const b = win.getBounds();
      win.__ltSize = { width: b.width - (b.width % 2), height: b.height - (b.height % 2) };
    }
    persistSoon();
  });
  win.on('move', persistSoon);

  // ---- 关闭行为：点 × 先问「退出 / 最小化到托盘」 ----
  async function showClosePrompt() {
    if (promptingClose) return;
    promptingClose = true;
    logEvent('close.prompt show');
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['最小化到系统托盘', '直接退出'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: '令通',
        message: '要退出令通，还是让它在后台继续收消息？',
        detail: '选「最小化到系统托盘」后，令通仍在后台运行，点托盘图标可以随时打开。',
      });
      logEvent(`close.prompt choose=${response}`);
      if (response === 1) {
        forceQuit = true;
        app.quit();
      } else {
        win.hide();
        logEvent('win.hide to-tray');
      }
    } finally {
      promptingClose = false;
    }
  }

  win.on('close', (e) => {
    if (forceQuit) return;
    e.preventDefault();
    // 用户要求：点 × 直接收进右下角托盘，不再弹二选一。
    // 真要退出请用托盘右键菜单里的「退出」（走 requestQuit）。
    win.hide();
    logEvent('win.hide to-tray (direct)');
  });

  const requestQuit = () => {
    forceQuit = true;
    logEvent('quit.request');
    app.quit();
  };

  app.once('before-quit', () => {
    forceQuit = true;
  });

  win.loadURL(config.ELEMENT_URL);

  const getWindow = () => (win.isDestroyed() ? null : win);

  return { win, chromeController, getWindow, requestQuit, showClosePrompt };
}

module.exports = { createWindow, resolvePalette };
