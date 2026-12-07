'use strict';

/**
 * Element Shell —— 本地状态持久化（shell-core 所有权）。
 *
 * 约束（CONTRACT 硬约束）：不引入 electron-store 等额外依赖；只用 fs 写 JSON。
 *
 * 便携模式判定（任务要求）：
 *   - exe 同级目录存在 `portable.marker`；或
 *   - 运行 exe 名不是 `electron.exe`（打包后为 ElementShell.exe 之类）。
 * 满足任一即视为便携安装：userData 重定向到 `<exe目录>/data`，整个目录可整体拷走。
 * 开发态 exe 是 node_modules/electron/dist/electron.exe，走默认 userData。
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const STATE_FILE = 'window-state.json';

let initialized = false;
let saveTimer = null;

/**
 * 显式数据目录（优先级最高）：`--user-data-dir=<dir>` / `--user-data-dir <dir>` / 环境变量 LINGTONG_DATA_DIR。
 *
 * 为什么需要：便携包会把 userData 固定到 exe 同级 `data/`，导致启动参数 `--user-data-dir` 失效，
 * 验收、多实例隔离、运维指定数据盘都没法用。这里让显式指定优先于便携默认，便携行为本身不变。
 * 显式目录必须是绝对路径；相对路径按当前工作目录解析，解析失败则忽略并回落便携/默认逻辑。
 */
function explicitDataDir() {
  try {
    const argv = process.argv || [];
    for (let i = 0; i < argv.length; i += 1) {
      const arg = String(argv[i]);
      if (arg === '--user-data-dir') {
        const next = argv[i + 1];
        if (next && !String(next).startsWith('--')) return String(next);
      } else if (arg.startsWith('--user-data-dir=')) {
        const value = arg.slice('--user-data-dir='.length);
        if (value) return value;
      }
    }
    const envDir = process.env.LINGTONG_DATA_DIR;
    if (envDir && String(envDir).trim()) return String(envDir).trim();
  } catch (_err) {
    /* 忽略，回落默认逻辑 */
  }
  return null;
}

function isPortable() {
  const exeDir = path.dirname(app.getPath('exe'));
  const marker = path.join(exeDir, 'portable.marker');
  const exeName = path.basename(app.getPath('exe')).toLowerCase();
  try {
    return fs.existsSync(marker) || exeName !== 'electron.exe';
  } catch (_err) {
    return false;
  }
}

/**
 * 配置 userData 路径。必须在 app.whenReady() 之前调用一次。
 * @returns {{ portable: boolean, userData: string }}
 */
function setupUserData() {
  if (initialized) {
    return { portable: isPortable(), userData: app.getPath('userData') };
  }
  initialized = true;

  // 1) 显式指定优先：--user-data-dir / LINGTONG_DATA_DIR
  const explicit = explicitDataDir();
  if (explicit) {
    try {
      const dir = path.resolve(explicit);
      fs.mkdirSync(dir, { recursive: true });
      app.setPath('userData', dir);
      console.log('[store] userData = ' + dir + ' (explicit override)');
      return { portable: isPortable(), userData: dir };
    } catch (err) {
      console.error('[store] explicit userData failed, fall back:', err);
    }
  }

  // 2) 便携模式：exe 同级 data/
  let portable = false;
  try {
    portable = isPortable();
    if (portable) {
      const dataDir = path.join(path.dirname(app.getPath('exe')), 'data');
      fs.mkdirSync(dataDir, { recursive: true });
      app.setPath('userData', dataDir);
    }
  } catch (err) {
    console.error('[store] setupUserData failed, fall back to default userData:', err);
  }
  return { portable, userData: app.getPath('userData') };
}

function statePath() {
  return path.join(app.getPath('userData'), STATE_FILE);
}

/**
 * 读取上次窗口状态。文件缺失/损坏时返回 null，由调用方用默认几何兜底。
 * @returns {{x:number,y:number,width:number,height:number,maximized:boolean}|null}
 */
function loadState() {
  try {
    const raw = fs.readFileSync(statePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const width = Number(parsed.width);
    const height = Number(parsed.height);
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    return {
      x: Number.isFinite(parsed.x) ? Number(parsed.x) : undefined,
      y: Number.isFinite(parsed.y) ? Number(parsed.y) : undefined,
      width,
      height,
      maximized: parsed.maximized === true,
    };
  } catch (_err) {
    return null;
  }
}

/**
 * 防抖落盘窗口状态。移动/缩放过程中高频触发，300ms 内合并一次写。
 * @param {{x:number,y:number,width:number,height:number,maximized:boolean}} state
 */
function saveState(state) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(app.getPath('userData'), { recursive: true });
      fs.writeFileSync(statePath(), JSON.stringify(state, null, 2), 'utf8');
    } catch (err) {
      console.error('[store] saveState failed:', err);
    }
  }, 300);
}

const META_FILE = 'shell-meta.json';

function metaPath() {
  return path.join(app.getPath('userData'), META_FILE);
}

/** 读一个杂项键（版本戳之类），读不到返回 null。 */
function loadMeta(key) {
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed[key] : null;
  } catch (_err) {
    return null;
  }
}

/** 写一个杂项键。 */
function saveMeta(key, value) {
  try {
    let parsed = {};
    try {
      parsed = JSON.parse(fs.readFileSync(metaPath(), 'utf8')) || {};
    } catch (_err) {
      parsed = {};
    }
    parsed[key] = value;
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(metaPath(), JSON.stringify(parsed, null, 2), 'utf8');
  } catch (err) {
    console.error('[store] saveMeta failed:', err);
  }
}

module.exports = { setupUserData, loadState, saveState, isPortable, loadMeta, saveMeta };
