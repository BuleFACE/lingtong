'use strict';

/**
 * E2E 磁盘取证：对 profile 下的 events.db 做大小 / sha256 / node:sqlite 只读探测。
 * 用法：node e2e-disk-forensic.js <indexDir>
 * 输出一行 JSON 到 stdout。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const dir = process.argv[2];
const dbPath = path.join(dir, 'events.db');
const out = { indexDir: dir, dbPath, exists: fs.existsSync(dbPath) };

if (out.exists) {
  const stat = fs.statSync(dbPath);
  out.size = stat.size;
  out.sha256 = crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');
}

const sidecarPath = path.join(dir, '.lt-index-meta.json');
if (fs.existsSync(sidecarPath)) {
  out.sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
}

const probe = { opened: false, tables: null, bodyVisible: null, error: null };
try {
  const { DatabaseSync } = require('node:sqlite');
  const conn = new DatabaseSync(dbPath, { readOnly: true });
  probe.opened = true;
  probe.tables = conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((x) => x.name);
  try {
    const row = conn.prepare('SELECT source FROM events LIMIT 1').get();
    probe.bodyVisible = row ? JSON.stringify(row).includes('紫砂壶') : null;
  } catch (e2) {
    probe.bodyVisible = 'query failed: ' + e2.message;
  }
  conn.close();
} catch (err) {
  probe.error = err.message;
}
out.sqliteProbe = probe;

console.log(JSON.stringify(out, null, 2));
