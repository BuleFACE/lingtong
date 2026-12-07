'use strict';

/**
 * Element Shell —— 主题联动桥独立探针（tools/theme-probe）
 *
 * 不依赖 shell-core 的 index.js/window.js：本文件自己 new BrowserWindow、挂本桥的
 * preload 与 main/theme.js，用来在主窗口代码尚未就绪时独立验证：
 *   ① 运行时 dump Element 1.12.36 主题到底写在哪（DOM 属性 / 主题 stylesheet / 计算样式）；
 *   ② 双通道检测是否跟上 light↔dark 连续切换；
 *   ③ 真实 UI 采样色值；
 *   ④ 每次检测到的 themeState（含时间戳）落盘 JSONL。
 *
 * 外部编排（PowerShell）通过命令文件 tools/theme-probe/command.txt 驱动：
 *   dark | light | facts | quit
 * 探针每 300ms 读一次命令文件，执行后清空。
 *
 * 落盘文件（tools/theme-probe/）：
 *   theme-probe.jsonl   每次检测/应用/命令执行记录（时间戳 + themeState + 延迟）
 *   facts-*.json        某次 dump 的 DOM 事实快照
 *   sample-light.json / sample-dark.json  真实 UI 采样颜色
 */

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const theme = require('../../src/main/theme');

const ELEMENT_URL = process.env.ELEMENT_SHELL_URL || 'http://192.168.11.37:30180';
// 探针不保存任何测试口令；需要自动登录时由本机环境变量注入。
const TEST_USER = process.env.LT_TEST_USER || 'admin';
const TEST_PASS = process.env.LT_TEST_PASS || '';
const PRELOAD = path.join(__dirname, '..', '..', 'src', 'preload', 'index.js');
const COMMAND_FILE = path.join(__dirname, 'command.txt');
const LOG_FILE = path.join(__dirname, 'theme-probe.jsonl');
const SAMPLE_FILE = (kind) => path.join(__dirname, `sample-${kind}.json`);

let win = null;
let lastCommand = '';

// stdout/stderr 管道断开（EPIPE）会以异步 error 事件抛出，try/catch 接不住；
// 挂静默监听，且探针日志只落文件、不写 console，避免断管杀掉主进程。
if (process.stdout && typeof process.stdout.on === 'function') process.stdout.on('error', () => {});
if (process.stderr && typeof process.stderr.on === 'function') process.stderr.on('error', () => {});

let logBytes = 0;
function appendLog(record) {
  const line = JSON.stringify({ t: Date.now(), ...record });
  try {
    // 日志超过 2MB 先截断，避免长跑撑爆磁盘（C 盘余量有限）。
    if (logBytes > 2 * 1024 * 1024) {
      fs.writeFileSync(LOG_FILE, '');
      logBytes = 0;
    }
    fs.appendFileSync(LOG_FILE, line + '\n');
    logBytes += Buffer.byteLength(line) + 1;
  } catch (_e) { /* 日志落盘失败不影响主流程 */ }
}

const chromeRecorder = {
  setPalette(pal, state) {
    appendLog({ event: 'palette-applied', kind: state.kind, themeName: state.themeName, palette: pal, bg: state.bg, fg: state.fg });
  },
};

// ---------- 运行时事实采集（在页面主世界执行，Electron 注入，不受 script-src 'self' 限制） ----------

const DUMP_FACTS_EXPR = `(() => {
  const pick = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { tag: el.tagName, cls: el.className && el.className.toString().slice(0, 120), bg: cs.backgroundColor, color: cs.color, colorScheme: cs.colorScheme };
  };
  const links = Array.from(document.querySelectorAll('link[data-mx-theme]')).map((l) => ({
    theme: l.getAttribute('data-mx-theme'), title: l.title, disabled: l.disabled,
  }));
  const enabled = links.find((l) => !l.disabled) || null;
  const targets = {};
  ['.mx_TopBar', '.mx_RoomList', '.mx_RoomView_MessageList', '.mx_BaseAvatar', '.mx_LeftPanel', '.mx_RoomHeader'].forEach((sel) => {
    targets[sel] = pick(document.querySelector(sel));
  });
  const ls = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      ls[k] = (localStorage.getItem(k) || '').slice(0, 300);
    }
  } catch (e) { ls.__error = String(e); }
  const globals = Object.keys(window).filter((k) => /mx|matrix|element|theme/i.test(k)).slice(0, 60);
  return {
    url: location.href,
    html: {
      dataset: { ...document.documentElement.dataset },
      attrs: Array.from(document.documentElement.attributes).map((a) => [a.name, a.value]),
      className: document.documentElement.className,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
    },
    body: {
      dataset: { ...(document.body ? document.body.dataset : {}) },
      className: document.body ? document.body.className : '',
      colorScheme: document.body ? getComputedStyle(document.body).colorScheme : '',
      bg: document.body ? getComputedStyle(document.body).backgroundColor : '',
      fg: document.body ? getComputedStyle(document.body).color : '',
    },
    matrixchat: pick(document.getElementById('matrixchat')),
    themeLinks: links,
    enabledTheme: enabled ? enabled.theme : null,
    targets,
    localStorage: ls,
    globals,
  };
})()`;

/** 从真实 Element UI 采集调色板候选值（Compound 变量 + 真实布局容器 computed 颜色）。 */
const SAMPLE_PALETTE_EXPR = `(() => {
  const pick = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { sel, bg: cs.backgroundColor, color: cs.color };
  };
  const cs = getComputedStyle(document.body);
  const vars = {};
  ['--cpd-color-bg-canvas-default', '--cpd-color-bg-subtle-secondary', '--cpd-color-bg-subtle-primary', '--cpd-color-text-primary', '--cpd-color-text-secondary', '--cpd-color-icon-primary'].forEach((v) => { vars[v] = cs.getPropertyValue(v).trim(); });
  return {
    spacePanel: pick('.mx_SpacePanel'),
    leftPanel: pick('.mx_LeftPanel'),
    roomList: pick('.mx_RoomListPanel'),
    header: pick('header, .mx_RoomHeader'),
    bodyBg: cs.backgroundColor,
    bodyFg: cs.color,
    compoundVars: vars,
  };
})()`;

/** 路径 C：通过 Element 设置存储 API 切主题（真实 UI 路径的底层调用）。 */
const SET_SETTING_EXPR = `((mode) => {
  const ss = window.mxSettingsStore;
  const methods = ss ? Object.getOwnPropertyNames(ss).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(ss) || {})) : [];
  let storeOk = false;
  let err = null;
  try {
    if (ss && typeof ss.setValue === 'function') { ss.setValue('theme', mode); storeOk = true; }
    else err = 'setValue unavailable';
  } catch (e) { err = String(e); }
  const back = ss && ss.getValue ? ss.getValue('theme') : null;
  return { storeOk, err, back, methods };
})`;

const FLIPPED_CHECK_EXPR = `(() => {
  const link = document.querySelector('link[data-mx-theme]:not([disabled])');
  return {
    enabled: link ? link.getAttribute('data-mx-theme') : null,
    bodyClass: document.body ? document.body.className : '',
    colorScheme: document.body ? getComputedStyle(document.body).colorScheme : '',
  };
})()`;

/** 路径 A：直接切换主题 stylesheet 的 disabled 状态（与 Element ThemeWatcher 内部机制一致）。 */
const SET_THEME_LINK_EXPR = `((themeName) => {
  const links = Array.from(document.querySelectorAll('link[data-mx-theme]'));
  const dark = /dark/i.test(themeName);
  let hit = null;
  links.forEach((l) => {
    const on = (l.getAttribute('data-mx-theme') || '') === themeName;
    l.disabled = !on;
    if (on) hit = l.getAttribute('data-mx-theme');
  });
  // 与真实 ThemeWatcher 一致：同时切换 body 上的 Compound 主题类。
  if (document.body) {
    document.body.classList.toggle('cpd-theme-dark', dark);
    document.body.classList.toggle('cpd-theme-light', !dark);
  }
  return { hit, dark, links: links.map((l) => ({ theme: l.getAttribute('data-mx-theme'), disabled: l.disabled })) };
})`;

/** 检查 Element 内部设置存储 / Compound CSS 变量，用于裁决真实换肤路径。 */
const INSPECT_EXPR = `(() => {
  const out = {};
  const ss = window.mxSettingsStore;
  if (ss) {
    out.settingsKeys = Object.keys(ss);
    out.settingsProto = Object.getOwnPropertyNames(Object.getPrototypeOf(ss) || {});
    try { out.themeSetting = ss.getValue ? ss.getValue('theme') : null; } catch (e) { out.themeErr = String(e); }
    try { out.allSettings = ss.getAllSettings ? ss.getAllSettings() : null; } catch (e) { out.allSettingsErr = String(e); }
  }
  const peg = window.mxPlatformPeg;
  if (peg) out.pegProto = Object.getOwnPropertyNames(Object.getPrototypeOf(peg) || {});
  const cs = getComputedStyle(document.body);
  const vars = {};
  ['--cpd-color-bg-canvas-default', '--cpd-color-bg-subtle-secondary', '--cpd-color-bg-subtle-primary', '--cpd-color-bg-text-on-primary', '--cpd-color-text-primary', '--cpd-color-text-secondary', '--cpd-color-icon-primary'].forEach((v) => { vars[v] = cs.getPropertyValue(v).trim(); });
  out.compoundVars = vars;
  const inputs = Array.from(document.querySelectorAll('input')).map((i) => ({ type: i.type, placeholder: i.placeholder, name: i.name, id: i.id, autocomplete: i.autocomplete }));
  out.inputs = inputs;
  const buttons = Array.from(document.querySelectorAll('button')).map((b) => (b.textContent || '').trim()).filter(Boolean).slice(0, 20);
  out.buttons = buttons;
  const layout = Array.from(document.querySelectorAll('header, nav, aside, [class*="TopBar"], [class*="RoomList"], [class*="LeftPanel"], [class*="RoomHeader"], [class*="SideBar"], [class*="Panel"], [class*="Toolbar"]'))
    .slice(0, 40)
    .map((el) => { const cs = getComputedStyle(el); return { tag: el.tagName, cls: String(el.className).slice(0, 90), bg: cs.backgroundColor, color: cs.color }; });
  out.layout = layout;
  const chat = document.getElementById('matrixchat');
  out.matrixchatHtmlLen = chat ? chat.innerHTML.length : 0;
  out.bodyTextSnippet = (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 300);
  out.shadowHosts = Array.from(document.querySelectorAll('*')).filter((el) => el.shadowRoot).map((el) => el.tagName).slice(0, 20);
  return out;
})()`;

/** 路径 B：尝试直接写 body.dataset.theme（预期 Element 1.12.36 不读取，用于实测裁决）。 */
const SET_BODY_DATASET_EXPR = `((mode) => {
  document.body.dataset.theme = mode;
  document.documentElement.dataset.theme = mode;
  return { bodyTheme: document.body.dataset.theme, htmlTheme: document.documentElement.dataset.theme };
})`;

async function dumpFacts(label) {
  if (!win || win.isDestroyed()) return;
  let facts;
  try {
    facts = await win.webContents.executeJavaScript(DUMP_FACTS_EXPR);
  } catch (err) {
    appendLog({ event: 'facts-error', label, error: String(err && err.message ? err.message : err) });
    return;
  }
  const file = path.join(__dirname, `facts-${label}.json`);
  fs.writeFileSync(file, JSON.stringify(facts, null, 2));
  appendLog({ event: 'facts-dumped', label, file, enabledTheme: facts.enabledTheme, bodyBg: facts.body.bg, bodyFg: facts.body.fg, bodyClassName: facts.body.className, htmlDataset: facts.html.dataset, bodyDataset: facts.body.dataset, colorScheme: facts.body.colorScheme });
  return facts;
}

async function dumpInspect() {
  if (!win || win.isDestroyed()) return;
  let data;
  try {
    data = await win.webContents.executeJavaScript(INSPECT_EXPR);
  } catch (err) {
    appendLog({ event: 'inspect-error', error: String(err && err.message ? err.message : err) });
    return;
  }
  fs.writeFileSync(path.join(__dirname, 'facts-inspect.json'), JSON.stringify(data, null, 2));
  appendLog({ event: 'inspect-dumped', data });
}

/** 点击文案匹配的按钮（进入登录页）。 */
const CLICK_BUTTON_EXPR = `((text) => {
  const btns = Array.from(document.querySelectorAll('button, a, [role="button"]'));
  const hit = btns.find((b) => (b.textContent || '').trim().toLowerCase() === text.toLowerCase());
  if (hit) { hit.click(); return { clicked: text }; }
  return { clicked: null, available: btns.map((b) => (b.textContent || '').trim()).slice(0, 20) };
})`;

async function clickButton(text) {
  if (!win || win.isDestroyed()) return;
  const res = await win.webContents.executeJavaScript(`${CLICK_BUTTON_EXPR}(${JSON.stringify(text)})`);
  appendLog({ event: 'click-button', text, res });
}

/** 填写登录表单（React 受控输入用原生 setter 触发 input/change）。 */
const FILL_LOGIN_EXPR = `((user, pass) => {
  const inputs = Array.from(document.querySelectorAll('input'));
  const userInput = inputs.find((i) => i.type !== 'password' && i.type !== 'url');
  const passInput = inputs.find((i) => i.type === 'password');
  const setVal = (el, val) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  if (userInput) setVal(userInput, user);
  if (passInput) setVal(passInput, pass);
  return { inputs: inputs.map((i) => ({ type: i.type, placeholder: i.placeholder, name: i.name })), userSet: !!userInput, passSet: !!passInput };
})`;

async function login() {
  if (!win || win.isDestroyed()) return;
  if (!TEST_PASS) {
    appendLog({ event: 'login-skip', reason: 'LT_TEST_PASS not set' });
    return;
  }
  // 欢迎页先点 Sign in 进入登录表单。
  await win.webContents.executeJavaScript(`${CLICK_BUTTON_EXPR}("Sign in")`).catch(() => {});
  await new Promise((r) => setTimeout(r, 1200));
  const fill = await win.webContents.executeJavaScript(`${FILL_LOGIN_EXPR}(${JSON.stringify(TEST_USER)}, ${JSON.stringify(TEST_PASS)})`);
  appendLog({ event: 'login-fill', fill });
  await new Promise((r) => setTimeout(r, 500));
  await win.webContents.executeJavaScript(`${CLICK_BUTTON_EXPR}("Sign in")`).catch(() => {});
  await new Promise((r) => setTimeout(r, 4500));
  await dumpFacts('after-login');
  await dumpInspect();
}

/** 填写验证密码并提交（设备验证页）。 */
const FILL_PASS_EXPR = `((pass) => {
  const passInput = document.querySelector('input[type="password"]');
  if (!passInput) return { passSet: false };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(passInput, pass);
  passInput.dispatchEvent(new Event('input', { bubbles: true }));
  passInput.dispatchEvent(new Event('change', { bubbles: true }));
  const submit = document.querySelector('input[type="submit"], button[type="submit"]');
  if (submit) submit.click();
  return { passSet: true, submitted: !!submit };
})`;

async function unlock() {
  if (!win || win.isDestroyed()) return;
  if (!TEST_PASS) {
    appendLog({ event: 'unlock-skip', reason: 'LT_TEST_PASS not set' });
    return;
  }
  const res = await win.webContents.executeJavaScript(`${FILL_PASS_EXPR}(${JSON.stringify(TEST_PASS)})`);
  appendLog({ event: 'unlock-fill', res });
  await new Promise((r) => setTimeout(r, 4500));
  await dumpFacts('main-view');
  await dumpInspect();
}

async function switchTheme(mode) {
  if (!win || win.isDestroyed()) return;
  const linkTheme = mode === 'dark' ? 'Dark' : 'Light';
  const targetKind = mode === 'dark' ? 'dark' : 'light';

  // 路径 C（仅探测记录，不 await、不依赖）：Element 设置存储 API。本部署 theme 设置缺
  // level handler，setValue 会抛 "Setting theme does not have a handler for undefined"，
  // 且其 promise 不收敛，故自动流程不调用；真实下拉路径见 docs/THEME.md 裁决记录。
  appendLog({ event: 'setting-store', mode, note: 'setValue level handler unavailable; skipped in automated flow' });

  // 路径 A：切换主题 stylesheet + Compound 主题类（与真实 ThemeWatcher 落地 DOM 一致）。
  const domFlipAt = Date.now();
  await win.webContents.executeJavaScript(`${SET_THEME_LINK_EXPR}(${JSON.stringify(linkTheme)})`);

  // 等主进程缓存跟到目标主题（检测 + IPC + setTitleBarOverlay 全链路反应时间）。
  let reactionMs = null;
  for (let i = 0; i < 24; i += 1) {
    await new Promise((r) => setTimeout(r, 50));
    if (theme.getCurrentTheme().kind === targetKind) {
      reactionMs = Date.now() - domFlipAt;
      break;
    }
  }
  const after = await win.webContents.executeJavaScript(FLIPPED_CHECK_EXPR).catch(() => ({}));
  appendLog({ event: 'reaction', mode, reactionMs, after });

  await dumpFacts(mode);
  await samplePalette(mode);

  const latency = theme.getLatencyLog();
  fs.writeFileSync(path.join(__dirname, 'latency.json'), JSON.stringify(latency, null, 2));
  appendLog({ event: 'latency', reactionMs, log: latency.slice(-3) });
}

async function samplePalette(kind) {
  if (!win || win.isDestroyed()) return;
  const sample = await win.webContents.executeJavaScript(SAMPLE_PALETTE_EXPR);
  sample.kind = kind;
  sample.sampledAt = Date.now();
  fs.writeFileSync(SAMPLE_FILE(kind), JSON.stringify(sample, null, 2));
  appendLog({ event: 'palette-sampled', kind, sample });
}

async function runCommand(raw) {
  const rawCmd = String(raw || '').trim();
  const cmd = rawCmd.toLowerCase();
  if (!cmd || cmd === lastCommand) return;
  lastCommand = cmd;
  appendLog({ event: 'command', cmd: rawCmd });

  // 通用点击：click:<按钮文案>
  if (cmd.startsWith('click:')) {
    const text = rawCmd.slice(6).trim();
    await clickButton(text);
    await new Promise((r) => setTimeout(r, 1200));
    await dumpInspect();
    return;
  }

  if (cmd === 'overlay') {
    if (win && !win.isDestroyed()) {
      const diag = {
        titleBarStyle: win.getTitleBarStyle ? win.getTitleBarStyle() : 'n/a',
        frameless: win.isFrameless ? win.isFrameless() : 'n/a',
        titleBarOverlay: win.getTitleBarOverlay ? win.getTitleBarOverlay() : 'n/a',
        bounds: win.getBounds(),
      };
      fs.writeFileSync(path.join(__dirname, 'facts-overlay.json'), JSON.stringify(diag, null, 2));
      appendLog({ event: 'overlay-diag', diag });
    }
    return;
  }
  if (cmd === 'quit') {
    app.quit();
    return;
  }
  if (cmd === 'facts') {
    await dumpFacts('manual');
    return;
  }
  if (cmd === 'inspect') {
    await dumpInspect();
    return;
  }
  if (cmd === 'signin') {
    await clickButton('Sign in');
    await new Promise((r) => setTimeout(r, 1500));
    await dumpInspect();
    return;
  }
  if (cmd === 'login') {
    await login();
    return;
  }
  if (cmd === 'unlock') {
    await unlock();
    return;
  }
  if (cmd === 'theme:dark') {
    await switchTheme('dark');
    return;
  }
  if (cmd === 'theme:light') {
    await switchTheme('light');
    return;
  }
  if (cmd === 'focus' || cmd === 'place') {
    if (win && !win.isDestroyed()) {
      win.setAlwaysOnTop(true);
      win.moveTop();
      win.setBounds({ x: 60, y: 50, width: 1200, height: 780 });
      win.show();
      win.focus();
    }
    return;
  }
  if (cmd.startsWith('shot:')) {
    if (win && !win.isDestroyed()) {
      const name = rawCmd.slice(5).trim();
      const img = await win.webContents.capturePage();
      const out = path.join(__dirname, '..', '..', 'evidence', name);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, img.toPNG());
      appendLog({ event: 'capture-page', out });
    }
    return;
  }
  if (cmd === 'light' || cmd === 'dark') {
    // 路径 B：先试 dataset.theme（实测是否生效，结果写进 docs）。
    await win.webContents.executeJavaScript(SET_BODY_DATASET_EXPR, true).catch(() => {});
    // 路径 A：切换主题 stylesheet（真实换肤路径）。
    const linkTheme = cmd === 'dark' ? 'Dark' : 'Light';
    await win.webContents.executeJavaScript(`${SET_THEME_LINK_EXPR}(${JSON.stringify(linkTheme)})`);
    await new Promise((r) => setTimeout(r, 600));
    await dumpFacts(cmd);
    await samplePalette(cmd);
  }
}

function pollCommandFile() {
  try {
    if (fs.existsSync(COMMAND_FILE)) {
      const raw = fs.readFileSync(COMMAND_FILE, 'utf8');
      if (raw.trim()) {
        fs.writeFileSync(COMMAND_FILE, '');
        runCommand(raw).catch((e) => appendLog({ event: 'command-error', error: String(e) }));
      }
    }
  } catch (_e) { /* 命令文件暂缺忽略 */ }
}

// 独立 userData，避免与同机其它 Electron 实例（overlay-spike / 已装 Element）共享 profile 冲突。
app.setPath('userData', path.join(__dirname, 'userData'));

process.on('uncaughtException', (err) => {
  try { appendLog({ event: 'uncaught-exception', error: String(err && err.stack ? err.stack : err) }); } catch (_e) { /* ignore */ }
});
process.on('unhandledRejection', (err) => {
  try { appendLog({ event: 'unhandled-rejection', error: String(err) }); } catch (_e) { /* ignore */ }
});

// 内网 HTTP（非 localhost）属非安全上下文，crypto.randomUUID / subtle 不可用，
// Element 会话初始化会中断。本地把该源按安全源对待（仅本地开关，不改 VM/系统）。
app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', ELEMENT_URL);

app.whenReady().then(async () => {
  try {
    if (fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, '');
  } catch (_e) { /* 旧日志被占用时跳过截断 */ }

  // A/B 裁决用：ELEV_PROBE_TRANSPARENT=0 时关闭透明，对比 titleBarOverlay 按钮是否绘制。
  const transparent = process.env.ELEV_PROBE_TRANSPARENT !== '0';
  win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 720,
    minHeight: 480,
    frame: false,
    transparent,
    backgroundColor: transparent ? '#00000000' : '#ffffff',
    show: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.on('closed', () => appendLog({ event: 'window-closed' }));
  win.webContents.on('render-process-gone', (_e, details) => appendLog({ event: 'render-process-gone', details }));

  theme.registerThemeIpc({ getWindow: () => win, getChromeController: () => chromeRecorder });
  theme.attachFallbackWatcher(win);

  win.webContents.on('did-finish-load', async () => {
    appendLog({ event: 'did-finish-load', url: ELEMENT_URL });
    await new Promise((r) => setTimeout(r, 2500));
    try {
      await dumpFacts('initial');
    } catch (err) {
      appendLog({ event: 'facts-error', label: 'initial', error: String(err) });
    }
  });

  win.webContents.on('console-message', (_e, _level, message) => {
    const text = String(message || '');
    if (/theme|color|secure|crypto|randomUUID|version|error|warn|gone|session|welcome|home/i.test(text)) {
      appendLog({ event: 'page-console', message: text.slice(0, 200) });
    }
  });

  setInterval(pollCommandFile, 300);

  await win.loadURL(ELEMENT_URL);
});

// 探针是受控工具：窗口关闭不自动退出，保留主进程等待命令；仅 quit 命令退出。
app.on('window-all-closed', () => appendLog({ event: 'window-all-closed' }));
app.on('before-quit', () => appendLog({ event: 'before-quit' }));
app.on('quit', () => appendLog({ event: 'app-quit' }));
