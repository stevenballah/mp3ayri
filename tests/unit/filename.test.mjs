import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFilename, sanitizeFilenamePart, isMeaninglessName, baseNameFromUrl, FilenameRegistry } from '../../utils/filename.js';

test('spec example: generic URL name + title -> Property_Walkthrough.mp4', () => {
  const name = buildFilename({ title: 'Property Walkthrough', url: 'https://x.test/v/video_12345.mp4', ext: 'mp4', mode: 'video' });
  assert.equal(name, 'Property_Walkthrough.mp4');
});

test('spec example: MP3 adds bitrate suffix', () => {
  const name = buildFilename({ title: 'Property Walkthrough', url: 'https://x.test/video_12345.mp4', ext: 'mp3', mode: 'mp3', bitrate: 320 });
  assert.equal(name, 'Property_Walkthrough_320kbps.mp3');
});

test('keeps a meaningful original filename when no title exists', () => {
  assert.equal(buildFilename({ url: 'https://x.test/media/sunset-beach.mp4', ext: 'mp4', mode: 'video' }), 'sunset-beach.mp4');
});

test('meaningful URL name beats a generic page title fallback', () => {
  const name = buildFilename({ url: 'https://x.test/sunset-beach.mp4', fallbackTitle: 'Home | My Site', ext: 'mp4', mode: 'video' });
  assert.equal(name, 'sunset-beach.mp4');
});

test('page title used when URL name is meaningless', () => {
  const name = buildFilename({ url: 'https://x.test/a8f3c9e1d2b7.mp4', fallbackTitle: 'Team Offsite 2026', ext: 'mp4', mode: 'video' });
  assert.equal(name, 'Team_Offsite_2026.mp4');
});

test('adds resolution when requested', () => {
  const name = buildFilename({ title: 'Tour', url: 'https://x.test/a.mp4', ext: 'mp4', mode: 'video', height: 1080, withResolution: true });
  assert.equal(name, 'Tour_1080p.mp4');
});

test('does not duplicate resolution already in the name', () => {
  const name = buildFilename({ url: 'https://x.test/walkthrough-720p.mp4', ext: 'mp4', mode: 'video', height: 720, withResolution: true });
  assert.equal(name, 'walkthrough-720p.mp4');
});

test('removes invalid filesystem characters and path traversal', () => {
  assert.equal(sanitizeFilenamePart('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j');
  const name = buildFilename({ title: '../../etc/passwd', url: '', ext: 'mp4', mode: 'video' });
  assert.ok(!name.includes('/') && !name.includes('..'), name);
});

test('strips control and bidi-override characters', () => {
  assert.equal(sanitizeFilenamePart('evil‮gnp.mp4'), 'evilgnp.mp4');
  assert.equal(sanitizeFilenamePart('line\nbreak\ttab'), 'line_break_tab');
});

test('handles Windows reserved names', () => {
  assert.equal(sanitizeFilenamePart('CON'), 'CON_file');
  assert.equal(sanitizeFilenamePart('lpt1'), 'lpt1_file');
});

test('truncates very long names', () => {
  const name = buildFilename({ title: 'x'.repeat(500), ext: 'mp3', mode: 'mp3', bitrate: 128 });
  assert.ok(name.length <= 100 + '_128kbps.mp3'.length, String(name.length));
  assert.ok(name.endsWith('_128kbps.mp3'));
});

test('preserves unicode titles', () => {
  assert.equal(buildFilename({ title: 'Café Été — Live', ext: 'mp4', mode: 'video' }), 'Café_Été_—_Live.mp4');
});

test('template tokens', () => {
  const name = buildFilename({ title: 'Clip', ext: 'mp4', mode: 'video', site: 'example.com', template: '{site}_{title}_{date}', date: new Date(2026, 11, 9) });
  assert.equal(name, 'example.com_Clip_2026-12-09.mp4');
});

test('subfolder', () => {
  assert.equal(buildFilename({ title: 'Clip', ext: 'mp4', mode: 'video', subfolder: 'MP3ayri' }), 'MP3ayri/Clip.mp4');
});

test('falls back to a default name', () => {
  assert.equal(buildFilename({ ext: 'mp4', mode: 'video' }), 'video.mp4');
  assert.equal(buildFilename({ url: 'data:audio/mp3;base64,AAAA', ext: 'mp3', mode: 'audio' }), 'audio.mp3');
});

test('meaningless name detection', () => {
  for (const s of ['video_12345', 'a8f3c9e1d2', 'master', '1080', 'index-v1-a1', 'videoplayback', '', 'v1']) assert.ok(isMeaninglessName(s), s);
  for (const s of ['sunset-beach', 'Property Walkthrough', 'piano-tone', 'Interview_2024']) assert.ok(!isMeaninglessName(s), s);
});

test('baseNameFromUrl decodes and strips extension', () => {
  assert.equal(baseNameFromUrl('https://x.test/a/My%20Song.mp3?sig=1#t=3'), 'My Song');
});

test('registry avoids same-session collisions', () => {
  const r = new FilenameRegistry();
  assert.equal(r.reserve('Clip.mp4'), 'Clip.mp4');
  assert.equal(r.reserve('Clip.mp4'), 'Clip_2.mp4');
  assert.equal(r.reserve('clip.mp4'), 'clip_3.mp4');
  assert.equal(r.reserve('MP3ayri/Song_320kbps.mp3'), 'MP3ayri/Song_320kbps.mp3');
});
