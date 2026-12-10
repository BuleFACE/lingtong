'use strict';

/**
 * Element Shell —— 应用入口（shell-core 所有权）。
 *
 * 装配顺序：
 *  1. store.setupUserData() 先定 userData（便携模式重定向，见 store.js）；
 *  2. app.whenReady 后创建主窗口（直载 Element Web）；
 *  3. 注册窗口动作 IPC；
 *  4. 软依赖对接 theme-bridge：注册主题 IPC、应用当前主题、挂兜底轮询。
 *     theme.js / palette.js 缺失时不报错，窗口用内置兜底调色板跑通。
 */

const { app, session, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const config = require('./config');
const { logEvent } = require('./log');
const { createWindow } = require('./window');
const { registerWindowIpc } = require('./ipc-window');
const { registerDragIpc } = require('./drag');
const { createTray, destroyTray } = require('./tray');

// Element Web 依赖 crypto.subtle，只在安全上下文可用。内网走 http:// 时必须显式豁免，
// 否则页面直接落到“不支持此浏览器”，登录都进不去。
// 生产环境建议改成 HTTPS（反代 + 内网 CA），这行只是内网联调期的必要开关。
app.commandLine.appendSwitch(
  'unsafely-treat-insecure-origin-as-secure',
  [config.ELEMENT_URL, config.HOMESERVER_URL].filter(Boolean).join(','),
);

// 任务栏图标/分组用独立 AppUserModelID：Electron 默认会沿用 electron 的 AUMID，
// 结果任务栏显示的是旧的缓存图标，换了 icon.ico 也不刷新。
app.setAppUserModelId('com.lingtong.desktop');

// 透明窗口不走 Chromium 的原生遮挡检测：被别的窗口盖住再露出来后，
// 它会把恢复后的第一帧画成全透明（实测见 evidence\v120~v127）。
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
}

// 验收/调试用：LT_CDP=<端口> 打开 Chromium 远程调试，测试副本可在后台用 CDP
// 执行脚本、点按、截图，全程不碰用户正在使用的主客户端窗口。
if (process.env.LT_CDP) {
  app.commandLine.appendSwitch('remote-debugging-port', String(process.env.LT_CDP));
  app.commandLine.appendSwitch('remote-allow-origins', '*');
}

// 必须在 whenReady 之前配置 userData。
store.setupUserData();

// 软依赖：theme-bridge 模块；不存在则置空，不阻塞启动。
let theme = null;
try {
  // eslint-disable-next-line global-require
  theme = require('./theme');
} catch (_err) {
  theme = null;
}

/** @type {{win: import('electron').BrowserWindow, chromeController: object, getWindow: () => any} | null} */
let main = null;
/** @type {import('electron').Tray | null} */
let tray = null;

/** 给同名文件补 (1)(2)…，避免第二次下载把第一次的覆盖掉。 */
function uniqueDownloadPath(dir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext) || '下载文件';
  let target = path.join(dir, base + ext);
  for (let i = 1; fs.existsSync(target) && i < 1000; i += 1) {
    target = path.join(dir, `${base} (${i})${ext}`);
  }
  return target;
}

/**
 * 文件下载落盘。
 *
 * Element 的下载走的是隐藏 iframe（usercontent/）里造 blob 再触发 <a download>，
 * Electron 这边如果不接管 will-download，Chromium 的默认保存流程在透明无边框窗口里
 * 既不弹框也不落盘，用户看到的就是"点下载没反应"。
 * 这里统一接管：能拿到文件名的直接存到系统「下载」目录，同名自动加序号。
 */
function downloadCacheFile() {
  return path.join(app.getPath('userData'), 'download-cache.json');
}

/**
 * 已下载文件的"事件 ID → 本地绝对路径"缓存落盘。
 * 不放 localStorage：Chromium 的 localStorage 在强杀进程时偶尔丢最后几次写入，
 * 结果重启后下载按钮又冒出来。这里主进程直接写 JSON，渲染进程启动时同步读一次。
 */
function setupDownloadCache() {
  ipcMain.on('lt:dl-cache-load', (event) => {
    let raw = '';
    try {
      raw = fs.readFileSync(downloadCacheFile(), 'utf8');
    } catch (_err) {
      raw = '';
    }
    event.returnValue = raw;
  });

  ipcMain.on('lt:dl-cache-save', (_event, data) => {
    try {
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      fs.writeFileSync(downloadCacheFile(), JSON.stringify(data), 'utf8');
    } catch (err) {
      logEvent(`download.cache save failed: ${err && err.message}`);
    }
  });
}

function setupDownloads() {
  session.defaultSession.on('will-download', (_event, item, webContents) => {
    const rawName = item.getFilename() || '下载文件';
    const safeName = rawName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || '下载文件';
    let target;
    try {
      const dir = app.getPath('downloads');
      fs.mkdirSync(dir, { recursive: true });
      target = uniqueDownloadPath(dir, safeName);
    } catch (_err) {
      target = uniqueDownloadPath(app.getPath('temp'), safeName);
    }
    item.setSavePath(target);
    logEvent(`download.start ${rawName} -> ${target} (${item.getTotalBytes()} bytes)`);

    const sendProgress = (state, received, total, speed) => {
      if (!webContents || webContents.isDestroyed()) return;
      try {
        webContents.send('lt:download-progress', {
          name: rawName,
          path: target,
          state,
          received,
          total,
          speed,
        });
      } catch (_err) {
        /* ignore */
      }
    };
    sendProgress('started', 0, item.getTotalBytes(), 0);

    item.on('updated', (_e, state) => {
      let speed = 0;
      try {
        speed = typeof item.getCurrentBytesPerSecond === 'function' ? item.getCurrentBytesPerSecond() : 0;
      } catch (_err) {
        speed = 0;
      }
      sendProgress(state, item.getReceivedBytes(), item.getTotalBytes(), speed);
    });

    item.once('done', (_e, state) => {
      logEvent(`download.${state} ${target}`);
      sendProgress(state, item.getReceivedBytes(), item.getTotalBytes(), 0);
      if (state === 'completed' && webContents && !webContents.isDestroyed()) {
        try {
          webContents.send('lt:download-done', { path: target, name: safeName });
        } catch (_err) {
          /* ignore */
        }
      }
    });
  });

  // 页面里点"打开/打开文件夹"：只允许操作下载目录里的文件，避免渲染进程塞任意路径过来。
  ipcMain.on('lt:open-download', async (_event, filePath, action) => {
    try {
      if (typeof filePath !== 'string' || !filePath) return;
      const downloads = path.resolve(app.getPath('downloads'));
      const resolved = path.resolve(filePath);
      if (!resolved.startsWith(downloads + path.sep)) return;
      if (!fs.existsSync(resolved)) return;
      if (action === 'open') {
        // shell.openPath 返回空串表示成功；失败（没有关联程序等）就退回"在文件夹中显示"，至少让用户找得到文件
        const err = await shell.openPath(resolved);
        logEvent(`download.open ${err ? 'failed: ' + err : 'ok'} ${resolved}`);
        if (err) shell.showItemInFolder(resolved);
        return;
      }
      shell.showItemInFolder(resolved);
    } catch (_err) {
      /* ignore */
    }
  });
}

// ---- Desktop 能力（P0/P1/P2）装配 ----
// 每个模块都软依赖：文件缺失/抛错只影响该能力，不影响窗口启动。
const desktop = {
  platform: null,
  seshat: null,
  media: null,
  deeplink: null,
  autostart: null,
};

function softModule(relPath) {
  try {
    // eslint-disable-next-line global-require, import/no-dynamic-require
    return require(relPath);
  } catch (err) {
    logEvent(`desktop.module missing ${relPath}: ${err && err.message}`);
    return null;
  }
}

function desktopContext() {
  return {
    app,
    ipcMain,
    session,
    config,
    store,
    logEvent,
    elementUrl: config.ELEMENT_URL,
    getWindow: () => (main && main.getWindow ? main.getWindow() : null),
    getMain: () => main,
  };
}

function setupDesktopPlatform() {
  // 开关查询：preload 在页面脚本前同步问一次，决定是否注入 window.electron
  ipcMain.on('lt:platform-enabled', (event) => {
    event.returnValue = !!config.DESKTOP_PLATFORM;
  });
  // preload 侧的日志（通道丢弃、注入失败等）
  ipcMain.on('lt:bridge-log', (_event, msg) => logEvent(`bridge ${msg}`));

  // 0) 截图发送：不依赖 DESKTOP_PLATFORM 开关，始终可用
  const screenshotMod = softModule('./desktop/screenshot');
  if (screenshotMod && typeof screenshotMod.installScreenshot === 'function') {
    try {
      desktop.screenshot = screenshotMod.installScreenshot({ logEvent });
    } catch (err) {
      logEvent(`desktop.screenshot install failed: ${err && err.message}`);
    }
  }

  if (!config.DESKTOP_PLATFORM) {
    logEvent('desktop.platform disabled (LINGTONG_DESKTOP_PLATFORM=0)');
    return;
  }

  const ctx = desktopContext();

  // 1) 屏幕共享 / 通话窗口（先装：platform 的 callDisplayMediaCallback 要转给它）
  if (config.MEDIA_ENABLED) {
    const mediaMod = softModule('./desktop/media');
    if (mediaMod && typeof mediaMod.installMedia === 'function') {
      try {
        desktop.media = mediaMod.installMedia(ctx);
      } catch (err) {
        logEvent(`desktop.media install failed: ${err && err.message}`);
      }
    }
  }

  // 2) 平台通道（initialise / pickleKey / 设置 / 角标 / focusWindow）
  const platformMod = softModule('./desktop/platform-service');
  if (platformMod && typeof platformMod.installPlatform === 'function') {
    try {
      desktop.platform = platformMod.installPlatform({
        ipcMain,
        logEvent,
        store,
        elementUrl: config.ELEMENT_URL,
        getWindow: ctx.getWindow,
        media: desktop.media,
      });
    } catch (err) {
      logEvent(`desktop.platform install failed: ${err && err.message}`);
    }
  }

  // 3) 加密消息索引（matrix-seshat）
  if (config.SESHAT_ENABLED) {
    const seshatMod = softModule('./desktop/seshat-service');
    if (seshatMod && typeof seshatMod.installSeshat === 'function') {
      try {
        desktop.seshat = seshatMod.installSeshat(ctx);
      } catch (err) {
        logEvent(`desktop.seshat install failed: ${err && err.message}`);
      }
    }
  }

  // 4) 深链 + 单实例路由
  const deeplinkMod = softModule('./desktop/deeplink');
  if (deeplinkMod && typeof deeplinkMod.installDeepLink === 'function') {
    try {
      desktop.deeplink = deeplinkMod.installDeepLink({ ...ctx, platform: desktop.platform });
    } catch (err) {
      logEvent(`desktop.deeplink install failed: ${err && err.message}`);
    }
  }

  // 5) 开机自启
  const autostartMod = softModule('./desktop/autostart');
  if (autostartMod && typeof autostartMod.installAutoStart === 'function') {
    try {
      desktop.autostart = autostartMod.installAutoStart(ctx);
    } catch (err) {
      logEvent(`desktop.autostart install failed: ${err && err.message}`);
    }
  }
}

function createMainWindow() {
  main = createWindow({ store });

  registerWindowIpc({ getWindow: main.getWindow, onRequestQuit: () => main && main.requestQuit() });
  registerDragIpc({ getWindow: main.getWindow });

  // ---- 系统托盘 ----
  const showWindow = () => {
    const win = main && main.getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  };

  const openSettings = () => {
    const win = main && main.getWindow();
    if (!win) return;
    // Element 1.12 的用户设置动作名是 view_user_settings（'open_settings' 是更早的写法，派发了也没反应）
    const js = `(() => {
      try {
        if (window.mxDispatcher) { window.mxDispatcher.dispatch({ action: 'view_user_settings' }); return 'dispatched'; }
      } catch (e) { /* fallthrough */ }
      return 'noop';
    })()`;
    win.webContents
      .executeJavaScript(js, true)
      .then((r) => logEvent(`settings.open ${r}`))
      .catch((err) => logEvent(`settings.open failed ${err && err.message}`));
  };

  if (!tray) {
    tray = createTray({
      showWindow,
      openSettings,
      quit: () => main && main.requestQuit(),
    });
  }

  // 调试用：--shot=<png 路径>，加载完成后截图并退出（验收外壳外形时用）
  const shotArg = process.argv.find((a) => a.startsWith('--shot='));
  if (shotArg) {
    const out = shotArg.slice('--shot='.length);
    main.win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          // eslint-disable-next-line global-require
          const fs = require('fs');
          const img = await main.win.capturePage();
          fs.writeFileSync(out, img.toPNG());
          console.log('[shell] shot saved:', out);
        } catch (err) {
          console.error('[shell] shot failed:', err);
        }
        app.quit();
      }, 6000);
    });
  }

  // 调试用：环境变量 LT_LOGIN=用户名:密码，加载后自动登录，方便截“登录后的真实界面”
  if (process.env.LT_LOGIN) {
    const [u, p] = String(process.env.LT_LOGIN).split(':');
    main.win.webContents.once('did-finish-load', () => {
      const script = `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const setVal = (el, v) => {
          const d = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value');
          d.set.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        if (!location.hash.includes('/login')) { location.hash = '#/login'; await sleep(3000); }
        for (let i = 0; i < 24; i++) {
          const un = document.querySelector('input[name="username"], input[autocomplete="username"], input[type="text"]');
          const pw = document.querySelector('input[type="password"]');
          if (un && pw) {
            setVal(un, ${JSON.stringify(u)});
            setVal(pw, ${JSON.stringify(p)});
            await sleep(400);
            const btn = document.querySelector('button[type="submit"]') ||
              Array.from(document.querySelectorAll('button')).find((b) => /登录|Sign in|Log in/i.test(b.textContent || ''));
            if (!btn) return 'no-submit';
            btn.click();
            return 'submitted';
          }
          await sleep(500);
        }
        return 'no-form';
      })()`;
      setTimeout(async () => {
        try {
          const r = await main.win.webContents.executeJavaScript(script, true);
          console.log('[shell] demo-login:', r);
        } catch (err) {
          console.error('[shell] demo-login failed:', err && err.message);
        }
      }, 4000);
    });
  }

  // 调试用：LT_EVAL=<js 表达式>，加载 7s 后在页面里执行并打印结果（自动化点按/探针）
  if (process.env.LT_EVAL) {
    main.win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const r = await main.win.webContents.executeJavaScript(
            `(async () => { ${process.env.LT_EVAL} })()`,
            true,
          );
          console.log('[shell] eval:', typeof r === 'string' ? r : JSON.stringify(r));
        } catch (err) {
          console.error('[shell] eval failed:', err && err.message);
        }
      }, process.env.LT_EVAL_DELAY ? Number(process.env.LT_EVAL_DELAY) : 7000);
    });
  }

  // 调试用：LT_CMD=1 时轮询 evidence/cmd.txt，把其中 JS 在页面里执行，结果写到 cmd.out。
  // 用途：不重启进程就能切主题/最大化/点按后截图（验收壳外形）。
  if (process.env.LT_CMD) {
    const fs = require('fs');
    const path = require('path');
    const cmdFile = path.join(app.getAppPath(), 'evidence', 'cmd.txt');
    const outFile = path.join(app.getAppPath(), 'evidence', 'cmd.out');
    let last = '';
    setInterval(async () => {
      if (!main || !main.win || main.win.isDestroyed()) return;
      let raw = '';
      try {
        raw = fs.readFileSync(cmdFile, 'utf8').trim();
      } catch (_e) {
        return;
      }
      if (!raw || raw === last) return;
      last = raw;
      try {
        const r = await main.win.webContents.executeJavaScript(`(async () => { ${raw} })()`, true);
        fs.writeFileSync(outFile, typeof r === 'string' ? r : JSON.stringify(r));
      } catch (err) {
        fs.writeFileSync(outFile, 'ERR ' + (err && err.message));
      }
    }, 900);
  }

  if (theme) {
    try {
      theme.registerThemeIpc({
        getWindow: main.getWindow,
        getChromeController: () => (main ? main.chromeController : null),
      });
      const current = typeof theme.getCurrentTheme === 'function' ? theme.getCurrentTheme() : null;
      theme.applyThemeToWindow(main.win, current, main.chromeController);
      if (typeof theme.attachFallbackWatcher === 'function') {
        theme.attachFallbackWatcher(main.win);
      }
    } catch (err) {
      console.error('[shell] theme wiring failed:', err);
    }
  }
}

/**
 * 换皮后浏览器会继续吃旧缓存（Element 的静态资源曾经是 immutable，加上页面里的
 * Service Worker），结果 logo 换了自己这边还是一年前的橘色。
 * 这里记一个"品牌资源版本"，版本一变就把 HTTP 缓存 + SW + CacheStorage 清一遍；
 * localStorage / IndexedDB 不动，所以登录态和会话密钥不受影响。
 */
// v8：2026-12-09 「我的文件」入口兼容多 SpacePanel 场景，并加一次性诊断上报，
// 资源版本随 patch.js 一起递增。版本不递增时客户端不会清 HTTP 缓存 + Service Worker，
// 会继续吃旧 patch.js/my-files.js，表现为「升级了但界面没变化」。
const BRAND_ASSET_VERSION = 19;

async function clearStaleBrandCache() {
  try {
    const { session } = require('electron');
    const known = store.loadMeta ? store.loadMeta('brandAssetVersion') : null;
    if (String(known) === String(BRAND_ASSET_VERSION)) return;
    await session.defaultSession.clearCache();
    await session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] });
    if (store.saveMeta) store.saveMeta('brandAssetVersion', BRAND_ASSET_VERSION);
    logEvent(`brand.cache cleared -> v${BRAND_ASSET_VERSION}`);
  } catch (err) {
    logEvent(`brand.cache clear failed: ${err && err.message}`);
  }
}

// 单实例：第二次启动时聚焦已有窗口。
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (main && main.win && !main.win.isDestroyed()) {
      if (main.win.isMinimized()) main.win.restore();
      if (!main.win.isVisible()) main.win.show();
      main.win.focus();
    }
    // second-instance 的 argv 里带着 lingtong:// 链接：交给深链模块路由到房间/消息
    if (desktop.deeplink && typeof desktop.deeplink.handleArgv === 'function') {
      try {
        desktop.deeplink.handleArgv(Array.isArray(argv) ? argv : []);
      } catch (err) {
        logEvent(`deeplink.handleArgv failed: ${err && err.message}`);
      }
    }
  });

  app.whenReady().then(async () => {
    setupDownloadCache();
    setupDownloads();
    await clearStaleBrandCache();
    // 平台/索引/深链的 IPC 必须在窗口加载（preload 执行）之前就位
    setupDesktopPlatform();
    createMainWindow();
    // 冷启动带链接：启动参数里的 lingtong:// 也要路由一次
    if (desktop.deeplink && typeof desktop.deeplink.handleArgv === 'function') {
      try {
        desktop.deeplink.handleArgv(process.argv);
      } catch (err) {
        logEvent(`deeplink cold start failed: ${err && err.message}`);
      }
    }
    app.on('activate', () => {
      if (!main || main.win.isDestroyed()) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    // 索引库必须在进程退出前关掉，否则 SQLite 的 WAL 可能留下未合并的 .wal
    if (desktop.seshat && typeof desktop.seshat.close === 'function') {
      try {
        desktop.seshat.close();
      } catch (_err) {
        /* ignore */
      }
    }
    destroyTray();
  });
}
