/**
 * Validation helpers: URLs, message payloads and MP3 output verification.
 * Pure module.
 */
import { extFromUrl, extFromMime, STREAM_EXTENSIONS } from './media-types.js';

const MAX_URL_LENGTH = 8192;

/**
 * Classify a media source URL.
 * @returns {{type: 'direct'|'data'|'stream'|'blob'|'invalid', reason?: string, streamType?: string}}
 */
export function classifySource(url, mime) {
  if (typeof url !== 'string' || !url || url.length > MAX_URL_LENGTH) {
    return { type: 'invalid', reason: 'Missing or malformed media URL.' };
  }
  let u;
  try {
    u = new URL(url);
  } catch {
    return { type: 'invalid', reason: 'Malformed media URL.' };
  }
  if (u.protocol === 'blob:') {
    return {
      type: 'blob',
      reason:
        'This media is played from an in-page stream (MediaSource/blob). It is not a file that can be saved directly.',
    };
  }
  if (u.protocol === 'data:') {
    return /^data:(audio|video)\//i.test(url)
      ? { type: 'data' }
      : { type: 'invalid', reason: 'Embedded data is not a media file.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { type: 'invalid', reason: `Unsupported URL scheme "${u.protocol}".` };
  }
  if (!u.hostname) return { type: 'invalid', reason: 'Media URL has no host.' };
  const ext = extFromUrl(url) || extFromMime(mime);
  if (STREAM_EXTENSIONS[ext]) {
    return {
      type: 'stream',
      streamType: STREAM_EXTENSIONS[ext],
      reason: `Adaptive ${STREAM_EXTENSIONS[ext]} stream. It is delivered as many small segments, not as one downloadable file.`,
    };
  }
  return { type: 'direct' };
}

export function isDownloadableSource(url, mime) {
  const c = classifySource(url, mime);
  return c.type === 'direct' || c.type === 'data';
}

/**
 * The page yt-dlp should download for a detected item: the item's own page when
 * the scanner found one (feeds), else the tab. '' when the tab is a TikTok
 * page that isn't about one video, which yt-dlp can't use.
 */
export function helperUrlFor(item, tabUrl) {
  if (item && item.pageUrl) return item.pageUrl;
  try {
    const u = new URL(tabUrl);
    if (/^(www\.|m\.)?tiktok\.com$/i.test(u.hostname) && !/^\/(@[^/]+\/(video\/\d+|photo\/\d+|live)|embed\/|player\/|t\/|v\/)/.test(u.pathname)) return '';
  } catch {
    return '';
  }
  return tabUrl;
}

/**
 * The address to hand to yt-dlp. Vimeo's normal video pages now require a
 * signed-in session in yt-dlp, while its public embed player does not. Private
 * videos are still refused by Vimeo.
 */
export function ytdlpUrl(url) {
  try {
    const u = new URL(url);
    if (!/^(www\.)?vimeo\.com$/i.test(u.hostname)) return url;
    const m = /^\/(?:channels\/[^/]+\/|groups\/[^/]+\/videos\/)?(\d+)(?:\/([0-9a-f]{6,}))?\/?$/i.exec(u.pathname);
    if (!m) return url;
    const hash = m[2] || u.searchParams.get('h'); // unlisted videos
    return `https://player.vimeo.com/video/${m[1]}${hash ? `?h=${encodeURIComponent(hash)}` : ''}`;
  } catch {
    return url;
  }
}

/** Origin match pattern for permissions.request, e.g. "https://cdn.example.com/*". */
export function originPattern(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return null;
  }
}

/**
 * Minimal structural validator for messages crossing extension boundaries.
 * Schema: { field: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'string?' ... }
 */
export function validateShape(value, schema) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'Payload must be an object.';
  }
  for (const [key, spec] of Object.entries(schema)) {
    const optional = spec.endsWith('?');
    const type = optional ? spec.slice(0, -1) : spec;
    const v = value[key];
    if (v === undefined || v === null) {
      if (optional) continue;
      return `Missing field "${key}".`;
    }
    const actual = Array.isArray(v) ? 'array' : typeof v;
    if (actual !== type) return `Field "${key}" must be ${type}.`;
    if (type === 'string' && v.length > MAX_URL_LENGTH * 2) return `Field "${key}" is too long.`;
    if (type === 'number' && !Number.isFinite(v)) return `Field "${key}" must be a finite number.`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// MP3 verification
// ---------------------------------------------------------------------------

const MPEG1_L3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_L3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const SAMPLE_RATES = {
  3: [44100, 48000, 32000], // MPEG-1
  2: [22050, 24000, 16000], // MPEG-2
  0: [11025, 12000, 8000], // MPEG-2.5
};

/** Size of an ID3v2 tag at the start of the buffer (0 when absent). */
export function id3v2Size(bytes) {
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
    const footer = bytes[5] & 0x10 ? 10 : 0;
    return 10 + size + footer;
  }
  return 0;
}

/** Parse a 4-byte MPEG audio frame header at `offset`, or return null. */
export function parseMp3FrameHeader(bytes, offset) {
  if (offset + 4 > bytes.length) return null;
  const b1 = bytes[offset];
  const b2 = bytes[offset + 1];
  const b3 = bytes[offset + 2];
  const b4 = bytes[offset + 3];
  if (b1 !== 0xff || (b2 & 0xe0) !== 0xe0) return null;
  const versionBits = (b2 >> 3) & 0x03; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layerBits = (b2 >> 1) & 0x03; // 1 = Layer III
  if (versionBits === 1 || layerBits !== 1) return null;
  const bitrateIndex = (b3 >> 4) & 0x0f;
  const sampleIndex = (b3 >> 2) & 0x03;
  if (bitrateIndex === 0 || bitrateIndex === 15 || sampleIndex === 3) return null;
  const padding = (b3 >> 1) & 0x01;
  const channelMode = (b4 >> 6) & 0x03;
  const isMpeg1 = versionBits === 3;
  const bitrate = (isMpeg1 ? MPEG1_L3_BITRATES : MPEG2_L3_BITRATES)[bitrateIndex];
  const sampleRate = SAMPLE_RATES[versionBits][sampleIndex];
  const frameLength = Math.floor(((isMpeg1 ? 144 : 72) * bitrate * 1000) / sampleRate) + padding;
  return {
    version: isMpeg1 ? 1 : versionBits === 2 ? 2 : 2.5,
    bitrate,
    sampleRate,
    channels: channelMode === 3 ? 1 : 2,
    frameLength,
  };
}

/**
 * Verify that a buffer is a structurally valid MP3 stream and report the
 * encoder bitrate. Requires several consecutive, correctly-chained frames so a
 * stray 0xFFE sync pattern in random data does not pass.
 *
 * @returns {{valid: boolean, reason?: string, bitrate?: number, sampleRate?: number, channels?: number, frames?: number}}
 */
export function inspectMp3(bytes) {
  if (!bytes || bytes.length < 128) return { valid: false, reason: 'Output is empty or too small.' };
  let offset = id3v2Size(bytes);
  // Allow a little padding after the tag.
  const searchEnd = Math.min(bytes.length - 4, offset + 4096);
  let first = null;
  while (offset < searchEnd) {
    first = parseMp3FrameHeader(bytes, offset);
    if (first) {
      const next = parseMp3FrameHeader(bytes, offset + first.frameLength);
      if (next) break;
    }
    first = null;
    offset++;
  }
  if (!first) return { valid: false, reason: 'No MPEG Layer III frames were found in the output.' };

  // Walk frames. The first frame of an FFmpeg/LAME CBR file is a "Info" tag
  // frame that carries the same bitrate index as the audio frames.
  const bitrates = new Map();
  let frames = 0;
  let pos = offset;
  let header = first;
  while (header && frames < 2000) {
    frames++;
    bitrates.set(header.bitrate, (bitrates.get(header.bitrate) || 0) + 1);
    pos += header.frameLength;
    header = parseMp3FrameHeader(bytes, pos);
  }
  if (frames < 3) return { valid: false, reason: 'MP3 output is truncated.' };
  // Dominant bitrate (CBR files have exactly one).
  let bitrate = 0;
  let max = 0;
  for (const [br, count] of bitrates) {
    if (count > max) {
      max = count;
      bitrate = br;
    }
  }
  return {
    valid: true,
    bitrate,
    constant: bitrates.size === 1,
    sampleRate: first.sampleRate,
    channels: first.channels,
    frames,
  };
}
