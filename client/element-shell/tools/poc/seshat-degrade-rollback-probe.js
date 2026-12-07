'use strict';

/**
 * 降级 / 回滚路径探针（纯主进程，无窗口）。
 *
 * 用法：
 *   electron seshat-degrade-rollback-probe.js degrade  <userDataDir>
 *   electron seshat-degrade-rollback-probe.js rollback <userDataDir>
 *
 * degrade：注入 safeStorage 不可用桩，断言 supportsEventIndexing=false、
 *   initEventIndex 回 error（不退回明文库）。
 * rollback：config.SESHAT_ENCRYPT === false，断言可开明文库、搜索命中，
 *   node:sqlite 能读出 events 表行内容（明文对照证据），sidecar 标 encrypted:false。
 */

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const mode = process.argv[2];
const userDataDir = process.argv[3];
const REPO_ROOT = path.join(__dirname, '..', '..');
const servicePath = path.join(REPO_ROOT, 'src', 'main', 'desktop', 'seshat-service.js');

const result = { mode, userDataDir, ok: false, steps: [], replies: [], probes: {}, error: null };

function step(name, fn) {
  try { fn(); result.steps.push({ name, ok: true }); }
  catch (err) { result.steps.push({ name, ok: false, error: err.message }); throw err; }
}

const EVENT = {
  event_id: '$rb-001:localhost',
  room_id: '!rb:localhost',
  sender: '@rb:localhost',
  type: 'm.room.message',
  origin_server_ts: Date.now(),
  content: { msgtype: 'm.text', body: '验收关键词 青花瓷 第1条' },
};

async function main() {
  let r;
  try {
    await app.whenReady();
    const { installSeshat } = require(servicePath);
    const logs = [];
    let handler = null;

    const fakeApp = {
      getPath: (n) => (n === 'userData' ? userDataDir : require('os').tmpdir()),
      getAppPath: () => REPO_ROOT,
    };

    const ctx = {
      ipcMain: { on: (_ch, cb) => { handler = cb; } },
      logEvent: (m) => logs.push(m),
      app: fakeApp,
      config: { SESHAT_ENABLED: true, SESHAT_ENCRYPT: mode !== 'rollback' },
    };
    if (mode === 'degrade') {
      ctx.safeStorage = {
        isEncryptionAvailable: () => false,
        encryptString: () => { throw new Error('unavailable'); },
        decryptString: () => { throw new Error('unavailable'); },
      };
    }

    const svc = installSeshat(ctx);

    function call(name, args) {
      return new Promise((resolve) => {
        const id = result.replies.length + 1;
        const sender = { send: (_ch, payload) => { result.replies.push(payload); resolve(payload); } };
        handler({ sender }, { id, name, args });
      });
    }

    if (mode === 'degrade') {
      r = await call('supportsEventIndexing', []);
      step('supportsEventIndexing=false when safeStorage unavailable', () => {
        if (r.reply !== false) throw new Error('reply=' + JSON.stringify(r));
      });
      r = await call('initEventIndex', ['@rb:localhost', 'DEVRB', 'ngram']);
      step('initEventIndex refused with error (no plaintext fallback)', () => {
        if (!r.error) throw new Error('expected error reply, got ' + JSON.stringify(r));
        if (!/safeStorage|pickle/i.test(r.error.message)) throw new Error('unexpected error: ' + r.error.message);
      });
      result.initError = r.error.message;
      result.stats = svc.stats();
    } else {
      r = await call('supportsEventIndexing', []);
      step('supportsEventIndexing=true (rollback plaintext)', () => {
        if (r.reply !== true) throw new Error('reply=' + JSON.stringify(r));
      });
      r = await call('initEventIndex', ['@rb:localhost', 'DEVRB', 'ngram']);
      step('init plaintext store', () => { if (r.error) throw new Error(r.error.message); });
      await call('addEventToIndex', [EVENT, { displayname: 'rb', avatar_url: null }]);
      await call('commitLiveEvents', []);
      r = await call('searchEventIndex', ['青花瓷', '!rb:localhost', 10]);
      step('search hit in plaintext store', () => {
        if (r.error) throw new Error(r.error.message);
        if (!r.reply || r.reply.count < 1) throw new Error('count=' + JSON.stringify(r.reply));
      });
      result.searchReply = r.reply;

      const base = path.join(userDataDir, 'seshat', '_rb_localhost');
      const dirName = fs.readdirSync(base)[0];
      const dir = path.join(base, dirName);
      result.indexDir = dir;

      const { DatabaseSync } = require('node:sqlite');
      const probe = { opened: false, tables: null, rawRow: null, bodyVisible: null, error: null };
      try {
        const conn = new DatabaseSync(path.join(dir, 'events.db'), { readOnly: true });
        probe.opened = true;
        probe.tables = conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((x) => x.name);
        const row = conn.prepare('SELECT * FROM events LIMIT 1').get();
        probe.rawRow = row;
        const text = JSON.stringify(row || {});
        probe.bodyVisible = text.includes('青花瓷');
        conn.close();
      } catch (err) { probe.error = err.message; }
      result.probes.plaintextDb = probe;

      result.sidecar = JSON.parse(fs.readFileSync(path.join(dir, '.lt-index-meta.json'), 'utf8'));
      result.stats = svc.stats();
      await call('closeEventIndex', []);
    }

    result.logs = logs;
    result.ok = true;
  } catch (err) {
    result.ok = false;
    result.error = { message: err.message, stack: err.stack };
  } finally {
    console.log(JSON.stringify(result, null, 2));
    app.exit(0);
  }
}

main().catch((e) => { console.log(JSON.stringify({ ok: false, error: e.message })); app.exit(0); });
