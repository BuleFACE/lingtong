'use strict';

/**
 * Element Shell —— 窗口动作 IPC（shell-core 所有权）。
 *
 * 通道（CONTRACT 5.4）：`shell:window-action`，preload → main。
 * 正常情况走自绘 caption 按钮；本通道也作为可编程入口。
 * 载荷：'minimize' | 'maximize-toggle' | 'close' | 'reload'。
 */

const { ipcMain } = require('electron');
const guard = require('./guard');
const { logEvent } = require('./log');

/**
 * @param {{getWindow: () => import('electron').BrowserWindow | null, onRequestQuit?: () => void}} deps
 */
function registerWindowIpc({ getWindow, onRequestQuit }) {
  // 内容区按下鼠标：给「误最小化」护栏提供时间依据
  ipcMain.on('lt:content-down', (_event, payload) => {
    guard.markContentDown();
    if (payload && payload.where) logEvent(`content.down ${payload.where}`);
  });

  ipcMain.on('shell:window-action', (_event, action) => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    if (!win || win.isDestroyed()) return;

    logEvent(`action ${action}`);

    switch (action) {
      case 'minimize': {
        guard.armCaptionMinimize();
        // 透明窗口没有系统最小化动画，先让页面播一段缩放淡出，再真正 minimize。
        const target = win;
        let done = false;
        const doMinimize = () => {
          if (done) return;
          done = true;
          try {
            if (target && !target.isDestroyed()) target.minimize();
          } catch (_err) {
            /* ignore */
          }
        };
        try {
          target.webContents.send('lt:anim', 'minimize');
        } catch (_err) {
          /* ignore */
        }
        setTimeout(doMinimize, 150);
        setTimeout(doMinimize, 600); // 兜底：页面没响应也要能最小化
        break;
      }
      case 'maximize-toggle':
        if (win.isMaximized()) {
          win.unmaximize();
        } else {
          win.maximize();
        }
        break;
      case 'close':
        if (typeof onRequestQuit === 'function') {
          // 走统一出口：先弹「退出 / 最小化到托盘」
          win.close();
        } else {
          win.close();
        }
        break;
      case 'reload':
        win.webContents.reload();
        break;
      default:
        break;
    }
  });
}

module.exports = { registerWindowIpc };
