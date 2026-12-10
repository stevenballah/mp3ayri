/**
 * MP3ayri popup controller.
 *
 * Flow: identify the active tab -> inject the detector (activeTab grant) ->
 * merge results from all accessible frames -> render cards -> hand actions to
 * the background download manager.
 */
import { h, clear } from './components/dom.js';
import { icon } from './components/icons.js';
import { createHeader } from './components/header.js';
import { createMediaCard, createSkeletonCard, usableVariants } from './components/media-card.js';
import { createDownloadCard, emptyDownloads } from './components/download-card.js';
import { renderSettingsForm } from './components/settings-form.js';
import { getSettings, updateSettings, onSettingsChanged, getHistory, onHistoryChanged } from '../utils/storage.js';
import { sendToBackground, MSG } from '../utils/messaging.js';
import { originPattern, helperUrlFor } from '../utils/validation.js';
import { domainOf } from '../utils/format.js';
import { baseNameFromUrl, isMeaninglessName } from '../utils/filename.js';
import { ERRORS } from '../utils/errors.js';

const CONTENT_FILES = ['/content/media-scanner.js', '/content/observer.js', '/content/detector.js'];
const SCAN_TIMEOUT_MS = 20_000;
const LIVE_POLL_MS = 500;

// Hosts where Firefox never allows extensions to run scripts.
const RESTRICTED_HOSTS = new Set([
  'accounts-static.cdn.mozilla.net', 'accounts.firefox.com', 'addons.cdn.mozilla.net', 'addons.mozilla.org',
  'api.accounts.firefox.com', 'content.cdn.mozilla.net', 'discovery.addons.mozilla.org', 'install.mozilla.org',
  'oauth.accounts.firefox.com', 'profile.accounts.firefox.com', 'support.mozilla.org', 'sync.services.mozilla.com',
]);

const state = {
  tab: null,
  settings: null,
  frames: new Map(), // frameId -> scan result
  items: [],
  scan: 'idle', // idle | scanning | done | error
  scanError: null,
  history: [],
  live: new Map(), // downloadId -> {received, total, speed, t}
  granted: new Set(),
  view: 'detected',
  helper: { loading: true },
  helperInfo: new Map(), // page URL -> Promise<{ok, data}>
};

const $ = (sel) => document.querySelector(sel);
let header;

// ====================================================================== setup
async function init() {
  header = createHeader({ onSettings: () => switchView('settings') });
  $('#header-slot').replaceWith(header.root);
  setupTabs();

  state.settings = await getSettings();
  onSettingsChanged((s) => {
    state.settings = s;
    renderDownloads();
  });

  state.history = await getHistory();
  onHistoryChanged((list) => {
    state.history = list;
    renderDownloads();
  });
  renderDownloads();
  setInterval(pollLive, LIVE_POLL_MS);

  try {
    const perms = await browser.permissions.getAll();
    (perms.origins || []).forEach((o) => state.granted.add(o));
  } catch {
    /* ignore */
  }
  browser.permissions.onAdded.addListener((p) => (p.origins || []).forEach((o) => state.granted.add(o)));

  renderSettingsForm($('#view-settings-body'), { onToast: toast });
  $('#open-options').addEventListener('click', () => browser.runtime.openOptionsPage());

  state.tab = await getTargetTab();
  header.setDomain(state.tab && state.tab.url ? domainOf(state.tab.url) || state.tab.url.split(':')[0] : 'This page');

  browser.runtime.onMessage.addListener((message, sender) => {
    if (message && message.type === MSG.MEDIA_UPDATED && sender.tab && state.tab && sender.tab.id === state.tab.id) {
      const result = message.payload && message.payload.result;
      if (result && Array.isArray(result.items)) {
        state.frames.set(sender.frameId || 0, result);
        mergeItems();
        renderDetected();
      }
    }
  });

  const params = new URLSearchParams(location.search);
  if (params.get('view')) switchView(params.get('view'));

  if (state.settings.autoScan) scan();
  else renderDetected();
  refreshHelper();
}

async function refreshHelper() {
  const res = await sendToBackground(MSG.HELPER_STATUS);
  state.helper = res.ok ? res.data : { permission: false, installed: false };
  if (state.scan === 'done') renderDetected();
}

async function getTargetTab() {
  const params = new URLSearchParams(location.search);
  try {
    if (params.has('tabId')) return await browser.tabs.get(Number(params.get('tabId')));
    if (params.has('tabUrl')) {
      // Development/testing aid: target a specific tab by exact URL. Only tabs
      // whose URL the extension may already see (host permission) can match.
      const target = params.get('tabUrl');
      const t = (await browser.tabs.query({})).find((x) => x.url === target);
      if (t) return t;
    }
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  } catch {
    return null;
  }
}

function setupTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => switchView(t.dataset.view));
    t.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        switchView(next.dataset.view);
        next.focus();
      }
    });
  });
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll('[role="tab"]').forEach((t) => {
    const on = t.dataset.view === view;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll('[role="tabpanel"]').forEach((p) => {
    p.hidden = p.id !== `view-${view}`;
  });
  $('main').scrollTop = 0;
}

// ====================================================================== scanning
function isRestricted(url) {
  if (!url) return true;
  if (!/^(https?|file|ftp):/i.test(url)) return true;
  try {
    return RESTRICTED_HOSTS.has(new URL(url).hostname);
  } catch {
    return true;
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function runDetection(tabId, allFrames) {
  const target = { tabId, allFrames };
  await browser.scripting.executeScript({ target, files: CONTENT_FILES });
  return browser.scripting.executeScript({
    target,
    func: (opts) => globalThis.__MP3AYRI__.detect(opts),
    args: [{ observe: true, probe: true }],
  });
}

async function scan() {
  state.scan = 'scanning';
  state.scanError = null;
  renderDetected();

  const tab = state.tab;
  if (!tab || isRestricted(tab.url)) {
    finishScanError('PAGE_RESTRICTED');
    return;
  }
  try {
    let results;
    try {
      results = await withTimeout(runDetection(tab.id, true), SCAN_TIMEOUT_MS, 'Scan timed out.');
    } catch (err) {
      // Cross-origin frames without permission can make an all-frames
      // injection fail. Fall back to the top frame only.
      if (/timed out/i.test(String(err && err.message))) throw err;
      results = await withTimeout(runDetection(tab.id, false), SCAN_TIMEOUT_MS, 'Scan timed out.');
    }
    state.frames.clear();
    for (const r of results || []) {
      if (r && r.result && Array.isArray(r.result.items)) state.frames.set(r.frameId || 0, r.result);
    }
    if (!state.frames.size) throw new Error('No frame returned a result.');
    mergeItems();
    state.scan = 'done';
    const usable = state.items.filter((i) => isActionable(i)).length;
    browser.action.setBadgeText({ tabId: tab.id, text: usable ? String(usable) : '' }).catch(() => {});
    if (browser.storage.session) browser.storage.session.set({ lastScan: { count: state.items.length, usable, at: Date.now() } }).catch(() => {});
    renderDetected();
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (/permission|restricted|cannot access|not allowed|privileged/i.test(msg)) finishScanError('PAGE_RESTRICTED', msg);
    else finishScanError('SCAN_FAILED', msg);
  }
}

function finishScanError(code, detail = '') {
  state.scan = 'error';
  state.scanError = { code, message: ERRORS[code].message, detail };
  renderDetected();
}

function mergeItems() {
  const top = state.frames.get(0);
  const topDomain = top ? domainOf(top.page.url) : state.tab ? domainOf(state.tab.url) : '';
  const seen = new Set();
  const items = [];
  const frameIds = [...state.frames.keys()].sort((a, b) => a - b);
  for (const fid of frameIds) {
    const res = state.frames.get(fid);
    for (const it of res.items) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      const frameDomain = fid !== 0 ? domainOf(res.page.url) : '';
      items.push({ ...it, frameId: fid, frameDomain: frameDomain && frameDomain !== topDomain ? frameDomain : '', pageTitle: (top && top.page.title) || res.page.title });
    }
  }
  const pageTitle = (top && top.page.title) || (state.tab && state.tab.title) || '';
  const usableCount = items.filter((i) => isActionable(i)).length;
  let n = 0;
  for (const it of items) {
    if (isActionable(it)) n++;
    it.displayTitle = displayTitle(it, pageTitle, usableCount > 1 ? n : 0);
  }
  state.items = items;
  state.pageTitle = pageTitle;
}

/** Items the user can act on: direct files and recordable streams. */
function isActionable(item) {
  return item.status === 'ok' || item.status === 'recordable';
}

function displayTitle(item, pageTitle, index) {
  if (item.title) return item.title;
  const first = item.variants[0];
  const fromUrl = first ? baseNameFromUrl(first.url) : '';
  if (fromUrl && !isMeaninglessName(fromUrl)) return fromUrl.replace(/[_-]+/g, ' ').trim();
  if (pageTitle) return index ? `${pageTitle} (${index})` : pageTitle;
  return fromUrl || (item.kind === 'video' ? 'Untitled video' : 'Untitled audio');
}

// ====================================================================== detected view
let skeletonTimer = null;

function renderDetected() {
  const root = $('#view-detected');
  clear(root);
  const usable = state.items.filter((i) => isActionable(i));
  const blocked = state.items.filter((i) => !isActionable(i));
  setCount('detected', state.scan === 'done' ? usable.length : null);

  if (state.scan === 'scanning') {
    header.setStatus('scanning', 'Scanning…');
    root.append(
      h(
        'div',
        { class: 'scanning' },
        h('div', { class: 'scan-ring' }, icon('search', 18)),
        h('div', {}, h('div', { class: 'scanning-title', text: 'Scanning this page...' }), h('div', { class: 'scanning-domain', text: state.tab && state.tab.url ? domainOf(state.tab.url) : '' }))
      ),
      createSkeletonCard(),
      createSkeletonCard()
    );
    return;
  }

  if (state.scan === 'idle') {
    header.setStatus('idle', 'Ready');
    root.append(
      h(
        'div',
        { class: 'empty' },
        h('div', { class: 'empty-icon' }, icon('search', 26)),
        h('h3', { text: 'Ready to scan' }),
        h('p', { text: 'Automatic scanning is turned off. Scan this page to find video and audio.' }),
        h('button', { type: 'button', class: 'btn btn-primary', dataset: { action: 'rescan' }, onClick: scan }, icon('search', 15), h('span', { text: 'Scan this page' }))
      )
    );
    return;
  }

  if (state.scan === 'error') {
    header.setStatus('error', state.scanError.code === 'PAGE_RESTRICTED' ? 'Restricted' : 'Scan failed');
    root.append(
      h(
        'div',
        { class: 'empty is-error' },
        h('div', { class: 'empty-icon' }, icon(state.scanError.code === 'PAGE_RESTRICTED' ? 'lock' : 'alert', 26)),
        h('h3', { text: state.scanError.code === 'PAGE_RESTRICTED' ? "This page can't be scanned" : 'Scan failed' }),
        h('p', { text: state.scanError.message }),
        state.scanError.detail && state.scanError.code !== 'PAGE_RESTRICTED' ? h('p', { class: 'small', text: state.scanError.detail }) : null,
        h('button', { type: 'button', class: 'btn btn-secondary', dataset: { action: 'rescan' }, onClick: scan }, icon('refresh', 15), h('span', { text: 'Try again' }))
      )
    );
    return;
  }

  // done
  if (usable.length) header.setStatus('found', `${usable.length} found`);
  else header.setStatus('none', 'No media');

  const ctx = {
    // Getter: cards must always see the latest settings, even after changes in the Settings tab.
    get settings() {
      return state.settings;
    },
    onDownload,
    onConvert,
    onRecord,
    get helper() {
      return state.helper;
    },
    helperInfo,
    onHelperDownload,
    onHelperSetup,
    showDownloads: () => switchView('downloads'),
  };

  if (!usable.length) {
    root.append(
      h(
        'div',
        { class: 'empty' },
        h('div', { class: 'empty-icon' }, icon('search', 26)),
        h('h3', { text: 'No downloadable media found.' }),
        h('p', { text: "MP3ayri couldn't find accessible media files on this page." }),
        h('p', {
          class: 'small',
          text: 'Some websites restrict media access, stream video in protected or segmented formats, or only load media after you press play. Start playback, then rescan.',
        }),
        h('button', { type: 'button', class: 'btn btn-secondary', dataset: { action: 'rescan' }, onClick: scan }, icon('refresh', 15), h('span', { text: 'Rescan' }))
      )
    );
  } else {
    root.append(
      h(
        'div',
        { class: 'list-toolbar' },
        h('span', { class: 'list-count', text: `${usable.length} media file${usable.length === 1 ? '' : 's'} found` }),
        h('button', { type: 'button', class: 'btn btn-ghost btn-small', dataset: { action: 'rescan' }, onClick: scan }, icon('refresh', 13), h('span', { text: 'Rescan' }))
      ),
      h('div', { class: 'card-list' }, usable.map((it) => createMediaCard(it, ctx)))
    );
  }

  if (blocked.length) {
    root.append(
      h(
        'details',
        { class: 'blocked-group', open: !usable.length ? true : null },
        h('summary', {}, icon('chevronDown', 14), h('span', { text: `${blocked.length} not downloadable` })),
        h('div', { class: 'card-list' }, blocked.map((it) => createMediaCard(it, ctx)))
      )
    );
  }
}

function setCount(view, n) {
  const badge = document.querySelector(`[data-view="${view}"] .tab-count`);
  if (!badge) return;
  badge.textContent = n == null ? '' : String(n);
  badge.hidden = n == null || n === 0;
}

// ====================================================================== actions
function requestFor(item, variant, extra = {}) {
  const thumb = item.thumbnail && item.thumbnail.length < 60000 ? item.thumbnail : '';
  const req = {
    url: variant.url,
    kind: item.kind,
    ext: variant.ext || (item.kind === 'audio' ? 'mp3' : 'mp4'),
    title: item.title || '',
    fallbackTitle: state.pageTitle || '',
    pageUrl: (state.tab && state.tab.url) || '',
    thumbnail: thumb,
    mime: variant.mime || '',
    width: variant.width || 0,
    height: variant.height || 0,
    size: variant.size || 0,
    duration: item.duration || 0,
    multiVariant: usableVariants(item).length > 1,
    incognito: Boolean(state.tab && state.tab.incognito),
    ...extra,
  };
  return req;
}

async function onDownload(item, variant) {
  if (state.settings.rememberVideoOption && item.kind === 'video') {
    updateSettings({ lastVideoQuality: variant.height ? String(variant.height) : 'original' }).catch(() => {});
  }
  const res = await sendToBackground(MSG.DOWNLOAD_START, requestFor(item, variant));
  if (res.ok) toast('Download started');
  return res;
}

function isGranted(pattern) {
  if (!pattern) return true;
  const scheme = pattern.split(':')[0];
  return state.granted.has(pattern) || state.granted.has('<all_urls>') || state.granted.has(`${scheme}://*/*`) || state.granted.has('*://*/*');
}

/**
 * Request host permission for the media's origin. MUST be called synchronously
 * from a click handler. Firefox only shows permission prompts for user gestures.
 */
function requestOriginPermission(url) {
  const pattern = originPattern(url);
  if (!pattern || isGranted(pattern)) return null;
  return { pattern, promise: browser.permissions.request({ origins: [pattern] }).catch(() => false) };
}

async function onConvert(item, variant, bitrate) {
  const perm = requestOriginPermission(variant.url); // synchronous, inside the user gesture
  if (state.settings.rememberLastQuality) updateSettings({ lastBitrate: bitrate }).catch(() => {});
  const resPromise = sendToBackground(MSG.CONVERT_START, requestFor(item, variant, { bitrate, awaitPermission: Boolean(perm) }));
  if (!perm) {
    const res = await resPromise;
    if (res.ok) toast('Conversion started');
    return res;
  }
  const [granted, res] = await Promise.all([perm.promise, resPromise]);
  if (!res.ok) return res;
  if (!granted) {
    await sendToBackground(MSG.JOB_CANCEL, { id: res.data.id });
    return { ok: false, error: { ...ERRORS.PERMISSION_REQUIRED, code: 'PERMISSION_REQUIRED', detail: domainOf(variant.url) } };
  }
  state.granted.add(perm.pattern);
  toast('Conversion started');
  return res;
}

/**
 * Record a streamed video. Needs host permission for the page's own site (to
 * install the recorder before the player starts), requested inside the click.
 */
async function onRecord(item, mode, bitrate) {
  const tab = state.tab;
  const perm = requestOriginPermission(tab.url); // synchronous, inside the user gesture
  if (mode === 'mp3' && state.settings.rememberLastQuality) updateSettings({ lastBitrate: bitrate }).catch(() => {});
  const res = await sendToBackground(MSG.RECORD_START, {
    tabId: tab.id,
    pageUrl: tab.url,
    mode,
    title: item.title || '',
    fallbackTitle: state.pageTitle || '',
    thumbnail: item.thumbnail && item.thumbnail.length < 60000 ? item.thumbnail : '',
    duration: item.duration || 0,
    bitrate: mode === 'mp3' ? bitrate : undefined,
    awaitPermission: Boolean(perm),
    incognito: Boolean(tab.incognito),
  });
  if (!res.ok) return res;
  if (perm) {
    const granted = await perm.promise;
    if (!granted) {
      await sendToBackground(MSG.JOB_CANCEL, { id: res.data.id });
      return { ok: false, error: { ...ERRORS.PERMISSION_REQUIRED, code: 'PERMISSION_REQUIRED', detail: domainOf(tab.url) } };
    }
    state.granted.add(perm.pattern);
  }
  toast('Recording started');
  switchView('downloads');
  return res;
}

// ------------------------------------------------------------- Download Helper (yt-dlp)
const noVideoUrl = () => ({ ok: false, error: { ...ERRORS.HELPER_NO_VIDEO_URL, code: 'HELPER_NO_VIDEO_URL' } });

function helperInfo(item) {
  const url = helperUrlFor(item, state.tab && state.tab.url);
  if (!url) return Promise.resolve(noVideoUrl());
  if (!state.helperInfo.has(url)) {
    const p = sendToBackground(MSG.HELPER_INFO, { url }).then((res) => {
      if (!res.ok) state.helperInfo.delete(url);
      return res;
    });
    state.helperInfo.set(url, p);
  }
  return state.helperInfo.get(url);
}

async function onHelperDownload(item, { mode, height, bitrate }) {
  const url = helperUrlFor(item, state.tab && state.tab.url);
  if (!url) return noVideoUrl();
  if (mode === 'mp3' && state.settings.rememberLastQuality) updateSettings({ lastBitrate: bitrate }).catch(() => {});
  const info = state.helperInfo.get(url);
  const meta = info ? await info.then((r) => (r.ok ? r.data : null)) : null;
  const res = await sendToBackground(MSG.HELPER_DOWNLOAD, {
    url,
    mode,
    height: height || undefined,
    bitrate: mode === 'mp3' ? bitrate : undefined,
    title: (meta && meta.title) || item.title || state.pageTitle || '',
    thumbnail: item.thumbnail && item.thumbnail.length < 60000 ? item.thumbnail : (meta && meta.thumbnail) || '',
    duration: item.duration || (meta && meta.duration) || 0,
  });
  if (res.ok) {
    toast('Download started');
    switchView('downloads');
  }
  return res;
}

/** One-click setup: ask for the native-messaging permission (inside the click), then check. */
function onHelperSetup() {
  const asked = state.helper.permission ? Promise.resolve(true) : browser.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false);
  asked.then(async (granted) => {
    if (!granted) {
      toast('Permission is needed to talk to the Download Helper', 'error');
      return;
    }
    state.helper = { loading: true };
    renderDetected();
    await refreshHelper();
    if (!state.helper.installed) browser.tabs.create({ url: browser.runtime.getURL('options/settings.html#helper') });
  });
}

const downloadActions = {
  cancel: (e) => sendToBackground(MSG.JOB_CANCEL, { id: e.id }),
  pause: (e) => sendToBackground(MSG.JOB_PAUSE, { id: e.id }).then(reportError),
  resume: (e) => sendToBackground(MSG.JOB_RESUME, { id: e.id }).then(reportError),
  remove: (e) => sendToBackground(MSG.JOB_REMOVE, { id: e.id }),
  retry: (e) => {
    const perm = e.mode === 'mp3' || (e.request && e.request.record) ? requestOriginPermission(e.request.url) : null; // inside the click
    const p = sendToBackground(MSG.JOB_RETRY, { id: e.id, awaitPermission: Boolean(perm) }).then(reportError);
    if (perm) {
      perm.promise.then((granted) => {
        if (granted) state.granted.add(perm.pattern);
        else sendToBackground(MSG.JOB_CANCEL, { id: e.id });
      });
    }
    return p;
  },
  open: (e) => {
    if (e.request && e.request.helper) return sendToBackground(MSG.HELPER_REVEAL, { id: e.id, show: false }).then(reportError);
    // downloads.open must run directly inside the user's click.
    browser.downloads.open(e.downloadId).catch((err) => toast(fileError(err), 'error'));
  },
  show: (e) => {
    if (e.request && e.request.helper) return sendToBackground(MSG.HELPER_REVEAL, { id: e.id, show: true }).then(reportError);
    browser.downloads.show(e.downloadId).catch((err) => toast(fileError(err), 'error'));
  },
};

function fileError(err) {
  const m = String((err && err.message) || err);
  return /exist|not found|invalid/i.test(m) ? 'The file no longer exists on disk.' : `Could not open the file: ${m}`;
}

function reportError(res) {
  if (res && !res.ok) toast(res.error.message, 'error');
  return res;
}

// ====================================================================== downloads view
const cardCache = new Map(); // entryId -> {el, sig}

function structuralSig(entry) {
  return [entry.state, entry.downloadId, entry.filename, entry.error && entry.error.code, entry.thumbnail ? 1 : 0].join('|');
}

function renderDownloads() {
  const root = $('#view-downloads');
  const settings = state.settings || {};
  const visible = state.history.filter((e) => settings.showCompleted !== false || e.state !== 'complete');
  const active = state.history.filter((e) => ['waiting', 'preparing', 'recording', 'fetching', 'converting', 'saving', 'downloading', 'paused'].includes(e.state));
  setCount('downloads', active.length || null);

  let toolbar = root.querySelector('.list-toolbar');
  let list = root.querySelector('.card-list');
  if (!visible.length) {
    clear(root);
    cardCache.clear();
    root.append(emptyDownloads());
    return;
  }
  if (!list) {
    clear(root);
    toolbar = h('div', { class: 'list-toolbar' });
    list = h('div', { class: 'card-list' });
    root.append(toolbar, list);
  }
  clear(toolbar);
  const finished = state.history.filter((e) => ['complete', 'failed', 'cancelled'].includes(e.state)).length;
  toolbar.append(
    h('span', { class: 'list-count', text: active.length ? `${active.length} active · ${visible.length} total` : `${visible.length} item${visible.length === 1 ? '' : 's'}` }),
    finished
      ? h(
          'button',
          { type: 'button', class: 'btn btn-ghost btn-small', dataset: { action: 'clear-completed' }, onClick: () => sendToBackground(MSG.JOBS_CLEAR_COMPLETED) },
          icon('trash', 13),
          h('span', { text: 'Clear completed' })
        )
      : null
  );

  const ids = new Set(visible.map((e) => e.id));
  for (const [id, c] of cardCache) {
    if (!ids.has(id)) {
      c.el.remove();
      cardCache.delete(id);
    }
  }
  let prev = null;
  for (const entry of visible) {
    const live = entry.downloadId != null ? state.live.get(entry.downloadId) : null;
    const fresh = createDownloadCard(entry, live, downloadActions);
    const sig = structuralSig(entry);
    const cached = cardCache.get(entry.id);
    let el;
    if (cached && cached.sig === sig) {
      // Same buttons/state: update progress parts in place so clicks are never lost.
      el = cached.el;
      for (const sel of ['.progress', '.dl-detail', '.dl-meta']) {
        const a = el.querySelector(sel);
        const b = fresh.querySelector(sel);
        if (a && b) a.replaceWith(b);
        else if (!a && b) el.append(b);
        else if (a && !b) a.remove();
      }
    } else {
      el = fresh;
      if (cached) cached.el.replaceWith(el);
      cardCache.set(entry.id, { el, sig });
    }
    if (prev ? prev.nextSibling !== el : list.firstChild !== el) {
      if (prev) prev.after(el);
      else list.prepend(el);
    }
    prev = el;
  }
}

async function pollLive() {
  const active = state.history.filter((e) => (e.state === 'downloading' || e.state === 'paused') && e.downloadId != null);
  if (!active.length) return;
  let changed = false;
  for (const e of active) {
    const [item] = await browser.downloads.search({ id: e.downloadId }).catch(() => []);
    if (!item) continue;
    const prev = state.live.get(e.downloadId);
    const now = Date.now();
    let speed = prev ? prev.speed : 0;
    if (prev && now > prev.t) {
      const inst = ((item.bytesReceived - prev.received) * 1000) / (now - prev.t);
      speed = item.paused ? 0 : prev.speed ? prev.speed * 0.6 + inst * 0.4 : inst;
    }
    const next = { received: item.bytesReceived, total: item.totalBytes, speed, t: now, canResume: item.canResume };
    if (!prev || prev.received !== next.received || prev.total !== next.total) changed = true;
    state.live.set(e.downloadId, next);
  }
  if (changed) renderDownloads();
}

// ====================================================================== toast
let toastTimer = null;
function toast(text, kind = 'info') {
  const el = $('#toast');
  clear(el);
  el.className = `toast is-${kind} is-visible`;
  el.append(icon(kind === 'error' ? 'alert' : 'checkCircle', 14), h('span', { text }));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2600);
}

init().catch((err) => {
  console.error('[MP3ayri] popup init failed', err);
  finishScanError('SCAN_FAILED', String(err && err.message));
});
