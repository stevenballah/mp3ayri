/**
 * MP3ayri Download Helper bridge (native messaging -> yt-dlp).
 *
 * For streamed sites (YouTube and the many others yt-dlp supports), the
 * extension hands the page URL to the locally installed helper, which runs
 * yt-dlp and reports progress. The extension never sends file paths or raw
 * yt-dlp options: only {url, mode, height, bitrate, subfolder}.
 */
import { internal as M } from './download-manager.js';
import { getSettings } from '../utils/storage.js';
import { MediaError } from '../utils/errors.js';
import { domainOf } from '../utils/format.js';
import { helperUrlFor, ytdlpUrl } from '../utils/validation.js';
import { notify } from './notifications.js';
import * as keepalive from './keepalive.js';

export const HOST_NAME = 'mp3ayri_helper';
const validHeight = (h) => Number.isInteger(h) && h >= 100 && h <= 8640;

let port = null;
let seq = 0;
const pending = new Map(); // request id -> {resolve, reject, timer}
const running = new Map(); // job id (entry id) -> {lastPatch, speed}

async function hasPermission() {
  try {
    return await browser.permissions.contains({ permissions: ['nativeMessaging'] });
  } catch {
    return false;
  }
}

function connect() {
  if (port) return port;
  if (!browser.runtime.connectNative) throw new MediaError('HELPER_PERMISSION');
  const p = browser.runtime.connectNative(HOST_NAME);
  port = p;
  p.onMessage.addListener(onMessage);
  p.onDisconnect.addListener(() => {
    const reason = p.error && p.error.message ? p.error.message : '';
    if (port === p) port = null;
    const err = /No such native application|not found|manifest/i.test(reason)
      ? new MediaError('HELPER_MISSING', reason)
      : new MediaError('HELPER_FAILED', reason || 'The helper stopped.');
    for (const [, req] of pending) {
      clearTimeout(req.timer);
      req.reject(err);
    }
    pending.clear();
    for (const id of [...running.keys()]) finishJob(id, { type: 'error', code: err.code, message: err.message, detail: err.detail });
  });
  return p;
}

function request(type, payload = {}, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let p;
    try {
      p = connect();
    } catch (err) {
      reject(err);
      return;
    }
    const id = `r${++seq}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new MediaError('HELPER_FAILED', 'The helper did not answer.'));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try {
      p.postMessage({ type, id, ...payload });
    } catch (err) {
      clearTimeout(timer);
      pending.delete(id);
      reject(new MediaError('HELPER_MISSING', String(err && err.message)));
    }
  });
}

function onMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const req = pending.get(msg.id);
  if (req) {
    pending.delete(msg.id);
    clearTimeout(req.timer);
    if (msg.type === 'error') req.reject(new MediaError(msg.code === 'HELPER_NO_YTDLP' ? 'HELPER_NO_YTDLP' : 'HELPER_FAILED', msg.message || ''));
    else req.resolve(msg);
    return;
  }
  if (running.has(msg.id)) handleJobMessage(msg);
}

// ------------------------------------------------------------------ public API
export async function status() {
  if (!(await hasPermission())) return { permission: false, installed: false };
  try {
    const hello = await request('hello', {}, 15000);
    return {
      permission: true,
      installed: true,
      version: hello.version,
      ytdlp: hello.ytdlp || null,
      ffmpeg: Boolean(hello.ffmpeg),
      downloadDir: hello.downloadDir || '',
      standalone: Boolean(hello.standalone),
      update: hello.update || null,
    };
  } catch (err) {
    return { permission: true, installed: false, error: err instanceof MediaError ? err.toJSON() : { code: 'HELPER_MISSING', message: String(err) } };
  }
}

export async function info(url) {
  if (!/^https?:\/\//i.test(url || '')) throw new MediaError('INVALID_REQUEST', 'Invalid page URL.');
  if (!helperUrlFor(null, url)) throw new MediaError('HELPER_NO_VIDEO_URL');
  if (!(await hasPermission())) throw new MediaError('HELPER_PERMISSION');
  const r = await request('info', { url: ytdlpUrl(url) }, 70000);
  return {
    title: r.title,
    duration: r.duration,
    thumbnail: r.thumbnail,
    uploader: r.uploader,
    extractor: r.extractor,
    heights: (r.heights || []).filter(validHeight),
    qualities: (r.qualities || (r.heights || []).map((h) => ({ height: h, size: (r.sizes || {})[h] || 0 })))
      .filter((q) => q && validHeight(q.height))
      .map((q) => ({
        height: q.height,
        fps: Number(q.fps) || 0,
        hdr: Boolean(q.hdr),
        codec: String(q.codec || '').slice(0, 12),
        container: String(q.container || '').slice(0, 6),
        size: Number(q.size) || 0,
      })),
    sizes: r.sizes || {},
    hasAudio: r.hasAudio !== false,
    isLive: Boolean(r.isLive),
  };
}

export async function startDownload(payload) {
  const { url, mode } = payload || {};
  if (!/^https?:\/\//i.test(url || '') || url.length > 4000) throw new MediaError('INVALID_REQUEST', 'Invalid page URL.');
  if (!helperUrlFor(null, url)) throw new MediaError('HELPER_NO_VIDEO_URL');
  if (!['video', 'mp3'].includes(mode)) throw new MediaError('INVALID_REQUEST', 'Unknown mode.');
  if (mode === 'mp3' && ![320, 256, 192, 128, 96].includes(payload.bitrate)) throw new MediaError('INVALID_REQUEST', 'Unsupported bitrate.');
  if (mode === 'video' && payload.height != null && !validHeight(payload.height)) throw new MediaError('INVALID_REQUEST', 'Unsupported quality.');
  if (!(await hasPermission())) throw new MediaError('HELPER_PERMISSION');
  await M.ensureLoaded();
  const req = {
    url,
    pageUrl: url,
    kind: 'video',
    ext: mode === 'mp3' ? 'mp3' : 'mp4',
    title: String(payload.title || '').slice(0, 300),
    fallbackTitle: '',
    thumbnail: typeof payload.thumbnail === 'string' && payload.thumbnail.length < 60000 ? payload.thumbnail : '',
    duration: Number(payload.duration) || 0,
    height: mode === 'video' ? payload.height || 0 : 0,
    bitrate: mode === 'mp3' ? payload.bitrate : undefined,
    helper: true,
  };
  const entry = M.createEntry(mode === 'mp3' ? 'mp3' : 'video', req, { state: 'preparing', format: mode === 'mp3' ? 'MP3' : 'Video' });
  run(entry).catch(() => {});
  return entry;
}

export async function run(entry) {
  const req = entry.request;
  // A retried entry can hold an address saved before feeds were supported.
  if (!helperUrlFor(null, req.url)) {
    M.fail(entry, new MediaError('HELPER_NO_VIDEO_URL'));
    return;
  }
  const settings = await getSettings();
  M.patch(entry.id, { state: 'preparing', stage: `Starting yt-dlp for ${domainOf(req.url)}…`, error: null, progress: 0, received: 0, total: 0, filePath: '' });
  const ctrl = new AbortController();
  M.controllers.set(entry.id, ctrl);
  ctrl.signal.addEventListener('abort', () => {
    try {
      if (port) port.postMessage({ type: 'cancel', id: entry.id });
    } catch {
      /* ignore */
    }
  });
  running.set(entry.id, { lastPatch: 0, started: Date.now() });
  keepalive.acquire();
  try {
    connect().postMessage({
      type: 'download',
      id: entry.id,
      url: ytdlpUrl(req.url),
      mode: entry.mode === 'mp3' ? 'mp3' : 'video',
      height: entry.mode === 'mp3' ? undefined : req.height || undefined,
      bitrate: entry.mode === 'mp3' ? req.bitrate : undefined,
      subfolder: Boolean(settings.useSubfolder),
    });
  } catch (err) {
    finishJob(entry.id, { type: 'error', code: err.code || 'HELPER_MISSING', message: err.message });
  }
}

function handleJobMessage(msg) {
  const job = running.get(msg.id);
  switch (msg.type) {
    case 'started':
      M.patch(msg.id, { state: 'downloading', stage: 'Downloading…' });
      break;
    case 'progress': {
      const now = Date.now();
      if (now - job.lastPatch < 400) return;
      job.lastPatch = now;
      const total = Number(msg.total) || 0;
      const received = Number(msg.downloaded) || 0;
      M.patch(
        msg.id,
        {
          state: 'downloading',
          received,
          total,
          progress: total ? received / total : 0,
          speed: Number(msg.speed) || 0,
          stage: msg.part > 0 ? 'Downloading audio…' : 'Downloading…',
        },
        false
      );
      break;
    }
    case 'stage': {
      const stage = String(msg.stage || 'Processing…').slice(0, 80);
      M.patch(msg.id, { state: /updating/i.test(stage) ? 'preparing' : 'converting', stage, progress: 0 });
      break;
    }
    case 'done':
    case 'error':
    case 'cancelled':
      finishJob(msg.id, msg);
      break;
    default:
      break;
  }
}

function finishJob(id, msg) {
  if (!running.has(id)) return;
  running.delete(id);
  M.controllers.delete(id);
  keepalive.release();
  const entry = M.find(id);
  if (!entry) return;
  if (msg.type === 'done') {
    M.patch(id, {
      state: 'complete',
      stage: '',
      progress: 1,
      filename: String(msg.name || '').slice(0, 300),
      filePath: String(msg.file || ''),
      fileSize: Number(msg.size) || 0,
      completedAt: Date.now(),
      ext: String(msg.name || '').split('.').pop().toLowerCase(),
      format: String(msg.name || '').split('.').pop().toUpperCase(),
    });
    notify(entry.mode === 'mp3' ? 'conversion' : 'download', entry.mode === 'mp3' ? `Your MP3 is ready: ${msg.name}` : `Your download is ready: ${msg.name}`);
  } else if (msg.type === 'cancelled') {
    M.patch(id, { state: 'cancelled', stage: '', error: new MediaError('CANCELLED').toJSON() });
  } else {
    const code = ['HELPER_MISSING', 'HELPER_NO_YTDLP'].includes(msg.code) ? msg.code : 'HELPER_FAILED';
    M.fail(entry, new MediaError(code, msg.message || ''));
  }
}

/** Update yt-dlp now (stable, or the nightly channel). */
export async function updateYtdlp(channel) {
  if (!(await hasPermission())) throw new MediaError('HELPER_PERMISSION');
  const r = await request('update', { channel: channel === 'nightly' ? 'nightly' : undefined }, 330000);
  return { ok: Boolean(r.ok), message: String(r.message || '').slice(0, 200), ytdlp: r.ytdlp || null, update: r.update || null };
}

/** Open a finished file, or show it in its folder (handled by the helper). */
export async function reveal(entryId, show) {
  await M.ensureLoaded();
  const entry = M.find(entryId);
  if (!entry || !entry.filePath) throw new MediaError('INVALID_REQUEST', 'File not available.');
  await request(show ? 'show' : 'open', { file: entry.filePath }, 10000);
  return true;
}
