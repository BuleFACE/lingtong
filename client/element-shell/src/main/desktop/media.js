'use strict';

/**
 * Element Shell —— 媒体能力（P2）：屏幕共享源选择 + 通话独立窗口骨架
 *
 * 背景（与内网 Element Web bundle 实测一致，见 docs/DESKTOP-CAPABILITY-PLAN.md）：
 *  - Element 的 ElectronPlatform 调 ipcCall('getDesktopCapturerSources', opts) 拉源列表，
 *    主进程经 platform-service 转给本模块 getSources()；
 *  - 页面自己弹源选择 Dialog，用户点「共享」后 ipcCall('callDisplayMediaCallback', source)，
 *    主进程转给本模块 pickSource(source)；取消时 source.id 为空串；
 *  - 页面随后 navigator.mediaDevices.getDisplayMedia()，由本模块在
 *    session.defaultSession.setDisplayMediaRequestHandler 里指定源。
 *
 * ctx 契约（installMedia 收到）：
 *   { app, ipcMain, session, config, store, logEvent, elementUrl, getWindow, getMain }
 *
 * 导出（installMedia 返回）：
 *   getSources(opts)            -> Promise<[{id,name,thumbnailURL}]>
 *   pickSource(source)          -> boolean  写入选中源并唤醒挂起请求；id 为空视为取消
 *   openCallWindow(roomId?)      -> BrowserWindow | null
 *   closeCallWindow()           -> void  幂等
 *   setAlwaysOnTop(on)          -> void
 *   getMediaInfo()              -> { configured, iceServers, note }
 *   dispose()                   -> void
 */

const path = require('path');
const fs = require('fs');
const {
  BrowserWindow,
  ipcMain,
  desktopCapturer,
  net,
} = require('electron');

const PICK_TIMEOUT_MS = 15000;
const CALL_WINDOW_W = 880;
const CALL_WINDOW_H = 620;

function resolvePreload() {
  const p = path.join(__dirname, '../../preload/index.js');
  return fs.existsSync(p) ? p : undefined;
}

/** 从 config.json 形态里提取 ICE/TURN 服务器数组。 */
function extractIceServers(json) {
  const out = [];
  try {
    const voip = json && json.voip;
    const lists = [
      voip && voip.ice_servers,
      json && json.ice_servers,
      json && json.turn,
    ];
    for (const list of lists) {
      if (Array.isArray(list)) {
        for (const s of list) {
          if (s && Array.isArray(s.urls) && s.urls.length) out.push(s);
        }
      }
    }
  } catch (_err) {
    /* ignore */
  }
  return out;
}

/** 从 .well-known/matrix/client 的 m.turn_server 提取。 */
function extractTurnFromWellKnown(json) {
  const t = json && json['m.turn_server'];
  if (t && Array.isArray(t.uris) && t.uris.length) {
    return [{ urls: t.uris, username: t.username, credential: t.password || t.credential }];
  }
  return [];
}

function installMedia(ctx) {
  const log = (msg) => {
    try {
      ctx.logEvent(`[media] ${msg}`);
    } catch (_err) {
      /* ignore */
    }
  };

  const elementUrl = String(ctx.elementUrl || '').replace(/\/+$/, '');
  const homeserverUrl = String((ctx.config && ctx.config.HOMESERVER_URL) || '').replace(/\/+$/, '');

  // ---- 媒体中继（TURN/STUN）探测：启动时不阻塞，结果回填 mediaInfo ----
  const mediaInfo = {
    configured: false,
    iceServers: [],
    note: '媒体服务未配置（无 TURN/STUN），跨网段通话不可用',
  };

  async function probeMediaServices() {
    const urls = [`${elementUrl}/config.json`];
    if (homeserverUrl) urls.push(`${homeserverUrl}/.well-known/matrix/client`);
    const ice = [];
    for (const u of urls) {
      try {
        const res = await net.fetch(u, { cache: 'no-store' });
        if (!res.ok) continue;
        const json = await res.json();
        if (/well-known/.test(u)) ice.push(...extractTurnFromWellKnown(json));
        else ice.push(...extractIceServers(json));
      } catch (err) {
        log(`media probe ${u} failed: ${err && err.message}`);
      }
    }
    if (ice.length) {
      mediaInfo.configured = true;
      mediaInfo.iceServers = ice;
      mediaInfo.note = `已检测到媒体中继服务（${ice.length} 组 ICE 服务器）。`;
      log(`media services configured: ${ice.length} ice server(s)`);
    } else {
      mediaInfo.configured = false;
      log('媒体服务未配置（无 TURN/STUN），跨网段通话不可用');
    }
  }
  Promise.resolve(probeMediaServices()).catch(() => {});

  // ---- 屏幕共享：挂起请求状态 ----
  /** 最近一次被页面选中的源（pickSource 写入，handler 消费） */
  let pendingSource = null;
  /** 当前挂起的 getDisplayMedia 请求；同一时刻只允许一个，新请求覆盖旧请求 */
  let pendingRequest = null;

  function windowRef() {
    try {
      const win = ctx.getWindow && ctx.getWindow();
      return win && !win.isDestroyed() ? win : null;
    } catch (_err) {
      return null;
    }
  }

  function sendToWindow(channel, payload) {
    const win = windowRef();
    if (!win) return;
    try {
      win.webContents.send(channel, payload);
    } catch (_err) {
      /* ignore */
    }
  }

  function clearPendingRequest(reason) {
    const req = pendingRequest;
    pendingRequest = null;
    if (!req) return;
    if (req.timer) clearTimeout(req.timer);
    try {
      req.reject(new Error(reason || 'display media request closed'));
    } catch (_err) {
      /* ignore */
    }
  }

  // ---- 源列表（desktopCapturer：屏幕 + 窗口；缩略图 dataURL） ----
  async function getSources(opts) {
    const request = opts && typeof opts === 'object' ? opts : {};
    const types = Array.isArray(request.types) && request.types.length ? request.types : ['screen', 'window'];
    const thumbnailSize = request.thumbnailSize && typeof request.thumbnailSize === 'object'
      ? { width: Number(request.thumbnailSize.width) || 312, height: Number(request.thumbnailSize.height) || 176 }
      : { width: 312, height: 176 };
    const sources = await desktopCapturer.getSources({ types, thumbnailSize, fetchWindowIcons: false });
    return sources.map((s, i) => {
      const isScreen = /^screen/i.test(String(s.id));
      const name = String(s.name || '').trim() || (isScreen ? `屏幕 ${i + 1}` : `窗口 ${i + 1}`);
      const thumbnailURL = s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '';
      return { id: s.id, name, thumbnailURL };
    });
  }

  // ---- 页面回选源（Element 选择器「共享」/ 取消） ----
  function pickSource(source) {
    pendingSource = source && typeof source === 'object' ? source : { id: '' };
    const req = pendingRequest;
    pendingRequest = null;
    if (req) {
      if (req.timer) clearTimeout(req.timer);
      try {
        req.resolve(pendingSource);
      } catch (_err) {
        /* ignore */
      }
    }
    log(`pickSource id=${pendingSource.id || '(取消)'} name=${pendingSource.name || ''}`);
    return true;
  }

  // ---- getDisplayMedia 主进程回调 ----
  function installDisplayMediaHandler() {
    const ses = ctx.session && ctx.session.defaultSession;
    if (!ses) {
      log('defaultSession unavailable, display media handler not installed');
      return;
    }
    ses.setDisplayMediaRequestHandler((request, callback) => {
      // 已有页面预选好的源（Element 选择器回调先到）：直接用
      if (pendingSource && pendingSource.id) {
        const picked = pendingSource;
        pendingSource = null;
        callback({
          video: { id: picked.id, name: picked.name || '' },
          audio: request && request.audioRequested ? 'loopback' : undefined,
        });
        return;
      }

      // 覆盖旧的挂起请求：旧请求先 reject
      clearPendingRequest('superseded by new display media request');

      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const req = { resolve, reject, timer: null };
      pendingRequest = req;

      // 通知页面弹它自己的源选择对话框（Element bundle 内置）
      sendToWindow('openDesktopCapturerSourcePicker');
      log('display media: waiting for source picker (15s)');

      req.timer = setTimeout(() => {
        if (pendingRequest !== req) return;
        pendingRequest = null;
        log('display media: picker timeout, reject');
        try {
          reject(new Error('选择屏幕共享源超时（15s 未选择）'));
        } catch (_err) {
          /* ignore */
        }
      }, PICK_TIMEOUT_MS);

      promise.then(
        (source) => {
          pendingSource = null;
          if (!source || !source.id) {
            callback(null);
            return;
          }
          callback({
            video: { id: source.id, name: source.name || '' },
            audio: request && request.audioRequested ? 'loopback' : undefined,
          });
        },
        () => {
          callback(null);
        },
      );
    }, { useSystemPicker: false });
  }
  installDisplayMediaHandler();

  // ---- 通话独立窗口 ----
  /** @type {BrowserWindow | null} */
  let callWin = null;

  function placeholderHtml() {
    const note = mediaInfo.note || '';
    return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
  html,body{height:100%;margin:0}
  body{display:flex;align-items:center;justify-content:center;background:#f5f6f8;color:#1b1d22;font-family:"Segoe UI","Microsoft YaHei",sans-serif}
  .wrap{text-align:center;padding:32px}
  .title{font-size:20px;font-weight:600;margin-bottom:12px}
  .msg{font-size:15px;margin-bottom:10px}
  .note{font-size:13px;color:#6b7280;max-width:420px;line-height:1.6}
</style></head>
<body><div class="wrap">
  <div class="title">令通 · 通话</div>
  <div class="msg">请在会话中发起通话</div>
  <div class="note">${note}</div>
</div></body></html>`;
  }

  function placeholderUrl() {
    return 'data:text/html;charset=utf-8,' + encodeURIComponent(placeholderHtml());
  }

  function openCallWindow(roomId) {
    if (callWin && !callWin.isDestroyed()) {
      try {
        callWin.show();
        callWin.focus();
      } catch (_err) {
        /* ignore */
      }
      return callWin;
    }
    const rid = typeof roomId === 'string' ? roomId.trim() : '';
    callWin = new BrowserWindow({
      width: CALL_WINDOW_W,
      height: CALL_WINDOW_H,
      minWidth: 640,
      minHeight: 420,
      // 跟随现有壳尽量简单：保留原生标题栏（可拖动/最小化/关闭），不做透明无边框
      frame: true,
      autoHideMenuBar: true,
      title: '令通 · 通话',
      skipTaskbar: false,
      alwaysOnTop: false,
      show: false,
      resizable: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        preload: resolvePreload(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: process.env.LT_TEST !== '1',
      },
    });

    if (rid) {
      callWin.loadURL(`${elementUrl}/#/room/${encodeURIComponent(rid)}`);
      log(`call window open room=${rid}`);
    } else {
      callWin.loadURL(placeholderUrl());
      log('call window open placeholder (no roomId)');
    }

    callWin.once('ready-to-show', () => {
      if (process.env.LT_TEST === '1') {
        try {
          callWin.setSkipTaskbar(true);
          callWin.setPosition(-4000, -4000);
          callWin.showInactive();
        } catch (_err) {
          /* ignore */
        }
      } else {
        callWin.show();
        callWin.focus();
      }
    });
    callWin.on('closed', () => {
      callWin = null;
    });
    callWin.webContents.on('render-process-gone', (_e, d) => {
      log(`call render-process-gone ${JSON.stringify(d)}`);
    });
    return callWin;
  }

  function closeCallWindow() {
    if (callWin && !callWin.isDestroyed()) {
      try {
        callWin.close();
      } catch (_err) {
        /* ignore */
      }
    }
    callWin = null;
  }

  function setAlwaysOnTop(on) {
    if (callWin && !callWin.isDestroyed()) {
      try {
        callWin.setAlwaysOnTop(!!on);
      } catch (_err) {
        /* ignore */
      }
    }
  }

  // ---- IPC 通道（拿不到 platform 对象，只走 ipcMain；不改 platform-service.js） ----
  const onOpen = (_event, roomId) => openCallWindow(roomId);
  const onClose = () => closeCallWindow();
  const onTop = (_event, on) => setAlwaysOnTop(on);
  ipcMain.on('lt:call-window-open', onOpen);
  ipcMain.on('lt:call-window-close', onClose);
  ipcMain.on('lt:call-window-top', onTop);

  function dispose() {
    clearPendingRequest('media disposed');
    pendingSource = null;
    closeCallWindow();
    try {
      ipcMain.removeListener('lt:call-window-open', onOpen);
      ipcMain.removeListener('lt:call-window-close', onClose);
      ipcMain.removeListener('lt:call-window-top', onTop);
    } catch (_err) {
      /* ignore */
    }
  }

  return {
    getSources,
    pickSource,
    openCallWindow,
    closeCallWindow,
    setAlwaysOnTop,
    getMediaInfo: () => ({ ...mediaInfo }),
    dispose,
  };
}

module.exports = { installMedia };
