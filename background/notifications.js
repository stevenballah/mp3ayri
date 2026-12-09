/** Optional desktop notifications, each category can be disabled in Settings. */
import { getSettings } from '../utils/storage.js';

const SETTING_FOR = {
  detect: 'notifyOnDetect',
  download: 'notifyOnDownload',
  conversion: 'notifyOnConversion',
  error: 'notifyOnError',
};

export async function notify(category, message, { id, title = 'MP3ayri' } = {}) {
  try {
    const settings = await getSettings();
    const key = SETTING_FOR[category];
    if (key && !settings[key]) return;
    await browser.notifications.create(id || `mp3ayri-${category}-${Date.now()}`, {
      type: 'basic',
      iconUrl: browser.runtime.getURL('assets/icons/icon-96.png'),
      title,
      message,
    });
  } catch {
    // Notifications are best-effort; never break a download because of them.
  }
}
