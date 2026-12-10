/*
 * MP3ayri media scanner (content script, classic script).
 *
 * Collects accessible media from the current frame:
 *   - <video>/<audio> elements (src, currentSrc, <source> children), including open shadow roots
 *   - media resources the page has already requested (Resource Timing API; no new requests)
 *   - direct links to media files (<a href="...mp4">)
 *   - Open Graph video/audio meta tags
 *
 * It never reads page HTML into the extension UI. Only plain data is returned.
 */
(() => {
  'use strict';
  const NS = (globalThis.__MP3AYRI__ = globalThis.__MP3AYRI__ || {});
  if (NS.scanner) return;

  const MEDIA_EXT_RE = /\.(mp4|m4v|webm|mov|mkv|ogv|mp3|m4a|aac|wav|ogg|oga|opus|flac|avi|wmv|flv|wma)(?:$|[?#])/i;
  const STREAM_EXT_RE = /\.(m3u8|mpd)(?:$|[?#])/i;
  const AUDIO_EXTS = new Set(['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'wma']);
  const MIME_EXT = {
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv',
    'video/ogg': 'ogv', 'video/x-msvideo': 'avi', 'video/x-flv': 'flv', 'video/x-ms-wmv': 'wmv',
    'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac',
    'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/ogg': 'ogg', 'audio/opus': 'opus',
    'audio/flac': 'flac', 'audio/webm': 'webm',
    'application/vnd.apple.mpegurl': 'm3u8', 'application/x-mpegurl': 'm3u8', 'application/dash+xml': 'mpd',
  };
  const MAX_ITEMS = 60;
  const MAX_LINKS_CHECKED = 2000;
  const MAX_DATA_URL = 25 * 1024 * 1024;
  const PROBE_LIMIT = 24;
  const PROBE_TIMEOUT = 4000;

  // ---------------------------------------------------------------- helpers
  function absUrl(u) {
    if (!u || typeof u !== 'string') return '';
    try {
      return new URL(u.trim(), document.baseURI).href;
    } catch {
      return '';
    }
  }

  function keyOf(url) {
    if (url.startsWith('data:')) return 'data:' + hash(url);
    const i = url.indexOf('#');
    return i === -1 ? url : url.slice(0, i);
  }

  function hash(str) {
    // FNV-1a 32-bit, rendered in base 36.
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  function extOf(url, mime) {
    if (url && !url.startsWith('data:') && !url.startsWith('blob:')) {
      try {
        const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname);
        if (m) {
          const e = m[1].toLowerCase();
          if (MEDIA_EXT_RE.test('.' + e) || STREAM_EXT_RE.test('.' + e)) return e;
        }
      } catch {
        /* ignore */
      }
    }
    if (url && url.startsWith('data:')) {
      const dm = /^data:([^;,]+)/i.exec(url);
      if (dm && MIME_EXT[dm[1].toLowerCase()]) return MIME_EXT[dm[1].toLowerCase()];
    }
    if (mime) {
      const base = String(mime).split(';')[0].trim().toLowerCase();
      if (MIME_EXT[base]) return MIME_EXT[base];
    }
    return '';
  }

  function classify(url) {
    if (!url) return 'invalid';
    if (url.startsWith('blob:')) return 'blob';
    if (url.startsWith('data:')) return url.length > MAX_DATA_URL ? 'invalid' : /^data:(audio|video)\//i.test(url) ? 'data' : 'invalid';
    if (!/^https?:/i.test(url)) return 'invalid';
    if (STREAM_EXT_RE.test(url)) return 'stream';
    return 'direct';
  }

  function cleanText(t, max = 140) {
    return String(t || '').replace(/\s+/g, ' ').trim().slice(0, max);
  }

  function heightHint(str) {
    if (!str) return 0;
    const s = String(str);
    let m = /(?:^|[^0-9])(4320|2160|1440|1080|720|576|540|480|360|240|144)p?(?:[^0-9]|$)/i.exec(s);
    if (m) return Number(m[1]);
    m = /\b4k\b/i.exec(s);
    if (m) return 2160;
    m = /(\d{3,4})p\b/i.exec(s);
    return m ? Number(m[1]) : 0;
  }

  function titleFor(el) {
    const attrs = ['title', 'aria-label', 'data-title', 'data-name', 'alt'];
    for (const a of attrs) {
      const v = el.getAttribute && el.getAttribute(a);
      if (v && cleanText(v)) return cleanText(v);
    }
    const labelledBy = el.getAttribute && el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const label = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id))
        .filter(Boolean)
        .map((n) => n.textContent)
        .join(' ');
      if (cleanText(label)) return cleanText(label);
    }
    const fig = el.closest && el.closest('figure');
    if (fig) {
      const cap = fig.querySelector('figcaption');
      if (cap && cleanText(cap.textContent)) return cleanText(cap.textContent);
    }
    // A heading directly associated with the player: only inside a container
    // that holds this one player (never the page-wide <body>/<main> heading).
    let node = el.parentElement;
    for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
      if (/^(BODY|HTML|MAIN)$/.test(node.tagName)) break;
      if (node.querySelectorAll('video, audio').length !== 1) break;
      const h = node.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > h4');
      if (h && cleanText(h.textContent)) return cleanText(h.textContent);
    }
    return '';
  }

  /**
   * TikTok's feed keeps the address at tiktok.com/ while videos scroll by, so
   * the tab URL does not say which video this is. Find the video's ID and
   * return its own page URL ('' when unknown or on another site).
   * TikTok looks videos up by ID alone, so the author part can be "@_".
   */
  function tiktokVideoUrl(el, loc = location) {
    if (!/(^|\.)tiktok\.com$/i.test(loc.hostname)) return '';
    const toUrl = (id) => `https://www.tiktok.com/@_/video/${id}`;
    // 1. The player box is named after its video: id="xgwrapper-0-<video id>".
    const box = el.closest('[id^="xgwrapper-"]');
    const own = box && /^xgwrapper-\d+-(\d{15,20})$/.exec(box.id);
    if (own) return toUrl(own[1]);
    // 2. A single video link in the container that holds only this player.
    for (let node = el.parentElement; node && !/^(BODY|HTML|MAIN)$/.test(node.tagName); node = node.parentElement) {
      if (node.querySelectorAll('video').length > 1) break;
      const ids = new Set();
      node.querySelectorAll('a[href*="/video/"]').forEach((a) => {
        const m = /\/@[^/]*\/video\/(\d{15,20})/.exec(a.getAttribute('href') || '');
        if (m) ids.add(m[1]);
      });
      if (ids.size === 1) return toUrl([...ids][0]);
      if (ids.size > 1) break;
    }
    // 3. The page (or embedded player frame) is itself about one video.
    const page = /^\/(?:@[^/]*\/video|embed(?:\/v\d+)?|player\/v\d+)\/(\d{15,20})/.exec(loc.pathname);
    return page ? toUrl(page[1]) : '';
  }

  function collectMediaElements() {
    const found = [];
    const visit = (root) => {
      root.querySelectorAll('video, audio').forEach((el) => found.push(el));
    };
    visit(document);
    // Open shadow roots (custom players). Bounded walk.
    const walker = document.createTreeWalker(document.documentElement || document, NodeFilter.SHOW_ELEMENT);
    let n = 0;
    let node = walker.currentNode;
    while (node && n < 20000) {
      if (node.shadowRoot) visit(node.shadowRoot);
      node = walker.nextNode();
      n++;
    }
    return found;
  }

  function captureFrame(video) {
    try {
      if (video.readyState < 2 || !video.videoWidth) return '';
      const w = 192;
      const h = Math.max(1, Math.round((video.videoHeight / video.videoWidth) * w));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.72); // throws SecurityError if tainted
    } catch {
      return '';
    }
  }

  // ---------------------------------------------------------------- element scan
  function variantFromSource(url, mime, attrs, kind) {
    const ext = extOf(url, mime);
    const labelText = attrs.label || attrs.title || attrs.quality || attrs.res || attrs.size || '';
    const hint = Number(attrs.size) || Number(attrs.res) || heightHint(labelText) || (kind === 'video' ? heightHint(url) : 0);
    return {
      url,
      key: keyOf(url),
      mime: mime || '',
      ext,
      type: classify(url),
      height: hint || 0,
      width: 0,
      label: cleanText(labelText, 40),
      isCurrent: false,
      size: 0,
    };
  }

  function scanElement(el) {
    const tag = el.tagName.toLowerCase();
    let kind = tag === 'audio' ? 'audio' : 'video';
    const variants = [];
    const seen = new Set();
    const add = (v) => {
      if (!v.url || seen.has(v.key)) return;
      seen.add(v.key);
      variants.push(v);
    };

    const srcAttr = el.getAttribute('src');
    if (srcAttr) add(variantFromSource(absUrl(el.src || srcAttr), el.getAttribute('type') || '', {}, kind));
    el.querySelectorAll('source').forEach((s) => {
      const raw = s.getAttribute('src');
      if (!raw) return;
      add(
        variantFromSource(absUrl(s.src || raw), s.getAttribute('type') || '', {
          size: s.getAttribute('size'),
          res: s.getAttribute('res') || s.getAttribute('data-res'),
          label: s.getAttribute('label') || s.getAttribute('data-label'),
          quality: s.getAttribute('data-quality'),
          title: s.getAttribute('title'),
        }, kind)
      );
    });

    const current = el.currentSrc ? absUrl(el.currentSrc) : '';
    if (current) {
      const ck = keyOf(current);
      let cv = variants.find((v) => v.key === ck);
      if (!cv) {
        cv = variantFromSource(current, '', {}, kind);
        add(cv);
      }
      cv.isCurrent = true;
      if (kind === 'video' && el.videoHeight) {
        cv.height = el.videoHeight;
        cv.width = el.videoWidth;
      }
    }

    let streamObject = false;
    if (!variants.length && el.srcObject) streamObject = true;
    if (!variants.length && !streamObject) return null;

    // A <video> playing an audio-only file is really audio.
    const directExts = variants.map((v) => v.ext).filter(Boolean);
    if (kind === 'video' && directExts.length && directExts.every((e) => AUDIO_EXTS.has(e))) kind = 'audio';
    if (kind === 'video' && el.readyState >= 1 && el.videoWidth === 0 && current && AUDIO_EXTS.has(extOf(current))) kind = 'audio';

    const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    let thumbnail = '';
    if (kind === 'video') {
      thumbnail = el.poster ? absUrl(el.poster) : '';
      if (thumbnail && !/^(https?:|data:image\/)/i.test(thumbnail)) thumbnail = '';
      if (!thumbnail) thumbnail = captureFrame(el);
    }

    let status = 'ok';
    let statusReason = '';
    if (el.mediaKeys) {
      status = 'drm';
      statusReason = 'Protected by DRM (Encrypted Media Extensions).';
    } else if (streamObject) {
      status = 'stream';
      statusReason = 'Live/captured stream (MediaStream). Not a file.';
    } else if (variants.every((v) => v.type === 'blob')) {
      // Streamed through MediaSource: no file exists, but it can be recorded
      // while it plays (see background/recorder.js).
      status = 'recordable';
      statusReason = 'Streamed video (no single file). MP3ayri can record it while it plays.';
    } else if (variants.every((v) => v.type === 'stream')) {
      status = 'stream';
      statusReason = 'Adaptive HLS/DASH stream. Not a single downloadable file.';
    } else if (variants.every((v) => v.type === 'invalid')) {
      status = 'invalid';
      statusReason = 'The media URL is not valid.';
    }

    let mediaError = '';
    if (el.error) {
      const codes = { 1: 'loading aborted', 2: 'network error', 3: 'decoding error', 4: 'source not supported or not found' };
      mediaError = `The page's player reports: ${codes[el.error.code] || 'error'}.`;
    }

    return {
      kind,
      origin: 'element',
      title: titleFor(el),
      thumbnail,
      duration,
      width: kind === 'video' ? el.videoWidth || 0 : 0,
      height: kind === 'video' ? el.videoHeight || 0 : 0,
      playing: !el.paused && !el.ended,
      encrypted: Boolean(el.mediaKeys),
      status,
      statusReason,
      mediaError,
      pageUrl: kind === 'video' ? tiktokVideoUrl(el) : '',
      variants,
    };
  }

  // ---------------------------------------------------------------- other sources
  function scanResources(seenKeys) {
    const items = [];
    let entries = [];
    try {
      entries = performance.getEntriesByType('resource');
    } catch {
      return items;
    }
    for (const e of entries) {
      // Requests made by a player's fetch()/XHR are stream segments feeding a
      // MediaSource, not standalone media files.
      if (e.initiatorType === 'fetch' || e.initiatorType === 'xmlhttprequest') continue;
      const url = e.name;
      if (!url || !/^https?:/i.test(url)) continue;
      if (!MEDIA_EXT_RE.test(url) && !STREAM_EXT_RE.test(url)) continue;
      const key = keyOf(url);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const ext = extOf(url);
      const v = variantFromSource(url, '', {}, AUDIO_EXTS.has(ext) ? 'audio' : 'video');
      const isStream = v.type === 'stream';
      items.push({
        kind: AUDIO_EXTS.has(ext) ? 'audio' : 'video',
        origin: 'network',
        title: '',
        thumbnail: '',
        duration: 0,
        width: 0,
        height: 0,
        playing: false,
        encrypted: false,
        status: isStream ? 'stream' : 'ok',
        statusReason: isStream ? 'Adaptive HLS/DASH stream. Not a single downloadable file.' : '',
        mediaError: '',
        variants: [v],
      });
    }
    return items;
  }

  function scanLinks(seenKeys) {
    const items = [];
    const links = document.querySelectorAll('a[href]');
    const limit = Math.min(links.length, MAX_LINKS_CHECKED);
    for (let i = 0; i < limit; i++) {
      const a = links[i];
      const raw = a.getAttribute('href');
      if (!raw || !MEDIA_EXT_RE.test(raw.split(/[?#]/)[0] + '?')) continue;
      const url = absUrl(a.href || raw);
      if (!url || classify(url) !== 'direct') continue;
      const key = keyOf(url);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const ext = extOf(url, a.getAttribute('type'));
      const kind = AUDIO_EXTS.has(ext) ? 'audio' : 'video';
      const label = cleanText(a.getAttribute('download') || a.getAttribute('title') || a.textContent);
      items.push({
        kind,
        origin: 'link',
        title: label,
        thumbnail: '',
        duration: 0,
        width: 0,
        height: 0,
        playing: false,
        encrypted: false,
        status: 'ok',
        statusReason: '',
        mediaError: '',
        variants: [variantFromSource(url, a.getAttribute('type') || '', { label: kind === 'video' ? label : '' }, kind)],
      });
    }
    return items;
  }

  function scanMeta(seenKeys) {
    const items = [];
    const selectors = [
      ['meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"]', 'video'],
      ['meta[property="og:audio"], meta[property="og:audio:url"], meta[property="og:audio:secure_url"]', 'audio'],
    ];
    const ogTitle = document.querySelector('meta[property="og:title"]');
    const ogImage = document.querySelector('meta[property="og:image"]');
    for (const [sel, kind] of selectors) {
      document.querySelectorAll(sel).forEach((m) => {
        const url = absUrl(m.getAttribute('content'));
        if (!url || classify(url) !== 'direct' || !MEDIA_EXT_RE.test(url)) return; // player pages are not media
        const key = keyOf(url);
        if (seenKeys.has(key)) return;
        seenKeys.add(key);
        items.push({
          kind,
          origin: 'meta',
          title: ogTitle ? cleanText(ogTitle.getAttribute('content')) : '',
          thumbnail: kind === 'video' && ogImage ? absUrl(ogImage.getAttribute('content')) : '',
          duration: 0,
          width: 0,
          height: 0,
          playing: false,
          encrypted: false,
          status: 'ok',
          statusReason: '',
          mediaError: '',
          variants: [variantFromSource(url, '', {}, kind)],
        });
      });
    }
    return items;
  }

  // ---------------------------------------------------------------- probing
  async function probe(variant) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT);
    try {
      const res = await fetch(variant.url, {
        method: 'HEAD',
        credentials: 'same-origin',
        cache: 'force-cache',
        signal: ctrl.signal,
      });
      variant.httpStatus = res.status;
      if (res.ok) {
        const len = Number(res.headers.get('content-length'));
        if (len > 0) variant.size = len;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.startsWith('text/html')) variant.invalidContent = 'The server returned a web page, not a media file.';
        if (!variant.mime && ct && !ct.startsWith('application/octet-stream')) variant.mime = ct.split(';')[0];
        if (!variant.ext) variant.ext = extOf('', ct);
      }
    } catch {
      // CORS or network restrictions: size stays unknown. This is expected.
    } finally {
      clearTimeout(timer);
    }
  }

  async function probeAll(items) {
    const queue = [];
    for (const it of items) {
      for (const v of it.variants) {
        if (v.type === 'direct' && queue.length < PROBE_LIMIT) queue.push(v);
      }
    }
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length) await probe(queue.shift());
    });
    await Promise.all(workers);
  }

  // ---------------------------------------------------------------- main scan
  async function scan(options = {}) {
    const seenKeys = new Set();
    const items = [];

    const elements = collectMediaElements();
    for (const el of elements) {
      const info = scanElement(el);
      if (!info) continue;
      info.variants.forEach((v) => seenKeys.add(v.key));
      items.push(info);
    }
    // Labelled sources first; the Resource Timing list goes last so it can only
    // add media that nothing else describes (it also contains our own HEAD probes).
    items.push(...scanMeta(seenKeys));
    items.push(...scanLinks(seenKeys));
    items.push(...scanResources(seenKeys));

    // Merge elements that point at identical files (e.g. the same clip twice).
    const unique = [];
    const byId = new Set();
    for (const it of items) {
      const id = it.kind + ':' + hash(it.variants.map((v) => v.key).sort().join('|'));
      if (byId.has(id)) continue;
      byId.add(id);
      it.id = id;
      unique.push(it);
      if (unique.length >= MAX_ITEMS) break;
    }

    if (options.probe !== false) await probeAll(unique);

    for (const it of unique) {
      for (const v of it.variants) {
        if (v.httpStatus === 404 || v.httpStatus === 410) v.problem = `Not found on the server (HTTP ${v.httpStatus}).`;
        else if (v.httpStatus === 403 || v.httpStatus === 401) v.problem = `Access denied by the server (HTTP ${v.httpStatus}).`;
        else if (v.httpStatus >= 400) v.problem = `Server error (HTTP ${v.httpStatus}).`;
        else if (v.invalidContent) v.problem = v.invalidContent;
      }
      if (it.status === 'ok' && it.variants.every((v) => v.type !== 'direct' && v.type !== 'data' ? true : Boolean(v.problem))) {
        if (it.variants.some((v) => v.problem)) {
          it.status = 'unavailable';
          it.statusReason = it.variants.find((v) => v.problem).problem;
        }
      }
    }

    // Sites often run a second, hidden player for the same stream (preview,
    // miniplayer). Keep one recordable item per duration, preferring the playing one.
    const recordable = new Map();
    const recordKey = (it) => `${it.pageUrl || ''}|${Math.round(it.duration || 0)}`;
    for (const it of unique) {
      if (it.status !== 'recordable') continue;
      const key = recordKey(it);
      const prev = recordable.get(key);
      const score = (x) => (x.playing ? 4 : 0) + (x.width ? 2 : 0) + (x.title ? 1 : 0);
      if (!prev || score(it) > score(prev)) recordable.set(key, it);
    }
    const merged = unique.filter((it) => it.status !== 'recordable' || recordable.get(recordKey(it)) === it);
    // Feeds preload the next videos. Offer the one being watched.
    const watching = merged.some((it) => it.status === 'recordable' && it.pageUrl && it.playing);
    const shown = watching ? merged.filter((it) => it.status !== 'recordable' || !it.pageUrl || it.playing) : merged;

    return {
      page: {
        url: location.href,
        title: cleanPageTitle(),
        isTop: window === window.top,
      },
      items: shown,
      scannedAt: Date.now(),
    };
  }

  /** Page title without notification counters and a trailing site name. */
  function cleanPageTitle() {
    let t = cleanText(document.title, 200).replace(/^\(\d+\+?\)\s*/, '');
    const siteMeta = document.querySelector('meta[property="og:site_name"]');
    const sites = ['YouTube', 'Vimeo', 'Dailymotion', 'Twitch', 'Facebook', 'Instagram', 'X', 'Twitter'];
    if (siteMeta && siteMeta.getAttribute('content')) sites.unshift(cleanText(siteMeta.getAttribute('content'), 60));
    const lower = t.toLowerCase();
    for (const site of sites) {
      for (const sep of [' - ', ' | ', ' – ', ' — ', ' · ']) {
        const suffix = (sep + site).toLowerCase();
        if (lower.endsWith(suffix) && t.length > suffix.length) return t.slice(0, t.length - suffix.length).trim();
      }
    }
    return t;
  }

  NS.scanner = { scan, hash, keyOf, tiktokVideoUrl };
})();
