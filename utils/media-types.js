/**
 * Shared knowledge about media containers, extensions and MIME types.
 * Pure module: no browser APIs, safe to unit-test in Node.
 */

/** @type {Record<string, {kind: 'video'|'audio', mime: string, label: string, convertible: boolean}>} */
export const MEDIA_FORMATS = {
  mp4: { kind: 'video', mime: 'video/mp4', label: 'MP4', convertible: true },
  m4v: { kind: 'video', mime: 'video/x-m4v', label: 'M4V', convertible: true },
  webm: { kind: 'video', mime: 'video/webm', label: 'WebM', convertible: true },
  mov: { kind: 'video', mime: 'video/quicktime', label: 'MOV', convertible: true },
  mkv: { kind: 'video', mime: 'video/x-matroska', label: 'MKV', convertible: true },
  ogv: { kind: 'video', mime: 'video/ogg', label: 'OGV', convertible: true },
  mp3: { kind: 'audio', mime: 'audio/mpeg', label: 'MP3', convertible: true },
  m4a: { kind: 'audio', mime: 'audio/mp4', label: 'M4A', convertible: true },
  aac: { kind: 'audio', mime: 'audio/aac', label: 'AAC', convertible: true },
  wav: { kind: 'audio', mime: 'audio/wav', label: 'WAV', convertible: true },
  ogg: { kind: 'audio', mime: 'audio/ogg', label: 'OGG', convertible: true },
  oga: { kind: 'audio', mime: 'audio/ogg', label: 'OGA', convertible: true },
  opus: { kind: 'audio', mime: 'audio/opus', label: 'Opus', convertible: true },
  flac: { kind: 'audio', mime: 'audio/flac', label: 'FLAC', convertible: true },
  // Recognised as media, but not offered for MP3 extraction (legacy/rare codecs
  // that the bundled FFmpeg build does not reliably decode).
  avi: { kind: 'video', mime: 'video/x-msvideo', label: 'AVI', convertible: false },
  wmv: { kind: 'video', mime: 'video/x-ms-wmv', label: 'WMV', convertible: false },
  flv: { kind: 'video', mime: 'video/x-flv', label: 'FLV', convertible: false },
  wma: { kind: 'audio', mime: 'audio/x-ms-wma', label: 'WMA', convertible: false },
};

export const STREAM_EXTENSIONS = { m3u8: 'HLS', mpd: 'DASH' };

const MIME_TO_EXT = {
  'video/mp4': 'mp4',
  'video/x-m4v': 'm4v',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/ogg': 'ogv',
  'video/x-msvideo': 'avi',
  'video/x-ms-wmv': 'wmv',
  'video/x-flv': 'flv',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/x-aac': 'aac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/webm': 'webm',
  'audio/x-ms-wma': 'wma',
  'application/vnd.apple.mpegurl': 'm3u8',
  'application/x-mpegurl': 'm3u8',
  'application/dash+xml': 'mpd',
};

/** Extract a lowercase extension from a URL path (ignores query/hash). */
export function extFromUrl(url) {
  if (!url || typeof url !== 'string') return '';
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/)[0];
  }
  const m = /\.([a-z0-9]{2,5})$/i.exec(path);
  return m ? m[1].toLowerCase() : '';
}

/** Map a MIME type (possibly with codecs parameter) to an extension. */
export function extFromMime(mime) {
  if (!mime || typeof mime !== 'string') return '';
  const base = mime.split(';')[0].trim().toLowerCase();
  return MIME_TO_EXT[base] || '';
}

export function formatInfo(ext) {
  return MEDIA_FORMATS[(ext || '').toLowerCase()] || null;
}

/** Best-effort extension: prefer the URL, fall back to MIME, then kind. */
export function resolveExt({ url, mime, kind }) {
  const fromUrl = extFromUrl(url);
  if (fromUrl && (MEDIA_FORMATS[fromUrl] || STREAM_EXTENSIONS[fromUrl])) return fromUrl;
  const fromMime = extFromMime(mime);
  if (fromMime) return fromMime;
  return kind === 'audio' ? 'mp3' : 'mp4';
}

export function isConvertibleExt(ext) {
  const info = formatInfo(ext);
  return Boolean(info && info.convertible);
}

export function mimeForExt(ext) {
  const info = formatInfo(ext);
  return info ? info.mime : 'application/octet-stream';
}

/** Standard video height to a familiar quality label. */
export function qualityLabel(height) {
  const h = Number(height);
  if (!Number.isFinite(h) || h <= 0) return '';
  if (h >= 2160) return '4K';
  if (h >= 1440) return '1440p';
  return `${Math.round(h)}p`;
}

export const MP3_BITRATES = [320, 256, 192, 128, 96];
