// Generates the local test media library with the system ffmpeg.
// Everything is synthesised (test patterns + tones), so there are no
// licensing concerns. Output: tests/media/
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'media');
mkdirSync(out, { recursive: true });
const force = process.argv.includes('--force');

const stereo = (d, f1 = 440, f2 = 554) => ['-f', 'lavfi', '-i', `aevalsrc=0.25*sin(2*PI*${f1}*t)|0.25*sin(2*PI*${f2}*t):s=44100:d=${d}`];
const video = (size, d, pattern = 'testsrc2') => ['-f', 'lavfi', '-i', `${pattern}=size=${size}:rate=25:duration=${d}`];
const h264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', '28'];
const aac = ['-c:a', 'aac', '-b:a', '128k'];

const jobs = {
  'video_12345.mp4': [...video('1920x1080', 10), ...stereo(10), ...h264, ...aac, '-movflags', '+faststart', '-shortest'],
  'walkthrough-1080.mp4': [...video('1920x1080', 6), ...stereo(6, 330, 440), ...h264, ...aac, '-movflags', '+faststart', '-shortest'],
  'walkthrough-720.mp4': [...video('1280x720', 6), ...stereo(6, 330, 440), ...h264, ...aac, '-movflags', '+faststart', '-shortest'],
  'walkthrough-360.mp4': [...video('640x360', 6), ...stereo(6, 330, 440), ...h264, ...aac, '-movflags', '+faststart', '-shortest'],
  'ocean-waves.mp4': [...video('640x360', 8, 'smptebars'), ...stereo(8, 220, 330), ...h264, ...aac, '-movflags', '+faststart', '-shortest'],
  'city-lights.mp4': [...video('854x480', 8, 'rgbtestsrc'), ...stereo(8, 523, 659), ...h264, ...aac, '-movflags', '+faststart', '-shortest'],
  'nature-clip.webm': [...video('640x360', 8), ...stereo(8, 392, 494), '-c:v', 'libvpx-vp9', '-b:v', '400k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-b:a', '96k', '-shortest'],
  'studio-session.mov': [...video('960x540', 6), ...stereo(6), ...h264, ...aac, '-shortest'],
  'piano-tone.mp3': [...stereo(12, 262, 392), '-c:a', 'libmp3lame', '-b:a', '192k'],
  'ambient-pad.ogg': [...stereo(10, 196, 294), '-c:a', 'libvorbis', '-q:a', '4'],
  'voice-note.m4a': [...stereo(9, 300, 450), ...aac],
  'chime.wav': [...stereo(5, 880, 1320), '-c:a', 'pcm_s16le'],
  'radio-jingle.aac': [...stereo(6, 600, 900), ...aac, '-f', 'adts'],
  'field-recording.flac': [...stereo(6, 150, 225), '-c:a', 'flac'],
  'phone-call-8k.wav': ['-f', 'lavfi', '-i', 'sine=frequency=400:sample_rate=8000:duration=6', '-ac', '1', '-c:a', 'pcm_s16le'],
  'silent-clip.mp4': [...video('640x360', 5), ...h264, '-an'],
  'legacy-clip.flv': [...video('320x240', 5), ...stereo(5), '-c:v', 'flv1', '-c:a', 'libmp3lame', '-ar', '44100', '-shortest'],
  'long-podcast.mp3': ['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100:duration=1200', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '48k'],
  'large-download.mp4': [...video('1280x720', 40), ...stereo(40), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-crf', '18', ...aac, '-shortest'],
};

for (const [name, args] of Object.entries(jobs)) {
  const file = join(out, name);
  if (existsSync(file) && !force) continue;
  process.stdout.write(`generating ${name}… `);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, file], { stdio: 'inherit' });
  console.log('ok');
}

// DASH segment sets for the MediaSource (streaming) test player: two video
// qualities + one audio track, 2 s segments, 20 s total.
import { readdirSync, readFileSync, rmSync } from 'node:fs';
const DASH = {
  webm: ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-c:a', 'libopus', '-b:a', '96k', '-dash_segment_type', 'webm'],
  mp4: ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-sc_threshold', '0', '-c:a', 'aac', '-b:a', '128k', '-dash_segment_type', 'mp4'],
};
for (const [fmt, codecArgs] of Object.entries(DASH)) {
  const dir = join(out, `dash-${fmt}`);
  if (existsSync(join(dir, 'manifest.json')) && !force) continue;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  process.stdout.write(`generating dash-${fmt}… `);
  const ext = fmt === 'webm' ? 'webm' : 'm4s';
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    ...video('1280x720', 20), ...stereo(20, 349, 523),
    '-map', '0:v', '-map', '0:v', '-map', '1:a',
    ...codecArgs,
    '-s:v:0', '640x360', '-b:v:0', '350k', '-s:v:1', '1280x720', '-b:v:1', '900k',
    '-g', '50', '-keyint_min', '50', '-force_key_frames', 'expr:gte(t,n_forced*2)',
    '-f', 'dash', '-seg_duration', '2', '-use_template', '1', '-use_timeline', '0',
    '-init_seg_name', `init-$RepresentationID$.${ext}`, '-media_seg_name', `chunk-$RepresentationID$-$Number%03d$.${ext}`,
    '-adaptation_sets', 'id=0,streams=v id=1,streams=a',
    'stream.mpd',
  ], { stdio: 'inherit', cwd: dir }); // the DASH muxer writes segments relative to the CWD
  // Small JSON manifest for the test player (mime/codecs from the MPD).
  const mpd = readFileSync(join(dir, 'stream.mpd'), 'utf8');
  const reps = [];
  for (const set of mpd.split('<AdaptationSet').slice(1)) {
    const setMime = (/mimeType="([^"]+)"/.exec(set) || [])[1];
    for (const r of set.split('<Representation').slice(1)) {
      const attr = (n) => (new RegExp(`\\s${n}="([^"]+)"`).exec(r) || [])[1];
      reps.push({ id: attr('id'), mime: attr('mimeType') || setMime, codecs: attr('codecs'), width: Number(attr('width')) || 0, height: Number(attr('height')) || 0 });
    }
  }
  const segments = readdirSync(dir).filter((f) => f.startsWith(`chunk-${reps[0].id}-`)).length;
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ext, duration: 20, segments, video: reps.filter((r) => r.mime.startsWith('video')), audio: reps.find((r) => r.mime.startsWith('audio')) }, null, 2));
  console.log(`ok (${segments} segments)`);
}

// Deliberately broken file with a media extension.
const corrupt = join(out, 'corrupt.mp4');
if (!existsSync(corrupt) || force) writeFileSync(corrupt, randomBytes(200 * 1024));

// Poster image for the single-video page.
const poster = join(out, 'poster.jpg');
if (!existsSync(poster) || force) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360', '-frames:v', '1', poster]);
}
console.log('Test media ready in tests/media');
