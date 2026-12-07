'use strict';

/**
 * @deprecated 本脚本为 P0 第一阶段旧 API 探针，已被
 * `seshat-enc-service-smoke.js`（双阶段 write/reopen，含加密与迁移验证）取代，
 * 不再随新服务契约维护；复现请跑新探针。
 *
 * seshat-service 冒烟测试（纯主进程，无窗口）。
 * 用桩 ipcMain / app / logEvent 装配 installSeshat，直接驱动 'seshat' 通道分发，
 * 验证：available 判定、init/add/commit/search 回环、deleteEventIndex、close、stats。
 * 结束打一行 JSON 到 stdout，随后 app.exit(0)。
 */

const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const repoRoot = path.join(__dirname, '..', '..');
const servicePath = path.join(repoRoot, 'src', 'main', 'desktop', 'seshat-service.js');

const result = { ok: false, steps: [], replies: [], error: null, stats: null };

function step(name, fn) {
  try {
    fn();
    result.steps.push({ name, ok: true });
  } catch (err) {
    result.steps.push({ name, ok: false, error: err.message });
    throw err;
  }
}

async function main() {
  try {
    const { installSeshat } = require(servicePath);

    const tmpUser = fs.mkdtempSync(path.join(os.tmpdir(), 'seshat-svc-'));
    let handler = null;
    const replies = result.replies;
    const logs = [];

    const fakeApp = {
      getPath: (name) => (name === 'userData' ? tmpUser : os.tmpdir()),
      getAppPath: () => repoRoot,
    };
    const fakeIpc = {
      on: (_channel, cb) => { handler = cb; },
    };

    const svc = installSeshat({
      ipcMain: fakeIpc,
      logEvent: (m) => logs.push(m),
      app: fakeApp,
      config: { SESHAT_ENABLED: true },
    });

    step('available=true', () => {
      if (svc.available !== true) throw new Error('svc.available=' + svc.available);
    });
    if (typeof handler !== 'function') throw new Error('ipcMain.on not captured');

    function call(name, args) {
      return new Promise((resolve) => {
        const id = replies.length + 1;
        const sender = {
          send: (_channel, payload) => {
            replies.push(payload);
            resolve(payload);
          },
        };
        handler({ sender }, { id, name, args });
      });
    }

    let r = await call('supportsEventIndexing', []);
    step('supportsEventIndexing=true', () => {
      if (r.reply !== true) throw new Error('reply=' + JSON.stringify(r));
    });

    r = await call('initEventIndex', ['@smoke:localhost', 'DEVSMOKE', 'ngram']);
    step('initEventIndex', () => {
      if (r.error) throw new Error(r.error.message);
    });

    const event = {
      event_id: '$smoke-001:localhost',
      room_id: '!smoke:localhost',
      sender: '@smoke:localhost',
      type: 'm.room.message',
      origin_server_ts: Date.now(),
      content: { msgtype: 'm.text', body: '冒烟测试熊猫词' },
    };
    await call('addEventToIndex', [event, { displayname: '冒烟', avatar_url: null }]);
    step('addEventToIndex', () => {});

    await call('commitLiveEvents', []);
    step('commitLiveEvents', () => {});

    r = await call('searchEventIndex', ['熊猫', '!smoke:localhost', 10]);
    step('searchEventIndex hit', () => {
      if (r.error) throw new Error(r.error.message);
      if (!r.reply || r.reply.count < 1) throw new Error('count=' + JSON.stringify(r.reply));
    });
    result.searchReply = r.reply;

    r = await call('isEventIndexEmpty', []);
    step('isEventIndexEmpty=false', () => {
      if (r.reply !== false) throw new Error('reply=' + JSON.stringify(r.reply));
    });

    r = await call('getUserVersion', []);
    step('getUserVersion number', () => {
      if (typeof r.reply !== 'number') throw new Error('reply=' + JSON.stringify(r.reply));
    });

    r = await call('getStats', []);
    step('getStats', () => {
      if (r.error) throw new Error(r.error.message);
    });
    result.stats = r.reply;

    // 未知方法名必须回 error，不冒泡
    r = await call('noSuchMethod', []);
    step('unknown method -> error reply', () => {
      if (!r.error) throw new Error('expected error reply');
    });

    await call('deleteEventIndex', []);
    step('deleteEventIndex', () => {});

    svc.close();
    step('svc.close', () => {});

    result.stats = svc.stats();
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

main().catch((err) => {
  console.log(JSON.stringify({ ok: false, error: { message: err.message } }, null, 2));
  app.exit(0);
});
