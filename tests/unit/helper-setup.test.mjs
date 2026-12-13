import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// settings-form.js imports browser-only modules; test the quoting rule from its source.
const src = readFileSync(new URL('../../popup/components/settings-form.js', import.meta.url), 'utf8');
const body = /export function shellQuote\(path\) \{\s*([\s\S]*?)\n\}/.exec(src)[1];
const shellQuote = new Function('path', body);

test('Terminal command quotes the setup path for sh', () => {
  assert.equal(shellQuote('/Users/me/Downloads/MP3ayri-Helper-Setup.sh'), `'/Users/me/Downloads/MP3ayri-Helper-Setup.sh'`);
  assert.equal(shellQuote(`/Users/O'Neil/My Downloads/x.sh`), String.raw`'/Users/O'\''Neil/My Downloads/x.sh'`);
});

test('macOS/Linux setup is one self-contained script', () => {
  const bundle = JSON.parse(readFileSync(new URL('../../assets/helper-bundle.json', import.meta.url), 'utf8'));
  const s = bundle.files['MP3ayri-Helper-Setup.sh'];
  assert.ok(s.startsWith('#!/bin/sh\n') && !s.includes('\r'));
  for (const f of ['mp3ayri_helper.py', 'helper_formats.py', 'helper_updater.py', 'uninstall.sh']) assert.ok(s.includes(`cat > "$SRC/${f}" <<'MP3AYRI_FILE_END'`), f);
  assert.match(s, /yt-dlp_macos/);
  assert.match(s, /ffmpeg\.martin-riedl\.de/);
  assert.match(s, /verify "\$TMP\/yt-dlp"/);
});
