'use strict';

/**
 * Element Shell —— 开机自启（P1）
 *
 * 状态源：userData/shell-meta.json 的 `autoStart` 键（UI 与注册表不一致时以 meta 为准，
 * 启动时 apply() 把注册表项同步到 meta 记录的状态）。
 *
 * 行为：
 *  - setLoginItemSettings({ openAtLogin, openAsHidden: true, path: process.execPath, args })
 *  - 打包态 args=['--autostart']；开发态 args=['.', '--autostart']（electron.exe）
 *  - 带 --autostart 启动：主窗口 ready-to-show 弹出后立刻 hide 回托盘（不改 window.js）
 *
 * 导出（installAutoStart 返回）：
 *   setEnabled(bool) -> boolean
 *   isEnabled() -> boolean
 *   apply() -> boolean          按 meta 同步一次注册表项
 *   dispose()
 */

const { app, ipcMain } = require('electron');

/** @type {null | ReturnType<typeof installAutoStart>} */
let current = null;

const META_KEY = 'autoStart';

function installAutoStart(ctx) {
  const log = (msg) => {
    try {
      ctx.logEvent(`[autostart] ${msg}`);
    } catch (_err) {
      /* ignore */
    }
  };

  // index.js 给本模块的 ctx 没带 platform；软取一份，供 Element 侧 ipcCall 注册。
  let platform = ctx.platform || null;
  if (!platform) {
    try {
      // eslint-disable-next-line global-require
      const platformMod = require('./platform-service');
      platform = platformMod.getPlatform ? platformMod.getPlatform() : null;
    } catch (_err) {
      platform = null;
    }
  }

  function readMeta() {
    try {
      return ctx.store && ctx.store.loadMeta ? ctx.store.loadMeta(META_KEY) === true : false;
    } catch (_err) {
      return false;
    }
  }

  function writeMeta(v) {
    try {
      if (ctx.store && ctx.store.saveMeta) ctx.store.saveMeta(META_KEY, v === true);
    } catch (err) {
      log(`meta save failed: ${err && err.message}`);
    }
  }

  function loginItemArgs() {
    return app.isPackaged ? ['--autostart'] : ['.', '--autostart'];
  }

  function applyLoginItem(openAtLogin) {
    try {
      app.setLoginItemSettings({
        openAtLogin,
        openAsHidden: true,
        path: process.execPath,
        args: loginItemArgs(),
      });
      log(`login item ${openAtLogin ? 'enabled' : 'disabled'}`);
      return true;
    } catch (err) {
      log(`setLoginItemSettings failed: ${err && err.message}`);
      return false;
    }
  }

  /** 当前状态：以 meta 为准。 */
  function isEnabled() {
    return readMeta();
  }

  /** 写 meta + 同步注册表。 */
  function setEnabled(v) {
    const on = v === true;
    writeMeta(on);
    applyLoginItem(on);
    return on;
  }

  /** 启动时按 meta 把注册表项对齐一次（避免注册表与 UI 状态漂移）。 */
  function apply() {
    const on = readMeta();
    applyLoginItem(on);
    log(`apply meta=${on}`);
    return on;
  }

  // ---- --autostart 启动：弹出后立刻收进托盘 ----
  if (process.argv.includes('--autostart')) {
    const attachHide = () => {
      const win = ctx.getWindow && ctx.getWindow();
      if (!win) return;
      const hide = (why) => {
        try {
          win.hide();
          log(`autostart: hidden to tray (${why})`);
        } catch (err) {
          log(`autostart hide failed: ${err && err.message}`);
        }
      };
      if (win.isVisible()) {
        hide('already-visible');
        return;
      }
      win.once('show', () => hide('show'));
    };

    const existing = ctx.getWindow && ctx.getWindow();
    if (existing) {
      attachHide();
    } else {
      // 窗口在本模块装配之后才创建：轮询拿到引用再挂 once('show')
      let tries = 0;
      const timer = setInterval(() => {
        tries += 1;
        const win = ctx.getWindow && ctx.getWindow();
        if (win) {
          clearInterval(timer);
          attachHide();
        } else if (tries > 75) {
          clearInterval(timer);
          log('autostart: window never appeared, skip hide');
        }
      }, 200);
    }
  }

  // ---- 托盘/设置用 IPC ----
  ipcMain.on('lt:autostart-get', (event) => {
    try {
      event.returnValue = isEnabled();
    } catch (_err) {
      event.returnValue = false;
    }
  });
  ipcMain.on('lt:autostart-set', (_event, v) => {
    setEnabled(v);
  });

  // Element 侧以后可走 ipcCall('getAutoStart' / 'setAutoStart', [...])
  if (platform && typeof platform.register === 'function') {
    platform.register('getAutoStart', async () => isEnabled());
    platform.register('setAutoStart', async (on) => setEnabled(on));
  }

  const api = {
    setEnabled,
    isEnabled,
    apply,
    dispose: () => {
      current = null;
    },
  };
  current = api;

  // 启动即对齐一次
  apply();
  log('autostart installed');
  return api;
}

function getAutoStart() {
  return current;
}

module.exports = { installAutoStart, getAutoStart };
