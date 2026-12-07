#!/usr/bin/env node
'use strict';

/**
 * 验收用极简 CDP 驱动（零依赖，Node 22 自带 WebSocket）。
 *
 * 用法：
 *   node scripts/dev/cdp.js <port> eval "<js 表达式>"      # 在页面主世界执行，返回 JSON
 *   node scripts/dev/cdp.js <port> shot <out.png>          # 页面截图（后台窗口也可）
 *   node scripts/dev/cdp.js <port> targets                 # 列出可调试目标
 *
 * 说明：只连接 --remote-debugging-port 开出来的端口，不注入原生输入事件，
 * 因此不会移动真实鼠标、不会抢焦点。
 */

const fs = require('fs');
const path = require('path');

const port = Number(process.argv[2]);
const action = process.argv[3] || 'targets';
const arg = process.argv[4];

if (!port) {
  console.error('usage: cdp.js <port> eval|shot|targets [arg]');
  process.exit(2);
}

async function listTargets() {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function pickPage(targets) {
  const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pages.length) throw new Error('no page target');
  const hit = pages.find((p) => /192\.168\.66\.10|8080/.test(p.url)) || pages[0];
  return hit;
}

async function withSession(fn) {
  const targets = await listTargets();
  const page = pickPage(targets);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const events = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });

  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', (e) => reject(new Error('ws error')), { once: true });
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
      setTimeout(() => {
        if (pending.has(mid)) {
          pending.delete(mid);
          reject(new Error(`timeout ${method}`));
        }
      }, 180000);
    });

  try {
    return await fn({ send, page, targets, events });
  } finally {
    try {
      ws.close();
    } catch (_e) {
      /* ignore */
    }
  }
}

(async () => {
  if (action === 'targets') {
    const targets = await listTargets();
    console.log(JSON.stringify(targets.map((t) => ({ type: t.type, url: t.url, title: t.title })), null, 2));
    return done();
  }

  // 验收脚本跑完即退：ws 关闭后事件循环偶尔被 worker 目标挂住，显式退出避免挂到超时。
  const done = () => process.exit(0);

  if (action === 'eval') {
    // 以 @ 开头表示从文件读表达式（避免 PowerShell 引号地狱）
    const expr = arg && arg.startsWith('@') ? fs.readFileSync(arg.slice(1), 'utf8') : arg;
    const out = await withSession(async ({ send }) => {
      const r = await send('Runtime.evaluate', {
        expression: expr,
        awaitPromise: true,
        returnByValue: true,
        userGesture: false,
      });
      if (r.exceptionDetails) {
        return { __exception: r.exceptionDetails.exception && r.exceptionDetails.exception.description };
      }
      return r.result && r.result.value;
    });
    console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2));
    return done();
  }

  if (action === 'watch') {
    // 监听页面异常/console error 若干秒（默认 10s），用于"启动无未捕获异常"验收
    const seconds = Number(arg) || 10;
    const found = await withSession(async ({ send, events }) => {
      await send('Runtime.enable');
      await send('Log.enable');
      await send('Page.enable');
      await send('Page.reload', { ignoreCache: false });
      await new Promise((r) => setTimeout(r, seconds * 1000));
      const exceptions = events
        .filter((e) => e.method === 'Runtime.exceptionThrown')
        .map((e) => (e.params.exceptionDetails.exception || {}).description || e.params.exceptionDetails.text);
      const consoleErrors = events
        .filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
        .map((e) => (e.params.args || []).map((a) => a.value || a.description || '').join(' '));
      const logErrors = events
        .filter((e) => e.method === 'Log.entryAdded' && e.params.entry.level === 'error')
        .map((e) => `${e.params.entry.source}: ${e.params.entry.text}`);
      return { exceptions, consoleErrors, logErrors };
    });
    console.log(JSON.stringify(found, null, 2));
    return;
  }

  if (action === 'shot') {
    const file = path.resolve(arg || 'shot.png');
    await withSession(async ({ send }) => {
      // 后台隐藏窗口需要用 beginFrame 拿一帧
      try {
        await send('Page.enable');
        await send('Page.bringToFront').catch(() => {});
      } catch (_e) {
        /* ignore */
      }
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      console.log(`saved ${file} ${fs.statSync(file).size} bytes`);
    });
    return done();
  }

  console.error('unknown action', action);
  process.exit(2);
})().catch((err) => {
  console.error('ERR', err && err.message);
  process.exit(1);
});
