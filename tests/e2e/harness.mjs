// Shared E2E harness: test server, test build of the extension, and a real
// Firefox instance driven over WebDriver BiDi (puppeteer-core, no geckodriver).
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, statSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findFirefox } from './firefox-path.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MEDIA = join(ROOT, 'tests', 'media');
export const BASE = 'http://localhost:8765';
export const CROSS = 'http://127.0.0.1:8766';
export const EXT_ID = 'mp3ayri@mp3ayri.app';
export const EXT_UUID = '6d0b2f6e-1d7b-4c35-9a3e-5a1f3c2b9e01';
export const EXT_BASE = `moz-extension://${EXT_UUID}`;

const RUNTIME_DIRS = ['manifest.json', 'background', 'content', 'popup', 'options', 'audio', 'utils', 'assets', 'vendor'];

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, { timeout = 15000, interval = 150, message = 'condition' } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${message}${last instanceof Error ? `: ${last.message}` : ''}`);
}

export function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function ffprobe(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,bit_rate,sample_rate,channels:format=duration,bit_rate,format_name:format_tags=title', '-of', 'json', file]);
  return JSON.parse(out.toString());
}

/** Fully decode a file; returns stderr (empty when the stream is clean). */
export function decodeErrors(file) {
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
    return '';
  } catch (err) {
    return String(err.stderr || err.message);
  }
}

export async function startServer() {
  const proc = spawn(process.execPath, [join(ROOT, 'tests', 'server.mjs')], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    let buf = '';
    proc.stdout.on('data', (d) => {
      buf += d;
      if (buf.includes('Cross-origin media')) resolve();
    });
    proc.on('exit', (code) => reject(new Error(`server exited ${code}`)));
  });
  return proc;
}

/**
 * Copy the extension to a temp dir. The test build pre-grants host access
 * (<all_urls>) because an automated run cannot click Firefox's toolbar button
 * (activeTab) or approve permission prompts. Everything else is identical.
 */
export function buildTestExtension() {
  const dir = mkdtempSync(join(tmpdir(), 'mp3ayri-ext-'));
  for (const entry of RUNTIME_DIRS) cpSync(join(ROOT, entry), join(dir, entry), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['<all_urls>'];
  manifest.permissions.push('nativeMessaging'); // pre-granted: automation cannot approve prompts
  manifest.homepage_url = `${BASE}/gh`; // local stand-in for the GitHub repo (helper setup downloads)
  // WebDriver BiDi refuses to navigate to moz-extension:// URLs, so the test
  // build gets a tiny hook: visiting http://localhost:8765/__open?page=<path>&...
  // makes the extension itself redirect that tab to its own page.
  manifest.background.scripts.push('background/test-hook.js');
  writeFileSync(join(dir, 'background', 'test-hook.js'), TEST_HOOK);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

const TEST_HOOK = `
console.log('[mp3ayri-test-hook] loaded');
browser.permissions.getAll().then((p) => console.log('[mp3ayri-test-hook] permissions', JSON.stringify(p)));
browser.tabs.onUpdated.addListener((tabId, info) => {
  console.log('[mp3ayri-test-hook] updated', tabId, JSON.stringify(info));
  if (!info.url || !info.url.startsWith('${BASE}/__open?')) return;
  const params = new URL(info.url).searchParams;
  const page = params.get('page') || 'popup/popup.html';
  params.delete('page');
  browser.tabs.update(tabId, { url: browser.runtime.getURL(page) + '?' + params.toString() });
});
`;

/** Open an extension page (popup/options) in a tab of its own. */
export async function openExtensionPage(browser, page, params = {}) {
  const tab = await browser.newPage();
  const qs = new URLSearchParams({ page, ...params }).toString();
  await tab.goto(`${BASE}/__open?${qs}`).catch(() => {});
  // page.url() is not refreshed for extension-initiated navigations; ask the page.
  await waitFor(
    () => tab.evaluate((base) => location.href.startsWith(base) && document.readyState === 'complete', EXT_BASE),
    { message: `extension page ${page}` }
  );
  return tab;
}

/** Open the popup UI targeting a given web page URL (as if opened on that tab). */
export function openPopupFor(browser, targetUrl, extra = {}) {
  return openExtensionPage(browser, 'popup/popup.html', { tabUrl: targetUrl, ...extra });
}

export async function launch({ extensionDir, downloadDir }) {
  const browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath: findFirefox(),
    headless: process.env.HEADFUL ? false : true,
    protocolTimeout: 120000,
    dumpio: Boolean(process.env.DUMPIO),
    // Firefox only lets automation script extension (moz-extension://) pages
    // when this is set. It applies to this throwaway test instance only.
    // The Download Helper inherits Firefox's environment: keep its files in the test folder.
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1', MP3AYRI_HELPER_DOWNLOAD_DIR: downloadDir },
    extraPrefsFirefox: {
      'extensions.webextensions.uuids': JSON.stringify({ [EXT_ID]: EXT_UUID }),
      'xpinstall.signatures.required': false,
      'extensions.originControls.grantByDefault': true,
      'browser.download.dir': downloadDir,
      'browser.download.folderList': 2,
      'browser.download.useDownloadDir': true,
      'browser.download.start_downloads_in_tmp_dir': false,
      'browser.download.always_ask_before_handling_new_types': false,
      'browser.download.alwaysOpenPanel': false,
      'browser.download.panel.shown': true,
      'media.autoplay.default': 0,
      'media.block-autoplay-until-in-foreground': false,
      'devtools.console.stdout.chrome': Boolean(process.env.DUMPIO),
      'devtools.console.stdout.content': Boolean(process.env.DUMPIO),
      'browser.dom.window.dump.enabled': Boolean(process.env.DUMPIO),
    },
  });
  await browser.installExtension(extensionDir);
  return browser;
}

export function listDownloads(dir) {
  return readdirSync(dir).filter((f) => !f.endsWith('.part'));
}

/** Wait until a file exists, is non-empty and has a stable size, with no .part companion. */
export async function waitForFile(dir, name, timeout = 60000) {
  const file = join(dir, name);
  let lastSize = -1;
  await waitFor(
    () => {
      if (!existsSync(file) || existsSync(`${file}.part`)) return false;
      const size = statSync(file).size;
      const stable = size > 0 && size === lastSize;
      lastSize = size;
      return stable;
    },
    { timeout, interval: 300, message: `download ${name} (have: ${readdirSync(dir).join(', ') || 'nothing'})` }
  );
  return file;
}

export function cleanup(paths) {
  for (const p of paths) {
    try {
      rmSync(p, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}
