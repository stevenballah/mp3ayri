// Captures the real popup UI in several states into docs/screenshots/.
//   node tests/e2e/screenshots.mjs
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as H from './harness.mjs';

const out = join(H.ROOT, 'docs', 'screenshots');
mkdirSync(out, { recursive: true });
const server = await H.startServer();
const ext = H.buildTestExtension();
const dl = mkdtempSync(join(tmpdir(), 'mp3ayri-shots-'));
const browser = await H.launch({ extensionDir: ext, downloadDir: dl });

async function popupFor(path) {
  const url = `${H.BASE}${path}`;
  const page = await browser.newPage();
  await page.goto(url);
  const popup = await H.openPopupFor(browser, url);
  await H.waitFor(() => popup.evaluate(() => Boolean(document.querySelector('#view-detected .list-toolbar, #view-detected .empty'))));
  await H.sleep(500);
  return popup;
}
const shot = async (p, name) => {
  await H.sleep(350);
  await p.screenshot({ path: join(out, `${name}.png`), clip: { x: 0, y: 0, width: 400, height: 600 } });
  console.log(`docs/screenshots/${name}.png`);
};

try {
  let p = await popupFor('/02-multiple-mp4.html');
  await shot(p, '01-detected');
  const id = await p.$eval('.media-card', (e) => e.dataset.id);
  await p.click(`.media-card[data-id="${id}"] [data-action="mp3"]`);
  await shot(p, '02-extract-mp3');

  p = await popupFor('/11-multi-quality.html');
  const id2 = await p.$eval('.media-card', (e) => e.dataset.id);
  await p.click(`.media-card[data-id="${id2}"] [data-action="video"]`);
  await shot(p, '03-video-quality');

  // Downloads: one active slow download, one finished MP3, one failure.
  p = await popupFor('/13-download-manager.html');
  const send = (type, payload) => p.evaluate((type, payload) => browser.runtime.sendMessage({ type, payload }), type, payload);
  await send('mp3ayri:convert:start', { url: `${H.BASE}/media/piano-tone.mp3`, kind: 'audio', ext: 'mp3', title: 'Piano Session', bitrate: 320 });
  await send('mp3ayri:download:start', { url: `${H.BASE}/media/does-not-exist.mp4`, kind: 'video', ext: 'mp4', title: 'Missing Clip' });
  await H.sleep(3000);
  await send('mp3ayri:download:start', { url: `${H.BASE}/slow/large-download.mp4`, kind: 'video', ext: 'mp4', title: 'Large Slow Video' });
  await H.sleep(2500);
  await p.click('[data-view="downloads"]');
  await shot(p, '04-downloads');
  await p.click('[data-view="settings"]');
  await shot(p, '05-settings');

  p = await popupFor('/08-no-media.html');
  await shot(p, '06-no-media');

  // Streamed (MediaSource) video with the Record MP3 drawer open.
  {
    const url = `${H.BASE}/15-stream-webm.html`;
    const page = await browser.newPage();
    await page.goto(url);
    await H.waitFor(() => page.evaluate(() => document.getElementById('state').textContent === 'Main video playing'), { timeout: 30000 });
    p = await popupFor('/15-stream-webm.html');
    const sid = await p.$eval('.media-card', (e) => e.dataset.id);
    await H.sleep(800);
    await shot(p, '07-record-stream');
  }

  // Download Helper quality picker (only when a helper is installed on this computer).
  {
    const url = `${H.BASE}/16-stream-mp4.html`;
    const page = await browser.newPage();
    await page.goto(url);
    await H.waitFor(() => page.evaluate(() => document.getElementById('state').textContent === 'Main video playing'), { timeout: 30000 });
    p = await popupFor('/16-stream-mp4.html');
    const hid = await p.$eval('.media-card', (e) => e.dataset.id);
    await p.waitForSelector(`.media-card[data-id="${hid}"] [data-action="helper-video"], .media-card[data-id="${hid}"] [data-action="helper-setup"]`, { timeout: 30000 });
    const helper = await p.$(`.media-card[data-id="${hid}"] [data-action="helper-video"]`);
    if (helper) {
      await H.waitFor(() => p.$$eval('.q-chip', (els) => els.length > 0), { timeout: 60000 });
      await p.click(`.media-card[data-id="${hid}"] [data-action="helper-video"]`);
      await p.waitForSelector('.quality-option');
      await shot(p, '08-helper-qualities');
    }
  }
} finally {
  await browser.close();
  server.kill();
  H.cleanup([ext]);
}
