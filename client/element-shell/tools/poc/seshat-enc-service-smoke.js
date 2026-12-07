'use strict';

/**
 * 索引加密服务冒烟（双进程阶段式，对齐生产「登录会话打开 / 重启后重开」时序）。
 *
 * 用法（在壳的 Electron 运行时里执行）：
 *   electron seshat-enc-service-smoke.js write   <userDataDir>
 *   electron seshat-enc-service-smoke.js reopen  <userDataDir> [seedLegacy=1]
 *
 * 阶段 A（write）：装配服务 → 打开加密索引 → 写入 → commit → 搜索命中 →
 *   node:sqlite 只读探测 events.db（应读不出明文表/正文）→ 落 sidecar 元数据 → 关闭。
 * 阶段 B（reopen）：新进程同 userData 重开索引；seedLegacy=1 时先在旧版明文布局
 *   目录（无方案后缀）放一段明文，验证迁移识别（migratedFrom=plaintext-v0）与
 *   best-effort 清理；重开后搜索仍命中。
 *
 * stdout 末行为一行 JSON 结果。
 */

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const mode = process.argv[2];
const userDataDir = process.argv[3];
const seedLegacy = process.argv[4] === '1';

const REPO_ROOT = path.join(__dirname, '..', '..');
const servicePath = path.join(REPO_ROOT, 'src', 'main', 'desktop', 'seshat-service.js');

const result = { mode, userDataDir, ok: false, steps: [], replies: [], probes: {}, error: null };

function step(name, fn) {
  try {
    fn();
    result.steps.push({ name, ok: true });
  } catch (err) {
    result.steps.push({ name, ok: false, error: err.message });
    throw err;
  }
}

const EVENT = {
  event_id: '$enc-smoke-001:localhost',
  room_id: '!enc-smoke:localhost',
  sender: '@zhasan:localhost',
  type: 'm.room.message',
  origin_server_ts: Date.now(),
  content: { msgtype: 'm.text', body: '验收关键词 青花瓷 第1条' },
};

function schemeDir(userData) {
  const base = path.join(userData, 'seshat', '_zhasan_localhost');
  if (!fs.existsSync(base)) return null;
  const name = fs.readdirSync(base).find((n) => n.includes('.lt-seshat-v1'));
  return name ? path.join(base, name) : null;
}

function legacyDir(userData) {
  return path.join(userData, 'seshat', '_zhasan_localhost', 'DEVSMOKE');
}

async function main() {
  let r;
  try {
    await app.whenReady();

    const { installSeshat } = require(servicePath);
    const logs = [];
    let handler = null;

    const fakeApp = {
      getPath: (name) => (name === 'userData' ? userDataDir : require('os').tmpdir()),
      getAppPath: () => REPO_ROOT,
    };

    const svc = installSeshat({
      ipcMain: { on: (_ch, cb) => { handler = cb; } },
      logEvent: (m) => logs.push(m),
      app: fakeApp,
      config: { SESHAT_ENABLED: true, SESHAT_ENCRYPT: true },
    });

    function call(name, args) {
      return new Promise((resolve) => {
        const id = result.replies.length + 1;
        const sender = {
          send: (_channel, payload) => {
            result.replies.push(payload);
            resolve(payload);
          },
        };
        handler({ sender }, { id, name, args });
      });
    }

    const { DatabaseSync } = require('node:sqlite');

    if (mode === 'write') {
      step('service.available=true', () => {
        if (svc.available !== true) throw new Error('available=' + svc.available);
      });

      let r = await call('supportsEventIndexing', []);
      step('supportsEventIndexing=true', () => {
        if (r.reply !== true) throw new Error('reply=' + JSON.stringify(r));
      });

      r = await call('initEventIndex', ['@zhasan:localhost', 'DEVSMOKE', 'ngram']);
      step('initEventIndex encrypted', () => {
        if (r.error) throw new Error(r.error.message);
      });

      await call('addEventToIndex', [EVENT, { displayname: 'zhasan', avatar_url: null }]);
      await call('commitLiveEvents', []);
      step('add+commit', () => {});

      r = await call('searchEventIndex', ['青花瓷', '!enc-smoke:localhost', 10]);
      step('search hit', () => {
        if (r.error) throw new Error(r.error.message);
        if (!r.reply || r.reply.count < 1) throw new Error('count=' + JSON.stringify(r.reply));
      });
      result.searchReply = r.reply;

      const dir = schemeDir(userDataDir);
      result.indexDir = dir;
      const probe = { opened: false, tables: null, body: null, error: null };
      try {
        const conn = new DatabaseSync(path.join(dir, 'events.db'), { readOnly: true });
        probe.opened = true;
        probe.tables = conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((x) => x.name);
        try {
          probe.body = conn.prepare('SELECT source FROM events LIMIT 1').get();
        } catch (e2) { probe.body = 'query failed: ' + e2.message; }
        conn.close();
      } catch (err) {
        probe.error = err.message;
      }
      result.probes.encryptedDb = probe;

      result.sidecar = JSON.parse(fs.readFileSync(path.join(dir, '.lt-index-meta.json'), 'utf8'));
      await call('closeEventIndex', []);
      result.stats = svc.stats();
    } else if (mode === 'reopen') {
      // 阶段 B：可选先播种旧版明文布局目录，模拟升级前遗留明文库。
      if (seedLegacy) {
        const oldDir = legacyDir(userDataDir);
        fs.mkdirSync(oldDir, { recursive: true });
        fs.writeFileSync(path.join(oldDir, 'events.db'), 'PLAINTEXT-LEGACY 验收关键词 青花瓷 第1条', 'utf8');
        result.legacySeeded = true;
      }

      const beforeLegacyExists = fs.existsSync(legacyDir(userDataDir));
      result.legacyBeforeInit = beforeLegacyExists;

      const r0 = await call('initEventIndex', ['@zhasan:localhost', 'DEVSMOKE', 'ngram']);
      step('reopen init', () => {
        if (r0.error) throw new Error(r0.error.message);
      });
      result.initReply = r0.reply;
      result.migrated = svc.stats().migratedFrom;

      r = await call('searchEventIndex', ['青花瓷', '!enc-smoke:localhost', 10]);
      step('search hit after reopen', () => {
        if (r.error) throw new Error(r.error.message);
        if (!r.reply || r.reply.count < 1) throw new Error('count=' + JSON.stringify(r.reply));
      });
      result.searchReply = r.reply;

      const dir = schemeDir(userDataDir);
      result.indexDir = dir;
      const probe = { opened: false, tables: null, error: null };
      try {
        const conn = new DatabaseSync(path.join(dir, 'events.db'), { readOnly: true });
        probe.opened = true;
        probe.tables = conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((x) => x.name);
        conn.close();
      } catch (err) {
        probe.error = err.message;
      }
      result.probes.reopenedDb = probe;

      result.legacyAfterInit = fs.existsSync(legacyDir(userDataDir));
      if (result.legacyAfterInit) {
        result.legacyRemaining = fs.readdirSync(legacyDir(userDataDir));
      }
      result.sidecar = JSON.parse(fs.readFileSync(path.join(dir, '.lt-index-meta.json'), 'utf8'));
      await call('closeEventIndex', []);
      result.stats = svc.stats();
    } else {
      throw new Error('unknown mode: ' + mode);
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

main().catch((e) => {
  console.log(JSON.stringify({ ok: false, error: e.message }));
  app.exit(0);
});
