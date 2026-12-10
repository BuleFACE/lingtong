'use strict';

/**
 * Element Shell —— Desktop 平台主进程（platform-service）
 *
 * 背景：内网的 Element Web 是 Element Desktop 的 webapp 构建，bundle 里已经编进了
 * ElectronPlatform 与 Seshat，只依赖页面里的 `window.electron`。壳只要在 preload 里
 * 把 `window.electron` 桥接好，并在主进程实现两个通道，Element 自己就会切到桌面平台。
 *
 * 通道（与 webapp 实测一致，见 docs/DESKTOP-CAPABILITY-PLAN.md）：
 *   ipcCall  → {id, name, args}  ──回── ipcReply  {id, reply} | {id, error:{message}}
 *   seshat   → 同构，由 seshat-service.js 注册（不在这里）
 *
 * 设计要点：
 *  1. 方法白名单：只实现下表列出的 name，未知名回 error，不做任意 IPC 透传。
 *  2. initialise() 必须同步返回 config：webapp 拿到 window.electron 后不再自己拉
 *     /config.json（WebPlatform 才拉），所以这里替它拉一次，否则 homeserver 默认值全丢。
 *  3. 所有 handler 包 try/catch：桌面能力失败只影响对应功能，不能让登录/收发消息崩。
 *  4. safeStorage 不可用时 pickleKey 相关方法返回 null，Element 自动退回浏览器存储。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  app,
  ipcMain,
  session,
  safeStorage,
  desktopCapturer,
  nativeImage,
  net,
} = require('electron');

/** @type {null | ReturnType<typeof installPlatform>} */
let current = null;

function sanitizeName(value, fallback) {
  const s = String(value == null ? '' : value).replace(/[^A-Za-z0-9._-]/g, '_');
  return s.slice(0, 96) || fallback;
}

/**
 * 安装 Desktop 平台通道。
 *
 * @param {object} ctx
 * @param {import('electron').IpcMain} ctx.ipcMain
 * @param {(msg: string) => void} ctx.logEvent
 * @param {() => import('electron').BrowserWindow | null} ctx.getWindow
 * @param {() => boolean} ctx.isEnabled           运行时开关（可热关，关掉后新请求直接回 error）
 * @param {string} ctx.elementUrl                 Element Web 地址（拉 config.json 用）
 * @param {{loadMeta: Function, saveMeta: Function}} [ctx.store] 杂项持久化
 * @param {object} [ctx.media]                    屏幕共享模块（media.js），可空
 */
function installPlatform(ctx) {
  const log = (msg) => {
    try {
      ctx.logEvent(`[platform] ${msg}`);
    } catch (_err) {
      /* ignore */
    }
  };

  const sessionId = crypto.randomUUID();
  let enabled = true;
  let lastBreadcrumbs = [];
  let pendingSource = null;

  // ---- config.json：替 webapp 拉一次（它拿到 window.electron 后不再自己拉） ----
  let configValue = null;
  const configReady = (async () => {
    const url = `${String(ctx.elementUrl || '').replace(/\/+$/, '')}/config.json`;
    const localCopy = path.join(app.getAppPath(), 'assets', 'element-config.json');
    try {
      const res = await net.fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('not an object');
      configValue = json;
      log(`config.json loaded from ${url}`);
      return configValue;
    } catch (err) {
      log(`config.json fetch failed (${err && err.message}), trying local copy`);
    }
    try {
      const json = JSON.parse(fs.readFileSync(localCopy, 'utf8'));
      if (require('../config').INSTALL_SERVER_URL) {
        // The bundled defaults describe a different installation. Only the
        // selected server can provide its Matrix server_name.
        delete json.default_server_config;
        delete json.permalink_prefix;
      }
      configValue = json;
      log(`config.json loaded from local copy ${localCopy}`);
    } catch (_err) {
      configValue = null;
      log('config.json unavailable: Element will start without preset homeserver');
    }
    return configValue;
  })();

  // ---- 杂项设置（getSettingValue / setSettingValue） ----
  function readSettings() {
    try {
      const v = ctx.store && ctx.store.loadMeta ? ctx.store.loadMeta('desktopSettings') : null;
      return v && typeof v === 'object' ? v : {};
    } catch (_err) {
      return {};
    }
  }

  function writeSettings(next) {
    try {
      if (ctx.store && ctx.store.saveMeta) ctx.store.saveMeta('desktopSettings', next);
    } catch (err) {
      log(`settings persist failed: ${err && err.message}`);
    }
  }

  // ---- pickle key（系统安全存储） ----
  function secureDir() {
    return path.join(app.getPath('userData'), 'secure');
  }

  function pickleFile(userId, deviceId) {
    return path.join(
      secureDir(),
      `pickle-${sanitizeName(userId, 'user')}-${sanitizeName(deviceId, 'device')}.bin`,
    );
  }

  function encryptionAvailable() {
    try {
      return !!safeStorage.isEncryptionAvailable();
    } catch (_err) {
      return false;
    }
  }

  function getPickleKey(userId, deviceId) {
    if (!encryptionAvailable()) return null;
    const file = pickleFile(userId, deviceId);
    try {
      if (!fs.existsSync(file)) return null;
      const key = safeStorage.decryptString(fs.readFileSync(file));
      log('pickleKey read (encrypted)');
      return key;
    } catch (err) {
      log(`pickleKey read failed: ${err && err.message}`);
      return null;
    }
  }

  function createPickleKey(userId, deviceId) {
    if (!encryptionAvailable()) {
      log('safeStorage unavailable: pickleKey falls back to browser storage');
      return null;
    }
    try {
      // 32 字节随机数 → base64 字符串；与 matrix-js-sdk 的 pickle key 约定一致。
      const key = crypto.randomBytes(32).toString('base64');
      const encrypted = safeStorage.encryptString(key);
      fs.mkdirSync(secureDir(), { recursive: true });
      fs.writeFileSync(pickleFile(userId, deviceId), encrypted, { mode: 0o600 });
      log('pickleKey created (encrypted at rest)');
      return key;
    } catch (err) {
      log(`pickleKey create failed: ${err && err.message}`);
      return null;
    }
  }

  function destroyPickleKey(userId, deviceId) {
    try {
      const file = pickleFile(userId, deviceId);
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return true;
    } catch (err) {
      log(`pickleKey destroy failed: ${err && err.message}`);
      return false;
    }
  }

  // ---- 窗口 ----
  function windowRef() {
    try {
      const win = ctx.getWindow && ctx.getWindow();
      return win && !win.isDestroyed() ? win : null;
    } catch (_err) {
      return null;
    }
  }

  function focusWindow() {
    const win = windowRef();
    if (!win) return false;
    try {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      // 透明窗口 + 托盘：单次 focus 有时被 Windows 前台锁吃掉，闪一下任务栏兜底
      if (!win.isFocused()) win.flashFrame(true);
      win.focus();
      setTimeout(() => {
        try {
          if (!win.isDestroyed()) win.flashFrame(false);
        } catch (_err) {
          /* ignore */
        }
      }, 1200);
      return true;
    } catch (err) {
      log(`focusWindow failed: ${err && err.message}`);
      return false;
    }
  }

  function setBadge(count, dataUrl) {
    const win = windowRef();
    if (!win) return false;
    try {
      const n = Number(count) || 0;
      if (n <= 0) {
        win.setOverlayIcon(null, '');
        return true;
      }
      let image = null;
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image')) {
        image = nativeImage.createFromDataURL(dataUrl);
        if (image.isEmpty()) image = null;
      }
      win.setOverlayIcon(image, `${n} 条未读消息`);
      return true;
    } catch (err) {
      log(`setBadge failed: ${err && err.message}`);
      return false;
    }
  }

  // ---- 屏幕共享（由 media.js 决定实现；缺省直接列源） ----
  async function getDesktopCapturerSources(opts) {
    const request = opts && typeof opts === 'object' ? opts : {};
    const types = Array.isArray(request.types) && request.types.length ? request.types : ['screen', 'window'];
    const thumbnailSize = request.thumbnailSize && typeof request.thumbnailSize === 'object'
      ? { width: Number(request.thumbnailSize.width) || 312, height: Number(request.thumbnailSize.height) || 176 }
      : { width: 312, height: 176 };
    if (ctx.media && typeof ctx.media.getSources === 'function') {
      return ctx.media.getSources({ types, thumbnailSize });
    }
    const sources = await desktopCapturer.getSources({ types, thumbnailSize, fetchWindowIcons: false });
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      thumbnailURL: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '',
    }));
  }

  // ---- ipcCall 白名单 ----
  const handlers = {
    getAppVersion: async () => app.getVersion(),
    // 内网没有更新源：返回 null 让 canSelfUpdate() 直接为 false
    getUpdateFeedUrl: async () => null,
    breadcrumbs: async (items) => {
      lastBreadcrumbs = Array.isArray(items) ? items.slice(0, 7) : [];
      return true;
    },
    focusWindow: async () => focusWindow(),

    getPickleKey: async (userId, deviceId) => getPickleKey(userId, deviceId),
    createPickleKey: async (userId, deviceId) => createPickleKey(userId, deviceId),
    destroyPickleKey: async (userId, deviceId) => destroyPickleKey(userId, deviceId),
    // 注意：这里只清缓存类存储，不清 cookies / IndexedDB —— 那会把登录态一起清掉
    clearStorage: async () => {
      try {
        await session.defaultSession.clearCache();
        await session.defaultSession.clearStorageData({
          storages: ['shadercache', 'cachestorage', 'serviceworkers'],
        });
      } catch (err) {
        log(`clearStorage failed: ${err && err.message}`);
      }
      return true;
    },

    setLanguage: async (lang) => {
      try {
        if (lang && typeof app.setLocale === 'function') app.setLocale(String(lang));
      } catch (err) {
        log(`setLanguage failed: ${err && err.message}`);
      }
      return true;
    },
    setSpellCheckEnabled: async (on) => {
      try {
        session.defaultSession.setSpellCheckerEnabled(!!on);
      } catch (_err) {
        /* ignore */
      }
      return true;
    },
    getSpellCheckEnabled: async () => {
      try {
        return session.defaultSession.isSpellCheckerEnabled();
      } catch (_err) {
        return false;
      }
    },
    setSpellCheckLanguages: async (langs) => {
      try {
        if (Array.isArray(langs)) session.defaultSession.setSpellCheckerLanguages(langs);
      } catch (err) {
        log(`setSpellCheckLanguages failed: ${err && err.message}`);
      }
      return true;
    },
    getSpellCheckLanguages: async () => {
      try {
        return session.defaultSession.getSpellCheckerLanguages();
      } catch (_err) {
        return [];
      }
    },
    getAvailableSpellCheckLanguages: async () => {
      try {
        return session.defaultSession.availableSpellCheckerLanguages;
      } catch (_err) {
        return [];
      }
    },

    getDesktopCapturerSources: async (opts) => getDesktopCapturerSources(opts),
    callDisplayMediaCallback: async (source) => {
      pendingSource = source && typeof source === 'object' ? source : { id: '' };
      if (ctx.media && typeof ctx.media.pickSource === 'function') {
        return ctx.media.pickSource(pendingSource);
      }
      return true;
    },

    navigateBack: async () => {
      const win = windowRef();
      try {
        if (win && win.webContents.navigationHistory.canGoBack()) win.webContents.navigationHistory.goBack();
      } catch (_err) {
        /* ignore */
      }
      return true;
    },
    navigateForward: async () => {
      const win = windowRef();
      try {
        if (win && win.webContents.navigationHistory.canGoForward()) win.webContents.navigationHistory.goForward();
      } catch (_err) {
        /* ignore */
      }
      return true;
    },
  };

  /** 允许别的模块（媒体/通知/深链）注册额外方法，避免改本文件。 */
  function register(name, fn) {
    if (typeof name === 'string' && typeof fn === 'function') handlers[name] = fn;
  }

  // ---- 通道注册 ----
  ipcMain.on('ipcCall', async (event, payload) => {
    if (!payload || typeof payload !== 'object' || payload.id === undefined) return;
    const id = payload.id;
    const name = String(payload.name || '');
    const args = Array.isArray(payload.args) ? payload.args : [];
    const sender = event.sender;

    const reply = (value) => {
      try {
        if (!sender.isDestroyed()) sender.send('ipcReply', { id, reply: value });
      } catch (_err) {
        /* ignore */
      }
    };
    const fail = (err) => {
      try {
        if (!sender.isDestroyed()) {
          sender.send('ipcReply', { id, error: { message: String((err && err.message) || err) } });
        }
      } catch (_err) {
        /* ignore */
      }
    };

    const fn = handlers[name];
    if (!fn) {
      log(`ipc.unknown method=${name}`);
      return fail(new Error(`Unknown method: ${name}`));
    }
    try {
      reply(await fn(...args));
    } catch (err) {
      log(`ipc.${name} failed: ${err && err.message}`);
      fail(err);
    }
  });

  // ---- initialise / 设置读写（invoke 形态，preload 直接调） ----
  ipcMain.handle('lt:app-initialise', async () => {
    const config = await configReady;
    log(`app.initialise config=${config ? 'ok' : 'null'}`);
    return {
      // 与 Element Desktop 一致：不带冒号的 scheme 名，供 URL.protocol 赋值
      protocol: 'lingtong',
      sessionId,
      config,
      // 空对象 = 所有桌面专属设置项都不开放（内网不需要赞助/更新类设置）
      supportedSettings: {},
      // true 让 Element 自己渲染角标 PNG，主进程直接 setOverlayIcon
      supportsBadgeOverlay: true,
    };
  });

  ipcMain.handle('lt:setting-get', async (_event, key) => {
    const settings = readSettings();
    return settings[String(key)];
  });

  ipcMain.handle('lt:settings-all', async () => readSettings());

  ipcMain.handle('lt:setting-set', async (_event, key, value) => {
    const settings = readSettings();
    settings[String(key)] = value;
    writeSettings(settings);
    return true;
  });

  // ---- 未读角标：webapp 主动 send('setBadgeCount', n, dataUrl, error?) ----
  ipcMain.on('setBadgeCount', (_event, count, dataUrl) => {
    setBadge(count, dataUrl);
  });

  // ---- webapp 里那些"发出去但壳可以不管"的通道 ----
  const IGNORED = new Set([
    'check_updates',
    'install_update',
    'app_onAction',
    'loudNotification',
    'userAccessToken',
    'homeserverUrl',
    'serverSupportedVersions',
    'userDownloadAction',
  ]);
  for (const ch of IGNORED) {
    ipcMain.on(ch, () => log(`ipc.ignore ${ch}`));
  }

  const api = {
    sessionId,
    handlers,
    register,
    setBadge,
    focusWindow,
    getDesktopCapturerSources,
    getLastBreadcrumbs: () => lastBreadcrumbs,
    getPendingSource: () => pendingSource,
    clearPendingSource: () => {
      pendingSource = null;
    },
    isEnabled: () => enabled,
    setEnabled: (v) => {
      enabled = !!v;
    },
    configReady,
    dispose: () => {
      pendingSource = null;
      lastBreadcrumbs = [];
    },
  };

  current = api;
  log('platform service installed');
  return api;
}

function getPlatform() {
  return current;
}

module.exports = { installPlatform, getPlatform, sanitizeName };
