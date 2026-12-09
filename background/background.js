/**
 * MP3ayri background (Firefox MV3 event page, ES module).
 * All listeners are registered synchronously at top level so Firefox can wake
 * the page for them after it has been suspended.
 */
import { handleMessage } from './message-handler.js';
import * as manager from './download-manager.js';
import * as recorder from './recorder.js';
import { DEFAULT_SETTINGS } from '../utils/storage.js';

const ready = manager.init().catch((err) => console.error('[MP3ayri] init failed', err));

recorder.init();

browser.runtime.onMessage.addListener((message, sender) => handleMessage(message, sender));

browser.runtime.onConnect.addListener((port) => recorder.onConnect(port));

browser.downloads.onChanged.addListener((delta) => {
  ready.then(() => manager.onDownloadChanged(delta)).catch(() => {});
});

browser.downloads.onErased.addListener((downloadId) => {
  ready.then(() => manager.onDownloadErased(downloadId)).catch(() => {});
});

browser.notifications.onClicked.addListener((id) => {
  browser.notifications.clear(id).catch(() => {});
});

browser.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') {
    const { settings } = await browser.storage.local.get('settings');
    if (!settings) await browser.storage.local.set({ settings: { ...DEFAULT_SETTINGS } });
  }
});

browser.action.setBadgeBackgroundColor({ color: '#7C5CFF' }).catch(() => {});
if (browser.action.setBadgeTextColor) browser.action.setBadgeTextColor({ color: '#FFFFFF' }).catch(() => {});
