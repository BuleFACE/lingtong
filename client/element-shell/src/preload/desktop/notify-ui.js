'use strict';

/**
 * Element Shell —— 通知点击兜底（preload 侧，P1 可选件）
 *
 * Element 的 ElectronPlatform.displayNotification 会给通知挂 onclick，点击后走
 * ipcCall('focusWindow') 把主窗口拉回前台。本模块做一层兜底：包裹页面 Notification
 * 构造器，通知被点击时无论原始 onclick 是否触发了 focusWindow，都补一次聚焦
 * （focusWindow 幂等：已可见就只 focus，重复调用无副作用）。
 *
 * 注意：contextIsolation: true 下 preload 与页面分属两个 JS 世界，构造器替换是
 * best-effort；主路径仍是 Element 自身 onclick → ipcCall focusWindow（platform-service
 * 已实现）。本模块缺失或失效都不影响登录/收发消息。
 */

/**
 * @param {{ ipcRenderer: any, contextBridge: any }} deps
 * @returns {boolean} 是否安装成功
 */
function installNotifyUi({ ipcRenderer }) {
  if (!ipcRenderer) return false;
  if (typeof Notification === 'undefined') return false;

  const focus = () => {
    try {
      ipcRenderer.send('ipcCall', {
        id: Date.now() + Math.random(),
        name: 'focusWindow',
        args: [],
      });
    } catch (_err) {
      /* ignore */
    }
  };

  const OrigNotification = Notification;

  function WrappedNotification(title, options) {
    const notification = new OrigNotification(title, options);
    // 兜底监听：点击后补一次 focusWindow
    try {
      notification.addEventListener('click', focus);
    } catch (_err) {
      /* ignore */
    }
    return notification;
  }

  WrappedNotification.prototype = OrigNotification.prototype;
  WrappedNotification.permission = OrigNotification.permission;
  if (typeof OrigNotification.requestPermission === 'function') {
    WrappedNotification.requestPermission = () => OrigNotification.requestPermission();
  }

  try {
    Object.defineProperty(window, 'Notification', {
      value: WrappedNotification,
      configurable: true,
      writable: true,
    });
  } catch (_err) {
    return false;
  }
  return true;
}

module.exports = { installNotifyUi };
