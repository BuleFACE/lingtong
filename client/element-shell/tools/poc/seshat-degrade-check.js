'use strict';

/**
 * @deprecated native 缺失降级分支已并入 `seshat-degrade-rollback-probe.js`；
 * 本脚本为第一阶段遗留，不再随新服务契约维护。
 *
 * 降级路径检查（纯主进程，无窗口）：native 资源缺失/加载失败时，
 * installSeshat 不得抛异常，supportsEventIndexing 回 false。
 * 结束打一行 JSON，app.exit(0)。
 */

const { app } = require('electron');
const path = require('path');

const repoRoot = path.join(__dirname, '..', '..');
const servicePath = path.join(repoRoot, 'src', 'main', 'desktop', 'seshat-service.js');

const result = { ok: false, replies: [], error: null };

async function main() {
  try {
    const { installSeshat } = require(servicePath);
    let handler = null;
    const svc = installSeshat({
      ipcMain: { on: (_ch, cb) => { handler = cb; } },
      logEvent: () => {},
      app: { getPath: () => require('os').tmpdir(), getAppPath: () => repoRoot },
      config: { SESHAT_ENABLED: true },
    });

    result.available = svc.available;
    if (svc.available !== false) throw new Error('expected available=false when native missing');

    const sender = { send: (_ch, payload) => result.replies.push(payload) };
    handler({ sender }, { id: 1, name: 'supportsEventIndexing', args: [] });

    // 缺索引时其它方法也应安全降级，不抛
    for (const name of ['searchEventIndex', 'getStats', 'isEventIndexEmpty', 'closeEventIndex']) {
      handler({ sender }, { id: 2, name, args: [] });
    }
    result.replies.forEach((r) => {
      if (r.error) throw new Error('unexpected error reply: ' + JSON.stringify(r));
    });
    result.ok = true;
  } catch (err) {
    result.error = { message: err.message, stack: err.stack };
  } finally {
    console.log(JSON.stringify(result, null, 2));
    app.exit(0);
  }
}

main().catch((e) => { console.log(JSON.stringify({ ok: false, error: e.message })); app.exit(0); });
