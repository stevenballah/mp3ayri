/**
 * Settings persistence on top of browser.storage.local.
 */

export const DEFAULT_SETTINGS = Object.freeze({
  // General
  autoScan: true,
  notifyOnDetect: false,
  rememberLastQuality: true,
  confirmLargeDownloads: true,
  largeFileThresholdMB: 500,
  saveAs: false, // false = save straight to the Downloads folder, true = ask where to save
  useSubfolder: false,

  // Video
  preferOriginalQuality: true,
  filenameTemplate: '{title}',
  appendResolution: 'auto', // 'auto' (only when several qualities exist) | 'always' | 'never'
  rememberVideoOption: true,
  recordingSpeed: 2, // playback speed while recording streamed video: 1 | 2 | 4

  // Audio
  defaultBitrate: 320,
  mp3SampleRate: 'source', // 'source' | 44100 | 48000
  mp3Channels: 'source', // 'source' | 'stereo' | 'mono'
  embedMetadata: true,
  maxConversionSizeMB: 512,

  // Downloads
  showCompleted: true,
  notifyOnDownload: true,
  notifyOnConversion: true,
  notifyOnError: true,

  // Remembered selections (written by the popup)
  lastBitrate: null,
  lastVideoQuality: null,
});

const SETTINGS_KEY = 'settings';

/** Clamp/validate a settings object so corrupt storage never breaks the UI. */
export function normalizeSettings(raw) {
  const s = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') return s;
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (!(key in raw)) continue;
    const def = DEFAULT_SETTINGS[key];
    const v = raw[key];
    if (def === null) {
      s[key] = v;
    } else if (typeof def === typeof v) {
      s[key] = v;
    } else if (typeof def === 'string' && typeof v === 'number') {
      s[key] = v; // e.g. mp3SampleRate: 44100
    }
  }
  if (![320, 256, 192, 128, 96].includes(Number(s.defaultBitrate))) s.defaultBitrate = 320;
  if (s.lastBitrate != null && ![320, 256, 192, 128, 96].includes(Number(s.lastBitrate))) s.lastBitrate = null;
  if (!['auto', 'always', 'never'].includes(s.appendResolution)) s.appendResolution = 'auto';
  if (!['{title}', '{site}_{title}', '{title}_{date}', '{site}_{title}_{date}'].includes(s.filenameTemplate)) {
    s.filenameTemplate = '{title}';
  }
  if (!['source', 44100, 48000].includes(s.mp3SampleRate)) s.mp3SampleRate = 'source';
  if (!['source', 'stereo', 'mono'].includes(s.mp3Channels)) s.mp3Channels = 'source';
  if (![1, 2, 4].includes(s.recordingSpeed)) s.recordingSpeed = 2;
  s.largeFileThresholdMB = clampInt(s.largeFileThresholdMB, 1, 100000, 500);
  s.maxConversionSizeMB = clampInt(s.maxConversionSizeMB, 16, 1024, 512);
  return s;
}

function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export async function getSettings() {
  const data = await browser.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(data[SETTINGS_KEY]);
}

export async function updateSettings(partial) {
  const current = await getSettings();
  const next = normalizeSettings({ ...current, ...partial });
  await browser.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function resetSettings() {
  await browser.storage.local.set({ [SETTINGS_KEY]: { ...DEFAULT_SETTINGS } });
  return { ...DEFAULT_SETTINGS };
}

/** Subscribe to settings changes. Returns an unsubscribe function. */
export function onSettingsChanged(callback) {
  const listener = (changes, area) => {
    if (area === 'local' && changes[SETTINGS_KEY]) {
      callback(normalizeSettings(changes[SETTINGS_KEY].newValue));
    }
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export const HISTORY_KEY = 'downloadHistory';

export async function getHistory() {
  const data = await browser.storage.local.get(HISTORY_KEY);
  return Array.isArray(data[HISTORY_KEY]) ? data[HISTORY_KEY] : [];
}

export function onHistoryChanged(callback) {
  const listener = (changes, area) => {
    if (area === 'local' && changes[HISTORY_KEY]) {
      callback(Array.isArray(changes[HISTORY_KEY].newValue) ? changes[HISTORY_KEY].newValue : []);
    }
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}
