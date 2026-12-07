'use strict';

/**
 * Element Shell —— `window.electron` 桥（preload 侧）
 *
 * Element Web 的 bundle 里已经内置 ElectronPlatform / Seshat，构造时会检查
 * `window.electron`，然后只用这四个能力：
 *   send(channel, data)          —— 上行（渲染进程主动发）
 *   on(channel, listener)        —— 下行（主进程推送，listener 第一参数是事件占位）
 *   initialise()                 —— 返回 { protocol, sessionId, config, supportedSettings, supportsBadgeOverlay }
 *   getSettingValue / setSettingValue
 *
 * 关键约束：
 *  1. 必须在页面脚本执行前注入。preload 顶层同步执行，天然早于 init.js。
 *  2. contextIsolation 保持 true，只暴露上面这几个方法，不透传 ipcRenderer。
 *  3. 通道走白名单；未知名一律丢弃并记一条日志，不抛异常（抛异常会把 Element 启动打断）。
 *  4. listener 的第一个参数传空对象占位：真实的 IpcRendererEvent 带 sender，
 *     过不了 contextBridge 的结构化克隆，Element 那边也用不到它。
 */

const OUTBOUND = new Set([
  // ElementPlatform / Seshat 的请求通道（载荷 {id,name,args}）
  'ipcCall',
  'seshat',
  'userAccessToken',
  'homeserverUrl',
  'serverSupportedVersions',
  'userDownloadAction',
  'app_onAction',
  'setBadgeCount',
  'loudNotification',
  'check_updates',
  'install_update',
]);

const INBOUND = new Set([
  // ElementPlatform / Seshat 的回复通道
  'ipcReply',
  'seshatReply',
  'check_updates',
  'update-downloaded',
  'before-quit',
  'preferences',
  'userDownloadCompleted',
  'openDesktopCapturerSourcePicker',
  'showToast',
  'userAccessToken',
  'homeserverUrl',
  'serverSupportedVersions',
]);

/**
 * @param {{ contextBridge: any, ipcRenderer: any }} deps
 * @returns {boolean} 是否注入成功
 */
function installElectronBridge({ contextBridge, ipcRenderer }) {
  if (!contextBridge || !ipcRenderer) return false;

  let enabled = false;
  try {
    enabled = ipcRenderer.sendSync('lt:platform-enabled') === true;
  } catch (_err) {
    enabled = false;
  }
  if (!enabled) return false;

  if (typeof window !== 'undefined' && window.electron) {
    // 已经有人注入过（理论上不会发生），让位给先来的
    return true;
  }

  const dropped = new Set();
  const logDrop = (kind, channel) => {
    if (dropped.has(kind + channel)) return;
    dropped.add(kind + channel);
    try {
      ipcRenderer.send('lt:bridge-log', `drop ${kind} channel=${channel}`);
    } catch (_err) {
      /* ignore */
    }
  };

  const api = {
    send: (channel, ...args) => {
      if (typeof channel !== 'string' || !OUTBOUND.has(channel)) {
        logDrop('send', String(channel));
        return;
      }
      try {
        // 多参必须原样透传：Element 会 send("setBadgeCount", count, dataUrl)
        ipcRenderer.send(channel, ...args);
      } catch (_err) {
        /* ignore */
      }
    },

    on: (channel, listener) => {
      if (typeof channel !== 'string' || typeof listener !== 'function') return;
      if (!INBOUND.has(channel)) {
        logDrop('on', channel);
        return;
      }
      ipcRenderer.on(channel, (_event, ...args) => {
        try {
          listener({}, ...args);
        } catch (err) {
          try {
            ipcRenderer.send('lt:bridge-log', `listener ${channel} threw: ${err && err.message}`);
          } catch (_e) {
            /* ignore */
          }
        }
      });
    },

    removeListener: (channel, listener) => {
      // contextBridge 传过来的 listener 是代理函数，无法反注册原函数；
      // Element 实际不调用它（页面重载即重建），这里保留空实现避免 undefined 报错。
      void channel;
      void listener;
    },

    initialise: () => ipcRenderer.invoke('lt:app-initialise'),

    getSettingValue: (key) => ipcRenderer.invoke('lt:setting-get', key),

    setSettingValue: (key, value) => ipcRenderer.invoke('lt:setting-set', key, value),
  };

  try {
    contextBridge.exposeInMainWorld('electron', api);
  } catch (err) {
    try {
      ipcRenderer.send('lt:bridge-log', `expose failed: ${err && err.message}`);
    } catch (_e) {
      /* ignore */
    }
    return false;
  }

  try {
    ipcRenderer.send('lt:bridge-log', 'window.electron installed');
  } catch (_err) {
    /* ignore */
  }
  return true;
}

module.exports = { installElectronBridge };
