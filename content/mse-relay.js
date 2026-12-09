/*
 * MP3ayri stream recorder relay (isolated content script, document_start).
 *
 * Asks the background whether this tab is being recorded. If not, it tells
 * the page hook to switch off and does nothing else. If it is:
 *   - forwards captured chunks from the hook to the background (runtime port)
 *   - plays the target video from the start, muted, at the chosen speed
 *   - shows a small "Recording" pill with progress and Cancel
 *   - reports when playback reaches the end
 */
(() => {
  'use strict';
  if (globalThis.__mp3ayriRelay) return;
  globalThis.__mp3ayriRelay = true;
  if (window !== window.top) {
    window.postMessage({ __mp3ayriRecorder: 'off' }, '*');
    return;
  }

  let bg = null;
  let config = null;
  let target = null;
  let finished = false;
  let restore = null;
  let overlay = null;
  let timers = [];
  let pausedTicks = 0;

  function hookOff() {
    window.postMessage({ __mp3ayriRecorder: 'off' }, '*');
  }

  async function start() {
    let res = null;
    try {
      res = await browser.runtime.sendMessage({ type: 'mp3ayri:record:hello' });
    } catch {
      res = null;
    }
    if (!res || !res.armed) return hookOff();
    config = res;

    bg = browser.runtime.connect({ name: 'mp3ayri-recorder' });
    bg.onMessage.addListener((msg) => {
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'status') updateOverlay(msg.text, msg.progress);
      if (msg.type === 'stop') stop(msg.text || '');
    });
    bg.onDisconnect.addListener(() => stop(''));

    const channel = new MessageChannel();
    channel.port1.onmessage = (e) => {
      const d = e.data;
      if (!d || typeof d.type !== 'string' || !bg) return;
      if (d.type === 'sb') {
        bg.postMessage({ type: 'sb', msId: Number(d.msId), sbId: Number(d.sbId), mime: String(d.mime).slice(0, 200) });
      } else if (d.type === 'chunk' && d.blob) {
        bg.postMessage({
          type: 'chunk',
          msId: Number(d.msId),
          sbId: Number(d.sbId),
          init: Boolean(d.init),
          encrypted: Boolean(d.encrypted),
          start: d.start == null ? null : Number(d.start),
          end: d.end == null ? null : Number(d.end),
          msDuration: Number(d.msDuration) || 0,
          blob: d.blob,
        });
      }
    };
    window.postMessage({ __mp3ayriRecorder: 'connect' }, '*', [channel.port2]);

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup, { once: true });
    else setup();
  }

  function pickTarget() {
    const videos = [...document.querySelectorAll('video, audio')];
    let best = null;
    let bestScore = Infinity;
    for (const v of videos) {
      const d = Number(v.duration);
      if (!Number.isFinite(d) || d <= 0) continue;
      const score = config.targetDuration > 0 ? Math.abs(d - config.targetDuration) : -d;
      if (config.targetDuration > 0 && score > Math.max(3, config.targetDuration * 0.02)) continue;
      if (score < bestScore) {
        best = v;
        bestScore = score;
      }
    }
    return best;
  }

  function setup() {
    overlay = createOverlay();
    updateOverlay('Waiting for the video to start…', 0);
    timers.push(setInterval(tick, 500));
  }

  function tick() {
    if (finished) return;
    if (!target || !target.isConnected) {
      const t = pickTarget();
      if (t && t !== target) attach(t);
      return;
    }
    if (target.mediaKeys) {
      bg.postMessage({ type: 'drm' });
      return stop('');
    }
    if (target.playbackRate !== config.speed) target.playbackRate = config.speed;
    // Nudge the player if it pauses itself while recording (it will resume
    // only when it has data; we never seek or skip).
    if (target.paused && !target.ended && target.readyState >= 2) {
      pausedTicks++;
      if (pausedTicks % 8 === 0) target.play().catch(() => {});
    } else pausedTicks = 0;
    if (!target.muted) target.muted = true;
    const d = Number(target.duration) || config.targetDuration || 0;
    bg.postMessage({ type: 'progress', currentTime: target.currentTime, duration: d, paused: target.paused });
    if (target.ended || (d > 0 && target.currentTime >= d - 0.25 && target.paused)) done();
  }

  function attach(v) {
    target = v;
    restore = { muted: v.muted, rate: v.playbackRate };
    v.muted = true;
    if (v.currentTime > 1) v.currentTime = 0; // record from the beginning
    v.playbackRate = config.speed;
    const p = v.play();
    if (p && p.catch) p.catch(() => updateOverlay('Press play on the video to start recording', 0));
    v.addEventListener('ended', done);
  }

  function done() {
    if (finished) return;
    finished = true;
    bg.postMessage({ type: 'ended' });
    updateOverlay('Finishing recording…', 1);
  }

  function stop(text) {
    finished = true;
    timers.forEach(clearInterval);
    timers = [];
    hookOff();
    if (target && restore) {
      try {
        target.playbackRate = restore.rate;
        target.muted = restore.muted;
      } catch {
        /* ignore */
      }
    }
    if (text) {
      updateOverlay(text, 1);
      setTimeout(removeOverlay, 4000);
    } else removeOverlay();
    try {
      if (bg) bg.disconnect();
    } catch {
      /* ignore */
    }
    bg = null;
  }

  // ------------------------------------------------------------- overlay (closed shadow DOM)
  function createOverlay() {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      .pill{display:flex;align-items:center;gap:10px;padding:9px 12px;border-radius:12px;background:#191B20;color:#fff;
        font:600 12.5px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;border:1px solid rgba(124,92,255,.45);
        box-shadow:0 12px 30px -10px rgba(0,0,0,.6)}
      .dot{width:9px;height:9px;border-radius:50%;background:#F06464;animation:p 1.2s infinite}
      @keyframes p{50%{opacity:.35}}
      .bar{width:90px;height:4px;border-radius:4px;background:rgba(255,255,255,.12);overflow:hidden}
      .fill{height:100%;width:0;background:linear-gradient(90deg,#7C5CFF,#A78BFA)}
      button{all:unset;cursor:pointer;color:#A0A3AD;font-weight:600;padding:2px 6px;border-radius:6px}
      button:hover{color:#fff;background:rgba(255,255,255,.08)}`;
    const pill = document.createElement('div');
    pill.className = 'pill';
    const dot = document.createElement('span');
    dot.className = 'dot';
    const label = document.createElement('span');
    const bar = document.createElement('span');
    bar.className = 'bar';
    const fill = document.createElement('span');
    fill.className = 'fill';
    bar.append(fill);
    const cancel = document.createElement('button');
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => {
      if (bg) bg.postMessage({ type: 'cancel' });
      stop('Recording cancelled');
    });
    pill.append(dot, label, bar, cancel);
    root.append(style, pill);
    (document.body || document.documentElement).append(host);
    return { host, label, fill, cancel };
  }

  function updateOverlay(text, progress) {
    if (!overlay) return;
    overlay.label.textContent = `MP3ayri · ${text}`;
    if (Number.isFinite(progress)) overlay.fill.style.width = `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%`;
    if (finished) overlay.cancel.style.display = 'none';
  }

  function removeOverlay() {
    if (overlay) overlay.host.remove();
    overlay = null;
  }

  start();
})();
