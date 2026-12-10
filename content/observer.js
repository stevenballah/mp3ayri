/*
 * MP3ayri dynamic media observer (content script, classic script).
 *
 * After the first scan, watches the page for media that appears later:
 * new <video>/<audio>/<source> elements, src changes, and media events
 * (loadedmetadata, loadeddata, durationchange, canplay, play).
 * Rescans are debounced and rate-limited; only real changes are reported.
 */
(() => {
  'use strict';
  const NS = (globalThis.__MP3AYRI__ = globalThis.__MP3AYRI__ || {});
  if (NS.observer) return;

  const MEDIA_EVENTS = ['loadedmetadata', 'loadeddata', 'durationchange', 'canplay', 'play'];
  const DEBOUNCE_MS = 700;
  const MIN_INTERVAL_MS = 1500;
  const MAX_LIFETIME_MS = 2 * 60 * 60 * 1000; // stop watching a page after 2h

  let mutationObserver = null;
  let timer = null;
  let lastRun = 0;
  let running = false;
  let startedAt = 0;
  let signatures = new Map(); // id -> signature string

  function signatureOf(item) {
    return [item.status, Math.round(item.duration || 0), item.width, item.height, item.variants.length, item.thumbnail ? 1 : 0, item.pageUrl || ''].join('|');
  }

  function remember(items) {
    signatures = new Map(items.map((it) => [it.id, signatureOf(it)]));
  }

  function isMediaNode(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = node.tagName;
    if (tag === 'VIDEO' || tag === 'AUDIO' || tag === 'SOURCE') return true;
    return typeof node.querySelector === 'function' && node.querySelector('video, audio') !== null;
  }

  function relevant(mutations) {
    for (const m of mutations) {
      if (m.type === 'attributes') {
        const t = m.target && m.target.tagName;
        if (t === 'VIDEO' || t === 'AUDIO' || t === 'SOURCE') return true;
      } else if (m.type === 'childList') {
        for (const n of m.addedNodes) if (isMediaNode(n)) return true;
        for (const n of m.removedNodes) if (isMediaNode(n)) return true;
      }
    }
    return false;
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    const wait = Math.max(DEBOUNCE_MS, MIN_INTERVAL_MS - (Date.now() - lastRun));
    timer = setTimeout(run, wait);
  }

  async function run() {
    timer = null;
    if (running) return schedule();
    if (Date.now() - startedAt > MAX_LIFETIME_MS) return stop();
    running = true;
    lastRun = Date.now();
    try {
      const result = await NS.scanner.scan({ probe: true });
      const newIds = [];
      let changed = result.items.length !== signatures.size;
      for (const it of result.items) {
        const prev = signatures.get(it.id);
        if (prev === undefined) {
          newIds.push(it.id);
          changed = true;
        } else if (prev !== signatureOf(it)) {
          changed = true;
        }
      }
      if (changed) {
        remember(result.items);
        await browser.runtime.sendMessage({
          type: 'mp3ayri:media:updated',
          payload: { result, newIds },
        });
      }
    } catch (err) {
      // "Extension context invalidated" or similar: the add-on was reloaded/removed.
      if (/context invalidated|dead object|disconnected/i.test(String(err && err.message))) stop();
    } finally {
      running = false;
    }
  }

  function onMediaEvent(e) {
    const t = e.target && e.target.tagName;
    if (t === 'VIDEO' || t === 'AUDIO') schedule();
  }

  function start(initialItems) {
    if (initialItems) remember(initialItems);
    if (mutationObserver) return;
    startedAt = Date.now();
    mutationObserver = new MutationObserver((mutations) => {
      if (relevant(mutations)) schedule();
    });
    mutationObserver.observe(document.documentElement || document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'poster', 'type'],
    });
    for (const ev of MEDIA_EVENTS) document.addEventListener(ev, onMediaEvent, true);
  }

  function stop() {
    if (mutationObserver) mutationObserver.disconnect();
    mutationObserver = null;
    for (const ev of MEDIA_EVENTS) document.removeEventListener(ev, onMediaEvent, true);
    if (timer) clearTimeout(timer);
    timer = null;
  }

  NS.observer = { start, stop, remember, isActive: () => Boolean(mutationObserver) };
})();
