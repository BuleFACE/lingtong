'use strict';

/**
 * Element Shell —— 深链路由（P1）
 *
 * 支持的链接形态：
 *   lingtong://room/<roomId>
 *   lingtong://room/<roomId>/<eventId>
 *   lingtong://<roomId>
 *
 * 单实例锁已由 index.js 的 requestSingleInstanceLock 保证（第二实例直接退出，
 * 不产生第二个常驻进程/窗口）；本模块只负责：
 *  1. 从冷启动 argv / second-instance argv / open-url 里提取链接并清洗引号；
 *  2. 解析 roomId / eventId（decodeURIComponent，roomId 形如 !abc:server）；
 *  3. 定位页面：优先写 location.hash，失败再退回 mxDispatcher.dispatch(view_room)；
 *  4. 打包态才向系统注册协议处理器；开发态（electron.exe）只记日志，避免污染用户机器。
 *
 * 导出（installDeepLink 返回）：
 *   handleArgv(argv) -> number   扫描启动参数里的 lingtong:// 链接
 *   handleUrl(url)  -> boolean  处理单条链接
 *   locate(roomId, eventId) -> Promise<{ok, via, hash?}>  定位房间（托盘复用）
 *   dispose()
 */

const { app, ipcMain } = require('electron');

/** @type {null | ReturnType<typeof installDeepLink>} */
let current = null;

/** 去掉 argv 里包裹链接的引号和首尾空白。 */
function cleanArg(arg) {
  return String(arg == null ? '' : arg).trim().replace(/^["']+/, '').replace(/["']+$/, '').trim();
}

/**
 * 解析 lingtong://... URL。
 * @param {string} rawUrl
 * @param {string} scheme
 * @returns {{roomId: string, eventId: string | null} | null}
 */
function parseUrl(rawUrl, scheme) {
  const url = cleanArg(rawUrl);
  if (!url) return null;
  const prefix = `${scheme}://`;
  if (!url.toLowerCase().startsWith(prefix.toLowerCase())) return null;

  const rest = url.slice(prefix.length);
  if (!rest || rest === '/') return null;

  const parts = rest.split('/').filter(Boolean);
  if (!parts.length) return null;

  let roomId = null;
  let eventId = null;
  if (parts[0].toLowerCase() === 'room') {
    // lingtong://room/<roomId>[/<eventId>]
    roomId = parts[1] || null;
    eventId = parts[2] || null;
  } else {
    // lingtong://<roomId>
    roomId = parts[0] || null;
  }
  if (!roomId) return null;

  try {
    roomId = decodeURIComponent(roomId);
  } catch (_err) {
    /* 保留原始值 */
  }
  if (eventId) {
    try {
      eventId = decodeURIComponent(eventId);
    } catch (_err) {
      /* 保留原始值 */
    }
  }
  return { roomId, eventId };
}

/**
 * @param {object} ctx
 * @param {import('electron').App} ctx.app
 * @param {import('electron').IpcMain} ctx.ipcMain
 * @param {object} ctx.config
 * @param {() => import('electron').BrowserWindow | null} ctx.getWindow
 * @param {(msg: string) => void} ctx.logEvent
 * @param {object} [ctx.platform]  { focusWindow(), register(name, fn) }
 */
function installDeepLink(ctx) {
  const log = (msg) => {
    try {
      ctx.logEvent(`[deeplink] ${msg}`);
    } catch (_err) {
      /* ignore */
    }
  };
  const scheme = (ctx.config && ctx.config.DEEPLINK_SCHEME) || 'lingtong';

  function windowRef() {
    try {
      const win = ctx.getWindow && ctx.getWindow();
      return win && !win.isDestroyed() ? win : null;
    } catch (_err) {
      return null;
    }
  }

  function focusIfHidden() {
    try {
      if (ctx.platform && typeof ctx.platform.focusWindow === 'function') {
        ctx.platform.focusWindow();
      }
    } catch (_err) {
      /* ignore */
    }
  }

  /** 阶段一：写 location.hash；返回页面当前 hash（失败返回 null）。 */
  async function tryHash(roomId, eventId) {
    const win = windowRef();
    if (!win) return null;
    const js = `(() => {
      try {
        const room = ${JSON.stringify(roomId)};
        const ev = ${JSON.stringify(eventId || null)};
        const hash = '#/room/' + encodeURIComponent(room) + (ev ? '/' + encodeURIComponent(ev) : '');
        location.hash = hash;
        return location.hash;
      } catch (e) {
        return 'hash-fail:' + (e && e.message);
      }
    })()`;
    const r = await win.webContents.executeJavaScript(js, true);
    return typeof r === 'string' ? r : null;
  }

  /** 阶段二兜底：mxDispatcher.dispatch view_room。 */
  async function tryDispatcher(roomId, eventId) {
    const win = windowRef();
    if (!win) return false;
    const eventPart = eventId ? `, event_id: ${JSON.stringify(eventId)}` : '';
    const js = `(() => {
      try {
        if (!window.mxDispatcher) return 'no-dispatcher';
        window.mxDispatcher.dispatch({ action: 'view_room', room_id: ${JSON.stringify(roomId)}${eventPart} });
        return 'dispatched';
      } catch (e) {
        return 'dispatcher-fail:' + (e && e.message);
      }
    })()`;
    const r = await win.webContents.executeJavaScript(js, true);
    return r === 'dispatched';
  }

  const lastRouted = { key: '', ts: 0 };

  /**
   * 定位到房间/消息。导出给托盘「最近会话」复用，不复制第二份实现。
   * @param {string} roomId
   * @param {string | null} [eventId]
   * @returns {Promise<{ok: boolean, via: string, hash?: string}>}
   */
  async function locate(roomId, eventId) {
    if (!roomId) return { ok: false, via: 'no-room' };
    const win = windowRef();
    if (!win) {
      log('locate skipped: no window');
      return { ok: false, via: 'no-window' };
    }

    const key = `${roomId}|${eventId || ''}`;
    const now = Date.now();
    if (lastRouted.key === key && now - lastRouted.ts < 1500) {
      log(`locate dedup ${key}`);
    }
    lastRouted.key = key;
    lastRouted.ts = now;

    focusIfHidden();

    let hash = null;
    try {
      hash = await tryHash(roomId, eventId);
    } catch (err) {
      log(`hash exec failed: ${err && err.message}`);
    }

    const encodedRoom = encodeURIComponent(roomId);
    const hashOk =
      typeof hash === 'string' && !hash.startsWith('hash-fail') && hash.includes(encodedRoom);
    if (hashOk) {
      log(`locate hash ${key} -> ${hash}`);
      return { ok: true, via: 'hash', hash };
    }

    let dispatched = false;
    try {
      dispatched = await tryDispatcher(roomId, eventId);
    } catch (err) {
      log(`dispatcher exec failed: ${err && err.message}`);
    }
    if (dispatched) {
      log(`locate dispatcher ${key}`);
      return { ok: true, via: 'dispatcher', hash: hash || undefined };
    }
    log(`locate failed ${key} (hash=${hash})`);
    return { ok: false, via: 'fallback-miss', hash: hash || undefined };
  }

  /** 处理单条链接；不是本 scheme 返回 false。 */
  function handleUrl(url) {
    const parsed = parseUrl(url, scheme);
    if (!parsed) {
      log(`handleUrl ignore: ${cleanArg(url)}`);
      return false;
    }
    log(`handleUrl room=${parsed.roomId}${parsed.eventId ? ` event=${parsed.eventId}` : ''}`);
    locate(parsed.roomId, parsed.eventId);
    return true;
  }

  /** 扫描 argv（冷启动 / second-instance 都会带链接），返回命中条数。 */
  function handleArgv(argv) {
    if (!Array.isArray(argv)) return 0;
    let count = 0;
    for (const arg of argv) {
      if (handleUrl(arg)) count += 1;
    }
    return count;
  }

  // ---- 协议注册 ----
  // 打包后才真正写注册表/默认协议处理器；开发态 exe 是 node_modules 里的 electron.exe，
  // 注册上去会把用户机器的 lingtong:// 关联到调试程序，因此只记日志。
  function registerProtocol() {
    try {
      if (app.isPackaged) {
        app.setAsDefaultProtocolClient(scheme);
        log(`protocol registered: ${scheme}://`);
      } else {
        log(`dev mode: skip setAsDefaultProtocolClient(${scheme})`);
      }
    } catch (err) {
      log(`protocol register failed: ${err && err.message}`);
    }
  }
  registerProtocol();

  // macOS 唤起链接入口；Windows 走 second-instance argv / 冷启动 argv。
  const onOpenUrl = (_event, url) => {
    handleUrl(url);
  };
  app.on('open-url', onOpenUrl);

  // ---- LT_TEST 验收探针：仅验收副本注册，供 CDP 侧隐藏/查询主窗口状态 ----
  if (process.env.LT_TEST === '1' && ctx.platform && typeof ctx.platform.register === 'function') {
    ctx.platform.register('__ltTestHide', async () => {
      const w = ctx.getWindow && ctx.getWindow();
      if (w) w.hide();
      return true;
    });
    ctx.platform.register('__ltTestWinState', async () => {
      const w = ctx.getWindow && ctx.getWindow();
      if (!w) return { exists: false };
      return { exists: true, visible: w.isVisible(), minimized: w.isMinimized() };
    });
  }

  // ---- P1 验收探针：角标通道落一条日志（platform-service 本身只在失败时记日志） ----
  const onBadge = (_event, count, dataUrl) => {
    try {
      const n = Number(count) || 0;
      log(`badge set count=${n} dataUrl=${typeof dataUrl === 'string' ? `${dataUrl.length}chars` : 'none'}`);
    } catch (_err) {
      /* ignore */
    }
  };
  if (ctx.ipcMain) ctx.ipcMain.on('setBadgeCount', onBadge);

  function dispose() {
    try {
      app.removeListener('open-url', onOpenUrl);
    } catch (_err) {
      /* ignore */
    }
    if (ctx.ipcMain) {
      try {
        ctx.ipcMain.removeListener('setBadgeCount', onBadge);
      } catch (_err) {
        /* ignore */
      }
    }
    current = null;
  }

  const api = { handleArgv, handleUrl, locate, dispose };
  current = api;
  log('deeplink installed');
  return api;
}

function getDeeplink() {
  return current;
}

module.exports = { installDeepLink, getDeeplink, parseUrl };
