/**
 * overlay-spike - shell core minimal experiment bench (shell-core owned)
 *
 * Env vars:
 *   SPIKE_VARIANT  A | B | C
 *     A: transparent + opaque overlay color (baseline)
 *     B: transparent + overlay color with alpha (#00000000), tests top-right notch
 *     C: 12px body margin + CSS box-shadow to compensate lost DWM shadow
 *   SPIKE_CLIP     html | body | root  rounded-corner clip method
 *   SPIKE_URL      override load URL (default local fixture)
 *   SPIKE_TRANSPARENT '0' disables transparent
 *   SPIKE_FRAME      '1' keeps native frame
 *   SPIKE_MINIMAL    '1' docs-style minimal window (bisect which option hid buttons)
 *
 * Launch as an app dir (do not pass a .js file directly or the builtin
 * electron module is not injected):
 *   node_modules\electron\dist\electron.exe tools\overlay-spike\app
 */
'use strict';

const path = require('path');
const fs = require('fs');
const electron = require('electron');
const { app, BrowserWindow } = electron;

if (process.env.SPIKE_WCO_FLAG === '1') {
  app.commandLine.appendSwitch('enable-features', 'WindowControlsOverlay');
}

const VARIANT = process.env.SPIKE_VARIANT || 'A';
const CLIP = process.env.SPIKE_CLIP || 'html';
const URL_OVERRIDE = process.env.SPIKE_URL || '';
const TRANSPARENT = process.env.SPIKE_TRANSPARENT !== '0';
const FRAME = process.env.SPIKE_FRAME === '1';
const MINIMAL = process.env.SPIKE_MINIMAL === '1';

const RADIUS = 12;
const TOPBAR_H = 40;
const MARGIN = 12;

console.log('[spike] electron module:', typeof electron, 'app:', typeof (app && app.whenReady));
console.log('[spike] versions:', JSON.stringify({ electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }));

function resolveIcon() {
  const p = path.join(__dirname, '../../../assets/icon.ico');
  return fs.existsSync(p) ? p : undefined;
}

function overlayFor(variant) {
  switch (variant) {
    case 'B':
      // Key experiment: alpha transparent overlay, check whether accepted.
      return { color: '#00000000', symbolColor: '#ffffff', height: TOPBAR_H };
    case 'C':
      return { color: '#2a2b2f', symbolColor: '#ffffff', height: TOPBAR_H };
    case 'A':
    default:
      return { color: '#2a2b2f', symbolColor: '#ffffff', height: TOPBAR_H };
  }
}

function clipCss(method) {
  switch (method) {
    case 'body':
      return `body{overflow:hidden !important; border-radius:${RADIUS}px !important;}`;
    case 'root':
      return `#root{border-radius:${RADIUS}px !important; overflow:hidden !important;}`;
    case 'html':
    default:
      return `html{clip-path: inset(0 round ${RADIUS}px) !important;}`;
  }
}

function variantCss(variant) {
  if (variant !== 'C') return '';
  return [
    `body{margin:${MARGIN}px !important;}`,
    `body{box-shadow:0 14px 36px rgba(0,0,0,.35) !important; border-radius:${RADIUS}px !important;}`,
  ].join('\n');
}

function createWindow() {
  try {
    fs.writeFileSync(path.join(__dirname, '../spike.pid'), String(process.pid));
  } catch (_) { /* best effort */ }

  const ovlColor = process.env.SPIKE_OVL_COLOR || '#ff0000';
  const titleStyle = process.env.SPIKE_TITLE || 'hidden';
  const ovl = process.env.SPIKE_OVL_BOOL === '1'
    ? true
    : { color: ovlColor, symbolColor: '#ffffff', height: 40 };
  const options = MINIMAL
    ? {
        width: 1000,
        height: 680,
        titleBarStyle: titleStyle,
        titleBarOverlay: ovl,
      }
    : {
        width: 1000,
        height: 680,
        minWidth: 720,
        minHeight: 480,
        frame: FRAME,
        transparent: TRANSPARENT,
        backgroundColor: TRANSPARENT ? '#00000000' : '#2a2b2f',
        titleBarStyle: 'hidden',
        titleBarOverlay: overlayFor(VARIANT),
        show: false,
        resizable: true,
        thickFrame: true,
        icon: resolveIcon(),
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
        },
      };

  const win = new BrowserWindow(options);
  win.setTitle('shell spike');
  win.setPosition(180, 120);

  const BLANK_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent('<html><body style="margin:0;background:#ffffff;height:100%"></body></html>');
  const target = process.env.SPIKE_BLANK === '1' ? BLANK_URL : (URL_OVERRIDE || path.join(__dirname, '../fixture.html'));
  if (/^https?:/.test(target)) {
    win.loadURL(target);
  } else {
    win.loadFile(target);
  }

  win.webContents.on('dom-ready', () => {
    win.webContents.insertCSS(clipCss(CLIP));
    const extra = variantCss(VARIANT);
    if (extra) win.webContents.insertCSS(extra);
  });

  win.once('ready-to-show', () => {
    win.show();
    win.focus();
    win.setAlwaysOnTop(true, 'screen');
    if (options.titleBarOverlay && options.titleBarOverlay !== true) {
      try { win.setTitleBarOverlay(options.titleBarOverlay); } catch (_) {}
    }
  });

  win.webContents.on('did-finish-load', () => {
    console.log(`[spike] variant=${VARIANT} clip=${CLIP} minimal=${MINIMAL} url=${target}`);
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
