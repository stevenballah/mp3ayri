/**
 * Typed messaging between the popup / options pages and the background.
 * Every request resolves to { ok: true, data } or { ok: false, error }.
 */

export const MSG = Object.freeze({
  DOWNLOAD_START: 'mp3ayri:download:start',
  CONVERT_START: 'mp3ayri:convert:start',
  JOB_CANCEL: 'mp3ayri:job:cancel',
  JOB_RETRY: 'mp3ayri:job:retry',
  JOB_REMOVE: 'mp3ayri:job:remove',
  JOB_PAUSE: 'mp3ayri:job:pause',
  JOB_RESUME: 'mp3ayri:job:resume',
  JOBS_CLEAR_COMPLETED: 'mp3ayri:jobs:clear-completed',
  SCAN_REPORT: 'mp3ayri:scan:report',
  RECORD_START: 'mp3ayri:record:start',
  HELPER_STATUS: 'mp3ayri:helper:status',
  HELPER_INFO: 'mp3ayri:helper:info',
  HELPER_DOWNLOAD: 'mp3ayri:helper:download',
  HELPER_REVEAL: 'mp3ayri:helper:reveal',
  HELPER_UPDATE: 'mp3ayri:helper:update',
  // Sent by the recorder relay content script after a page (re)load.
  RECORD_HELLO: 'mp3ayri:record:hello',
  // Sent by the content script observer.
  MEDIA_UPDATED: 'mp3ayri:media:updated',
});

/** Payload schemas, consumed by validation.validateShape(). */
export const MEDIA_REQUEST_SCHEMA = {
  url: 'string',
  kind: 'string',
  ext: 'string',
  title: 'string?',
  fallbackTitle: 'string?',
  pageUrl: 'string?',
  thumbnail: 'string?',
  mime: 'string?',
  width: 'number?',
  height: 'number?',
  size: 'number?',
  duration: 'number?',
  multiVariant: 'boolean?',
  incognito: 'boolean?',
  bitrate: 'number?',
};

export const RECORD_REQUEST_SCHEMA = {
  tabId: 'number',
  pageUrl: 'string',
  mode: 'string',
  title: 'string?',
  fallbackTitle: 'string?',
  thumbnail: 'string?',
  duration: 'number?',
  bitrate: 'number?',
  awaitPermission: 'boolean?',
  incognito: 'boolean?',
};

export async function sendToBackground(type, payload = {}) {
  try {
    const res = await browser.runtime.sendMessage({ type, payload });
    if (!res) return { ok: false, error: { code: 'UNKNOWN', message: 'No response from MP3ayri background.' } };
    return res;
  } catch (err) {
    return { ok: false, error: { code: 'UNKNOWN', message: String((err && err.message) || err) } };
  }
}
