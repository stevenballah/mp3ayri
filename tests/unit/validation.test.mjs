import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifySource, originPattern, validateShape, inspectMp3, id3v2Size } from '../../utils/validation.js';
import { MEDIA_REQUEST_SCHEMA } from '../../utils/messaging.js';

test('classifySource', () => {
  assert.equal(classifySource('https://cdn.test/a.mp4').type, 'direct');
  assert.equal(classifySource('http://cdn.test/a').type, 'direct');
  assert.equal(classifySource('https://cdn.test/master.m3u8').type, 'stream');
  assert.equal(classifySource('https://cdn.test/manifest.mpd?x=1').type, 'stream');
  assert.equal(classifySource('https://cdn.test/live', 'application/vnd.apple.mpegurl').type, 'stream');
  assert.equal(classifySource('blob:https://x.test/1234').type, 'blob');
  assert.equal(classifySource('data:audio/mpeg;base64,AAA').type, 'data');
  assert.equal(classifySource('data:text/html,<b>').type, 'invalid');
  assert.equal(classifySource('javascript:alert(1)').type, 'invalid');
  assert.equal(classifySource('file:///etc/passwd').type, 'invalid');
  assert.equal(classifySource('not a url').type, 'invalid');
  assert.equal(classifySource('').type, 'invalid');
  assert.equal(classifySource('https://x.test/' + 'a'.repeat(9000)).type, 'invalid');
});

test('originPattern', () => {
  assert.equal(originPattern('https://cdn.example.com:8443/a/b.mp4?x'), 'https://cdn.example.com/*');
  assert.equal(originPattern('http://127.0.0.1:8766/media/x.mp4'), 'http://127.0.0.1/*');
  assert.equal(originPattern('data:audio/mp3;base64,AA'), null);
});

test('validateShape enforces the media request schema', () => {
  assert.equal(validateShape({ url: 'https://a/b.mp4', kind: 'video', ext: 'mp4' }, MEDIA_REQUEST_SCHEMA), null);
  assert.match(validateShape({ kind: 'video', ext: 'mp4' }, MEDIA_REQUEST_SCHEMA), /url/);
  assert.match(validateShape({ url: 5, kind: 'video', ext: 'mp4' }, MEDIA_REQUEST_SCHEMA), /url/);
  assert.match(validateShape({ url: 'u', kind: 'video', ext: 'mp4', size: Infinity }, MEDIA_REQUEST_SCHEMA), /size/);
  assert.match(validateShape({ url: 'u', kind: 'video', ext: 'mp4', bitrate: '320' }, MEDIA_REQUEST_SCHEMA), /bitrate/);
  assert.match(validateShape(null, MEDIA_REQUEST_SCHEMA), /object/);
  assert.match(validateShape([], MEDIA_REQUEST_SCHEMA), /object/);
});

// Real MP3s from the system ffmpeg/LAME at every MP3ayri bitrate.
const dir = mkdtempSync(join(tmpdir(), 'mp3ayri-unit-'));
for (const br of [320, 256, 192, 128, 96]) {
  test(`inspectMp3 reads ${br} kbps CBR from a real LAME file`, () => {
    const file = join(dir, `t${br}.mp3`);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', `${br}k`, '-id3v2_version', '3', '-metadata', 'title=Test', file]);
    const info = inspectMp3(new Uint8Array(readFileSync(file)));
    assert.equal(info.valid, true, info.reason);
    assert.equal(info.bitrate, br);
    assert.equal(info.sampleRate, 44100);
    assert.equal(info.channels, 2);
    assert.ok(info.frames > 50);
  });
}

test('inspectMp3 rejects non-MP3 data', () => {
  assert.equal(inspectMp3(new Uint8Array(0)).valid, false);
  const noise = new Uint8Array(64 * 1024).map((_, i) => (i * 7919) % 251);
  assert.equal(inspectMp3(noise).valid, false);
  const wav = readFileSync(new URL('../media/chime.wav', import.meta.url));
  assert.equal(inspectMp3(new Uint8Array(wav)).valid, false);
});

test('id3v2Size', () => {
  const tag = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 1, 0]);
  assert.equal(id3v2Size(tag), 10 + 128);
  assert.equal(id3v2Size(new Uint8Array([0xff, 0xfb, 0, 0, 0, 0, 0, 0, 0, 0])), 0);
});
