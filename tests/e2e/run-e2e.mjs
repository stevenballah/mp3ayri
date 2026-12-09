// MP3ayri end-to-end tests in a real Firefox, with real downloads and real
// FFmpeg.wasm conversions. Output files are verified with ffprobe/ffmpeg.
//
//   npm run test:e2e            (HEADFUL=1 to watch, DUMPIO=1 for Firefox logs)
import { mkdtempSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as H from './harness.mjs';
import { execFileSync } from 'node:child_process';

const results = [];
const only = process.env.ONLY ? new RegExp(process.env.ONLY, 'i') : null;

let browser;

/** Close every tab except one so no state leaks between checks. */
async function closeExtraTabs() {
  const pages = await browser.pages();
  for (const p of pages.slice(1)) await p.close().catch(() => {});
}

async function check(name, fn) {
  if (only && !only.test(name)) return;
  await closeExtraTabs();
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail || '', ms: Date.now() - t0 });
    console.log(`  ✔ ${name}${detail ? `  — ${detail}` : ''}`);
  } catch (err) {
    results.push({ name, ok: false, detail: String(err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err), ms: Date.now() - t0 });
    console.log(`  ✘ ${name}\n      ${err && err.message}`);
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

// ------------------------------------------------------------------ popup helpers
async function waitScanDone(popup) {
  await H.waitFor(() => popup.evaluate(() => Boolean(document.querySelector('#view-detected .list-toolbar, #view-detected .empty'))), {
    timeout: 25000,
    message: 'scan to finish',
  });
}

function readCards(popup) {
  return popup.$$eval('#view-detected .media-card:not(.skeleton)', (els) =>
    els.map((e) => ({
      id: e.dataset.id,
      title: e.querySelector('.media-title')?.textContent || '',
      meta: e.querySelector('.media-meta')?.innerText.replace(/\s+/g, ' ') || '',
      kind: e.querySelector('.kind-pill')?.textContent || '',
      disabled: e.classList.contains('is-disabled'),
      mp3Disabled: Boolean(e.querySelector('[data-action="mp3"]')?.disabled),
      notice: (e.querySelector('.notice')?.textContent || '').trim(),
      blocked: Boolean(e.closest('.blocked-group')),
      hasThumb: Boolean(e.querySelector('.media-thumb img')),
    }))
  );
}

async function popupFor(browser, path) {
  const url = `${H.BASE}${path}`;
  const page = await browser.newPage();
  await page.goto(url);
  const popup = await H.openPopupFor(browser, url);
  await waitScanDone(popup);
  return { page, popup, url };
}

async function cardByTitle(popup, title) {
  const cards = await readCards(popup);
  const c = cards.find((x) => x.title === title);
  assert(c, `card "${title}" not found; have: ${cards.map((x) => x.title).join(' | ')}`);
  return c;
}

const sel = (id, inner) => `.media-card[data-id="${id}"] ${inner}`;

async function history(popup) {
  const { downloadHistory } = await popup.evaluate(() => browser.storage.local.get('downloadHistory'));
  return downloadHistory || [];
}

async function waitEntry(popup, predicate, states = ['complete', 'failed', 'cancelled'], timeout = 90000) {
  let entry;
  await H.waitFor(
    async () => {
      const list = await history(popup);
      entry = list.find(predicate);
      return entry && states.includes(entry.state);
    },
    { timeout, interval: 250, message: `history entry in state ${states.join('/')}${entry ? ` (now ${entry.state})` : ''}` }
  );
  return entry;
}

async function newestEntryAfter(popup, t0, extra = () => true) {
  let e;
  await H.waitFor(async () => {
    e = (await history(popup)).find((x) => x.createdAt >= t0 && extra(x));
    return e;
  }, { message: 'new history entry' });
  return e;
}

function sendMessage(popup, type, payload) {
  return popup.evaluate((type, payload) => browser.runtime.sendMessage({ type, payload }), type, payload);
}

async function startDownload(popup, cardId, qualityTitle) {
  await popup.click(sel(cardId, '[data-action="video"]'));
  if (qualityTitle) {
    const idx = await popup.$$eval(sel(cardId, '.quality-option'), (els, q) => els.findIndex((e) => e.querySelector('.quality-title')?.textContent === q), qualityTitle);
    assert(idx >= 0, `quality ${qualityTitle} not offered`);
    await popup.click(sel(cardId, `.quality-option[data-index="${idx}"]`));
  }
  const t0 = Date.now();
  await popup.click(sel(cardId, '[data-action="start-download"]'));
  return t0;
}

async function openMp3Drawer(popup, cardId) {
  await popup.click(sel(cardId, '[data-action="mp3"]'));
  await popup.waitForSelector(sel(cardId, '[data-action="start-mp3"]'));
}

async function startMp3(popup, cardId, bitrate) {
  await popup.click(sel(cardId, `.quality-option[data-value="${bitrate}"]`));
  const t0 = Date.now();
  await popup.click(sel(cardId, '[data-action="start-mp3"]'));
  return t0;
}

function verifyMp3(file, bitrate, { duration, title, channels } = {}) {
  const info = H.ffprobe(file);
  const a = info.streams.find((s) => s.codec_type === 'audio');
  assert(a && a.codec_name === 'mp3', `not an MP3 stream: ${JSON.stringify(info.streams)}`);
  assert(info.streams.length === 1, 'output must contain exactly one (audio) stream');
  assert(Number(a.bit_rate) === bitrate * 1000, `bit_rate ${a.bit_rate} != ${bitrate * 1000}`);
  const d = Number(info.format.duration);
  if (duration) assert(Math.abs(d - duration) < 0.35, `duration ${d} vs ${duration}`);
  if (channels) assert(Number(a.channels) === channels, `channels ${a.channels} vs ${channels}`);
  if (title) assert(info.format.tags && info.format.tags.title === title, `ID3 title ${JSON.stringify(info.format.tags)}`);
  const errs = H.decodeErrors(file);
  assert(!errs, `decode errors: ${errs.slice(0, 200)}`);
  return `${a.codec_name} ${a.bit_rate / 1000} kbps ${a.sample_rate} Hz ${a.channels}ch ${d.toFixed(2)} s`;
}

// ------------------------------------------------------------------ run
const server = await H.startServer();
const extDir = H.buildTestExtension();
const dl = mkdtempSync(join(tmpdir(), 'mp3ayri-downloads-'));
console.log(`Downloads: ${dl}`);
browser = await H.launch({ extensionDir: extDir, downloadDir: dl });
const firefoxVersion = await browser.version();
console.log(`Browser: ${firefoxVersion}\n`);

try {
  // ================================================================ detection
  console.log('Detection');
  await check('Extension loads; background, popup and permissions available', async () => {
    const popup = await H.openExtensionPage(browser, 'popup/popup.html');
    const manifest = await popup.evaluate(() => browser.runtime.getManifest());
    const perms = await popup.evaluate(() => browser.permissions.getAll());
    // The popup opened on its own tab => active tab is an extension page => restricted.
    await H.waitFor(() => popup.evaluate(() => Boolean(document.querySelector('#view-detected .empty'))), { message: 'restricted state' });
    const text = await popup.evaluate(() => document.querySelector('#view-detected').innerText);
    assert(/can't be scanned/i.test(text), `expected restricted-page message, got: ${text}`);
    await popup.close();
    return `MV${manifest.manifest_version} v${manifest.version}; ${perms.permissions.join(', ')}; restricted pages handled`;
  });

  await check('01 single MP4: title, resolution, format, duration, size, poster', async () => {
    const { page, popup } = await popupFor(browser, '/01-single-mp4.html');
    const cards = await readCards(popup);
    assert(cards.length === 1, `expected 1 card, got ${cards.length}`);
    const c = cards[0];
    assert(c.title === 'Property Walkthrough', c.title);
    for (const part of ['1920 × 1080', 'MP4', '00:10', '3.23 MB']) assert(c.meta.includes(part), `meta "${c.meta}" lacks ${part}`);
    assert(c.hasThumb, 'poster thumbnail missing');
    const domain = await popup.$eval('.domain-text', (e) => e.textContent);
    assert(domain === 'localhost', `domain ${domain}`);
    await popup.close();
    await page.close();
    return `${c.title} | ${c.meta}`;
  });

  await check('02 multiple MP4s with duplicate player -> 3 unique cards', async () => {
    const { page, popup } = await popupFor(browser, '/02-multiple-mp4.html');
    const cards = await readCards(popup);
    const titles = cards.map((c) => c.title).sort();
    assert(cards.length === 3, `expected 3, got ${cards.length}: ${titles.join(', ')}`);
    assert(JSON.stringify(titles) === JSON.stringify(['City Lights at Night', 'Ocean Waves', 'Property Walkthrough']), titles.join(', '));
    const badge = await popup.$eval('[data-view="detected"] .tab-count', (e) => e.textContent);
    assert(badge === '3', `tab badge ${badge}`);
    await popup.close();
    await page.close();
    return titles.join(', ');
  });

  await check('03 WebM video detected', async () => {
    const { page, popup } = await popupFor(browser, '/03-webm.html');
    const cards = await readCards(popup);
    assert(cards.length === 1 && cards[0].meta.includes('WebM') && cards[0].meta.includes('640 × 360'), JSON.stringify(cards));
    await popup.close();
    await page.close();
    return cards[0].meta;
  });

  await check('04 MP3 file (direct link) detected as audio', async () => {
    const { page, popup } = await popupFor(browser, '/04-mp3-file.html');
    const cards = await readCards(popup);
    assert(cards.length === 1 && cards[0].kind === 'Audio' && cards[0].title === 'Piano tone recording' && cards[0].meta.includes('MP3'), JSON.stringify(cards));
    await popup.close();
    await page.close();
    return `${cards[0].title} | ${cards[0].meta}`;
  });

  await check('05 HTML5 <audio> element detected with duration', async () => {
    const { page, popup } = await popupFor(browser, '/05-audio-element.html');
    const cards = await readCards(popup);
    assert(cards.length === 1 && cards[0].kind === 'Audio' && cards[0].meta.includes('OGG') && cards[0].meta.includes('00:10'), JSON.stringify(cards));
    await popup.close();
    await page.close();
    return `${cards[0].title} | ${cards[0].meta}`;
  });

  for (const [file, title, kind] of [
    ['06-dynamic-video.html', 'Late Loading Walkthrough', 'Video'],
    ['07-dynamic-audio.html', 'Door Chime', 'Audio'],
  ]) {
    await check(`${file.slice(0, 2)} dynamically injected ${kind.toLowerCase()} appears without rescan (MutationObserver)`, async () => {
      const url = `${H.BASE}/${file}?delay=6000`;
      const page = await browser.newPage();
      await page.goto(url);
      const popup = await H.openPopupFor(browser, url);
      await waitScanDone(popup);
      const before = await readCards(popup);
      assert(before.length === 0, `expected no media before injection, got ${before.length}`);
      await H.waitFor(async () => (await readCards(popup)).some((c) => c.title === title && c.kind === kind), { timeout: 15000, message: `${title} to appear` });
      await popup.close();
      await page.close();
      return `0 cards -> "${title}" pushed by the observer`;
    });
  }

  await check('08 no media: empty state + Rescan genuinely reruns detection', async () => {
    const { page, popup } = await popupFor(browser, '/08-no-media.html');
    const text = await popup.$eval('#view-detected', (e) => e.innerText);
    assert(text.includes('No downloadable media found.') && text.includes("MP3ayri couldn't find accessible media files on this page."), text);
    // A plain link is not watched by the observer, so only a real rescan can find it.
    await page.evaluate(() => {
      const a = document.createElement('a');
      a.href = '/media/ocean-waves.mp4';
      a.textContent = 'Injected Ocean Clip';
      document.body.append(a);
    });
    await H.sleep(2500);
    assert((await readCards(popup)).length === 0, 'link should not be auto-detected');
    await popup.click('[data-action="rescan"]');
    await H.waitFor(async () => (await readCards(popup)).some((c) => c.title === 'Injected Ocean Clip'), { message: 'rescan result' });
    await popup.close();
    await page.close();
    return 'empty state shown; rescan found injected link';
  });

  await check('09 unsupported: FLV downloadable but not convertible; HLS not downloadable; MediaSource player offered as a streamed download', async () => {
    const { page, popup } = await popupFor(browser, '/09-unsupported.html');
    const cards = await readCards(popup);
    const flv = cards.find((c) => c.title === 'Legacy Flash Clip');
    assert(flv && !flv.blocked && flv.mp3Disabled, `flv: ${JSON.stringify(flv)}`);
    const hls = cards.find((c) => c.title === 'Live HLS Stream');
    const mse = cards.find((c) => c.title === 'Adaptive Player');
    assert(hls && hls.blocked && /HLS/.test(hls.notice), `hls: ${JSON.stringify(hls)}`);
    assert(mse && !mse.blocked && /Download Helper/.test(mse.notice), `mse: ${JSON.stringify(mse)}`);
    await popup.close();
    await page.close();
    return `FLV: MP3 disabled; HLS: "${hls.notice}"; MediaSource: streamed card`;
  });

  await check('10 invalid URLs: 404/403/HTML marked unavailable; malformed links ignored', async () => {
    const { page, popup } = await popupFor(browser, '/10-invalid-urls.html');
    const cards = await readCards(popup);
    const byTitle = Object.fromEntries(cards.map((c) => [c.title, c]));
    assert(byTitle['Missing Video']?.blocked && /404/.test(byTitle['Missing Video'].notice), JSON.stringify(byTitle['Missing Video']));
    assert(byTitle['Members Only Video']?.blocked && /403/.test(byTitle['Members Only Video'].notice), JSON.stringify(byTitle['Members Only Video']));
    assert(byTitle['Login Wall Song']?.blocked && /web page/.test(byTitle['Login Wall Song'].notice), JSON.stringify(byTitle['Login Wall Song']));
    assert(byTitle['Corrupt video file'] && !byTitle['Corrupt video file'].blocked, 'corrupt file should be listed');
    assert(byTitle['Silent Clip'] && !byTitle['Silent Clip'].blocked, 'silent clip should be listed');
    assert(cards.length === 5, `expected 5 cards (javascript:/malformed ignored), got ${cards.length}`);
    await popup.close();
    await page.close();
    return cards.map((c) => `${c.title}${c.blocked ? ` [${c.notice}]` : ''}`).join('; ');
  });

  await check('11 multiple genuine quality variants (1080p/720p/360p)', async () => {
    const { page, popup } = await popupFor(browser, '/11-multi-quality.html');
    const c = await cardByTitle(popup, 'Apartment Walkthrough');
    assert(c.meta.includes('3 qualities'), c.meta);
    await popup.click(sel(c.id, '[data-action="video"]'));
    const options = await popup.$$eval(sel(c.id, '.quality-option .quality-title'), (els) => els.map((e) => e.textContent));
    assert(JSON.stringify(options) === JSON.stringify(['1080p', '720p', '360p']), options.join(','));
    await popup.close();
    await page.close();
    return options.join(', ');
  });

  // ================================================================ downloads
  console.log('\nDownloads');
  let lastNotificationCheck = '';
  await check('Video download (MP4) through Firefox downloads API, smart filename, byte-identical', async () => {
    const { page, popup } = await popupFor(browser, '/01-single-mp4.html');
    const c = await cardByTitle(popup, 'Property Walkthrough');
    const t0 = await startDownload(popup, c.id);
    const e = await waitEntry(popup, (x) => x.createdAt >= t0 && x.mode === 'video');
    assert(e.state === 'complete', `state ${e.state} ${JSON.stringify(e.error)}`);
    assert(e.filename === 'Property_Walkthrough.mp4', e.filename);
    const file = await H.waitForFile(dl, e.filename);
    assert(H.sha256(file) === H.sha256(join(H.MEDIA, 'video_12345.mp4')), 'bytes differ from source');
    const notes = await popup.evaluate(() => browser.notifications.getAll());
    lastNotificationCheck = Object.values(notes).map((n) => n.message).join(' / ');
    await popup.close();
    await page.close();
    return `${e.filename} (${statSync(file).size} bytes, sha256 match)`;
  });

  await check('Download-complete notification created', async () => {
    assert(/Your download is ready/.test(lastNotificationCheck), `notifications: ${lastNotificationCheck}`);
    return lastNotificationCheck;
  });

  await check('Audio download (original MP3 file), byte-identical', async () => {
    const { page, popup } = await popupFor(browser, '/04-mp3-file.html');
    const c = await cardByTitle(popup, 'Piano tone recording');
    const t0 = await startDownload(popup, c.id);
    const e = await waitEntry(popup, (x) => x.createdAt >= t0 && x.mode === 'audio');
    assert(e.state === 'complete', `${e.state} ${JSON.stringify(e.error)}`);
    const file = await H.waitForFile(dl, e.filename);
    assert(H.sha256(file) === H.sha256(join(H.MEDIA, 'piano-tone.mp3')), 'bytes differ');
    await popup.close();
    await page.close();
    return e.filename;
  });

  await check('Quality selection: 720p variant downloads the 720p file with resolution in the name', async () => {
    const { page, popup } = await popupFor(browser, '/11-multi-quality.html');
    const c = await cardByTitle(popup, 'Apartment Walkthrough');
    const t0 = await startDownload(popup, c.id, '720p');
    const e = await waitEntry(popup, (x) => x.createdAt >= t0);
    assert(e.state === 'complete', `${e.state} ${JSON.stringify(e.error)}`);
    assert(e.filename === 'Apartment_Walkthrough_720p.mp4', e.filename);
    const file = await H.waitForFile(dl, e.filename);
    assert(H.sha256(file) === H.sha256(join(H.MEDIA, 'walkthrough-720.mp4')), 'not the 720p file');
    const p = H.ffprobe(file).streams.find((s) => s.codec_type === 'video');
    await popup.close();
    await page.close();
    return `${e.filename}`;
  });

  await check('Download progress is real (bytes from downloads.search), pause, resume and cancel', async () => {
    const { page, popup } = await popupFor(browser, '/13-download-manager.html');
    const c = await cardByTitle(popup, 'Large Slow Video');
    const t0 = await startDownload(popup, c.id);
    const e = await waitEntry(popup, (x) => x.createdAt >= t0, ['downloading'], 20000);
    await popup.click('[data-view="downloads"]');
    const card = `.dl-card[data-id="${e.id}"]`;
    await popup.waitForSelector(`${card} .dl-percent`);
    const p1 = await popup.$eval(`${card} .progress`, (el) => Number(el.getAttribute('aria-valuenow')));
    await H.sleep(1500);
    const p2 = await popup.$eval(`${card} .progress`, (el) => Number(el.getAttribute('aria-valuenow')));
    assert(p2 > p1, `progress did not advance ${p1} -> ${p2}`);
    const detail = await popup.$eval(`${card} .dl-detail`, (el) => el.textContent);
    assert(/MB of 40\.4 MB/.test(detail) && /\/s/.test(detail), `detail "${detail}"`);

    await popup.click(`${card} [data-action="pause"]`);
    await waitEntry(popup, (x) => x.id === e.id, ['paused'], 10000);
    const [a] = await popup.evaluate((id) => browser.downloads.search({ id }), e.downloadId);
    await H.sleep(1500);
    const [b] = await popup.evaluate((id) => browser.downloads.search({ id }), e.downloadId);
    assert(a.paused && b.bytesReceived === a.bytesReceived, `bytes moved while paused ${a.bytesReceived} -> ${b.bytesReceived}`);

    await popup.waitForSelector(`${card} [data-action="resume"]`);
    await popup.click(`${card} [data-action="resume"]`);
    await waitEntry(popup, (x) => x.id === e.id, ['downloading'], 10000);
    await H.sleep(1200);
    const [c2] = await popup.evaluate((id) => browser.downloads.search({ id }), e.downloadId);
    assert(c2.bytesReceived > b.bytesReceived, 'did not resume');

    await popup.waitForSelector(`${card} [data-action="cancel"]`);
    await popup.click(`${card} [data-action="cancel"]`);
    const done = await waitEntry(popup, (x) => x.id === e.id, ['cancelled'], 10000);
    await H.sleep(800);
    assert(!existsSync(join(dl, done.filename)), 'cancelled file should not exist');
    await popup.close();
    await page.close();
    return `${p1}% -> ${p2}% ("${detail}"), paused at ${a.bytesReceived} B, resumed to ${c2.bytesReceived} B, cancelled`;
  });

  await check('Retry: failed download (HTTP 503) succeeds on Retry', async () => {
    await fetch(`${H.BASE}/__reset`);
    const { page, popup } = await popupFor(browser, '/13-download-manager.html');
    const c = await cardByTitle(popup, 'Flaky ocean clip (fails first time)');
    const t0 = await startDownload(popup, c.id);
    const failed = await waitEntry(popup, (x) => x.createdAt >= t0, ['failed', 'complete']);
    assert(failed.state === 'failed' && failed.error.code === 'HTTP_ERROR', `first attempt: ${failed.state} ${JSON.stringify(failed.error)}`);
    await popup.click('[data-view="downloads"]');
    const card = `.dl-card[data-id="${failed.id}"]`;
    const notice = await popup.$eval(`${card} .notice`, (el) => el.innerText);
    await popup.click(`${card} [data-action="retry"]`);
    await H.sleep(300);
    const ok = await waitEntry(popup, (x) => x.id === failed.id && x.state !== 'failed');
    assert(ok.state === 'complete', `retry: ${ok.state}`);
    assert(ok.filename === 'Flaky_ocean_clip_(fails_first_time).mp4', `retry should reuse the planned name, got ${ok.filename}`);
    const file = await H.waitForFile(dl, ok.filename);
    assert(H.sha256(file) === H.sha256(join(H.MEDIA, 'ocean-waves.mp4')), 'bytes differ');
    await popup.close();
    await page.close();
    return `failed with "${notice}", retry -> ${ok.filename}`;
  });

  await check('Large-file confirmation before downloading', async () => {
    const { page, popup } = await popupFor(browser, '/13-download-manager.html');
    await popup.evaluate(async () => {
      const { settings } = await browser.storage.local.get('settings');
      await browser.storage.local.set({ settings: { ...settings, largeFileThresholdMB: 10 } });
    });
    await H.sleep(300);
    const c = await cardByTitle(popup, 'Large Slow Video');
    const before = (await history(popup)).length;
    await startDownload(popup, c.id);
    await popup.waitForSelector(sel(c.id, '[data-action="confirm-download"]'));
    const text = await popup.$eval(sel(c.id, '.confirm p'), (el) => el.textContent);
    await H.sleep(500);
    assert((await history(popup)).length === before, 'download started without confirmation');
    await popup.evaluate(async () => {
      const { settings } = await browser.storage.local.get('settings');
      await browser.storage.local.set({ settings: { ...settings, largeFileThresholdMB: 500 } });
    });
    await popup.close();
    await page.close();
    return text;
  });

  await check('Background validates sources: 404, 403, HTML-instead-of-media, streams, malformed payloads', async () => {
    const popup = await H.openExtensionPage(browser, 'popup/popup.html');
    const out = [];
    for (const [path, code] of [
      ['/media/does-not-exist.mp4', 'HTTP_404'],
      ['/forbidden/video_12345.mp4', 'HTTP_403'],
      ['/html-instead/song.mp3', 'INVALID_FILE'],
    ]) {
      const t0 = Date.now();
      const res = await sendMessage(popup, 'mp3ayri:download:start', { url: H.BASE + path, kind: 'video', ext: 'mp4', title: `Bad ${code}` });
      assert(res.ok, JSON.stringify(res));
      const e = await waitEntry(popup, (x) => x.id === res.data.id);
      assert(e.state === 'failed' && e.error.code === code, `${path}: ${e.state} ${JSON.stringify(e.error)}`);
      out.push(`${code}: ${e.error.message}`);
    }
    const stream = await sendMessage(popup, 'mp3ayri:download:start', { url: `${H.BASE}/live/master.m3u8`, kind: 'video', ext: 'm3u8' });
    assert(!stream.ok && stream.error.code === 'STREAM_NOT_SUPPORTED', JSON.stringify(stream));
    const bad = await sendMessage(popup, 'mp3ayri:download:start', { url: 42, kind: 'video' });
    assert(!bad.ok && bad.error.code === 'INVALID_REQUEST', JSON.stringify(bad));
    const js = await sendMessage(popup, 'mp3ayri:download:start', { url: 'javascript:alert(1)', kind: 'video', ext: 'mp4' });
    assert(!js.ok && js.error.code === 'INVALID_FILE', JSON.stringify(js));
    await popup.close();
    return out.join(' | ');
  });

  // ================================================================ MP3 conversion
  console.log('\nMP3 conversion (FFmpeg.wasm)');
  for (const bitrate of [320, 256, 192, 128, 96]) {
    await check(`MP4 -> MP3 at ${bitrate} kbps: valid, playable, encoder used -b:a ${bitrate}k`, async () => {
      const { page, popup } = await popupFor(browser, '/01-single-mp4.html');
      const c = await cardByTitle(popup, 'Property Walkthrough');
      await openMp3Drawer(popup, c.id);
      const t0 = await startMp3(popup, c.id, bitrate);
      const e = await waitEntry(popup, (x) => x.createdAt >= t0 && x.mode === 'mp3', ['complete', 'failed', 'cancelled'], 120000);
      assert(e.state === 'complete', `${e.state} ${JSON.stringify(e.error)}`);
      assert(e.filename === `Property_Walkthrough_${bitrate}kbps.mp3`, e.filename);
      const args = e.report.encoderArgs.join(' ');
      assert(args.includes(`-c:a libmp3lame -b:a ${bitrate}k`), args);
      assert(e.report.measuredBitrate === bitrate, `measured ${e.report.measuredBitrate}`);
      const file = await H.waitForFile(dl, e.filename);
      const summary = verifyMp3(file, bitrate, { duration: 10, title: 'Property Walkthrough' });
      await popup.close();
      await page.close();
      return `${e.filename}: ${summary}`;
    });
  }

  await check('Remember last MP3 bitrate (96 kbps preselected on next open)', async () => {
    const { page, popup } = await popupFor(browser, '/01-single-mp4.html');
    const c = await cardByTitle(popup, 'Property Walkthrough');
    await openMp3Drawer(popup, c.id);
    const selected = await popup.$eval(sel(c.id, '.quality-option.is-selected'), (el) => el.dataset.value);
    assert(selected === '96', `selected ${selected}`);
    await popup.close();
    await page.close();
    return `preselected ${selected} kbps`;
  });

  const formats = [
    ['Studio session (MOV)', 6],
    ['Voice note (M4A)', 9],
    ['Chime (WAV)', 5],
    ['Radio jingle (AAC)', 6],
    ['Field recording (FLAC)', 6],
    ['Ambient pad (OGG)', 10],
    ['Piano tone (MP3)', 12],
    ['Nature clip (WebM)', 8],
    ['City lights (MP4)', 8],
    ['Phone call 8 kHz mono (WAV)', 6],
  ];
  for (const [title, duration] of formats) {
    await check(`Convert ${title} -> MP3 192 kbps`, async () => {
      const { page, popup } = await popupFor(browser, '/14-all-formats.html');
      const c = await cardByTitle(popup, title);
      await openMp3Drawer(popup, c.id);
      const t0 = await startMp3(popup, c.id, 192);
      const e = await waitEntry(popup, (x) => x.createdAt >= t0 && x.mode === 'mp3', ['complete', 'failed', 'cancelled'], 120000);
      assert(e.state === 'complete', `${e.state} ${JSON.stringify(e.error)}`);
      const file = await H.waitForFile(dl, e.filename);
      const summary = verifyMp3(file, 192, { duration, channels: title.includes('mono') ? 1 : 2 });
      await popup.close();
      await page.close();
      return `${e.filename}: ${summary}`;
    });
  }

  await check('Cross-origin media (no CORS): MP3 extraction with host permission', async () => {
    const { page, popup } = await popupFor(browser, '/12-cross-origin.html');
    const c = await cardByTitle(popup, 'CDN Hosted Walkthrough');
    await openMp3Drawer(popup, c.id);
    const t0 = await startMp3(popup, c.id, 128);
    const e = await waitEntry(popup, (x) => x.createdAt >= t0 && x.mode === 'mp3', ['complete', 'failed'], 120000);
    assert(e.state === 'complete', `${e.state} ${JSON.stringify(e.error)}`);
    const file = await H.waitForFile(dl, e.filename);
    const summary = verifyMp3(file, 128, { duration: 6 });
    await popup.close();
    await page.close();
    return `${e.filename}: ${summary}`;
  });

  await check('Conversion progress is reported, conversion can be cancelled, engine recovers', async () => {
    const popup = await H.openExtensionPage(browser, 'popup/popup.html');
    // 20-minute source so the encode takes long enough to observe and cancel.
    const res = await sendMessage(popup, 'mp3ayri:convert:start', { url: `${H.BASE}/media/long-podcast.mp3`, kind: 'audio', ext: 'mp3', title: 'Cancel Me', bitrate: 320 });
    assert(res.ok, JSON.stringify(res));
    const samples = [];
    await H.waitFor(async () => {
      const e = (await history(popup)).find((x) => x.id === res.data.id);
      if (e && e.state === 'converting' && samples[samples.length - 1] !== e.progress) samples.push(e.progress);
      return e && e.state === 'converting' && e.progress > 0.1;
    }, { timeout: 90000, interval: 100, message: 'conversion progress' });
    const maxProgress = Math.max(...samples);
    assert(samples.every((v, i) => v >= 0 && v <= 1 && (i === 0 || v >= samples[i - 1])), `progress not monotonic: ${samples.join(',')}`);
    assert(maxProgress < 0.9, `progress jumped to ${maxProgress} (units wrong?)`);
    const cancel = await sendMessage(popup, 'mp3ayri:job:cancel', { id: res.data.id });
    assert(cancel.ok, JSON.stringify(cancel));
    const e = await waitEntry(popup, (x) => x.id === res.data.id, ['cancelled', 'failed', 'complete'], 15000);
    assert(e.state === 'cancelled', e.state);
    // The engine must still work after its worker was terminated.
    const again = await sendMessage(popup, 'mp3ayri:convert:start', { url: `${H.BASE}/media/chime.wav`, kind: 'audio', ext: 'wav', title: 'After Cancel', bitrate: 128 });
    const e2 = await waitEntry(popup, (x) => x.id === again.data.id, ['complete', 'failed'], 60000);
    assert(e2.state === 'complete', `${e2.state} ${JSON.stringify(e2.error)}`);
    await popup.close();
    return `progress ${samples.map((v) => (v * 100).toFixed(0) + '%').join(' > ')}, cancelled; next job OK (${e2.filename})`;
  });

  await check('Conversion errors: no audio track, corrupt file, unsupported format', async () => {
    const { page, popup } = await popupFor(browser, '/10-invalid-urls.html');
    const out = [];
    for (const [title, code] of [
      ['Silent Clip', 'NO_AUDIO_TRACK'],
      ['Corrupt video file', 'INVALID_FILE'],
    ]) {
      const c = await cardByTitle(popup, title);
      await openMp3Drawer(popup, c.id);
      const t0 = await startMp3(popup, c.id, 128);
      const e = await waitEntry(popup, (x) => x.createdAt >= t0 && x.mode === 'mp3', ['complete', 'failed'], 60000);
      assert(e.state === 'failed' && e.error.code === code, `${title}: ${e.state} ${JSON.stringify(e.error)}`);
      out.push(`${title}: "${e.error.message}"`);
    }
    const flv = await sendMessage(popup, 'mp3ayri:convert:start', { url: `${H.BASE}/media/legacy-clip.flv`, kind: 'video', ext: 'flv', bitrate: 128 });
    assert(!flv.ok && flv.error.code === 'UNSUPPORTED_FORMAT', JSON.stringify(flv));
    out.push(`FLV: "${flv.error.message}"`);
    const tooBig = await sendMessage(popup, 'mp3ayri:convert:start', { url: `${H.BASE}/media/large-download.mp4`, kind: 'video', ext: 'mp4', bitrate: 128, size: 2e9 });
    const e3 = await waitEntry(popup, (x) => x.id === tooBig.data.id, ['failed', 'complete']);
    assert(e3.error && e3.error.code === 'FILE_TOO_LARGE', JSON.stringify(e3.error));
    out.push(`2 GB: "${e3.error.message}"`);
    await popup.close();
    await page.close();
    return out.join(' | ');
  });

  // ================================================================ streamed media (record while playing)
  console.log('\nStreamed media (record while it plays)');

  async function streamPopup(path) {
    const url = `${H.BASE}${path}`;
    const page = await browser.newPage();
    await page.goto(url);
    await H.waitFor(() => page.evaluate(() => document.getElementById('state')?.textContent === 'Main video playing'), { timeout: 30000, message: 'main video' });
    const popup = await H.openPopupFor(browser, url);
    await waitScanDone(popup);
    return { page, popup, url };
  }

  async function showRecord(popup, id) {
    await popup.waitForSelector(sel(id, '[data-action="show-record"]'));
    await popup.click(sel(id, '[data-action="show-record"]'));
    await popup.waitForSelector(sel(id, '[data-action="record-mp3"]'));
  }

  async function recordVia(page, popup, title, mode, bitrate) {
    const c = await cardByTitle(popup, title);
    await showRecord(popup, c.id);
    await popup.click(sel(c.id, `[data-action="record-${mode}"]`));
    if (bitrate) await popup.click(sel(c.id, `.quality-option[data-value="${bitrate}"]`));
    const t0 = Date.now();
    await popup.click(sel(c.id, '[data-action="start-record"]'));
    await page.bringToFront(); // the user is looking at the page while it records
    const e = await waitEntry(popup, (x) => x.createdAt >= t0 && x.request && x.request.record, ['complete', 'failed', 'cancelled'], 150000);
    assert(e.state === 'complete', `${e.state} ${JSON.stringify(e.error)}`);
    return e;
  }

  async function recorderScripts(popup) {
    return (await popup.evaluate(() => browser.scripting.getRegisteredContentScripts())).map((r) => r.id);
  }

  await check('15 streamed (MediaSource) video: one recordable card, segments and ad not listed, clean title', async () => {
    const { popup } = await streamPopup('/15-stream-webm.html');
    const cards = await readCards(popup);
    const usable = cards.filter((c) => !c.blocked);
    assert(usable.length === 1, `expected 1 usable card, got ${usable.map((c) => c.title).join(' | ')}`);
    const c = usable[0];
    assert(c.title === 'Streaming Demo (WebM)', `title "${c.title}"`);
    assert(c.meta.includes('00:20'), c.meta);
    // With the Download Helper: Download Video/MP3. Without it: Set up. Recording stays as a fallback.
    await popup.waitForSelector(sel(c.id, '[data-action="helper-setup"], [data-action="helper-video"]'));
    const helperReady = Boolean(await popup.$(sel(c.id, '[data-action="helper-video"]')));
    if (!helperReady) {
      const notice = await popup.$eval(sel(c.id, '.notice'), (e) => e.textContent);
      assert(/isn't installed/.test(notice), notice);
    }
    await showRecord(popup, c.id);
    const buttons = await popup.$$eval(sel(c.id, '.record-fallback .media-actions button'), (els) => els.map((e) => e.textContent.trim()));
    assert(JSON.stringify(buttons) === JSON.stringify(['Record Video', 'Record MP3']), buttons.join(','));
    const blocked = cards.filter((x) => x.blocked).map((x) => `${x.title}: ${x.notice}`);
    return `${c.title} | ${c.meta} | helper ${helperReady ? 'installed: Download Video/MP3' : 'not installed: Set up'}${blocked.length ? ` | also listed as not downloadable: ${blocked.join('; ')}` : ''}`;
  });

  await check('Record MP3 from a stream (UI): pre-roll ad skipped, quality switch + out-of-order appends joined, 128 kbps', async () => {
    const { page, popup } = await streamPopup('/15-stream-webm.html');
    const e = await recordVia(page, popup, 'Streaming Demo (WebM)', 'mp3', 128);
    const file = await H.waitForFile(dl, e.filename);
    const summary = verifyMp3(file, 128, { duration: 20 });
    assert(e.report.coverage > 0.97 && e.report.pieces === 2, JSON.stringify(e.report));
    const left = (await recorderScripts(popup)).filter((id) => id.startsWith('mp3ayri-rec-'));
    assert(left.length === 0, `recorder scripts still registered: ${left}`);
    const restored = await page.evaluate(() => ({ rate: document.getElementById('player').playbackRate, pill: document.querySelectorAll('div[style*="2147483647"]').length }));
    return `${e.filename}: ${summary}; coverage ${(e.report.coverage * 100).toFixed(1)}%, ${e.report.pieces} pieces; recorder removed; page rate ${restored.rate}`;
  });

  await check('Record Video from a stream (UI): VP9 + Opus joined without re-encoding into WebM', async () => {
    const { page, popup } = await streamPopup('/15-stream-webm.html');
    const e = await recordVia(page, popup, 'Streaming Demo (WebM)', 'video');
    assert(e.filename === 'Streaming_Demo_(WebM).webm', e.filename);
    const file = await H.waitForFile(dl, e.filename);
    const info = H.ffprobe(file);
    const codecs = info.streams.map((st) => st.codec_name).join('+');
    assert(codecs === 'vp9+opus', codecs);
    assert(Math.abs(Number(info.format.duration) - 20) < 0.3, `duration ${info.format.duration}`);
    assert(e.report.encoderArgs.includes('copy'), 'expected stream copy');
    const errs = H.decodeErrors(file);
    assert(!errs, errs.slice(0, 200));
    return `${e.filename}: ${codecs}, ${Number(info.format.duration).toFixed(2)} s, decodes cleanly`;
  });

  await check('Record Video from an H.264/AAC stream (UI) -> MP4', async () => {
    const { page, popup } = await streamPopup('/16-stream-mp4.html');
    const e = await recordVia(page, popup, 'Streaming Demo (MP4)', 'video');
    const file = await H.waitForFile(dl, e.filename);
    const info = H.ffprobe(file);
    const codecs = info.streams.map((st) => st.codec_name).join('+');
    assert(e.filename.endsWith('.mp4') && codecs === 'h264+aac', `${e.filename} ${codecs}`);
    assert(Math.abs(Number(info.format.duration) - 20) < 0.3, `duration ${info.format.duration}`);
    assert(!H.decodeErrors(file), 'decode errors');
    return `${e.filename}: ${codecs}, ${Number(info.format.duration).toFixed(2)} s`;
  });

  await check('Cancel a recording from Downloads: stops, removes the recorder, restores the player', async () => {
    const { page, popup } = await streamPopup('/15-stream-webm.html');
    const c = await cardByTitle(popup, 'Streaming Demo (WebM)');
    await showRecord(popup, c.id);
    await popup.click(sel(c.id, '[data-action="record-mp3"]'));
    const t0 = Date.now();
    await popup.click(sel(c.id, '[data-action="start-record"]'));
    await page.bringToFront();
    const e = await waitEntry(popup, (x) => x.createdAt >= t0 && x.request && x.request.record && x.progress > 0.15, ['recording'], 60000);
    // The popup tab is in the background while the page plays; cancel needs no
    // user gesture, so run the button's own click handler.
    await popup.evaluate(() => document.querySelector('[data-view="downloads"]').click());
    await popup.waitForSelector(`.dl-card[data-id="${e.id}"] [data-action="cancel"]`);
    await popup.$eval(`.dl-card[data-id="${e.id}"] [data-action="cancel"]`, (el) => el.click());
    const done = await waitEntry(popup, (x) => x.id === e.id, ['cancelled', 'failed', 'complete'], 20000);
    assert(done.state === 'cancelled', done.state);
    await H.waitFor(async () => (await recorderScripts(popup)).every((id) => !id.startsWith('mp3ayri-rec-')), { message: 'recorder unregistered' });
    await H.waitFor(() => page.evaluate(() => document.getElementById('player').playbackRate === 1), { message: 'playback rate restored' });
    return `cancelled at ${Math.round(e.progress * 100)}%; recorder removed; player back to 1×`;
  });

  await check('17 DRM-protected (EME) player is refused, no Record actions', async () => {
    const url = `${H.BASE}/17-drm.html`;
    const page = await browser.newPage();
    await page.goto(url);
    await H.waitFor(() => page.evaluate(() => Boolean(document.getElementById('player').mediaKeys)), { message: 'MediaKeys attached' });
    const popup = await H.openPopupFor(browser, url);
    await waitScanDone(popup);
    const cards = await readCards(popup);
    const c = cards.find((x) => x.title === 'Protected Movie');
    assert(c && c.blocked && /DRM/.test(c.notice), JSON.stringify(cards));
    const hasRecord = await popup.$(sel(c.id, '[data-action="record-video"]'));
    assert(!hasRecord, 'record action offered for DRM media');
    return c.notice;
  });

  // ================================================================ settings
  await check('Download helper: status, and the script installer ZIP is valid', async () => {
    const popup = await H.openExtensionPage(browser, 'popup/popup.html', { view: 'settings' });
    await popup.waitForSelector('[data-action="helper-installer"]');
    await H.waitFor(() => popup.$eval('#helper .setting-hint', (e) => /Not installed|Ready/.test(e.textContent)), { message: 'helper status', timeout: 30000 });
    const status = await popup.$eval('#helper .setting-hint', (e) => e.textContent);
    await popup.click('[data-action="helper-installer"]');
    const file = await H.waitForFile(dl, 'MP3ayri-helper.zip');
    const listing = execFileSync('python', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(z.testzip() or "OK", ",".join(sorted(z.namelist())))', file]).toString().trim();
    assert(listing.startsWith('OK') && /install\.cmd/.test(listing) && /mp3ayri_helper\.py/.test(listing), listing);
    const steps = await popup.$eval('.helper-steps', (e) => e.textContent);
    assert(/install\.cmd/.test(steps), steps);
    assert(/helper_updater\.py/.test(listing) && /helper_formats\.py/.test(listing), listing);
    await popup.close();
    return `${status} | ${listing}`;
  });

  await check('Download helper: "Download setup (.exe)" fetches the release asset and offers "Run setup"', async () => {
    const exe = join(H.ROOT, 'dist', 'MP3ayri-Helper-Setup.exe');
    if (!existsSync(exe)) return 'skipped: build dist/MP3ayri-Helper-Setup.exe first (npm run build:helper)';
    const popup = await H.openExtensionPage(browser, 'popup/popup.html', { view: 'settings' });
    await popup.waitForSelector('[data-action="helper-exe"]');
    await popup.click('[data-action="helper-exe"]');
    const file = await H.waitForFile(dl, 'MP3ayri-Helper-Setup.exe', 60000);
    assert(H.sha256(file) === H.sha256(exe), 'downloaded setup differs from the release asset');
    await popup.waitForSelector('[data-action="helper-run-setup"]');
    const steps = await popup.$eval('.helper-steps', (e) => e.textContent);
    await popup.close();
    return `setup downloaded (${(statSync(file).size / 1048576).toFixed(1)} MB, identical); Run setup shown; ${steps.slice(0, 60)}…`;
  });

  await check('Download helper end to end (Firefox -> installed helper -> yt-dlp): qualities on the card, Download Video 360p and MP3', async () => {
    const probe = await H.openExtensionPage(browser, 'popup/popup.html');
    const st = await sendMessage(probe, 'mp3ayri:helper:status', {});
    await probe.close();
    if (!st.ok || !st.data.installed) return 'skipped: no Download Helper installed on this computer';
    const url = `${H.BASE}/16-stream-mp4.html`;
    const page = await browser.newPage();
    await page.goto(url);
    await H.waitFor(() => page.evaluate(() => document.getElementById('state')?.textContent === 'Main video playing'), { timeout: 30000 });
    const popup = await H.openPopupFor(browser, url);
    await waitScanDone(popup);
    const c = await cardByTitle(popup, 'Streaming Demo (MP4)');
    await H.waitFor(() => popup.$$eval(sel(c.id, '.q-chip'), (els) => els.length >= 2), { timeout: 60000, message: 'quality chips' });
    const chips = await popup.$$eval(sel(c.id, '.q-chip'), (els) => els.map((e) => e.textContent));
    assert(JSON.stringify(chips) === JSON.stringify(['720p', '360p']), chips.join(','));
    await popup.click(sel(c.id, '[data-action="helper-video"]'));
    await popup.waitForSelector(sel(c.id, '.quality-option'));
    const options = await popup.$$eval(sel(c.id, '.quality-option .quality-title'), (els) => els.map((e) => e.textContent));
    assert(JSON.stringify(options) === JSON.stringify(['Best', '720p', '360p']), options.join(','));
    const idx = options.indexOf('360p');
    await popup.click(sel(c.id, `.quality-option[data-index="${idx}"]`));
    const t0 = Date.now();
    await popup.click(sel(c.id, '[data-action="start-helper"]'));
    const e = await waitEntry(popup, (x) => x.createdAt >= t0 && x.request && x.request.helper, ['complete', 'failed', 'cancelled'], 120000);
    assert(e.state === 'complete', `${e.state} ${JSON.stringify(e.error)}`);
    const info = H.ffprobe(join(dl, e.filename));
    const v = info.streams.find((x) => x.codec_type === 'video');
    const a = info.streams.find((x) => x.codec_type === 'audio');
    assert(v && v.codec_name === 'h264' && a && a.codec_name === 'aac' && Math.abs(Number(info.format.duration) - 20) < 0.5, JSON.stringify(info));

    const p2 = await H.openPopupFor(browser, url);
    await waitScanDone(p2);
    const c2 = await cardByTitle(p2, 'Streaming Demo (MP4)');
    await p2.waitForSelector(sel(c2.id, '[data-action="helper-mp3"]'));
    await p2.click(sel(c2.id, '[data-action="helper-mp3"]'));
    await p2.click(sel(c2.id, '.quality-option[data-value="192"]'));
    const t1 = Date.now();
    await p2.click(sel(c2.id, '[data-action="start-helper"]'));
    const m = await waitEntry(p2, (x) => x.createdAt >= t1 && x.request && x.request.helper, ['complete', 'failed', 'cancelled'], 120000);
    assert(m.state === 'complete', `${m.state} ${JSON.stringify(m.error)}`);
    const mi = H.ffprobe(join(dl, m.filename));
    assert(mi.streams[0].codec_name === 'mp3' && Math.abs(Number(mi.streams[0].bit_rate) / 1000 - 192) <= 3, JSON.stringify(mi.streams[0]));
    return `chips ${chips.join(' · ')}; ${e.filename} (h264+aac 360p, ${Number(info.format.duration).toFixed(1)} s); ${m.filename} (${Math.round(mi.streams[0].bit_rate / 1000)} kbps)`;
  });

  console.log('\nSettings');
  await check('Settings persist across popup sessions and apply (auto-scan off, default bitrate 128)', async () => {
    const popup = await H.openExtensionPage(browser, 'popup/popup.html');
    await popup.click('[data-view="settings"]');
    await popup.waitForSelector('#setting-defaultBitrate');
    await popup.select('#setting-defaultBitrate', '3'); // 128 kbps
    await popup.click('#setting-autoScan');
    await popup.click('#setting-rememberLastQuality');
    await H.sleep(400);
    await popup.close();

    const url = `${H.BASE}/01-single-mp4.html`;
    const page = await browser.newPage();
    await page.goto(url);
    const p2 = await H.openPopupFor(browser, url);
    await p2.waitForSelector('#view-detected .empty');
    const idle = await p2.$eval('#view-detected', (e) => e.innerText);
    assert(/Ready to scan/.test(idle), `auto-scan not disabled: ${idle}`);
    const values = await p2.evaluate(() => ({
      bitrate: document.querySelector('#setting-defaultBitrate').value,
      autoScan: document.querySelector('#setting-autoScan').checked,
    }));
    assert(values.bitrate === '3' && values.autoScan === false, JSON.stringify(values));
    await p2.click('[data-action="rescan"]');
    await waitScanDone(p2);
    const c = await cardByTitle(p2, 'Property Walkthrough');
    await openMp3Drawer(p2, c.id);
    const selected = await p2.$eval(sel(c.id, '.quality-option.is-selected'), (el) => el.dataset.value);
    assert(selected === '128', `default bitrate not applied: ${selected}`);

    const options = await H.openExtensionPage(browser, 'options/settings.html');
    await options.waitForSelector('#setting-defaultBitrate');
    const optValue = await options.$eval('#setting-defaultBitrate', (e) => e.value);
    assert(optValue === '3', `options page shows ${optValue}`);
    await options.click('[data-action="reset"]');
    await H.sleep(400);
    const { settings } = await options.evaluate(() => browser.storage.local.get('settings'));
    assert(settings.defaultBitrate === 320 && settings.autoScan === true, JSON.stringify(settings));
    await options.close();
    await p2.close();
    await page.close();
    return 'popup + options page show persisted values; reset restores defaults';
  });

  await check('Clear completed history', async () => {
    const popup = await H.openExtensionPage(browser, 'popup/popup.html', { view: 'downloads' });
    const before = (await history(popup)).length;
    await popup.waitForSelector('[data-action="clear-completed"]');
    await popup.click('[data-action="clear-completed"]');
    await H.waitFor(async () => (await history(popup)).every((e) => !['complete', 'failed', 'cancelled'].includes(e.state)), { message: 'history cleared' });
    const after = (await history(popup)).length;
    const empty = await popup.$eval('#view-downloads', (e) => e.innerText);
    await popup.close();
    return `${before} -> ${after} entries; "${empty.split('\n')[0]}"`;
  });
} finally {
  await browser.close().catch(() => {});
  server.kill();
  H.cleanup([extDir]);
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`\n${passed} passed, ${failed} failed (${firefoxVersion})`);
writeFileSync(join(H.ROOT, 'tests', 'e2e', 'last-run.json'), JSON.stringify({ date: new Date().toISOString(), browser: firefoxVersion, passed, failed, results }, null, 2));
process.exit(failed ? 1 : 0);
