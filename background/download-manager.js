/**
 * Download manager.
 *
 * Owns the MP3ayri download history (browser.storage.local) and drives:
 *   - direct downloads through Firefox's downloads API
 *   - MP3 extraction jobs (fetch -> FFmpeg -> downloads API)
 *
 * Byte-level progress of browser downloads is read live from
 * browser.downloads.search() by the popup. This module tracks state transitions
 * through browser.downloads.onChanged.
 */
import { getSettings, HISTORY_KEY, getHistory } from '../utils/storage.js';
import { buildFilename, FilenameRegistry } from '../utils/filename.js';
import { classifySource, originPattern } from '../utils/validation.js';
import { MediaError, toErrorInfo, errorForHttpStatus, errorForInterruptReason } from '../utils/errors.js';
import { domainOf } from '../utils/format.js';
import { isConvertibleExt, formatInfo } from '../utils/media-types.js';
import { fetchMedia, convertToMp3 } from '../audio/audio-converter.js';
import { notify } from './notifications.js';
import * as keepalive from './keepalive.js';

const MAX_HISTORY = 150;
const ACTIVE_STATES = new Set(['waiting', 'preparing', 'recording', 'fetching', 'converting', 'saving', 'downloading', 'paused']);
const FINISHED_STATES = new Set(['complete', 'failed', 'cancelled']);
const JOB_STATES = new Set(['waiting', 'preparing', 'recording', 'fetching', 'converting', 'saving']);

let entries = null;
let writeTimer = null;
let writeChain = Promise.resolve();
const controllers = new Map(); // entryId -> AbortController
const blobUrls = new Map(); // downloadId -> object URL
const registry = new FilenameRegistry();

// ------------------------------------------------------------------ storage
async function ensureLoaded() {
  if (!entries) entries = await getHistory();
  return entries;
}

function persist(immediate = false) {
  const write = () => {
    writeTimer = null;
    const snapshot = entries.slice(0, MAX_HISTORY);
    writeChain = writeChain.then(() => browser.storage.local.set({ [HISTORY_KEY]: snapshot })).catch(() => {});
    return writeChain;
  };
  if (immediate) {
    clearTimeout(writeTimer);
    return write();
  }
  if (!writeTimer) writeTimer = setTimeout(write, 250);
  return writeChain;
}

function find(id) {
  return entries.find((e) => e.id === id);
}

function patch(id, changes, immediate = true) {
  const e = find(id);
  if (!e) return null;
  Object.assign(e, changes, { updatedAt: Date.now() });
  persist(immediate);
  return e;
}

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// ------------------------------------------------------------------ lifecycle
export async function init() {
  await ensureLoaded();
  let dirty = false;
  for (const e of entries) {
    if (JOB_STATES.has(e.state)) {
      // The background page was restarted (browser restart / extension update)
      // while a conversion was running. That work is gone; say so honestly.
      Object.assign(e, {
        state: 'failed',
        error: new MediaError('INTERRUPTED', 'MP3ayri was restarted while this job was running.').toJSON(),
      });
      dirty = true;
    } else if ((e.state === 'downloading' || e.state === 'paused') && e.downloadId != null) {
      const [item] = await browser.downloads.search({ id: e.downloadId }).catch(() => []);
      if (!item) {
        Object.assign(e, { state: 'failed', error: new MediaError('INTERRUPTED', 'The download no longer exists.').toJSON() });
        dirty = true;
      } else {
        dirty = applyDownloadItem(e, item) || dirty;
      }
    }
  }
  if (dirty) await persist(true);
}

export async function list() {
  return ensureLoaded();
}

// ------------------------------------------------------------------ requests
function filenameFor(req, mode, settings, ext) {
  const withResolution =
    mode === 'video' &&
    (settings.appendResolution === 'always' || (settings.appendResolution === 'auto' && req.multiVariant));
  return registry.reserve(
    buildFilename({
      title: req.title,
      fallbackTitle: req.fallbackTitle,
      url: req.url,
      ext,
      mode,
      height: req.height,
      withResolution,
      bitrate: req.bitrate,
      site: domainOf(req.pageUrl || req.url),
      template: settings.filenameTemplate,
      subfolder: settings.useSubfolder ? 'MP3ayri' : '',
    })
  );
}

function createEntry(mode, req, extra = {}) {
  const ext = mode === 'mp3' ? 'mp3' : req.ext;
  const storeRequest = { ...req };
  if (storeRequest.url.startsWith('data:') && storeRequest.url.length > 65536) storeRequest.url = ''; // too big to keep
  if (storeRequest.thumbnail && storeRequest.thumbnail.length > 60000) storeRequest.thumbnail = '';
  const entry = {
    id: newId(),
    mode, // 'video' | 'audio' | 'mp3'
    title: req.title || '',
    filename: '',
    ext,
    format: (formatInfo(ext) && formatInfo(ext).label) || ext.toUpperCase(),
    thumbnail: storeRequest.thumbnail || '',
    sourceUrl: storeRequest.url,
    domain: domainOf(req.pageUrl || req.url),
    sourceSize: req.size || 0,
    height: req.height || 0,
    bitrate: req.bitrate || 0,
    state: 'preparing',
    stage: '',
    progress: 0,
    received: 0,
    total: 0,
    downloadId: null,
    error: null,
    report: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    completedAt: 0,
    request: storeRequest,
    ...extra,
  };
  entries.unshift(entry);
  if (entries.length > MAX_HISTORY) entries.length = MAX_HISTORY;
  persist(true);
  return entry;
}

/** Quick validation of a direct URL before handing it to Firefox. */
async function preflight(url, signal) {
  if (!/^https?:/i.test(url)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  const onAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(url, { method: 'HEAD', credentials: 'include', signal: ctrl.signal, cache: 'no-store' });
    if (res.status === 405 || res.status === 501) return null; // HEAD not allowed; let the download decide
    if (!res.ok) throw errorForHttpStatus(res.status);
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (type.startsWith('text/html')) {
      throw new MediaError('INVALID_FILE', 'The server returned a web page instead of a media file.');
    }
    return { size: Number(res.headers.get('content-length')) || 0, type };
  } catch (err) {
    if (err instanceof MediaError) throw err;
    return null; // CORS / no host permission: cannot pre-check, Firefox will report errors
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) throw new MediaError('INVALID_FILE', 'Malformed data URL.');
  const type = m[1] || 'application/octet-stream';
  if (m[2]) {
    const bin = atob(m[3]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
  }
  return new Blob([decodeURIComponent(m[3])], { type });
}

async function handToFirefox(entry, url, filename, settings, ownedObjectUrl = null) {
  let downloadUrl = url;
  let objectUrl = ownedObjectUrl;
  if (url.startsWith('data:')) {
    objectUrl = URL.createObjectURL(dataUrlToBlob(url));
    downloadUrl = objectUrl;
  }
  let downloadId;
  try {
    downloadId = await browser.downloads.download({
      url: downloadUrl,
      filename,
      saveAs: Boolean(settings.saveAs),
      conflictAction: 'uniquify',
      incognito: Boolean(entry.request && entry.request.incognito),
    });
  } catch (err) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    const msg = String((err && err.message) || err);
    if (/cancel/i.test(msg)) throw new MediaError('CANCELLED', 'Save dialog closed.');
    if (/illegal|invalid filename/i.test(msg)) throw new MediaError('INVALID_REQUEST', `Firefox rejected the filename "${filename}".`);
    throw new MediaError('INACCESSIBLE', msg);
  }
  if (objectUrl) {
    blobUrls.set(downloadId, objectUrl);
    // Safety net: never hold converted audio in memory for more than 10 minutes.
    setTimeout(() => {
      if (blobUrls.get(downloadId) === objectUrl) {
        URL.revokeObjectURL(objectUrl);
        blobUrls.delete(downloadId);
      }
    }, 10 * 60 * 1000);
  }
  patch(entry.id, { downloadId, state: 'downloading', filename: filename.split('/').pop() });
  return downloadId;
}

/** Start a direct video/audio download. */
export async function startDownload(req) {
  await ensureLoaded();
  const source = classifySource(req.url, req.mime);
  if (source.type === 'stream' || source.type === 'blob') throw new MediaError('STREAM_NOT_SUPPORTED', source.reason);
  if (source.type === 'invalid') throw new MediaError('INVALID_FILE', source.reason);
  const mode = req.kind === 'audio' ? 'audio' : 'video';
  const entry = createEntry(mode, req);
  runDirect(entry).catch(() => {});
  return entry;
}

async function runDirect(entry) {
  const req = entry.request;
  const settings = await getSettings();
  const ctrl = new AbortController();
  controllers.set(entry.id, ctrl);
  try {
    patch(entry.id, { state: 'preparing', stage: 'Checking source…', error: null, progress: 0, downloadId: null });
    const info = await preflight(req.url, ctrl.signal);
    if (ctrl.signal.aborted) throw new MediaError('CANCELLED');
    if (info && info.size) patch(entry.id, { sourceSize: info.size });
    // A retry reuses the name planned for the first attempt (that file was never written).
    const filename = entry.plannedFilename || filenameFor(req, entry.mode, settings, entry.ext);
    patch(entry.id, { plannedFilename: filename });
    await handToFirefox(entry, req.url, filename, settings);
  } catch (err) {
    fail(entry, err);
  } finally {
    controllers.delete(entry.id);
  }
}

/** Start an MP3 extraction job. */
export async function startConversion(req) {
  await ensureLoaded();
  const source = classifySource(req.url, req.mime);
  if (source.type === 'stream' || source.type === 'blob') throw new MediaError('STREAM_NOT_SUPPORTED', source.reason);
  if (source.type === 'invalid') throw new MediaError('INVALID_FILE', source.reason);
  if (req.ext && !isConvertibleExt(req.ext)) throw new MediaError('UNSUPPORTED_FORMAT', `.${req.ext} cannot be converted to MP3.`);
  const bitrate = Number(req.bitrate);
  if (![320, 256, 192, 128, 96].includes(bitrate)) throw new MediaError('INVALID_REQUEST', 'Unsupported bitrate.');
  const entry = createEntry('mp3', { ...req, bitrate });
  runConversion(entry).catch(() => {});
  return entry;
}

async function hasOriginPermission(url) {
  const pattern = originPattern(url);
  if (!pattern) return true; // data: URLs
  try {
    return await browser.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

async function runConversion(entry) {
  const req = entry.request;
  const ctrl = new AbortController();
  controllers.set(entry.id, ctrl);
  keepalive.acquire();
  try {
    const settings = await getSettings();
    patch(entry.id, { state: 'preparing', stage: 'Checking access…', error: null, progress: 0, received: 0, total: 0, downloadId: null });

    // Cross-origin media needs a host permission granted by the user (requested
    // from the popup). Same-origin media is covered by activeTab.
    let permitted = await hasOriginPermission(req.url);
    if (!permitted && req.awaitPermission) {
      patch(entry.id, { state: 'waiting', stage: `Waiting for permission to access ${domainOf(req.url)}…` });
      permitted = await waitForPermission(req.url, ctrl.signal);
    }

    const maxBytes = settings.maxConversionSizeMB * 1048576;
    if (req.size && req.size > maxBytes) {
      throw new MediaError('FILE_TOO_LARGE', `${Math.round(req.size / 1048576)} MB exceeds the ${settings.maxConversionSizeMB} MB limit.`);
    }

    patch(entry.id, { state: 'fetching', stage: 'Reading source media…' });
    let lastPatch = 0;
    const blob = await fetchMedia(req.url, {
      signal: ctrl.signal,
      maxBytes,
      hasPermission: permitted,
      onProgress: (received, total) => {
        const now = Date.now();
        if (now - lastPatch < 250 && received !== total) return;
        lastPatch = now;
        patch(entry.id, { received, total, progress: total ? received / total : 0 }, false);
      },
    });
    if (ctrl.signal.aborted) throw new MediaError('CANCELLED');

    patch(entry.id, { state: 'converting', stage: `Encoding MP3 at ${req.bitrate} kbps…`, progress: 0, sourceSize: blob.size, total: blob.size, received: blob.size });
    let lastConv = 0;
    const { bytes, report } = await convertToMp3({
      blob,
      ext: req.ext,
      bitrate: req.bitrate,
      settings,
      title: req.title || req.fallbackTitle || '',
      sourceUrl: req.url,
      signal: ctrl.signal,
      onProgress: ({ progress }) => {
        const now = Date.now();
        if (now - lastConv < 250) return;
        lastConv = now;
        patch(entry.id, { progress }, false);
      },
    });
    if (ctrl.signal.aborted) throw new MediaError('CANCELLED');

    patch(entry.id, { state: 'saving', stage: 'Saving MP3…', progress: 1, report, outputSize: bytes.byteLength });
    const outBlob = new Blob([bytes], { type: 'audio/mpeg' });
    const objectUrl = URL.createObjectURL(outBlob);
    const filename = entry.plannedFilename || filenameFor({ ...req, bitrate: req.bitrate }, 'mp3', settings, 'mp3');
    patch(entry.id, { plannedFilename: filename });
    await handToFirefox(entry, objectUrl, filename, settings, objectUrl);
    notify('conversion', 'Your MP3 file is ready to download.');
  } catch (err) {
    fail(entry, err);
  } finally {
    controllers.delete(entry.id);
    keepalive.release();
  }
}

function waitForPermission(url, signal) {
  const pattern = originPattern(url);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new MediaError('PERMISSION_REQUIRED', 'Permission was not granted.'));
    }, 5 * 60 * 1000);
    const onAdded = async () => {
      if (await hasOriginPermission(url)) {
        cleanup();
        resolve(true);
      }
    };
    const onAbort = () => {
      cleanup();
      reject(new MediaError('CANCELLED'));
    };
    function cleanup() {
      clearTimeout(timeout);
      browser.permissions.onAdded.removeListener(onAdded);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    browser.permissions.onAdded.addListener(onAdded);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    if (!pattern) {
      cleanup();
      resolve(true);
    }
  });
}

function fail(entry, err) {
  const info = toErrorInfo(err);
  const current = find(entry.id);
  if (!current) return;
  if (info.code === 'CANCELLED') {
    patch(entry.id, { state: 'cancelled', stage: '', error: info });
    return;
  }
  patch(entry.id, { state: 'failed', stage: '', error: info });
  notify('error', `MP3ayri couldn't process this media file. ${info.message}`);
}

// ------------------------------------------------------------------ Firefox download events
function applyDownloadItem(e, item) {
  const before = JSON.stringify([e.state, e.total, e.filename, e.error && e.error.code]);
  if (item.filename) e.filename = item.filename.split(/[\\/]/).pop();
  if (item.totalBytes > 0) e.total = item.totalBytes;
  if (item.bytesReceived >= 0) e.received = item.bytesReceived;
  if (item.paused && item.state !== 'complete') {
    // Firefox reports a paused download as state "interrupted" + paused:true
    // (error USER_CANCELED). It is paused, not cancelled.
    e.state = 'paused';
    e.canResume = Boolean(item.canResume);
  } else if (item.state === 'complete') {
    e.state = 'complete';
    e.completedAt = e.completedAt || (item.endTime ? Date.parse(item.endTime) : Date.now());
    e.fileSize = item.fileSize > 0 ? item.fileSize : item.bytesReceived;
    e.exists = item.exists !== false;
  } else if (item.state === 'interrupted') {
    const err = errorForInterruptReason(item.error);
    e.state = err.code === 'CANCELLED' ? 'cancelled' : 'failed';
    e.error = err.toJSON();
    e.canResume = Boolean(item.canResume);
  } else if (item.state === 'in_progress') {
    e.state = item.paused ? 'paused' : 'downloading';
    e.canResume = Boolean(item.canResume);
  }
  return before !== JSON.stringify([e.state, e.total, e.filename, e.error && e.error.code]);
}

export async function onDownloadChanged(delta) {
  await ensureLoaded();
  const e = entries.find((x) => x.downloadId === delta.id);
  if (!e) return;
  const [item] = await browser.downloads.search({ id: delta.id }).catch(() => []);
  if (!item) return;
  const prevState = e.state;
  applyDownloadItem(e, item);
  e.updatedAt = Date.now();
  persist(true);

  if (prevState !== e.state && FINISHED_STATES.has(e.state)) {
    const url = blobUrls.get(delta.id);
    if (url) {
      URL.revokeObjectURL(url);
      blobUrls.delete(delta.id);
    }
    if (e.state === 'complete') {
      notify(e.mode === 'mp3' ? 'conversion' : 'download', e.mode === 'mp3' ? `Your MP3 is ready: ${e.filename}` : `Your download is ready: ${e.filename}`);
    } else if (e.state === 'failed') {
      notify('error', `MP3ayri couldn't download ${e.filename || 'this file'}. ${e.error ? e.error.message : ''}`);
    }
  }
}

export async function onDownloadErased(downloadId) {
  await ensureLoaded();
  const e = entries.find((x) => x.downloadId === downloadId);
  if (!e) return;
  if (ACTIVE_STATES.has(e.state)) {
    patch(e.id, { state: 'cancelled', error: new MediaError('CANCELLED').toJSON() });
  }
}

// ------------------------------------------------------------------ user actions
export async function cancel(id) {
  await ensureLoaded();
  const e = find(id);
  if (!e) throw new MediaError('INVALID_REQUEST', 'Unknown download.');
  const ctrl = controllers.get(id);
  if (ctrl) ctrl.abort();
  if (e.downloadId != null && (e.state === 'downloading' || e.state === 'paused')) {
    await browser.downloads.cancel(e.downloadId).catch(() => {});
  }
  if (!FINISHED_STATES.has(e.state)) patch(id, { state: 'cancelled', stage: '', error: new MediaError('CANCELLED').toJSON() });
  return find(id);
}

export async function pause(id) {
  await ensureLoaded();
  const e = find(id);
  if (!e || e.downloadId == null) throw new MediaError('INVALID_REQUEST', 'This item cannot be paused.');
  await browser.downloads.pause(e.downloadId);
  patch(id, { state: 'paused' });
  return find(id);
}

export async function resume(id) {
  await ensureLoaded();
  const e = find(id);
  if (!e || e.downloadId == null) throw new MediaError('INVALID_REQUEST', 'This item cannot be resumed.');
  await browser.downloads.resume(e.downloadId);
  patch(id, { state: 'downloading', error: null });
  return find(id);
}

export async function retry(id, { awaitPermission = false } = {}) {
  await ensureLoaded();
  const e = find(id);
  if (!e) throw new MediaError('INVALID_REQUEST', 'Unknown download.');
  if (!e.request || !e.request.url) throw new MediaError('INVALID_REQUEST', 'The original request is not available to retry.');
  if (ACTIVE_STATES.has(e.state)) throw new MediaError('INVALID_REQUEST', 'This item is still active.');
  e.request.awaitPermission = awaitPermission;
  Object.assign(e, { error: null, report: null, progress: 0, received: 0, total: 0, completedAt: 0, createdAt: Date.now() });
  if (e.request.helper) {
    const helper = await import('./helper.js');
    helper.run(e).catch(() => {});
  } else if (e.request.record) {
    const recorder = await import('./recorder.js');
    recorder.run(e).catch(() => {});
  } else if (e.mode === 'mp3') runConversion(e).catch(() => {});
  else runDirect(e).catch(() => {});
  return e;
}

export async function remove(id) {
  await ensureLoaded();
  const e = find(id);
  if (!e) return true;
  if (ACTIVE_STATES.has(e.state)) await cancel(id);
  entries = entries.filter((x) => x.id !== id);
  await persist(true);
  return true;
}

export async function clearCompleted() {
  await ensureLoaded();
  entries = entries.filter((x) => !FINISHED_STATES.has(x.state));
  await persist(true);
  return true;
}

/** Internal helpers shared with the stream recorder (background/recorder.js). */
export const internal = { ensureLoaded, find, patch, createEntry, filenameFor, handToFirefox, waitForPermission, fail, controllers };
