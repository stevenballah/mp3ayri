/**
 * Validated message routing for the background page.
 *
 * - Commands are accepted only from MP3ayri's own extension pages (popup/options).
 * - Media update reports are accepted only from content scripts running in tabs.
 * - Every payload is shape-checked before use.
 */
import { MSG, MEDIA_REQUEST_SCHEMA } from '../utils/messaging.js';
import { validateShape } from '../utils/validation.js';
import { MediaError, toErrorInfo } from '../utils/errors.js';
import { getSettings } from '../utils/storage.js';
import { domainOf } from '../utils/format.js';
import * as manager from './download-manager.js';
import * as recorder from './recorder.js';
import * as helper from './helper.js';
import { notify } from './notifications.js';

const EXTENSION_ORIGIN = browser.runtime.getURL('');

function fromExtensionPage(sender) {
  return sender && sender.id === browser.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(EXTENSION_ORIGIN);
}

function fromContentScript(sender) {
  return sender && sender.id === browser.runtime.id && sender.tab && typeof sender.tab.id === 'number' && !fromExtensionPage(sender);
}

function requireMedia(payload) {
  const problem = validateShape(payload, MEDIA_REQUEST_SCHEMA);
  if (problem) throw new MediaError('INVALID_REQUEST', problem);
  if (!['video', 'audio'].includes(payload.kind)) throw new MediaError('INVALID_REQUEST', 'Unknown media kind.');
  if (!/^[a-z0-9]{1,5}$/i.test(payload.ext)) throw new MediaError('INVALID_REQUEST', 'Invalid extension.');
  // Only copy known fields; never pass arbitrary objects further.
  const out = {};
  for (const key of Object.keys(MEDIA_REQUEST_SCHEMA)) if (payload[key] != null) out[key] = payload[key];
  out.ext = out.ext.toLowerCase();
  out.awaitPermission = payload.awaitPermission === true;
  return out;
}

function requireId(payload) {
  if (!payload || typeof payload.id !== 'string' || payload.id.length > 64) throw new MediaError('INVALID_REQUEST', 'Missing id.');
  return payload.id;
}

const commandHandlers = {
  [MSG.DOWNLOAD_START]: (p) => manager.startDownload(requireMedia(p)),
  [MSG.CONVERT_START]: (p) => manager.startConversion(requireMedia(p)),
  [MSG.JOB_CANCEL]: (p) => manager.cancel(requireId(p)),
  [MSG.JOB_PAUSE]: (p) => manager.pause(requireId(p)),
  [MSG.JOB_RESUME]: (p) => manager.resume(requireId(p)),
  [MSG.JOB_RETRY]: (p) => manager.retry(requireId(p), { awaitPermission: p.awaitPermission === true }),
  [MSG.JOB_REMOVE]: (p) => manager.remove(requireId(p)),
  [MSG.JOBS_CLEAR_COMPLETED]: () => manager.clearCompleted(),
  [MSG.RECORD_START]: (p) => recorder.startRecording(p),
  [MSG.HELPER_STATUS]: () => helper.status(),
  [MSG.HELPER_INFO]: (p) => helper.info(p && p.url),
  [MSG.HELPER_DOWNLOAD]: (p) => helper.startDownload(p),
  [MSG.HELPER_UPDATE]: (p) => helper.updateYtdlp(p && p.channel),
  [MSG.HELPER_REVEAL]: (p) => helper.reveal(requireId(p), Boolean(p.show)),
};

async function onMediaUpdated(payload, sender) {
  if (!payload || !payload.result || !Array.isArray(payload.result.items) || !Array.isArray(payload.newIds)) return;
  const tabId = sender.tab.id;
  const usable = payload.result.items.filter((it) => it && (it.status === 'ok' || it.status === 'recordable')).length;
  // Tab-specific badges reset automatically when the tab navigates.
  if (sender.frameId === 0 || sender.frameId === undefined) {
    browser.action.setBadgeText({ tabId, text: usable ? String(usable) : '' }).catch(() => {});
  }
  const fresh = payload.result.items.filter((it) => payload.newIds.includes(it.id) && (it.status === 'ok' || it.status === 'recordable')).length;
  if (fresh > 0) {
    const settings = await getSettings();
    if (settings.notifyOnDetect) {
      const site = domainOf(sender.tab.url || payload.result.page?.url || '');
      notify('detect', `MP3ayri found ${fresh} new media file${fresh === 1 ? '' : 's'}${site ? ` on ${site}` : ''}.`);
    }
  }
}

export function handleMessage(message, sender) {
  if (!message || typeof message.type !== 'string') return undefined;

  if (message.type === MSG.MEDIA_UPDATED) {
    if (fromContentScript(sender)) onMediaUpdated(message.payload, sender).catch(() => {});
    return undefined; // popup listens to this too; do not claim the response
  }

  if (message.type === MSG.RECORD_HELLO) {
    return Promise.resolve(fromContentScript(sender) ? recorder.onHello(sender) : { armed: false });
  }

  const handler = commandHandlers[message.type];
  if (!handler) return undefined;
  if (!fromExtensionPage(sender)) {
    return Promise.resolve({ ok: false, error: new MediaError('INVALID_REQUEST', 'Untrusted sender.').toJSON() });
  }
  return (async () => {
    try {
      const data = await handler(message.payload || {});
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: toErrorInfo(err) };
    }
  })();
}
