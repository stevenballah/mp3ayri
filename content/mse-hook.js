/*
 * MP3ayri stream recorder hook. Runs in the PAGE's JavaScript world
 * (scripting.registerContentScripts, world: "MAIN", run_at: document_start),
 * only on a site the user chose to record from, and only until the relay
 * says whether this tab is being recorded.
 *
 * It wraps MediaSource.addSourceBuffer and SourceBuffer.appendBuffer to copy
 * the bytes the site's own player feeds to the browser, plus the time range
 * each append added (from SourceBuffer.buffered). It never fetches anything,
 * never touches encryption, and passes every call through unchanged.
 */
(() => {
  'use strict';
  if (window.__mp3ayriMseHook) return;
  Object.defineProperty(window, '__mp3ayriMseHook', { value: true });

  const MAX_PENDING_BYTES = 96 * 1024 * 1024; // buffered before the relay answers
  let mode = 'pending'; // pending | armed | off
  let port = null;
  let pending = [];
  let pendingBytes = 0;
  let msSeq = 0;
  let sbSeq = 0;
  const msIds = new WeakMap();
  const sbInfo = new WeakMap();

  function send(msg, transfer) {
    if (mode === 'off') return;
    if (port) {
      port.postMessage(msg, transfer || []);
      return;
    }
    const size = msg.size || 0;
    if (pendingBytes + size > MAX_PENDING_BYTES) return;
    pendingBytes += size;
    pending.push([msg, transfer]);
  }

  function ranges(tr) {
    const out = [];
    try {
      for (let i = 0; i < tr.length; i++) out.push([tr.start(i), tr.end(i)]);
    } catch {
      /* SourceBuffer removed */
    }
    return out;
  }

  /** The part of `after` not already in `before`: {start, end} or null. */
  function added(before, after) {
    let start = Infinity;
    let end = -Infinity;
    let total = 0;
    for (const [s, e] of after) {
      // Subtract every `before` range from [s, e].
      let parts = [[s, e]];
      for (const [bs, be] of before) {
        const next = [];
        for (const [ps, pe] of parts) {
          if (be <= ps || bs >= pe) next.push([ps, pe]);
          else {
            if (bs > ps) next.push([ps, bs]);
            if (be < pe) next.push([be, pe]);
          }
        }
        parts = next;
      }
      for (const [ps, pe] of parts) {
        if (pe - ps < 0.001) continue;
        start = Math.min(start, ps);
        end = Math.max(end, pe);
        total += pe - ps;
      }
    }
    return total > 0.001 ? { start, end } : null;
  }

  function isInit(b) {
    if (b.length < 8) return false;
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return true; // WebM EBML header
    const box = String.fromCharCode(b[4], b[5], b[6], b[7]);
    return box === 'ftyp' || box === 'moov';
  }

  function looksEncrypted(b) {
    // MP4: protection boxes. WebM: ContentEncKeyID element (0x47E2).
    const n = Math.min(b.length, 256 * 1024);
    for (let i = 0; i < n - 4; i++) {
      const c = b[i];
      if (c === 0x70 && b[i + 1] === 0x73 && b[i + 2] === 0x73 && b[i + 3] === 0x68) return true; // pssh
      if (c === 0x65 && b[i + 1] === 0x6e && b[i + 2] === 0x63 && (b[i + 3] === 0x76 || b[i + 3] === 0x61)) return true; // encv/enca
      if (c === 0x47 && b[i + 1] === 0xe2 && b[0] === 0x1a) return true;
    }
    return false;
  }

  function copyBytes(data) {
    if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    return null;
  }

  for (const Ctor of [window.MediaSource, window.ManagedMediaSource]) {
    if (!Ctor || !Ctor.prototype || !Ctor.prototype.addSourceBuffer) continue;
    const origAdd = Ctor.prototype.addSourceBuffer;
    Ctor.prototype.addSourceBuffer = function (mime) {
      const sb = origAdd.apply(this, arguments);
      try {
        if (!msIds.has(this)) msIds.set(this, ++msSeq);
        const info = { ms: this, msId: msIds.get(this), sbId: ++sbSeq, mime: String(mime) };
        sbInfo.set(sb, info);
        send({ type: 'sb', msId: info.msId, sbId: info.sbId, mime: info.mime });
      } catch {
        /* never break the page */
      }
      return sb;
    };
  }

  const SB = window.SourceBuffer;
  if (SB && SB.prototype.appendBuffer) {
    const origAppend = SB.prototype.appendBuffer;
    SB.prototype.appendBuffer = function (data) {
      const info = sbInfo.get(this);
      if (!info || mode === 'off') return origAppend.apply(this, arguments);
      let bytes = null;
      let before = null;
      try {
        bytes = copyBytes(data);
        before = ranges(this.buffered);
      } catch {
        bytes = null;
      }
      if (!bytes) return origAppend.apply(this, arguments);
      const sb = this;
      const init = isInit(bytes);
      const finish = (ok) => {
        sb.removeEventListener('updateend', onEnd);
        sb.removeEventListener('error', onError);
        if (!ok) return;
        let range = null;
        let msDuration = 0;
        try {
          range = added(before, ranges(sb.buffered));
          msDuration = Number(info.ms.duration) || 0;
        } catch {
          /* ignore */
        }
        const msg = {
          type: 'chunk',
          msId: info.msId,
          sbId: info.sbId,
          init,
          encrypted: init ? looksEncrypted(bytes) : false,
          start: range ? range.start : null,
          end: range ? range.end : null,
          msDuration: Number.isFinite(msDuration) ? msDuration : 0,
          // A Blob crosses Firefox's page/extension security boundary cleanly
          // (raw ArrayBuffers from the page are opaque to content scripts).
          blob: new Blob([bytes]),
          size: bytes.byteLength,
        };
        send(msg);
      };
      const onEnd = () => finish(true);
      const onError = () => finish(false);
      sb.addEventListener('updateend', onEnd);
      sb.addEventListener('error', onError);
      try {
        return origAppend.apply(this, arguments);
      } catch (err) {
        finish(false);
        throw err;
      }
    };
  }

  // Control channel from the MP3ayri relay (isolated content script).
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || typeof e.data.__mp3ayriRecorder !== 'string') return;
    const cmd = e.data.__mp3ayriRecorder;
    if (cmd === 'connect' && e.ports && e.ports[0] && !port) {
      port = e.ports[0];
      mode = 'armed';
      for (const [msg, transfer] of pending) port.postMessage(msg, transfer || []);
      pending = [];
      pendingBytes = 0;
    } else if (cmd === 'off') {
      mode = 'off';
      pending = [];
      pendingBytes = 0;
      if (port) port.close();
      port = null;
    }
  });
})();
