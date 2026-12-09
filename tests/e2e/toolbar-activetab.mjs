// Production-manifest test of the real user journey:
//   page open -> click the MP3ayri toolbar button -> popup opens -> activeTab
//   grant -> detector injected -> media found (toolbar badge shows the count).
//
// Uses the UNMODIFIED manifest (no host permissions; activeTab only) and a raw
// WebDriver BiDi session, because clicking browser chrome requires running a
// script in Firefox's chrome scope (MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1, test
// instance only).
//   node tests/e2e/toolbar-activetab.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, cpSync, writeFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findFirefox } from './firefox-path.mjs';
import { ROOT, BASE, startServer, sleep, waitFor, cleanup, sha256 as sha, ffprobe } from './harness.mjs';

function verifyMp3Quick(file) {
  const info = ffprobe(file);
  const a = info.streams[0];
  return `${a.codec_name} ${Number(a.bit_rate) / 1000} kbps, ${Number(info.format.duration).toFixed(2)} s`;
}

const RUNTIME = ['manifest.json', 'background', 'content', 'popup', 'options', 'audio', 'utils', 'assets', 'vendor'];

class Bidi {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.type === 'error') reject(new Error(`${msg.error}: ${msg.message}`));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async chrome(expression) {
    const tree = await this.send('browsingContext.getTree', { 'moz:scope': 'chrome' });
    const ctx = tree.contexts[0].context;
    const r = await this.send('script.evaluate', { expression, target: { context: ctx }, awaitPromise: true, resultOwnership: 'none' });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return r.result.value;
  }
}

const results = [];
const server = await startServer();
const ext = mkdtempSync(join(tmpdir(), 'mp3ayri-prod-ext-'));
for (const e of RUNTIME) cpSync(join(ROOT, e), join(ext, e), { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'mp3ayri-profile-'));
const downloads = mkdtempSync(join(tmpdir(), 'mp3ayri-prod-dl-'));
writeFileSync(
  join(profile, 'user.js'),
  [
    'user_pref("xpinstall.signatures.required", false);',
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("browser.startup.homepage_override.mstone", "ignore");',
    'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
    'user_pref("browser.aboutwelcome.enabled", false);',
    `user_pref("browser.download.dir", ${JSON.stringify(downloads)});`,
    'user_pref("browser.download.folderList", 2);',
    'user_pref("browser.download.useDownloadDir", true);',
    'user_pref("browser.download.start_downloads_in_tmp_dir", false);',
    'user_pref("browser.download.always_ask_before_handling_new_types", false);',
  ].join('\n')
);

const ff = spawn(findFirefox(), ['--headless', '--remote-debugging-port', '0', '--no-remote', '--profile', profile], {
  env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let wsUrl;
await new Promise((resolve) => {
  ff.stderr.on('data', (d) => {
    const m = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(String(d));
    if (m && !wsUrl) {
      wsUrl = m[1];
      resolve();
    }
  });
});

const ws = new WebSocket(`${wsUrl}/session`);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
const bidi = new Bidi(ws);
try {
  await bidi.send('session.new', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  const { extension } = await bidi.send('webExtension.install', { extensionData: { type: 'path', path: ext } });
  const tree = await bidi.send('browsingContext.getTree', {});
  const tab = tree.contexts[0].context;
  await bidi.send('browsingContext.navigate', { context: tab, url: `${BASE}/02-multiple-mp4.html`, wait: 'complete' });
  await sleep(1000);

  const granted = await bidi.chrome(`(async () => {
    const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs');
    return JSON.stringify(await ExtensionPermissions.get(${JSON.stringify(extension)}));
  })()`);
  const perms = JSON.parse(granted);
  results.push(['Production manifest installs without host permissions', perms.origins.length === 0, `optional origins granted: ${JSON.stringify(perms.origins)}`]);

  // Place the button in the toolbar (new add-ons live in the Extensions menu) and click it.
  const widgetId = `${extension.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}-browser-action`;
  await bidi.chrome(`(() => {
    CustomizableUI.addWidgetToArea(${JSON.stringify(widgetId)}, CustomizableUI.AREA_NAVBAR);
    const node = CustomizableUI.getWidget(${JSON.stringify(widgetId)}).forWindow(window).node;
    // Current Firefox wraps the action in a <toolbaritem>; click the real button.
    const button = node.querySelector('.unified-extensions-item-action-button') || node.querySelector('toolbarbutton') || node;
    button.click();
    return node.localName + ' > ' + button.localName + '.' + button.className;
  })()`);

  const panelOpen = await waitFor(
    () => bidi.chrome(`(() => { const v = document.querySelector('.webextension-popup-browser'); return Boolean(v && v.currentURI && v.currentURI.spec.includes('popup/popup.html')); })()`),
    { timeout: 10000, message: 'popup to open' }
  ).catch(() => false);
  results.push(['Toolbar click opens the MP3ayri popup', Boolean(panelOpen), 'popup browser loaded popup/popup.html']);

  const badge = await waitFor(
    async () => {
      const b = await bidi.chrome(`(() => { const n = document.getElementById(${JSON.stringify(widgetId)}); const btn = n.querySelector('.unified-extensions-item-action-button') || n; return btn.getAttribute('badge') || ''; })()`);
      return b && b !== '' ? b : false;
    },
    { timeout: 20000, message: 'badge' }
  ).catch(() => '');
  results.push(['activeTab grant lets the popup inject the detector and find 3 media files', badge === '3', `toolbar badge: "${badge}"`]);



  // ---- Act on the found media with real, trusted clicks.
  // The activeTab grant from the toolbar click stays attached to the web tab, so
  // the same popup UI opened in an extension tab (?tabId=<web tab>) can use it.
  // WebDriver BiDi input actions are trusted user gestures, so
  // permissions.request() shows Firefox's genuine prompt.
  await bidi.chrome(`(() => { for (const p of document.querySelectorAll('panel')) if (p.state === 'open' && p.hidePopup) p.hidePopup(); return true; })()`);
  const host = await bidi.chrome(`WebExtensionPolicy.getByID(${JSON.stringify(extension)}).mozExtensionHostname`);
  await bidi.chrome(`(() => {
    const t = gBrowser.addTab('moz-extension://${'${host}'}/popup/popup.html?view=downloads', { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    gBrowser.selectedTab = t;
    return true;
  })()`.replace('${host}', host));
  const extCtx = await waitFor(async () => {
    const t = await bidi.send('browsingContext.getTree', {});
    const c = t.contexts.find((x) => x.url.startsWith('moz-extension://'));
    return c && c.context;
  }, { message: 'extension tab' });
  const evalIn = async (expression) => {
    const r = await bidi.send('script.evaluate', { expression, target: { context: extCtx }, awaitPromise: true, resultOwnership: 'none', userActivation: false });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return r.result.value;
  };
  await waitFor(() => evalIn('document.readyState === "complete" && typeof browser !== "undefined"'), { message: 'ext tab ready' });
  const webTabId = await evalIn(`(async () => { const me = await browser.tabs.getCurrent(); return (await browser.tabs.query({})).find((t) => t.id !== me.id).id; })()`);
  await evalIn(`(() => { location.search = '?tabId=${webTabId}'; return true; })()`);
  await sleep(800);
  await waitFor(() => evalIn('document.querySelectorAll("#view-detected .media-card:not(.skeleton)").length === 3'), { timeout: 20000, message: '3 cards in popup UI' });
  const click = async (selector) => {
    const rect = await evalIn(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }); })()`);
    if (!rect) throw new Error(`no element ${selector}`);
    const { x, y } = JSON.parse(rect);
    await bidi.send('input.performActions', {
      context: extCtx,
      actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        { type: 'pointerMove', x, y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
      ] }],
    });
    await sleep(300);
  };
  const fileIn = (name) => existsSync(join(downloads, name)) && !existsSync(join(downloads, name + '.part')) && statSync(join(downloads, name)).size > 0;
  const firstCard = await evalIn('document.querySelector("#view-detected .media-card").dataset.id');
  const inCard = (inner) => `.media-card[data-id="${firstCard}"] ${inner}`;

  // Download Video (no host permission: Firefox's download manager fetches it).
  await click(inCard('[data-action="video"]'));
  await click(inCard('[data-action="start-download"]'));
  const gotVideo = await waitFor(() => fileIn('Ocean_Waves.mp4'), { timeout: 20000, message: 'Ocean_Waves.mp4' }).catch(() => false);
  results.push([
    'Download Video with activeTab only (no host permission), byte-identical',
    Boolean(gotVideo) && sha(join(downloads, 'Ocean_Waves.mp4')) === sha(join(ROOT, 'tests', 'media', 'ocean-waves.mp4')),
    `files: ${readdirSync(downloads).join(', ') || 'none'}`,
  ]);

  // Extract MP3: needs read access to the media origin -> Firefox permission prompt.
  await click(inCard('[data-action="mp3"]'));
  await click(inCard('.quality-option[data-value="256"]'));
  await click(inCard('[data-action="start-mp3"]'));
  const prompt = await waitFor(
    () => bidi.chrome(`(() => { const n = PopupNotifications.getNotification('addon-webext-permissions'); if (!n) return ''; const el = document.getElementById('addon-webext-permissions-notification'); return (el && el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 160)) || 'shown'; })()`),
    { timeout: 10000, message: 'permission prompt' }
  ).catch(() => '');
  results.push(['Extract MP3 requests access to the media site through the Firefox permission prompt', Boolean(prompt), `prompt: "${prompt}"`]);
  if (prompt) await bidi.chrome(`(() => { document.getElementById('addon-webext-permissions-notification').button.click(); return true; })()`);
  const gotMp3 = await waitFor(() => fileIn('Ocean_Waves_256kbps.mp3'), { timeout: 60000, message: 'MP3' }).catch(() => false);
  let mp3Detail = `files: ${readdirSync(downloads).join(', ')}`;
  if (gotMp3) mp3Detail = verifyMp3Quick(join(downloads, 'Ocean_Waves_256kbps.mp3'));
  results.push(['After approval the MP3 is converted locally and saved at 256 kbps', Boolean(gotMp3) && /256 kbps/.test(mp3Detail), mp3Detail]);
  const after = JSON.parse(await bidi.chrome(`(async () => { const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs'); return JSON.stringify(await ExtensionPermissions.get(${JSON.stringify(extension)})); })()`));
  results.push(['Only the media origin was granted (no blanket access)', JSON.stringify(after.origins) === JSON.stringify(['http://localhost/*']), `granted: ${JSON.stringify(after.origins)}`]);

  // ---- Record a streamed (MediaSource) video on a site with no permission yet.
  const streamUrl = 'http://127.0.0.1:8766/16-stream-mp4.html';
  const selectTab = (fragment) =>
    bidi.chrome(`(() => { const t = gBrowser.tabs.find((x) => x.linkedBrowser.currentURI.spec.includes(${JSON.stringify(fragment)})); if (t) gBrowser.selectedTab = t; return Boolean(t); })()`);
  await selectTab('localhost:8765/02');
  await bidi.send('browsingContext.navigate', { context: tab, url: streamUrl, wait: 'complete' });
  const tabEval = async (expression) => (await bidi.send('script.evaluate', { expression, target: { context: tab }, awaitPromise: true })).result.value;
  await waitFor(() => tabEval(`document.getElementById('state').textContent === 'Main video playing'`), { timeout: 20000, message: 'stream page' });
  // Toolbar click on the stream page grants activeTab for it.
  await bidi.chrome(`(() => { const n = document.getElementById(${JSON.stringify(widgetId)}); (n.querySelector('.unified-extensions-item-action-button') || n).click(); return true; })()`);
  await sleep(2500);
  await bidi.chrome(`(() => { for (const p of document.querySelectorAll('panel')) if (p.state === 'open' && p.hidePopup) p.hidePopup(); return true; })()`);
  await selectTab('moz-extension://');
  await evalIn(`(() => { location.search = '?tabId=${webTabId}'; return true; })()`);
  await sleep(800);
  await waitFor(() => evalIn('Boolean(document.querySelector("#view-detected [data-action=show-record]"))'), { timeout: 20000, message: 'streamed card' });
  await click('#view-detected [data-action="show-record"]');
  await waitFor(() => evalIn('document.querySelectorAll("#view-detected [data-action=\\"record-mp3\\"]").length === 1'), { timeout: 20000, message: 'recordable card' }).catch(async (err) => {
    throw new Error(`${err.message}; popup shows: ${(await evalIn('document.querySelector("#view-detected").textContent.replace(/\s+/g, " ")')).slice(0, 300)}`);
  });
  const streamCard = await evalIn('document.querySelector("#view-detected .media-card").dataset.id');
  const inStream = (inner) => `.media-card[data-id="${streamCard}"] ${inner}`;
  await click(inStream('[data-action="record-mp3"]'));
  await click(inStream('.quality-option[data-value="192"]'));
  await click(inStream('[data-action="start-record"]'));
  const recPrompt = await waitFor(
    () => bidi.chrome(`(() => PopupNotifications.getNotification('addon-webext-permissions') ? 'shown' : '')()`),
    { timeout: 10000, message: 'record permission prompt' }
  ).catch(() => '');
  results.push(['Record MP3 on a streamed video asks permission for that site', Boolean(recPrompt), recPrompt ? 'Firefox prompt shown' : 'no prompt']);
  if (recPrompt) await bidi.chrome(`(() => { document.getElementById('addon-webext-permissions-notification').button.click(); return true; })()`);
  await sleep(500);
  await selectTab('16-stream-mp4'); // the user watches the page while it records
  const recName = 'Streaming_Demo_(MP4)_192kbps.mp3';
  const gotRec = await waitFor(() => fileIn(recName), { timeout: 90000, interval: 500, message: recName }).catch(() => false);
  const recDetail = gotRec ? verifyMp3Quick(join(downloads, recName)) : `files: ${readdirSync(downloads).join(', ')}`;
  results.push(['The stream is recorded from the start and saved as MP3 (192 kbps, ~20 s)', Boolean(gotRec) && /192 kbps, (19\.9|20\.0)/.test(recDetail), recDetail]);
  await selectTab('moz-extension://');
  const leftovers = await evalIn('(async () => (await browser.scripting.getRegisteredContentScripts()).length)()');
  const finalPerms = JSON.parse(await bidi.chrome(`(async () => { const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs'); return JSON.stringify(await ExtensionPermissions.get(${JSON.stringify(extension)})); })()`));
  results.push(['Recorder scripts removed afterwards; access limited to the two sites the user approved', leftovers === 0 && JSON.stringify(finalPerms.origins.sort()) === JSON.stringify(['http://127.0.0.1/*', 'http://localhost/*']), `registered scripts: ${leftovers}; granted: ${JSON.stringify(finalPerms.origins)}`]);
} catch (err) {
  results.push(['toolbar flow', false, err.message]);
} finally {
  try {
    await bidi.send('browser.close', {});
  } catch {
    /* ignore */
  }
  ws.close();
  ff.kill();
  server.kill();
  await sleep(500);
  cleanup([ext, profile, downloads]);
}

let failed = 0;
for (const [name, ok, detail] of results) {
  if (!ok) failed++;
  console.log(`  ${ok ? '✔' : '✘'} ${name}  — ${detail}`);
}
process.exit(failed ? 1 : 0);
