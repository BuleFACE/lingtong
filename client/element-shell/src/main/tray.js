'use strict';

/**
 * 系统托盘（最小化到托盘 / 右键菜单：设置、开机自启、最近会话、退出）
 *
 * 图标用 assets/tray-32.png（品牌蓝，由 令通品牌包/icons/render-icons.js 生成）。
 *
 * P1 改动（在原有行为之上追加，不改既有三项）：
 *  - 「开机自启」勾选项：checked 跟随 autostart 模块状态，点击写注册表并持久化；
 *  - 「最近会话」子菜单：最多 5 条，来源 platform.getLastBreadcrumbs()（roomId/initial），
 *    点击复用 deeplink.locate() 定位房间，不复制第二份定位实现。
 */

const fs = require('fs');
const path = require('path');
const { Tray, Menu, nativeImage } = require('electron');
const { logEvent } = require('./log');

// 软依赖：P1 模块缺失时托盘退回原有行为，不报错。
let deeplinkMod = null;
let autostartMod = null;
let platformMod = null;
try {
  // eslint-disable-next-line global-require
  deeplinkMod = require('./desktop/deeplink');
} catch (_err) {
  deeplinkMod = null;
}
try {
  // eslint-disable-next-line global-require
  autostartMod = require('./desktop/autostart');
} catch (_err) {
  autostartMod = null;
}
try {
  // eslint-disable-next-line global-require
  platformMod = require('./desktop/platform-service');
} catch (_err) {
  platformMod = null;
}

let tray = null;

function resolveIcon() {
  const dir = path.join(__dirname, '../../assets');
  const candidates = [path.join(dir, 'tray-32.png'), path.join(dir, 'tray-16.png'), path.join(dir, 'icon-256.png')];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function getAutoStartApi() {
  return autostartMod && typeof autostartMod.getAutoStart === 'function' ? autostartMod.getAutoStart() : null;
}

function getPlatformApi() {
  return platformMod && typeof platformMod.getPlatform === 'function' ? platformMod.getPlatform() : null;
}

function getDeeplinkApi() {
  return deeplinkMod && typeof deeplinkMod.getDeeplink === 'function' ? deeplinkMod.getDeeplink() : null;
}

function breadcrumbRoomId(c) {
  return (c && (c.roomId || c.room_id)) || null;
}

function breadcrumbLabel(c) {
  return (c && (c.initial || c.name)) || breadcrumbRoomId(c) || '未命名会话';
}

function breadcrumbEventId(c) {
  return (c && (c.eventId || c.event_id)) || null;
}

/**
 * @param {{showWindow: () => void, openSettings: () => void, quit: () => void}} deps
 */
function createTray({ showWindow, openSettings, quit }) {
  const iconPath = resolveIcon();
  if (!iconPath) {
    logEvent('tray.create skipped: icon missing');
    return null;
  }
  const image = nativeImage.createFromPath(iconPath);
  tray = new Tray(image);
  tray.setToolTip('令通');

  function buildTemplate() {
    const template = [];

    // 原有：打开设置（先把窗口拉出来，再派发 view_user_settings）
    template.push({
      label: '设置',
      click: () => {
        logEvent('tray.menu settings');
        showWindow();
        setTimeout(openSettings, 260);
      },
    });

    // P1：开机自启勾选
    const auto = getAutoStartApi();
    const autoEnabled = !!(auto && auto.isEnabled && auto.isEnabled());
    template.push({
      label: '开机自启',
      type: 'checkbox',
      checked: autoEnabled,
      click: (menuItem) => {
        logEvent(`tray.menu autostart -> ${menuItem.checked}`);
        if (auto && auto.setEnabled) auto.setEnabled(menuItem.checked);
        refreshMenu();
      },
    });

    // P1：最近会话（最多 5 条）
    const plat = getPlatformApi();
    const crumbs = plat && plat.getLastBreadcrumbs ? plat.getLastBreadcrumbs() : [];
    const recent = Array.isArray(crumbs) ? crumbs.slice(0, 5) : [];
    if (recent.length) {
      template.push({
        label: '最近会话',
        submenu: recent.map((c) => {
          const roomId = breadcrumbRoomId(c);
          const label = String(breadcrumbLabel(c));
          return {
            label,
            click: () => {
              logEvent(`tray.menu recent ${roomId}`);
              const dl = getDeeplinkApi();
              if (dl && typeof dl.locate === 'function') {
                dl.locate(roomId, breadcrumbEventId(c));
              } else {
                showWindow();
              }
            },
          };
        }),
      });
    } else {
      template.push({ label: '最近会话', enabled: false });
    }

    template.push({ type: 'separator' });

    // 原有：退出
    template.push({
      label: '退出',
      click: () => {
        logEvent('tray.menu quit');
        quit();
      },
    });

    return template;
  }

  function refreshMenu() {
    if (!tray) return;
    try {
      tray.setContextMenu(Menu.buildFromTemplate(buildTemplate()));
    } catch (err) {
      logEvent(`tray.menu rebuild failed: ${err && err.message}`);
    }
  }

  refreshMenu();

  // 右键弹出前重建一次：勾选状态/最近会话可能已变化
  tray.on('right-click', () => {
    refreshMenu();
  });
  tray.on('click', () => {
    logEvent('tray.click');
    showWindow();
  });
  tray.on('double-click', () => {
    showWindow();
  });
  logEvent('tray.create ok');
  return tray;
}

function destroyTray() {
  if (tray) {
    try {
      tray.destroy();
    } catch (_err) {
      /* ignore */
    }
    tray = null;
  }
}

module.exports = { createTray, destroyTray };
