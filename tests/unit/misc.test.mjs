import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extFromUrl, extFromMime, resolveExt, isConvertibleExt, qualityLabel, MP3_BITRATES } from '../../utils/media-types.js';
import { formatBytes, formatDuration, formatResolution, formatSpeed, domainOf } from '../../utils/format.js';
import { normalizeSettings, DEFAULT_SETTINGS } from '../../utils/storage.js';
import { MediaError, toErrorInfo, errorForHttpStatus, errorForInterruptReason, ERRORS } from '../../utils/errors.js';

test('media types', () => {
  assert.equal(extFromUrl('https://a.test/x/Clip.MP4?token=1#t'), 'mp4');
  assert.equal(extFromUrl('https://a.test/stream'), '');
  assert.equal(extFromMime('video/webm; codecs="vp9,opus"'), 'webm');
  assert.equal(extFromMime('audio/x-m4a'), 'm4a');
  assert.equal(resolveExt({ url: 'https://a.test/play?id=1', mime: 'audio/mpeg' }), 'mp3');
  assert.equal(resolveExt({ url: 'https://a.test/play', kind: 'video' }), 'mp4');
  for (const e of ['mp4', 'webm', 'mov', 'm4a', 'wav', 'aac', 'ogg', 'mp3', 'flac']) assert.ok(isConvertibleExt(e), e);
  for (const e of ['flv', 'avi', 'wmv', 'm3u8', '']) assert.ok(!isConvertibleExt(e), e);
  assert.equal(qualityLabel(1080), '1080p');
  assert.equal(qualityLabel(2160), '4K');
  assert.deepEqual(MP3_BITRATES, [320, 256, 192, 128, 96]);
});

test('formatting', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.50 KB');
  assert.equal(formatBytes(42386064), '40.4 MB');
  assert.equal(formatDuration(154), '02:34');
  assert.equal(formatDuration(3725), '1:02:05');
  assert.equal(formatDuration(NaN), '');
  assert.equal(formatResolution(1920, 1080), '1920 × 1080');
  assert.equal(formatSpeed(1048576), '1.00 MB/s');
  assert.equal(domainOf('https://www.example.com/a'), 'example.com');
});

test('settings normalisation guards against corrupt storage', () => {
  assert.deepEqual(normalizeSettings(undefined), { ...DEFAULT_SETTINGS });
  const s = normalizeSettings({ defaultBitrate: 999, autoScan: 'yes', appendResolution: 'sometimes', maxConversionSizeMB: 99999, mp3SampleRate: 22050, filenameTemplate: '{evil}' });
  assert.equal(s.defaultBitrate, 320);
  assert.equal(s.autoScan, true);
  assert.equal(s.appendResolution, 'auto');
  assert.equal(s.maxConversionSizeMB, 1024);
  assert.equal(s.mp3SampleRate, 'source');
  assert.equal(s.filenameTemplate, '{title}');
  const ok = normalizeSettings({ defaultBitrate: 128, mp3SampleRate: 48000, saveAs: true, lastBitrate: 96 });
  assert.equal(ok.defaultBitrate, 128);
  assert.equal(ok.mp3SampleRate, 48000);
  assert.equal(ok.saveAs, true);
  assert.equal(ok.lastBitrate, 96);
});

test('errors map to useful messages', () => {
  assert.equal(errorForHttpStatus(403).code, 'HTTP_403');
  assert.equal(errorForHttpStatus(404).code, 'HTTP_404');
  assert.equal(errorForHttpStatus(500).code, 'HTTP_ERROR');
  assert.equal(errorForInterruptReason('USER_CANCELED').code, 'CANCELLED');
  assert.equal(errorForInterruptReason('SERVER_FORBIDDEN').code, 'HTTP_403');
  assert.equal(errorForInterruptReason('NETWORK_FAILED').code, 'NETWORK');
  assert.equal(toErrorInfo(new MediaError('NO_AUDIO_TRACK')).message, ERRORS.NO_AUDIO_TRACK.message);
  assert.equal(toErrorInfo(new RangeError('Cannot enlarge memory')).code, 'OUT_OF_MEMORY');
  assert.equal(toErrorInfo(Object.assign(new Error('x'), { name: 'AbortError' })).code, 'CANCELLED');
  for (const [code, def] of Object.entries(ERRORS)) assert.ok(def.message.length > 5, code);
});
