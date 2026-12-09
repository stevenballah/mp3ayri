/**
 * Stream recorder (background).
 *
 * For sites that play video through MediaSource (YouTube, many players), there
 * is no file to download. With the user's permission for that site, MP3ayri:
 *   1. registers two document_start scripts for the site (page hook + relay),
 *   2. reloads the tab so the hook sees the player from its very first byte,
 *   3. lets the video play from the start (muted, at the chosen speed) while the
 *      hook copies what the player appends,
 *   4. orders and joins the captured audio/video with FFmpeg (no re-encode), or
 *      encodes the audio to MP3,
 *   5. saves the result through the downloads API.
 * DRM-protected (EME) media is detected and refused.
 */
import { internal as M } from './download-manager.js';
import { getSettings } from '../utils/storage.js';
import { MediaError } from '../utils/errors.js';
import { originPattern, inspectMp3, validateShape } from '../utils/validation.js';
import { RECORD_REQUEST_SCHEMA } from '../utils/messaging.js';
import { formatDuration, domainOf } from '../utils/format.js';
import { planRecording, buildJob } from '../audio/stream-muxer.js';
import { engine } from '../audio/audio-converter.js';
import { notify } from './notifications.js';
import * as keepalive from './keepalive.js';

const SCRIPT_PREFIX = 'mp3ayri-rec-';
const CONNECT_TIMEOUT_MS = 45_000;
const STALL_TIMEOUT_MS = 90_000;
const sessions = new Map(); // tabId -> session

function scriptIdFor(pattern) {
  let h = 0x811c9dc5;
  for (let i = 0; i < pattern.length; i++) {
    h ^= pattern.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${SCRIPT_PREFIX}${(h >>> 0).toString(36)}`;
}

export async function init() {
  // Remove registrations left behind by an extension reload.
  try {
    const regs = await browser.scripting.getRegisteredContentScripts();
    const ids = regs.map((r) => r.id).filter((id) => id.startsWith(SCRIPT_PREFIX));
    if (ids.length) await browser.scripting.unregisterContentScripts({ ids });
  } catch {
    /* ignore */
  }
}

async function ensureScripts(pattern) {
  const base = scriptIdFor(pattern);
  const ids = [`${base}-hook`, `${base}-relay`];
  const existing = await browser.scripting.getRegisteredContentScripts({ ids });
  if (existing.length === 2) return;
  if (existing.length) await browser.scripting.unregisterContentScripts({ ids: existing.map((e) => e.id) });
  await browser.scripting.registerContentScripts([
    { id: ids[0], matches: [pattern], js: ['content/mse-hook.js'], runAt: 'document_start', world: 'MAIN', allFrames: false, persistAcrossSessions: false },
    { id: ids[1], matches: [pattern], js: ['content/mse-relay.js'], runAt: 'document_start', allFrames: false, persistAcrossSessions: false },
  ]);
}

async function releaseScripts(pattern) {
  for (const s of sessions.values()) if (s.pattern === pattern) return;
  const base = scriptIdFor(pattern);
  await browser.scripting.unregisterContentScripts({ ids: [`${base}-hook`, `${base}-relay`] }).catch(() => {});
}

// ------------------------------------------------------------------ public API
export async function startRecording(payload) {
  const problem = validateShape(payload, RECORD_REQUEST_SCHEMA);
  if (problem) throw new MediaError('INVALID_REQUEST', problem);
  if (!['video', 'mp3'].includes(payload.mode)) throw new MediaError('INVALID_REQUEST', 'Unknown recording mode.');
  if (!/^https?:/i.test(payload.pageUrl) || !originPattern(payload.pageUrl)) throw new MediaError('INVALID_REQUEST', 'This page cannot be recorded.');
  if (payload.mode === 'mp3' && ![320, 256, 192, 128, 96].includes(payload.bitrate)) throw new MediaError('INVALID_REQUEST', 'Unsupported bitrate.');
  if (sessions.has(payload.tabId)) throw new MediaError('INVALID_REQUEST', 'This tab is already being recorded.');
  await M.ensureLoaded();
  const req = {
    url: payload.pageUrl,
    pageUrl: payload.pageUrl,
    kind: 'video',
    ext: payload.mode === 'mp3' ? 'mp3' : 'webm',
    title: payload.title || '',
    fallbackTitle: payload.fallbackTitle || '',
    thumbnail: payload.thumbnail || '',
    duration: payload.duration || 0,
    bitrate: payload.mode === 'mp3' ? payload.bitrate : undefined,
    tabId: payload.tabId,
    incognito: Boolean(payload.incognito),
    awaitPermission: payload.awaitPermission === true,
    record: true,
  };
  const entry = M.createEntry(payload.mode === 'mp3' ? 'mp3' : 'video', req, { state: 'waiting', format: payload.mode === 'mp3' ? 'MP3' : 'Recording' });
  run(entry).catch(() => {});
  return entry;
}

/** Content script asks: is this tab being recorded? */
export function onHello(sender) {
  const s = sender && sender.tab ? sessions.get(sender.tab.id) : null;
  if (!s || s.port || sender.frameId !== 0 || s.phase !== 'armed') return { armed: false };
  return { armed: true, targetDuration: s.targetDuration, speed: s.speed };
}

export function onConnect(port) {
  if (port.name !== 'mp3ayri-recorder') return;
  const tabId = port.sender && port.sender.tab ? port.sender.tab.id : -1;
  const s = sessions.get(tabId);
  if (!s || s.port || s.phase !== 'armed') {
    port.disconnect();
    return;
  }
  s.port = port;
  s.phase = 'recording';
  s.lastActivity = Date.now();
  port.onMessage.addListener((msg) => {
    try {
      handlePortMessage(s, msg);
    } catch (err) {
      s.reject(err);
    }
  });
  port.onDisconnect.addListener(() => {
    s.port = null;
    if (s.phase === 'recording') s.reject(new MediaError('RECORDING_FAILED', 'The tab was closed or left the page during recording.'));
  });
}

// ------------------------------------------------------------------ session
export async function run(entry) {
  const req = entry.request;
  const ctrl = new AbortController();
  M.controllers.set(entry.id, ctrl);
  keepalive.acquire();
  const pattern = originPattern(req.pageUrl);
  let session = null;
  try {
    const settings = await getSettings();
    M.patch(entry.id, { state: 'waiting', stage: `Waiting for permission to record on ${domainOf(req.pageUrl)}…`, error: null, progress: 0, downloadId: null, warning: '' });
    let permitted = await browser.permissions.contains({ origins: [pattern] }).catch(() => false);
    if (!permitted && req.awaitPermission) permitted = await M.waitForPermission(req.pageUrl, ctrl.signal);
    if (!permitted) throw new MediaError('PERMISSION_REQUIRED', domainOf(req.pageUrl));

    await ensureScripts(pattern);
    session = {
      entry,
      tabId: req.tabId,
      pattern,
      phase: 'armed',
      port: null,
      speed: settings.recordingSpeed,
      targetDuration: Number(req.duration) || 0,
      maxBytes: settings.maxConversionSizeMB * 1048576,
      tracks: new Map(),
      msDurations: {},
      bytes: 0,
      lastActivity: Date.now(),
      lastTime: -1,
      lastPatch: 0,
    };
    const finished = new Promise((resolve, reject) => {
      session.resolve = resolve;
      session.reject = reject;
    });
    sessions.set(req.tabId, session);
    ctrl.signal.addEventListener('abort', () => session.reject(new MediaError('CANCELLED')), { once: true });

    M.patch(entry.id, { state: 'recording', stage: 'Reloading the page to record from the start…', progress: 0 });
    await browser.tabs.reload(req.tabId);

    const startedAt = Date.now();
    const watchdog = setInterval(() => {
      if (session.phase === 'armed' && Date.now() - startedAt > CONNECT_TIMEOUT_MS) {
        session.reject(new MediaError('NO_PLAYER', 'The recorder did not start on the reloaded page.'));
      } else if (session.phase === 'recording' && Date.now() - session.lastActivity > STALL_TIMEOUT_MS) {
        session.reject(new MediaError('RECORDING_STALLED'));
      }
    }, 2000);
    try {
      await finished;
    } finally {
      clearInterval(watchdog);
    }

    session.phase = 'finalizing';
    tell(session, { type: 'status', text: 'Processing recording…', progress: 1 });
    await finalize(session, settings, ctrl.signal);
    tell(session, { type: 'stop', text: 'Recording saved ✓' });
  } catch (err) {
    if (session) tell(session, { type: 'stop', text: err instanceof MediaError && err.code === 'CANCELLED' ? 'Recording cancelled' : 'Recording failed' });
    M.fail(entry, err);
  } finally {
    if (session) {
      session.phase = 'closed';
      sessions.delete(session.tabId);
      try {
        if (session.port) session.port.disconnect();
      } catch {
        /* ignore */
      }
      session.tracks.clear();
    }
    await releaseScripts(pattern).catch(() => {});
    M.controllers.delete(entry.id);
    keepalive.release();
  }
}

function tell(session, msg) {
  try {
    if (session.port) session.port.postMessage(msg);
  } catch {
    /* ignore */
  }
}

function handlePortMessage(s, msg) {
  if (!msg || typeof msg.type !== 'string' || s.phase !== 'recording') return;
  switch (msg.type) {
    case 'sb': {
      const key = `${msg.msId}:${msg.sbId}`;
      if (!s.tracks.has(key)) s.tracks.set(key, { msId: Number(msg.msId), sbId: Number(msg.sbId), mime: String(msg.mime || ''), runs: [], segs: [], bytes: 0, cur: -1 });
      break;
    }
    case 'chunk': {
      if (!(msg.blob instanceof Blob)) return;
      if (msg.encrypted) throw new MediaError('DRM_PROTECTED');
      const key = `${msg.msId}:${msg.sbId}`;
      let t = s.tracks.get(key);
      if (!t) {
        t = { msId: Number(msg.msId), sbId: Number(msg.sbId), mime: '', runs: [], segs: [], bytes: 0, cur: -1 };
        s.tracks.set(key, t);
      }
      const blob = msg.blob;
      t.bytes += blob.size;
      s.bytes += blob.size;
      s.lastActivity = Date.now();
      if (s.bytes > s.maxBytes) throw new MediaError('FILE_TOO_LARGE', 'The recording exceeded the size limit set in Settings.');
      if (msg.msDuration > 0) s.msDurations[t.msId] = Math.max(s.msDurations[t.msId] || 0, msg.msDuration);
      const hasRange = Number.isFinite(msg.start) && Number.isFinite(msg.end) && msg.end > msg.start;
      if (msg.init) {
        t.runs.push({ part: blob });
        t.cur = t.runs.length - 1;
        // An init segment that also carried media: the media is inside the init part.
        if (hasRange) t.segs.push({ run: t.cur, start: msg.start, end: msg.end, parts: [] });
      } else if (t.cur >= 0) {
        if (hasRange) t.segs.push({ run: t.cur, start: msg.start, end: msg.end, parts: [blob] });
        else if (t.segs.length && t.segs[t.segs.length - 1].run === t.cur) t.segs[t.segs.length - 1].parts.push(blob);
        else t.runs[t.cur].part = new Blob([t.runs[t.cur].part, blob]);
      }
      break;
    }
    case 'progress': {
      const ct = Number(msg.currentTime) || 0;
      const d = Number(msg.duration) || s.targetDuration || 0;
      if (Math.abs(ct - s.lastTime) > 0.05) s.lastActivity = Date.now();
      s.lastTime = ct;
      if (Date.now() - s.lastPatch < 500) return;
      s.lastPatch = Date.now();
      const progress = d > 0 ? Math.min(1, ct / d) : 0;
      const stage = msg.paused && ct < 0.5 ? 'Waiting for playback…' : `Recording at ${s.speed}× · ${formatDuration(ct) || '00:00'} / ${formatDuration(d) || '--:--'}`;
      M.patch(s.entry.id, { progress, stage }, false);
      tell(s, { type: 'status', text: `Recording ${Math.round(progress * 100)}%`, progress });
      break;
    }
    case 'ended':
      s.resolve();
      break;
    case 'cancel':
      s.reject(new MediaError('CANCELLED'));
      break;
    case 'drm':
      throw new MediaError('DRM_PROTECTED');
    default:
      break;
  }
}

async function finalize(s, settings, signal) {
  const entry = s.entry;
  const req = entry.request;
  const plan = planRecording(s.tracks, s.msDurations, s.targetDuration);
  if (plan.error) throw new MediaError(plan.error);
  const job = buildJob(plan, entry.mode === 'mp3' ? 'mp3' : 'video', {
    bitrate: req.bitrate,
    title: settings.embedMetadata ? req.title || req.fallbackTitle : '',
    channels: settings.mp3Channels,
    sampleRate: settings.mp3SampleRate,
    makeBlob: (parts) => new Blob(parts),
  });
  if (job.error) throw new MediaError(job.error);

  const warning = plan.coverage < 0.97 ? `Only ${Math.round(plan.coverage * 100)}% of the stream was captured (playback skipped or stalled).` : '';
  M.patch(entry.id, {
    state: 'converting',
    stage: entry.mode === 'mp3' ? `Encoding MP3 at ${req.bitrate} kbps…` : 'Joining audio and video…',
    progress: 0,
    warning,
    sourceSize: s.bytes,
  });
  let last = 0;
  const result = await engine.run(
    { files: job.files, texts: job.texts, args: job.args, output: job.output, duration: job.duration },
    {
      signal,
      onProgress: ({ progress }) => {
        if (Date.now() - last < 250) return;
        last = Date.now();
        M.patch(entry.id, { progress }, false);
      },
    }
  );
  const bytes = result.data;
  let report = { encoderArgs: job.args.map((a) => (a.startsWith('/input/') ? 'input' : a)), coverage: plan.coverage, capturedBytes: s.bytes, pieces: (plan.video || plan.audio).pieces.length };
  if (entry.mode === 'mp3') {
    const check = inspectMp3(bytes);
    if (!check.valid) throw new MediaError('CONVERSION_FAILED', check.reason);
    if (check.bitrate !== Number(req.bitrate)) throw new MediaError('CONVERSION_FAILED', `Encoder produced ${check.bitrate} kbps instead of ${req.bitrate} kbps.`);
    report = { ...report, measuredBitrate: check.bitrate, sampleRate: check.sampleRate, channels: check.channels };
  } else if (bytes.byteLength < 1024) {
    throw new MediaError('CONVERSION_FAILED', 'The joined recording is empty.');
  }

  M.patch(entry.id, { state: 'saving', stage: 'Saving…', progress: 1, report, outputSize: bytes.byteLength, ext: job.ext, format: job.ext.toUpperCase() });
  const type = job.ext === 'mp3' ? 'audio/mpeg' : job.ext === 'mp4' ? 'video/mp4' : job.ext === 'webm' ? 'video/webm' : 'video/x-matroska';
  const objectUrl = URL.createObjectURL(new Blob([bytes], { type }));
  const filename =
    entry.plannedFilename ||
    M.filenameFor({ ...req, url: '', bitrate: req.bitrate }, entry.mode === 'mp3' ? 'mp3' : 'video', settings, job.ext);
  M.patch(entry.id, { plannedFilename: filename });
  await M.handToFirefox(entry, objectUrl, filename, settings, objectUrl);
  if (entry.mode === 'mp3') notify('conversion', 'Your MP3 file is ready to download.');
}

/** For tests/diagnostics. */
export function activeSessions() {
  return [...sessions.values()].map((s) => ({ tabId: s.tabId, phase: s.phase, bytes: s.bytes, tracks: s.tracks.size }));
}
