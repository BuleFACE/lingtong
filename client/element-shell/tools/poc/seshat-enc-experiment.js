'use strict';

/**
 * 索引库加密对照实验（纯主进程，无窗口）。
 *
 * 目标：
 *  1. 验证带 passphrase 建库后写入/搜索仍命中（SQLCipher 后端）；
 *  2. 列出索引目录落盘文件清单；
 *  3. 用 node:sqlite 只读打开两类库：加密库应读不出明文表/body，明文库应能读出。
 *
 * 用法：
 *   & <repo>\node_modules\electron\dist\electron.exe tools\poc\seshat-enc-experiment.js
 */

const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const repoRoot = path.join(__dirname, '..', '..');
const wrapperDir = process.env.SESHAT_WRAPPER
  || path.join(repoRoot, 'resources', 'native', 'seshat');

const result = { trials: [], sqliteProbe: null };

function listDir(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).map((e) => {
    const p = path.join(dir, e.name);
    const size = e.isFile() ? fs.statSync(p).size : -1;
    return { name: e.name, dir: e.isDirectory(), size };
  });
}

/** 由 pickle key（base64 字符串）派生 SQLCipher passphrase：解 32 字节原始材料 → hex。 */
function derivePassphrase(pickleKeyB64) {
  const raw = Buffer.from(pickleKeyB64, 'base64');
  return raw.toString('hex');
}

async function trial(label, passphrase) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `seshat-enc-${label}-`));
  const mod = require(path.join(wrapperDir, 'index.js'));
  const config = { tokenizerMode: 'ngram', ngramMinSize: 2, ngramMaxSize: 4 };
  if (passphrase) config.passphrase = passphrase;

  const db = new mod.Seshat(dir, config);
  db.addEvent({
    event_id: `$${label}-1:localhost`,
    room_id: '!enc:localhost',
    sender: '@enc:localhost',
    type: 'm.room.message',
    origin_server_ts: Date.now(),
    content: { msgtype: 'm.text', body: '验收关键词 青花瓷 第1条' },
  }, { displayname: 'enc', avatar_url: null });
  await db.commit(true);
  db.reload();
  const search = await db.search({ search_term: '青花瓷', limit: 10 });
  const stats = await db.getStats();
  await db.shutdown();

  result.trials.push({
    label,
    passphraseUsed: !!passphrase,
    searchCount: search.count,
    hitEvent: (search.results[0] && search.results[0].result && search.results[0].result.event_id) || null,
    stats,
    files: listDir(dir),
    dir,
  });
  return dir;
}

function sqliteProbe(dir, label) {
  const files = fs.readdirSync(dir).filter((n) => /\.db$|\.sqlite/i.test(n));
  const probe = { label, filesTried: files, tables: null, body: null, error: null };
  if (!files.length) { probe.error = 'no sqlite db file in dir'; return probe; }
  const { DatabaseSync } = require('node:sqlite');
  for (const f of files) {
    const p = path.join(dir, f);
    try {
      const conn = new DatabaseSync(p, { readOnly: true });
      const rows = conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
      probe.tables = rows.map((r) => r.name);
      // 尝试读消息正文所在表（表名以实际库为准；这里全表扫字符串列）
      for (const t of probe.tables) {
        try {
          const cols = conn.prepare(`PRAGMA table_info(${t})`).all();
          const textCol = cols.map((c) => c.name).find((n) => /body|content|event/i.test(n));
          if (textCol) {
            const r = conn.prepare(`SELECT ${textCol} FROM ${t} LIMIT 1`).all();
            probe.body = JSON.stringify(r[0] || null);
          }
        } catch (_e) { /* 单表失败忽略 */ }
      }
      conn.close();
      break;
    } catch (err) {
      probe.error = `${f}: ${err.message}`;
    }
  }
  return probe;
}

(async () => {
  try {
    const b64 = crypto.randomBytes(32).toString('base64');
    const passphrase = derivePassphrase(b64);

    const plainDir = await trial('plain', null);
    const encDir = await trial('enc', passphrase);

    result.sqliteProbe = {
      plain: sqliteProbe(plainDir, 'plaintext-no-passphrase'),
      encrypted: sqliteProbe(encDir, 'encrypted-passphrase'),
    };
  } catch (err) {
    result.fatal = { message: err.message, stack: err.stack };
  } finally {
    console.log(JSON.stringify(result, null, 2));
    app.exit(0);
  }
})().catch((e) => { console.log(e.message); app.exit(0); });
