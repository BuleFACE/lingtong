'use strict';

/**
 * 壳体运行日志（排查"点某处窗口就跑掉/最小化"这类问题）。
 * 只记状态变化，不记内容；文件落在 userData 下，便携版即 <exe目录>/data/shell-events.log。
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

let filePath = null;

function resolvePath() {
  if (filePath) return filePath;
  try {
    filePath = path.join(app.getPath('userData'), 'shell-events.log');
  } catch (_err) {
    filePath = null;
  }
  return filePath;
}

function logEvent(msg) {
  const p = resolvePath();
  if (!p) return;
  try {
    fs.appendFileSync(p, `${new Date().toISOString()} ${msg}\n`);
  } catch (_err) {
    /* 日志失败不影响主流程 */
  }
}

module.exports = { logEvent };
