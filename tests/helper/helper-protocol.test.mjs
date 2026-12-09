// Tests the MP3ayri Download Helper over the real native-messaging wire format
// (4-byte length + JSON on stdin/stdout), exactly as Firefox talks to it.
// Needs a Python with yt-dlp installed:
//   MP3AYRI_HELPER_PYTHON=/path/to/python node --test tests/helper/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PYTHON = process.env.MP3AYRI_HELPER_PYTHON || 'python';
// Optional: test the built Windows exe instead of the script.
//   MP3AYRI_HELPER_CMD=dist/MP3ayri-Helper-Setup.exe  (yt-dlp comes from MP3AYRI_HELPER_PYTHON)
const HELPER_CMD = process.env.MP3AYRI_HELPER_CMD || '';
const BASE = 'http://localhost:8765';
let server;
let helper;
let outDir;
let buffer = Buffer.alloc(0);
const listeners = new Set();
const received = [];

function hasYtDlp() {
  try {
    execFileSync(PYTHON, ['-c', 'import yt_dlp'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const skip = hasYtDlp() ? false : 'yt-dlp not available to MP3AYRI_HELPER_PYTHON';

function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  helper.stdin.write(Buffer.concat([head, body]));
}

function waitFor(pred, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const hit = received.find(pred);
    if (hit) return resolve(hit);
    const t = setTimeout(() => {
      listeners.delete(fn);
      reject(new Error(`timeout; last messages: ${JSON.stringify(received.slice(-3))}`));
    }, timeout);
    const fn = (m) => {
      if (pred(m)) {
        clearTimeout(t);
        listeners.delete(fn);
        resolve(m);
      }
    };
    listeners.add(fn);
  });
}

function probe(file) {
  return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,height,bit_rate:format=duration', '-of', 'json', file]).toString());
}

before(async () => {
  if (skip) return;
  server = spawn(process.execPath, [join(ROOT, 'tests', 'server.mjs')], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Cross-origin') && r()));
  outDir = mkdtempSync(join(tmpdir(), 'mp3ayri-helper-out-'));
  // With MP3AYRI_TEST_BUNDLED=1 an installed helper uses its own self-updating yt-dlp.exe.
  const env = { ...process.env, MP3AYRI_HELPER_DOWNLOAD_DIR: outDir };
  if (!process.env.MP3AYRI_TEST_BUNDLED) env.MP3AYRI_DEV_YTDLP = JSON.stringify([PYTHON, '-m', 'yt_dlp']);
  // Firefox starts the host with the manifest path and the extension ID as arguments.
  const args = ['C:\fake\mp3ayri_helper.json', 'mp3ayri@mp3ayri.app'];
  helper = HELPER_CMD
    ? spawn(HELPER_CMD, args, { env, stdio: ['pipe', 'pipe', 'inherit'] })
    : spawn(PYTHON, ['-u', join(ROOT, 'helper', 'mp3ayri_helper.py'), ...args], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  helper.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const len = buffer.readUInt32LE(0);
      if (buffer.length < 4 + len) break;
      const msg = JSON.parse(buffer.subarray(4, 4 + len).toString('utf8'));
      buffer = buffer.subarray(4 + len);
      received.push(msg);
      for (const fn of [...listeners]) fn(msg);
    }
  });
});

after(() => {
  if (helper) helper.stdin.end();
  if (server) server.kill();
});

test('hello reports yt-dlp, ffmpeg and the download folder', { skip }, async () => {
  send({ type: 'hello', id: 'h1' });
  const m = await waitFor((x) => x.id === 'h1');
  assert.equal(m.type, 'hello');
  assert.match(m.ytdlp, /^\d{4}\.\d{2}\.\d{2}/);
  assert.equal(m.ffmpeg, true);
  assert.equal(m.downloadDir, outDir);
});

test('info lists the genuine qualities of a DASH stream', { skip }, async () => {
  send({ type: 'info', id: 'i1', url: `${BASE}/media/dash-webm/stream.mpd` });
  const m = await waitFor((x) => x.id === 'i1');
  assert.equal(m.type, 'info', JSON.stringify(m));
  assert.deepEqual(m.heights, [720, 360]);
  assert.equal(m.hasAudio, true);
  assert.deepEqual(m.qualities.map((q) => [q.height, q.codec, q.fps, q.container]), [[720, 'VP9', 0, 'MP4'], [360, 'VP9', 0, 'MP4']]); // this MPD declares no frame rate
  assert.ok(m.qualities.every((q) => q.size > 0), 'size estimates');
});

test('download video: picks the requested quality, merges video+audio', { skip }, async () => {
  send({ type: 'download', id: 'd1', url: `${BASE}/media/dash-mp4/stream.mpd`, mode: 'video', height: 360 });
  await waitFor((x) => x.id === 'd1' && x.type === 'started');
  const done = await waitFor((x) => x.id === 'd1' && ['done', 'error'].includes(x.type));
  assert.equal(done.type, 'done', JSON.stringify(done));
  assert.ok(done.file.startsWith(outDir) && existsSync(done.file));
  assert.ok(received.some((x) => x.id === 'd1' && x.type === 'progress' && x.downloaded > 0), 'progress messages');
  const info = probe(done.file);
  const v = info.streams.find((s) => s.codec_type === 'video');
  const a = info.streams.find((s) => s.codec_type === 'audio');
  assert.equal(v.codec_name, 'h264');
  assert.equal(v.height, 360);
  assert.equal(a.codec_name, 'aac');
  assert.ok(Math.abs(Number(info.format.duration) - 20) < 0.5, info.format.duration);
  assert.match(done.name, /_360p\.mp4$/);
});

for (const bitrate of [320, 128]) {
  test(`download MP3 at ${bitrate} kbps`, { skip }, async () => {
    const id = `m${bitrate}`;
    send({ type: 'download', id, url: `${BASE}/media/dash-webm/stream.mpd`, mode: 'mp3', bitrate });
    const done = await waitFor((x) => x.id === id && ['done', 'error'].includes(x.type));
    assert.equal(done.type, 'done', JSON.stringify(done));
    assert.match(done.name, new RegExp(`_${bitrate}kbps\\.mp3$`));
    const info = probe(done.file);
    assert.equal(info.streams[0].codec_name, 'mp3');
    // yt-dlp encodes with LAME (CBR at this setting): bitrate within 1%.
    assert.ok(Math.abs(Number(info.streams[0].bit_rate) / 1000 - bitrate) <= bitrate * 0.01 + 1, info.streams[0].bit_rate);
  });
}

test('cancel stops a running download', { skip }, async () => {
  send({ type: 'download', id: 'c1', url: `${BASE}/slow/large-download.mp4`, mode: 'video' });
  await waitFor((x) => x.id === 'c1' && x.type === 'progress' && x.downloaded > 500000);
  send({ type: 'cancel', id: 'c1' });
  const end = await waitFor((x) => x.id === 'c1' && ['cancelled', 'done', 'error'].includes(x.type), 20000);
  assert.equal(end.type, 'cancelled');
});

test('server errors are reported clearly', { skip }, async () => {
  send({ type: 'download', id: 'e1', url: `${BASE}/media/does-not-exist.mp4`, mode: 'video' });
  const end = await waitFor((x) => x.id === 'e1' && ['done', 'error'].includes(x.type));
  assert.equal(end.type, 'error');
  assert.match(end.message, /404/);
});

test('rejects unsafe or invalid requests', { skip }, async () => {
  send({ type: 'download', id: 'x1', url: '--exec calc.exe', mode: 'video' });
  send({ type: 'download', id: 'x2', url: `${BASE}/a.mp4`, mode: 'mp3', bitrate: 999 });
  send({ type: 'download', id: 'x3', url: `${BASE}/a.mp4`, mode: 'video', height: '1080; rm' });
  send({ type: 'download', id: '../x4', url: `${BASE}/a.mp4`, mode: 'video' });
  send({ type: 'info', id: 'x5', url: 'file:///C:/Windows/win.ini' });
  send({ type: 'open', id: 'x6', file: 'C:\\Windows\\System32\\calc.exe' });
  send({ type: 'show', id: 'x7', file: join(ROOT, 'manifest.json') });
  send({ type: 'rm -rf', id: 'x8' });
  for (const id of ['x1', 'x2', 'x3', '../x4', 'x5', 'x6', 'x7', 'x8']) {
    const m = await waitFor((x) => x.id === id, 10000);
    assert.equal(m.type, 'error', `${id}: ${JSON.stringify(m)}`);
  }
  assert.ok(readdirSync(outDir).every((f) => !f.endsWith('.part')));
});

test('update: yt-dlp self-update runs and reports its version', { skip: skip || (process.env.MP3AYRI_TEST_BUNDLED ? false : 'only for an installed helper (MP3AYRI_TEST_BUNDLED=1)') }, async () => {
  send({ type: 'update', id: 'u1' });
  const m = await waitFor((x) => x.id === 'u1', 300000);
  assert.equal(m.type, 'updated', JSON.stringify(m));
  assert.equal(m.ok, true, m.message);
  assert.match(m.ytdlp, /^\d{4}\.\d{2}\.\d{2}/);
  assert.ok(m.update.lastCheck > 0);
  send({ type: 'hello', id: 'h2' });
  const h = await waitFor((x) => x.id === 'h2');
  assert.equal(h.standalone, true);
  assert.ok(h.update.lastResult.length > 0);
});
