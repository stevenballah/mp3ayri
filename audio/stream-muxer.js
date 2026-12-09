/**
 * Turns captured MediaSource data into an FFmpeg job. Pure module (works with
 * any Blob-like parts), so the planning logic is unit-testable in Node.
 *
 * Captured model (per SourceBuffer "track"):
 *   runs:  [{ part }]                  initialisation segments, in append order
 *   segs:  [{ run, start, end, parts }] media appends with the time range they added
 *
 * Planning:
 *   1. Pick the MediaSource that matches the video being recorded (closest
 *      duration). This drops pre-roll ads and other players on the page.
 *   2. Within it, sort each track's segments by presentation time and drop
 *      re-appended (duplicate) ranges. Players append out of order after seeks.
 *   3. Split into "pieces": consecutive segments that share an init segment
 *      (a quality switch starts a new piece). Each piece = init + its segments.
 *   4. One piece: give it to FFmpeg directly. Several: FFmpeg's concat demuxer.
 */

export function parseMime(mime) {
  const m = /^\s*([a-z]+)\/([a-z0-9.+-]+)/i.exec(mime || '');
  const codecs = (/codecs\s*=\s*"?([^";]+)"?/i.exec(mime || '') || [])[1] || '';
  const list = codecs.split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
  const isAudioCodec = (c) => /^(mp4a|opus|vorbis|flac|ac-3|ec-3|mp3)/.test(c);
  const isVideoCodec = (c) => /^(avc|hev|hvc|vp0?8|vp0?9|vp8|vp9|av01|dvh)/.test(c);
  return {
    type: m ? m[1].toLowerCase() : '',
    container: m ? m[2].toLowerCase() : '',
    codecs: list,
    hasVideo: m ? m[1].toLowerCase() === 'video' && (list.length === 0 || list.some(isVideoCodec)) : false,
    hasAudio: m ? m[1].toLowerCase() === 'audio' || list.some(isAudioCodec) : false,
  };
}

/** Choose a container that can hold the streams without re-encoding. */
export function outputContainer(videoMime, audioMime) {
  const v = parseMime(videoMime).codecs.join(',');
  const a = parseMime(audioMime || videoMime).codecs.join(',');
  const webmVideo = /vp0?8|vp0?9|av01/.test(v);
  const webmAudio = !a || /opus|vorbis/.test(a);
  const mp4Video = /avc|hev|hvc|av01/.test(v);
  const mp4Audio = !a || /mp4a|mp3|ac-3|ec-3/.test(a);
  if (webmVideo && webmAudio) return 'webm';
  if (mp4Video && mp4Audio) return 'mp4';
  return 'mkv';
}

/**
 * @param {Map<string, object>|object[]} tracks   captured tracks {msId, sbId, mime, runs, segs, bytes}
 * @param {Record<number, number>} msDurations      MediaSource durations
 * @param {number} targetDuration                   duration of the video the user chose (0 = unknown)
 */
export function planRecording(tracks, msDurations, targetDuration) {
  const list = [...(tracks.values ? tracks.values() : tracks)].filter((t) => t.runs.length && t.segs.length + t.runs.length > 0);
  if (!list.length) return { error: 'NOTHING_CAPTURED' };

  // Group by MediaSource and pick the best match.
  const groups = new Map();
  for (const t of list) {
    if (!groups.has(t.msId)) groups.set(t.msId, []);
    groups.get(t.msId).push(t);
  }
  let best = null;
  for (const [msId, group] of groups) {
    const duration = Number(msDurations[msId]) || 0;
    const bytes = group.reduce((n, t) => n + (t.bytes || 0), 0);
    const diff = targetDuration > 0 && duration > 0 ? Math.abs(duration - targetDuration) : Infinity;
    const cand = { msId, group, duration, bytes, diff };
    if (
      !best ||
      cand.diff < best.diff - 0.5 ||
      (Math.abs(cand.diff - best.diff) <= 0.5 && cand.bytes > best.bytes)
    ) {
      best = cand;
    }
  }

  // Players sometimes rebuild the stream on a new MediaSource for the same
  // video (error recovery, resume). Merge every MediaSource whose duration
  // matches the chosen one, so earlier parts are not lost.
  const sameVideo = best.duration > 0
    ? [...groups.entries()].filter(([msId]) => Math.abs((Number(msDurations[msId]) || 0) - best.duration) <= 1.5).flatMap(([, g]) => g)
    : best.group;
  const describe = (t) => ({ ...parseMime(t.mime), track: t });
  const described = mergeByKind(sameVideo.map(describe));
  const video = described.find((d) => d.hasVideo);
  const audio = described.find((d) => d.type === 'audio') || (video && video.hasAudio ? video : null);
  const duration = best.duration || targetDuration || 0;

  const plan = { msId: best.msId, duration, video: null, audio: null, coverage: 1 };
  let worst = 1;
  for (const [key, d] of [['video', video], ['audio', audio && audio !== video ? audio : null]]) {
    if (!d) continue;
    const built = buildPieces(d.track, duration);
    plan[key] = { mime: d.track.mime, container: d.container, pieces: built.pieces, muxed: d === video && d.hasAudio };
    worst = Math.min(worst, built.coverage);
  }
  if (audio && audio === video) plan.audio = { ...plan.video, fromVideo: true };
  plan.coverage = worst;
  return plan;
}

/** Combine tracks of the same kind (from different MediaSources) into one virtual track. */
function mergeByKind(described) {
  const out = [];
  for (const kindOf of [(d) => d.hasVideo, (d) => d.type === 'audio' && !d.hasVideo]) {
    const same = described.filter(kindOf);
    if (!same.length) continue;
    if (same.length === 1) {
      out.push(same[0]);
      continue;
    }
    const runs = [];
    const segs = [];
    let bytes = 0;
    for (const d of same) {
      const offset = runs.length;
      runs.push(...d.track.runs);
      segs.push(...d.track.segs.map((sg) => ({ ...sg, run: sg.run + offset })));
      bytes += d.track.bytes || 0;
    }
    out.push({ ...same[0], track: { ...same[0].track, runs, segs, bytes } });
  }
  return out;
}

/** Sort, de-duplicate and split one track's segments into pieces. */
export function buildPieces(track, duration) {
  const segs = [...track.segs].sort((a, b) => a.start - b.start || a.end - b.end);
  const kept = [];
  let coveredEnd = -Infinity;
  let covered = 0;
  for (const s of segs) {
    if (s.end <= coveredEnd + 0.02) continue; // already have this time range
    kept.push(s);
    covered += s.end - Math.max(s.start, coveredEnd === -Infinity ? s.start : coveredEnd);
    coveredEnd = Math.max(coveredEnd, s.end);
  }
  const pieces = [];
  let current = null;
  for (const s of kept) {
    if (!current || current.run !== s.run) {
      current = { run: s.run, start: s.start, parts: [track.runs[s.run].part] };
      pieces.push(current);
    }
    current.parts.push(...s.parts);
    current.end = s.end;
  }
  if (!pieces.length && track.runs.length) {
    // Init segment that also carried all the media (single append).
    pieces.push({ run: 0, start: 0, end: duration, parts: [track.runs[0].part] });
    covered = duration;
  }
  const coverage = duration > 0 ? Math.min(1, covered / duration) : 1;
  return { pieces, coverage };
}

/**
 * Build the FFmpeg job for a plan.
 * @param {object} plan  from planRecording
 * @param {'video'|'mp3'} mode
 * @param {{bitrate?: number, title?: string, channels?: string, sampleRate?: any, makeBlob: (parts:any[])=>any}} o
 */
export function buildJob(plan, mode, o) {
  const files = [];
  const texts = [];
  const input = (key, track) => {
    const ext = track.container === 'mp4' ? 'mp4' : track.container === 'webm' ? 'webm' : 'bin';
    const names = track.pieces.map((p, i) => {
      const name = `${key}${i}.${ext}`;
      files.push({ name, data: o.makeBlob(p.parts) });
      return name;
    });
    if (names.length === 1) return ['-i', `/input/${names[0]}`];
    texts.push({ name: `${key}.txt`, text: names.map((n) => `file '/input/${n}'`).join('\n') + '\n' });
    return ['-f', 'concat', '-safe', '0', '-i', `/${key}.txt`];
  };

  if (mode === 'mp3') {
    const src = plan.audio;
    if (!src) return { error: 'NO_AUDIO_TRACK' };
    const args = [...input('a', src), '-map', '0:a:0', '-vn', '-sn', '-dn', '-c:a', 'libmp3lame', '-b:a', `${Number(o.bitrate)}k`];
    if (o.sampleRate === 44100 || o.sampleRate === 48000) args.push('-ar', String(o.sampleRate));
    if (o.channels === 'mono') args.push('-ac', '1');
    else args.push('-ac', '2');
    args.push('-id3v2_version', '3', '-write_xing', '1');
    if (o.title) args.push('-metadata', `title=${String(o.title).slice(0, 200)}`);
    return { files, texts, args, output: 'recording.mp3', ext: 'mp3', duration: plan.duration };
  }

  if (!plan.video) return { error: 'NO_VIDEO_TRACK' };
  const separateAudio = plan.audio && !plan.audio.fromVideo ? plan.audio : null;
  const ext = outputContainer(plan.video.mime, separateAudio ? separateAudio.mime : plan.video.mime);
  const args = [...input('v', plan.video)];
  if (separateAudio) args.push(...input('a', separateAudio), '-map', '0:v:0', '-map', '1:a:0');
  else args.push('-map', '0');
  args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero');
  if (ext === 'mp4') args.push('-movflags', '+faststart');
  if (o.title) args.push('-metadata', `title=${String(o.title).slice(0, 200)}`);
  return { files, texts, args, output: `recording.${ext}`, ext, duration: plan.duration, hasAudio: Boolean(plan.audio) };
}
