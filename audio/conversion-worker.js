/*
 * MP3ayri conversion worker (module worker).
 *
 * Runs the bundled FFmpeg WebAssembly core off the main thread. Input media is
 * mounted read-only through WORKERFS, so the source Blob is never copied into
 * the WebAssembly heap. Only the MP3 output lives in memory.
 *
 * Protocol (postMessage):
 *   -> { id, type: 'load' }
 *   -> { id, type: 'convert', input: Blob, inputName, bitrate, sampleRate, channels, metadata }
 *   -> { id, type: 'run', files: [{name, data: Blob}], texts: [{name, text}], args, output, duration }
 *      (generic job used for recorded streams: inputs mounted under /input)
 *   <- { id, type: 'result', data }   | { id, type: 'error', error: {code, detail} }
 *   <- { type: 'progress', progress, seconds, duration }
 */

// Static import: the worker itself is only created when a conversion starts,
// so the core is still loaded lazily.
import createFFmpegCore from '../vendor/ffmpeg/ffmpeg-core.js';

const CORE_URL = new URL('../vendor/ffmpeg/ffmpeg-core.js', import.meta.url).href;
const WASM_URL = new URL('../vendor/ffmpeg/ffmpeg-core.wasm', import.meta.url).href;

let core = null;
let logLines = [];
let stdoutLines = [];
let capturingStdout = false;
let currentDuration = 0;

function log(type, message) {
  if (type === 'stdout' && capturingStdout) stdoutLines.push(message);
  logLines.push(message);
  if (logLines.length > 200) logLines.splice(0, logLines.length - 200);
}

async function load() {
  if (core) return true;
  if (typeof createFFmpegCore !== 'function') throw { code: 'FFMPEG_INIT', detail: 'ffmpeg-core.js has no default export.' };
  core = await createFFmpegCore({
    // The core decodes the wasm location from the URL hash (see _locateFile in ffmpeg-core.js).
    mainScriptUrlOrBlob: `${CORE_URL}#${btoa(JSON.stringify({ wasmURL: WASM_URL, workerURL: '' }))}`,
  });
  core.setLogger(({ type, message }) => log(type, message));
  core.setProgress(({ progress, time }) => {
    // `time` is the output position in microseconds.
    const seconds = Number(time) > 0 ? Number(time) / 1e6 : 0;
    let p = Number(progress);
    if (currentDuration > 0 && seconds > 0) p = seconds / currentDuration;
    if (!Number.isFinite(p)) return;
    self.postMessage({ type: 'progress', progress: Math.max(0, Math.min(1, p)), seconds, duration: currentDuration });
  });
  return true;
}

function run(fn, args) {
  core.setTimeout(-1);
  core[fn](...args);
  const ret = core.ret;
  core.reset();
  return ret;
}

function classifyFailure(defaultCode) {
  const tail = logLines.slice(-60).join('\n');
  if (/does not contain any stream|matches no streams|Output file is empty|no audio stream/i.test(tail)) {
    return { code: 'NO_AUDIO_TRACK', detail: '' };
  }
  if (/Invalid data found when processing input|moov atom not found|EBML header parsing failed|could not find codec parameters|End of file/i.test(tail)) {
    return { code: 'INVALID_FILE', detail: lastErrorLine() };
  }
  if (/Decoder \(codec .*\) not found|Unsupported codec|unknown codec|codec not currently supported/i.test(tail)) {
    return { code: 'UNSUPPORTED_CODEC', detail: lastErrorLine() };
  }
  if (/Cannot enlarge memory|out of memory|Cannot allocate memory/i.test(tail)) {
    return { code: 'OUT_OF_MEMORY', detail: '' };
  }
  return { code: defaultCode, detail: lastErrorLine() };
}

function lastErrorLine() {
  for (let i = logLines.length - 1; i >= 0; i--) {
    const l = String(logLines[i] || '').trim();
    if (l && !/^(Aborted|frame=|size=|video:|\s*$)/.test(l)) return l.slice(0, 240);
  }
  return '';
}

function probe(path) {
  stdoutLines = [];
  capturingStdout = true;
  let ret;
  try {
    ret = run('ffprobe', [
      '-v', 'error',
      '-show_entries', 'stream=index,codec_type,codec_name,sample_rate,channels:format=duration,format_name',
      '-of', 'json',
      path,
    ]);
  } finally {
    capturingStdout = false;
  }
  let info = null;
  try {
    info = JSON.parse(stdoutLines.join('\n'));
  } catch {
    info = null;
  }
  return { ret, info };
}

function convert(msg) {
  const { input, inputName, bitrate, sampleRate, channels, metadata } = msg;
  const FS = core.FS;
  const inDir = '/input';
  const outPath = '/output.mp3';
  logLines = [];
  currentDuration = 0;

  try {
    FS.mkdir(inDir);
  } catch {
    /* already exists */
  }
  FS.mount(FS.filesystems.WORKERFS, { blobs: [{ name: inputName, data: input }] }, inDir);
  const inPath = `${inDir}/${inputName}`;

  try {
    // 1. Inspect the input: is there an audio stream at all?
    const { ret: probeRet, info } = probe(inPath);
    const streams = (info && info.streams) || [];
    const audio = streams.find((s) => s.codec_type === 'audio');
    if (probeRet !== 0 && !streams.length) throw classifyFailure('INVALID_FILE');
    if (!audio) throw { code: 'NO_AUDIO_TRACK', detail: '' };
    currentDuration = Number(info && info.format && info.format.duration) || 0;

    // 2. Build the encoder arguments. The bitrate argument is the user's choice.
    const br = Number(bitrate);
    if (![320, 256, 192, 128, 96].includes(br)) throw { code: 'INVALID_REQUEST', detail: `Unsupported bitrate ${bitrate}` };
    const srcRate = Number(audio.sample_rate) || 0;
    const srcChannels = Number(audio.channels) || 2;

    let outRate = sampleRate === 'source' ? srcRate : Number(sampleRate);
    // MPEG-1 Layer III (needed for 96-320 kbps) only supports 32/44.1/48 kHz.
    if (![32000, 44100, 48000].includes(outRate)) outRate = srcRate > 44100 ? 48000 : 44100;
    let outChannels = channels === 'mono' ? 1 : channels === 'stereo' ? 2 : Math.min(2, srcChannels);
    if (outChannels < 1) outChannels = 2;

    const args = [
      '-hide_banner', '-nostdin', '-y',
      '-i', inPath,
      '-map', '0:a:0',
      '-vn', '-sn', '-dn',
      '-c:a', 'libmp3lame',
      '-b:a', `${br}k`,
      '-ar', String(outRate),
      '-ac', String(outChannels),
      '-id3v2_version', '3',
      '-write_xing', '1',
    ];
    if (metadata && typeof metadata.title === 'string' && metadata.title) {
      args.push('-metadata', `title=${metadata.title.slice(0, 200)}`);
    }
    if (metadata && typeof metadata.comment === 'string' && metadata.comment) {
      args.push('-metadata', `comment=${metadata.comment.slice(0, 200)}`);
    }
    args.push(outPath);

    // 3. Encode.
    const ret = run('exec', args);
    if (ret !== 0) throw classifyFailure('CONVERSION_FAILED');

    const data = FS.readFile(outPath);
    try {
      FS.unlink(outPath);
    } catch {
      /* ignore */
    }
    if (!data || !data.length) throw { code: 'CONVERSION_FAILED', detail: 'Encoder produced no output.' };
    return {
      data,
      args: args.map((a) => (a === inPath ? 'input' : a)),
      input: { codec: audio.codec_name, sampleRate: srcRate, channels: srcChannels, duration: currentDuration },
      output: { sampleRate: outRate, channels: outChannels, bitrate: br },
    };
  } finally {
    try {
      FS.unmount(inDir);
    } catch {
      /* ignore */
    }
    try {
      FS.unlink(outPath);
    } catch {
      /* ignore */
    }
  }
}

/** Generic FFmpeg job: mount Blobs, write small text files (concat lists), run, read output. */
function runJob(msg) {
  const { files, texts, args, output, duration } = msg;
  const FS = core.FS;
  const inDir = '/input';
  const outPath = `/${output}`;
  logLines = [];
  currentDuration = Number(duration) || 0;
  try {
    FS.mkdir(inDir);
  } catch {
    /* exists */
  }
  FS.mount(FS.filesystems.WORKERFS, { blobs: files.map((f) => ({ name: f.name, data: f.data })) }, inDir);
  const written = [];
  try {
    for (const t of texts || []) {
      FS.writeFile(`/${t.name}`, t.text);
      written.push(`/${t.name}`);
    }
    const ret = run('exec', ['-hide_banner', '-nostdin', '-y', ...args, outPath]);
    if (ret !== 0) throw classifyFailure('CONVERSION_FAILED');
    const data = FS.readFile(outPath);
    if (!data || !data.length) throw { code: 'CONVERSION_FAILED', detail: 'FFmpeg produced no output.' };
    return { data, log: logLines.slice(-15) };
  } finally {
    try {
      FS.unmount(inDir);
    } catch {
      /* ignore */
    }
    for (const p of [...written, outPath]) {
      try {
        FS.unlink(p);
      } catch {
        /* ignore */
      }
    }
  }
}

self.onmessage = async ({ data: msg }) => {
  const { id, type } = msg || {};
  try {
    if (type === 'load') {
      await load();
      self.postMessage({ id, type: 'result', data: true });
    } else if (type === 'convert') {
      if (!core) throw { code: 'FFMPEG_INIT', detail: 'Engine not loaded.' };
      const result = convert(msg);
      self.postMessage({ id, type: 'result', data: result }, [result.data.buffer]);
    } else if (type === 'run') {
      if (!core) throw { code: 'FFMPEG_INIT', detail: 'Engine not loaded.' };
      const result = runJob(msg);
      self.postMessage({ id, type: 'result', data: result }, [result.data.buffer]);
    } else {
      throw { code: 'INVALID_REQUEST', detail: `Unknown worker message ${type}` };
    }
  } catch (err) {
    let error;
    if (err && typeof err === 'object' && 'code' in err) error = { code: err.code, detail: err.detail || '' };
    else {
      const text = String((err && err.message) || err);
      if (/memory|RangeError/i.test(text)) error = { code: 'OUT_OF_MEMORY', detail: text.slice(0, 240) };
      else if (type === 'load') error = { code: 'FFMPEG_INIT', detail: text.slice(0, 240) };
      else error = { ...classifyFailure('CONVERSION_FAILED'), detail: text.slice(0, 240) };
    }
    self.postMessage({ id, type: 'error', error });
  }
};
