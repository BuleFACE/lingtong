const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = process.env.ROOT || '/srv';
const PORT = parseInt(process.env.PORT || '8080', 10);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

function safeJoin(root, reqPath) {
  const decoded = decodeURIComponent(reqPath.split('?')[0]);
  const p = path.normalize(path.join(root, decoded));
  return p.startsWith(root) ? p : null;
}

// 只有 webpack 带 hash 的目录（bundles/8ef499c4.../）和字体才算"内容变了 URL 必变"，
// 可以放心 immutable；branding/*、config.json、index.html、sw.js、bundles/e2ee-p1/*
// 都是原地覆盖的文件，必须让浏览器每次回源校验，否则换了皮客户端一年都看不到。
function isImmutable(rel) {
  if (/^bundles\/[0-9a-f]{8,}\//i.test(rel)) return true;
  return /\.(woff2?|ttf)$/i.test(rel);
}

const server = http.createServer((req, res) => {
  let file = safeJoin(ROOT, req.url === '/' ? '/index.html' : req.url);
  if (!file) { res.writeHead(403); return res.end('forbidden'); }

  // 目录要落到它自己的 index.html。Element 的文件下载走隐藏 iframe 加载 usercontent/，
  // 以前这里把目录也走了 SPA fallback，iframe 里装的是主应用，下载消息没人接，点下载毫无反应。
  try {
    if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  } catch (_err) {
    /* 交给下面的 stat 走 fallback/404 */
  }

  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      // SPA fallback, but never for asset-looking paths
      if (/\.(js|mjs|css|wasm|json|png|svg|woff2?|map|ico)$/.test(file)) {
        res.writeHead(404); return res.end('not found');
      }
      file = path.join(ROOT, 'index.html');
    }
    const ext = path.extname(file).toLowerCase();
    const rel = path.relative(ROOT, file).split(path.sep).join('/');

    fs.stat(file, (err2, st2) => {
      const size = err2 ? 0 : st2.size;
      const mtime = err2 ? new Date(0) : st2.mtime;
      const etag = '"' + crypto.createHash('sha1').update(rel + '|' + size + '|' + mtime.getTime()).digest('hex').slice(0, 20) + '"';
      const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': isImmutable(rel) ? 'public, max-age=31536000, immutable' : 'no-cache',
        'ETag': etag,
        'Last-Modified': mtime.toUTCString()
      };
      const inm = req.headers['if-none-match'];
      if (inm && inm === etag) {
        res.writeHead(304, headers);
        return res.end();
      }
      res.writeHead(200, headers);
      fs.createReadStream(file).pipe(res);
    });
  });
});

server.listen(PORT, '0.0.0.0', () => console.log('element static server on ' + PORT + ' root=' + ROOT));
