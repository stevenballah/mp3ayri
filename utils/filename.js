/**
 * Smart, filesystem-safe filename generation.
 * Pure module: works in the extension and in Node unit tests.
 */
import { qualityLabel } from './media-types.js';

const MAX_BASE_LENGTH = 100;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const GENERIC_WORDS =
  /^(video|videos|audio|media|file|download|clip|movie|track|song|stream|playlist|master|index|blob|videoplayback|output|untitled|default|source|src|play|player|embed|content|sample|test)$/i;

/**
 * Make an arbitrary string safe to use as part of a filename.
 * Removes path separators, reserved characters, control characters and
 * Windows-reserved device names. Whitespace becomes underscores.
 */
export function sanitizeFilenamePart(input, maxLength = MAX_BASE_LENGTH) {
  if (input == null) return '';
  let s = String(input).normalize('NFC');
  // Control characters and characters invalid on Windows/macOS/Linux.
  s = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  s = s.replace(/[<>:"/\\|?*]/g, ' ');
  // Characters that are legal but awkward in shells / Firefox's download validator.
  s = s.replace(/[~`#%{}$^]/g, ' ');
  // Invisible / bidi-override characters that can disguise extensions.
  s = s.replace(/[​-‏‪-‮⁦-⁩﻿]/g, '');
  s = s.trim().replace(/\s+/g, '_');
  s = s.replace(/_+/g, '_').replace(/\.{2,}/g, '.');
  s = s.replace(/^[._-]+|[._\s-]+$/g, '');
  if (s.length > maxLength) {
    s = s.slice(0, maxLength).replace(/[._-]+$/g, '');
  }
  if (WINDOWS_RESERVED.test(s)) s = `${s}_file`;
  return s;
}

/** Strip the extension from a filename. */
export function stripExtension(name) {
  return String(name || '').replace(/\.[a-z0-9]{1,5}$/i, '');
}

/** Filename part of a URL path, decoded, without extension. */
export function baseNameFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return '';
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    let decoded = last;
    try {
      decoded = decodeURIComponent(last);
    } catch {
      /* keep raw */
    }
    return stripExtension(decoded);
  } catch {
    return '';
  }
}

/**
 * True when a filename carries no useful meaning, e.g. "video_12345",
 * "a8f3c9e1d2", "master", "1080", "index-v1-a1".
 */
export function isMeaninglessName(base) {
  const s = String(base || '').trim();
  if (!s) return true;
  if (s.length < 3) return true;
  const words = s.split(/[\s._-]+/).filter(Boolean);
  const meaningful = words.filter((w) => {
    if (/^\d+$/.test(w)) return false; // pure numbers
    if (/^\d+p$/i.test(w)) return false; // 720p
    if (/^\d+k(bps)?$/i.test(w)) return false; // 128k
    if (/^[0-9a-f]{8,}$/i.test(w)) return false; // hashes
    if (/^[a-z]?\d+[a-z]?\d*$/i.test(w)) return false; // v1, a1, h264
    if (GENERIC_WORDS.test(w)) return false;
    return /[a-zÀ-￿]{2,}/i.test(w);
  });
  return meaningful.length === 0;
}

/**
 * Build a filename from media metadata.
 *
 * @param {object} o
 * @param {string} [o.title]        Media-specific title (element title, caption, link text).
 * @param {string} [o.fallbackTitle] Page title, used when nothing better exists.
 * @param {string} [o.url]          Source URL; its filename is preferred when meaningful.
 * @param {string} o.ext            Output extension, without dot.
 * @param {'video'|'audio'|'mp3'} [o.mode]
 * @param {number} [o.height]       Video height; adds "_1080p" when requested.
 * @param {boolean} [o.withResolution]
 * @param {number} [o.bitrate]      MP3 bitrate; adds "_320kbps".
 * @param {string} [o.site]         Domain, used by the {site} template token.
 * @param {string} [o.template]     "{title}", "{site}_{title}", "{title}_{date}".
 * @param {Date}   [o.date]
 * @param {string} [o.subfolder]    Optional relative folder ("MP3ayri").
 */
export function buildFilename(o) {
  const ext = sanitizeFilenamePart(String(o.ext || 'bin').toLowerCase(), 8) || 'bin';
  const fromUrl = baseNameFromUrl(o.url || '');
  const title = String(o.title || '').trim();
  const fallbackTitle = String(o.fallbackTitle || '').trim();

  // Priority: specific media title > meaningful URL filename > page title > raw URL name.
  const candidates = [title, fromUrl, fallbackTitle];
  let base = candidates.find((c) => c && !isMeaninglessName(c)) || fromUrl || title || fallbackTitle || '';
  if (!base) base = o.mode === 'video' ? 'video' : 'audio';
  // Drop a trailing duplicated extension in titles, e.g. "clip.mp4".
  base = base.replace(/\.(mp4|m4v|webm|mov|mkv|mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i, '');

  const template = typeof o.template === 'string' && o.template ? o.template : '{title}';
  const date = o.date instanceof Date ? o.date : new Date();
  const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
  let name = template
    .replace(/\{title\}/g, base)
    .replace(/\{site\}/g, o.site || '')
    .replace(/\{date\}/g, dateStr);
  name = sanitizeFilenamePart(name);
  if (!name) name = o.mode === 'video' ? 'video' : 'audio';

  if (o.mode === 'video' && o.withResolution && o.height) {
    const q = qualityLabel(o.height);
    if (q && !name.toLowerCase().includes(q.toLowerCase())) name = `${name}_${q}`;
  }
  if (o.mode === 'mp3' && o.bitrate) {
    name = `${name}_${Number(o.bitrate)}kbps`;
  }

  const file = `${name}.${ext}`;
  const folder = o.subfolder ? sanitizeFilenamePart(o.subfolder, 40) : '';
  return folder ? `${folder}/${file}` : file;
}

/**
 * Track names handed out during this session so that two quick downloads with
 * the same title do not race for one filename. Firefox's conflictAction
 * "uniquify" handles collisions with files already on disk.
 */
export class FilenameRegistry {
  constructor() {
    this.used = new Map();
  }

  reserve(filename) {
    const key = filename.toLowerCase();
    const count = this.used.get(key) || 0;
    this.used.set(key, count + 1);
    if (count === 0) return filename;
    const m = /^(.*?)(\.[a-z0-9]+)?$/i.exec(filename);
    return `${m[1]}_${count + 1}${m[2] || ''}`;
  }
}
