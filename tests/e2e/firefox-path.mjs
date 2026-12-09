import { existsSync } from 'node:fs';

/** Locate the system Firefox. Set FIREFOX_PATH to override. */
export function findFirefox() {
  const candidates = [
    process.env.FIREFOX_PATH,
    'C:/Program Files/Mozilla Firefox/firefox.exe',
    'C:/Program Files (x86)/Mozilla Firefox/firefox.exe',
    '/Applications/Firefox.app/Contents/MacOS/firefox',
    '/usr/bin/firefox',
    '/usr/local/bin/firefox',
    '/snap/bin/firefox',
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('Firefox not found. Set FIREFOX_PATH to the firefox executable.');
  return found;
}
