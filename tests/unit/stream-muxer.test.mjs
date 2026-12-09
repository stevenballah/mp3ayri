import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMime, outputContainer, planRecording, buildPieces, buildJob } from '../../audio/stream-muxer.js';

const seg = (run, start, end, tag) => ({ run, start, end, parts: [tag] });
const track = (msId, sbId, mime, runs, segs) => ({ msId, sbId, mime, runs: runs.map((part) => ({ part })), segs, bytes: segs.length * 100 });

test('parseMime', () => {
  assert.deepEqual(parseMime('video/webm; codecs="vp09.00.31.08"').codecs, ['vp09.00.31.08']);
  assert.equal(parseMime('audio/mp4; codecs="mp4a.40.2"').hasAudio, true);
  assert.equal(parseMime('video/mp4; codecs="avc1.64001f,mp4a.40.2"').hasAudio, true);
  assert.equal(parseMime('video/mp4; codecs="avc1.64001f"').hasAudio, false);
});

test('outputContainer picks a container that fits the codecs', () => {
  assert.equal(outputContainer('video/webm; codecs="vp9"', 'audio/webm; codecs="opus"'), 'webm');
  assert.equal(outputContainer('video/mp4; codecs="av01.0.08M.08"', 'audio/webm; codecs="opus"'), 'webm');
  assert.equal(outputContainer('video/mp4; codecs="avc1.4d401f"', 'audio/mp4; codecs="mp4a.40.2"'), 'mp4');
  assert.equal(outputContainer('video/mp4; codecs="avc1.4d401f"', 'audio/webm; codecs="opus"'), 'mkv');
});

test('buildPieces sorts out-of-order appends, drops duplicates, splits on quality switch', () => {
  const t = track(1, 1, 'video/webm; codecs="vp9"', ['INIT_HI', 'INIT_LO'], [
    seg(0, 10, 12, 'hi6'), seg(0, 12, 14, 'hi7'), // resumed at 10 s in high quality
    seg(1, 0, 2, 'lo1'), seg(1, 2, 4, 'lo2'), seg(1, 4, 10, 'lo3-5'), // seek back to 0
    seg(1, 2, 4, 'lo2-again'), // re-append of an already captured range
    seg(0, 14, 20, 'hi8-10'),
  ]);
  const { pieces, coverage } = buildPieces(t, 20);
  assert.deepEqual(pieces.map((p) => p.parts), [['INIT_LO', 'lo1', 'lo2', 'lo3-5'], ['INIT_HI', 'hi6', 'hi7', 'hi8-10']]);
  assert.equal(coverage, 1);
});

test('buildPieces reports gaps', () => {
  const t = track(1, 1, 'audio/webm; codecs="opus"', ['I'], [seg(0, 0, 5, 'a'), seg(0, 15, 20, 'b')]);
  assert.equal(buildPieces(t, 20).coverage, 0.5);
});

test('planRecording skips the pre-roll ad by matching the duration', () => {
  const tracks = [
    track(1, 1, 'video/webm; codecs="vp9"', ['AD_V'], [seg(0, 0, 4, 'ad')]),
    track(1, 2, 'audio/webm; codecs="opus"', ['AD_A'], [seg(0, 0, 4, 'ada')]),
    track(2, 3, 'video/webm; codecs="vp9"', ['V'], [seg(0, 0, 20, 'v')]),
    track(2, 4, 'audio/webm; codecs="opus"', ['A'], [seg(0, 0, 20, 'a')]),
  ];
  const plan = planRecording(tracks, { 1: 4, 2: 20 }, 20);
  assert.equal(plan.msId, 2);
  assert.deepEqual(plan.video.pieces[0].parts, ['V', 'v']);
  assert.deepEqual(plan.audio.pieces[0].parts, ['A', 'a']);
});

test('buildJob: video uses stream copy and concat for several pieces; MP3 uses the chosen bitrate', () => {
  const tracks = [
    track(1, 1, 'video/webm; codecs="vp9"', ['V1', 'V2'], [seg(0, 0, 10, 'a'), seg(1, 10, 20, 'b')]),
    track(1, 2, 'audio/webm; codecs="opus"', ['A'], [seg(0, 0, 20, 'x')]),
  ];
  const plan = planRecording(tracks, { 1: 20 }, 20);
  const makeBlob = (parts) => parts.join('');
  const v = buildJob(plan, 'video', { makeBlob, title: 'T' });
  assert.equal(v.ext, 'webm');
  assert.deepEqual(v.files.map((f) => [f.name, f.data]), [['v0.webm', 'V1a'], ['v1.webm', 'V2b'], ['a0.webm', 'Ax']]);
  assert.match(v.texts[0].text, /file '\/input\/v0.webm'\nfile '\/input\/v1.webm'/);
  assert.ok(v.args.join(' ').includes('-f concat -safe 0 -i /v.txt -i /input/a0.webm -map 0:v:0 -map 1:a:0 -c copy'));
  for (const br of [320, 256, 192, 128, 96]) {
    const a = buildJob(plan, 'mp3', { makeBlob, bitrate: br });
    assert.equal(a.output, 'recording.mp3');
    assert.ok(a.args.join(' ').includes(`-c:a libmp3lame -b:a ${br}k`));
  }
});

test('buildJob: muxed single SourceBuffer, and missing audio', () => {
  const muxed = planRecording([track(1, 1, 'video/mp4; codecs="avc1.4d401f,mp4a.40.2"', ['I'], [seg(0, 0, 8, 'm')])], { 1: 8 }, 8);
  assert.ok(buildJob(muxed, 'mp3', { makeBlob: (p) => p, bitrate: 192 }).args.includes('0:a:0'));
  const mv = buildJob(muxed, 'video', { makeBlob: (p) => p });
  assert.equal(mv.ext, 'mp4');
  assert.ok(mv.args.join(' ').includes('-i /input/v0.mp4 -map 0 -c copy'), mv.args.join(' '));
  const silent = planRecording([track(1, 1, 'video/webm; codecs="vp9"', ['I'], [seg(0, 0, 8, 'v')])], { 1: 8 }, 8);
  assert.equal(buildJob(silent, 'mp3', { makeBlob: (p) => p, bitrate: 128 }).error, 'NO_AUDIO_TRACK');
  assert.equal(planRecording([], {}, 0).error, 'NOTHING_CAPTURED');
});

test('planRecording merges a rebuilt MediaSource for the same video (player recovery)', () => {
  const tracks = [
    track(1, 1, 'video/webm; codecs="vp9"', ['V1'], [seg(0, 0, 60, 'v-first')]),
    track(1, 2, 'audio/webm; codecs="opus"', ['A1'], [seg(0, 0, 60, 'a-first')]),
    track(2, 3, 'video/webm; codecs="vp9"', ['V2'], [seg(0, 58, 120, 'v-rest')]),
    track(2, 4, 'audio/webm; codecs="opus"', ['A2'], [seg(0, 58, 120, 'a-rest')]),
    track(3, 5, 'video/webm; codecs="vp9"', ['AD'], [seg(0, 0, 15, 'ad')]),
  ];
  const plan = planRecording(tracks, { 1: 120, 2: 120, 3: 15 }, 120);
  assert.deepEqual(plan.video.pieces.map((p) => p.parts), [['V1', 'v-first'], ['V2', 'v-rest']]);
  assert.deepEqual(plan.audio.pieces.map((p) => p.parts), [['A1', 'a-first'], ['A2', 'a-rest']]);
  assert.equal(plan.coverage, 1);
});
