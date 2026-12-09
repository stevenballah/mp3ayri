// Local test server for MP3ayri.
//   http://localhost:8765   test pages + media (same origin as pages)
//   http://127.0.0.1:8766   the same pages/media on a second origin, no CORS headers
// Endpoints:
//   /media/<file>            static media with HTTP Range support
//   /forbidden/<file>        always 403
//   /html-instead/<file>     200 with an HTML body (server returns a page, not media)
//   /flaky/<file>            first GET per file -> 503, later requests succeed
//   /slow/<file>             throttled to ~1.5 MB/s (for pause/resume/cancel tests)
//   /__reset                 resets /flaky state
import { createServer } from 'node:http';
import { createReadStream, statSync, existsSync } from 'node:fs';
import { join, extname, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const MEDIA = join(here, 'media');
const PAGES = join(here, 'pages');
const PORT_A = Number(process.env.MP3AYRI_PORT_A || 8765);
const PORT_B = Number(process.env.MP3AYRI_PORT_B || 8766);

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.flv': 'video/x-flv', '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.m3u8': 'application/vnd.apple.mpegurl', '.exe': 'application/vnd.microsoft.portable-executable',
};

const flakySeen = new Set();

function safeJoin(base, rel) {
  const p = normalize(join(base, decodeURIComponent(rel)));
  return p.startsWith(base) ? p : null;
}

function sendFile(req, res, file, { throttle = 0 } = {}) {
  if (!file || !existsSync(file) || statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  const size = statSync(file).size;
  const type = TYPES[extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (range) {
    start = range[1] ? Number(range[1]) : size - Number(range[2]);
    end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(file, { start, end, highWaterMark: throttle ? 64 * 1024 : 256 * 1024 });
  if (!throttle) return stream.pipe(res);
  // ~1.5 MB/s: one 64 KB chunk every ~42 ms.
  stream.on('data', (chunk) => {
    stream.pause();
    const ok = res.write(chunk);
    const resume = () => setTimeout(() => stream.resume(), 42);
    if (ok) resume();
    else res.once('drain', resume);
  });
  stream.on('end', () => res.end());
  req.on('close', () => stream.destroy());
}

function handler(allowPages) {
  return (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const name = path.split('/').pop();
    if (path === '/__reset') {
      flakySeen.clear();
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('reset');
    }
    if (path.startsWith('/media/')) return sendFile(req, res, safeJoin(MEDIA, path.slice(7)));
    if (path.startsWith('/forbidden/')) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      return res.end('Forbidden');
    }
    if (path.startsWith('/html-instead/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><title>Sign in</title><p>Please sign in to view this media.</p>');
    }
    if (path.startsWith('/flaky/')) {
      // HEAD always succeeds; the first GET for each file fails with 503.
      if (req.method === 'GET' && !flakySeen.has(name)) {
        flakySeen.add(name);
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        return res.end('Temporarily unavailable');
      }
      return sendFile(req, res, safeJoin(MEDIA, name));
    }
    // Local stand-in for GitHub Releases: /gh/releases/latest/download/<file> from dist/.
    if (path.startsWith('/gh/releases/latest/download/')) return sendFile(req, res, safeJoin(join(here, '..', 'dist'), name));
    if (path.startsWith('/slow/')) return sendFile(req, res, safeJoin(MEDIA, name), { throttle: 1 });
    if (allowPages) {
      const file = path === '/' ? join(PAGES, 'index.html') : safeJoin(PAGES, path.slice(1));
      return sendFile(req, res, file);
    }
    res.writeHead(404);
    res.end();
  };
}

const a = createServer(handler(true)).listen(PORT_A, () => console.log(`MP3ayri test pages: http://localhost:${PORT_A}/`));
const b = createServer(handler(true)).listen(PORT_B, '127.0.0.1', () => console.log(`Cross-origin media: http://127.0.0.1:${PORT_B}/media/`));
process.on('SIGTERM', () => {
  a.close();
  b.close();
  process.exit(0);
});
