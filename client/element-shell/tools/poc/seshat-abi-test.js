'use strict';

/**
 * matrix-seshat ABI / 读写回环 PoC（纯主进程，无窗口）。
 *
 * 用法（在壳的 Electron 运行时里执行）：
 *   & <repo>\node_modules\electron\dist\electron.exe tools\poc\seshat-abi-test.js [wrapperDir]
 *
 * wrapperDir 缺省取环境变量 SESHAT_WRAPPER；再缺省取脚本旁的 stage 布局。
 * 结束时向 stdout 打一行 JSON：{ ok, abi, nodeFile, exports, steps, search, stats,
 * userVersion, error }，随后 app.exit(0)。
 *
 * 说明：上游 @matrix-org/seshat 6.0.1 的 JS 包装类名为 Seshat（旧版叫 EventIndex），
 * 本脚本按上游 wrapper 的真实 API 调用：new Seshat(dir, config) → addEvent →
 * commit → reload → search → getStats/getUserVersion → shutdown。
 */

const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const wrapperArg = process.argv[2] || process.env.SESHAT_WRAPPER;
const shippedWrapper = path.join(__dirname, '..', '..', 'resources', 'native', 'seshat');
const stageWrapper = path.join(
  __dirname,
  '..',
  '..',
  '_tmp',
  'seshat-poc',
  'stage',
  'node_modules',
  '@matrix-org',
  'seshat',
);
const defaultWrapper = fs.existsSync(path.join(shippedWrapper, 'index.js'))
  ? shippedWrapper
  : stageWrapper;
const wrapperDir = wrapperArg || defaultWrapper;

const result = {
  ok: false,
  reason: '',
  abi: {
    electron: process.versions.electron,
    node: process.versions.node,
    modules: process.versions.modules,
    napi: process.versions.napi,
    platform: process.platform,
    arch: process.arch,
  },
  wrapperDir,
  nodePath: null,
  nodeFile: null,
  exports: null,
  steps: [],
  search: null,
  stats: null,
  userVersion: null,
  error: null,
};

function recordStep(name, err) {
  result.steps.push({ name, ok: !err, error: err ? err.message : undefined });
}

async function main() {
  let seshat = null;
  let db = null;
  let tmpDir = null;

  try {
    // 1. 定位 wrapper 与原生模块
    const wrapperIndex = path.join(wrapperDir, 'index.js');
    if (!fs.existsSync(wrapperIndex)) {
      throw new Error('wrapper index.js not found: ' + wrapperIndex);
    }
    const platformPkgDir = path.join(
      wrapperDir,
      '..',
      'seshat-win32-x64',
    );
    const nodeCandidates = [
      path.join(platformPkgDir, 'index.node'),
      path.join(wrapperDir, 'index.node'),
    ].map((p) => path.resolve(p));
    const nodePath = nodeCandidates.find((p) => fs.existsSync(p));
    result.nodePath = nodePath || null;
    if (nodePath) {
      const st = fs.statSync(nodePath);
      result.nodeFile = { size: st.size, mtimeMs: st.mtimeMs };
      // 让依赖 DLL（若有）能被加载器搜到：前置 .node 所在目录到 PATH
      process.env.PATH = path.dirname(nodePath) + path.delimiter + process.env.PATH;
    }

    // 2. require wrapper（内部会 require 平台 .node；ABI/缺 DLL 错误在此抛出）
    let mod;
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      mod = require(wrapperIndex);
      recordStep('require');
    } catch (err) {
      recordStep('require', err);
      result.error = { message: err.message, stack: err.stack };
      throw err;
    }
    result.exports = Object.keys(mod || {});
    seshat = mod.Seshat;
    if (typeof seshat !== 'function') {
      throw new Error('wrapper does not export Seshat class; exports=' + result.exports.join(','));
    }

    // 3. 临时索引目录（ngram 分词，保证中文可被检索）
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seshat-poc-'));
    const config = { tokenizerMode: 'ngram', ngramMinSize: 2, ngramMaxSize: 4 };

    try {
      db = new seshat(tmpDir, config);
      recordStep('createDb');
    } catch (err) {
      recordStep('createDb', err);
      throw err;
    }

    // 4. 写入一条普通 m.room.message（中文正文：熊猫测试词）
    const event = {
      event_id: '$seshat-poc-001:localhost',
      room_id: '!poc-room:localhost',
      sender: '@poc-user:localhost',
      type: 'm.room.message',
      origin_server_ts: Date.now(),
      content: { msgtype: 'm.text', body: '熊猫测试词' },
    };
    const profile = { displayname: '测试用户', avatar_url: null };

    try {
      db.addEvent(event, profile);
      recordStep('addEvent');
    } catch (err) {
      recordStep('addEvent', err);
      throw err;
    }

    // 5. 强制落盘 + 重载索引
    try {
      await db.commit(true);
      recordStep('commit');
    } catch (err) {
      recordStep('commit', err);
      throw err;
    }
    try {
      db.reload();
      recordStep('reload');
    } catch (err) {
      recordStep('reload', err);
      throw err;
    }

    // 6. 真实查询：搜「熊猫」，断言命中刚写入的事件
    let searchRes;
    try {
      searchRes = await db.search({ search_term: '熊猫', limit: 10 });
      result.search = searchRes;
      recordStep('search');
    } catch (err) {
      recordStep('search', err);
      throw err;
    }

    const hit = Array.isArray(searchRes && searchRes.results)
      ? searchRes.results.some((r) => {
          const ev = r && r.result ? r.result : r;
          return ev && (ev.event_id === event.event_id || ev.room_id === event.room_id);
        })
      : false;
    const count = searchRes && typeof searchRes.count === 'number' ? searchRes.count : null;

    // 负向对照：搜一个库里不存在的词，期望 count=0
    let missCount = null;
    try {
      const missRes = await db.search({ search_term: '不存在的关键词zzq', limit: 10 });
      missCount = missRes && typeof missRes.count === 'number' ? missRes.count : null;
      result.searchMiss = missRes;
      recordStep('searchMiss');
    } catch (err) {
      recordStep('searchMiss', err);
    }

    // 7. 统计 / 用户版本（只读旁证）
    try {
      result.stats = await db.getStats();
      recordStep('getStats');
    } catch (err) {
      recordStep('getStats', err);
    }
    try {
      result.userVersion = await db.getUserVersion();
      recordStep('getUserVersion');
    } catch (err) {
      recordStep('getUserVersion', err);
    }

    result.ok = count !== null && count >= 1 && hit && missCount === 0;
    result.reason = result.ok
      ? 'native require ok, write/commit/search roundtrip hit; negative control 0'
      : `search miss: count=${count}, hit=${hit}, missCount=${missCount}`;
  } catch (err) {
    result.ok = false;
    result.reason = err && err.message;
    result.error = result.error || { message: err.message, stack: err.stack };
  } finally {
    // 8. 关闭索引（幂等）
    if (db) {
      try {
        await db.shutdown();
        recordStep('shutdown');
      } catch (err) {
        recordStep('shutdown', err);
      }
    }
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch (_e) {
        /* 临时目录清理失败不影响结论 */
      }
    }
    console.log(JSON.stringify(result, null, 2));
    app.exit(0);
  }
}

main().catch((err) => {
  console.log(JSON.stringify({ ok: false, reason: err && err.message, error: { message: err.message } }, null, 2));
  app.exit(0);
});
