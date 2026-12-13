import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const bundle = JSON.parse(readFileSync(new URL('../../assets/helper-bundle.json', import.meta.url), 'utf8'));

test('helper installer scripts are plain ASCII (Windows PowerShell 5.1 safe)', () => {
  for (const [name, text] of Object.entries(bundle.files)) {
    const bad = [...text].findIndex((c) => c.charCodeAt(0) > 127);
    assert.equal(bad, -1, `${name} has a non-ASCII character at ${bad}`);
  }
});

test('Windows scripts use CRLF line endings; shell scripts use LF', () => {
  for (const name of ['install.cmd', 'install.ps1', 'uninstall.cmd', 'uninstall.ps1']) {
    assert.ok(!/[^\r]\n/.test(bundle.files[name]), `${name} has bare LF`);
  }
  assert.ok(!bundle.files['install.sh'].includes('\r'), 'install.sh has CR');
});

test('bundle matches the helper/ sources', () => {
  for (const [name, text] of Object.entries(bundle.files)) {
    if (name === 'MP3ayri-Helper-Setup.sh') continue; // generated from the files below
    const src = readFileSync(new URL(`../../helper/${name}`, import.meta.url), 'utf8');
    assert.equal(text.replace(/\r\n/g, '\n'), src.replace(/\r\n/g, '\n'), `${name} is stale: run node scripts/build-helper-bundle.mjs`);
  }
});

test('installer stops with a clear message when run without extracting the ZIP', () => {
  assert.match(bundle.files['install.ps1'], /Extract All/);
});
