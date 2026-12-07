'use strict';

/**
 * seshat 生命周期探针：区分「同进程 shutdown 后重开」与「跨进程重开」两种路径。
 *
 * 用法：
 *   electron seshat-lifecycle-probe.js write <dir> [passphrase]
 *   electron seshat-lifecycle-probe.js reopen <dir> [passphrase]
 *
 * 各阶段打印目录文件清单；reopen 阶段尝试搜索并报告命中数。stdout 末行为 JSON。
 */

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const mode = process.argv[2];
const dir = process.argv[3];
const passphrase = process.argv[4] || null;

const result = { mode, dir, files: { afterOpen: null, afterCommit: null, afterShutdown: null }, error: null };

function listFiles(label) {
  try {
    result.files[label] = fs.readdirSync(dir).sort();
  } catch (e) {
    result.files[label] = 'readdir failed: ' + e.message;
  }
}

async function main() {
  try {
    const mod = require(path.join(__dirname, '..', '..', 'resources', 'native', 'seshat', 'index.js'));
    const config = { tokenizerMode: 'ngram', ngramMinSize: 2, ngramMaxSize: 4 };
    if (passphrase) config.passphrase = passphrase;

    fs.mkdirSync(dir, { recursive: true });
    let db = new mod.Seshat(dir, config);
    listFiles('afterOpen');

    const event = {
      event_id: '$life-001:localhost',
      room_id: '!life:localhost',
      sender: '@life:localhost',
      type: 'm.room.message',
      origin_server_ts: Date.now(),
      content: { msgtype: 'm.text', body: '验收关键词 青花瓷 第1条' },
    };

    if (mode === 'write') {
      db.addEvent(event, { displayname: 'life', avatar_url: null });
      await db.commit(true);
      db.reload();
      listFiles('afterCommit');
      const s = await db.search({ search_term: '青花瓷', limit: 10 });
      result.writeSearch = s;
      await db.shutdown();
      listFiles('afterShutdown');
    } else if (mode === 'loop') {
      // 同进程：写 → shutdown → 立刻重开同一目录。
      db.addEvent(event, { displayname: 'life', avatar_url: null });
      await db.commit(true);
      db.reload();
      await db.search({ search_term: '青花瓷', limit: 10 });
      await db.shutdown();
      listFiles('afterShutdown');
      db = null;
      db = new mod.Seshat(dir, config);
      listFiles('afterReopenOpen');
      result.reopenSearch = await db.search({ search_term: '青花瓷', limit: 10 });
      await db.shutdown();
    } else {
      const s = await db.search({ search_term: '青花瓷', limit: 10 });
      result.reopenSearch = s;
      listFiles('afterShutdown');
      await db.shutdown();
    }
    result.ok = true;
  } catch (err) {
    result.ok = false;
    result.error = { message: err.message, stack: err.stack };
  } finally {
    console.log(JSON.stringify(result, null, 2));
    app.exit(0);
  }
}

main();
