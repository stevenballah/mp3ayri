/**
 * Audio extraction pipeline: fetch the authorised source -> FFmpeg -> verified MP3.
 * Everything happens locally. No media leaves the browser.
 */
import { FfmpegEngine } from './ffmpeg-engine.js';
import { MediaError, errorForHttpStatus } from '../utils/errors.js';
import { inspectMp3, classifySource } from '../utils/validation.js';
import { isConvertibleExt } from '../utils/media-types.js';

export const engine = new FfmpegEngine();

/**
 * Download the source media into a Blob with real byte progress.
 * @param {string} url
 * @param {{signal?: AbortSignal, maxBytes: number, onProgress?: (received:number,total:number)=>void, hasPermission?: boolean}} opts
 */
export async function fetchMedia(url, opts) {
  const source = classifySource(url);
  if (source.type === 'stream' || source.type === 'blob') throw new MediaError('STREAM_NOT_SUPPORTED');
  if (source.type === 'invalid') throw new MediaError('INVALID_FILE', source.reason);

  let res;
  try {
    res = await fetch(url, { credentials: 'include', signal: opts.signal, cache: 'no-store', redirect: 'follow' });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new MediaError('CANCELLED');
    // A TypeError here is either a network failure or a cross-origin block.
    if (opts.hasPermission === false) throw new MediaError('PERMISSION_REQUIRED', new URL(url).hostname);
    throw new MediaError(navigator.onLine === false ? 'NETWORK' : 'CORS_BLOCKED', String(err && err.message));
  }
  if (!res.ok) throw errorForHttpStatus(res.status);

  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (type.startsWith('text/html') || type.startsWith('application/json')) {
    throw new MediaError('INVALID_FILE', `The server sent "${type.split(';')[0]}" instead of media.`);
  }
  const total = Number(res.headers.get('content-length')) || 0;
  if (total && total > opts.maxBytes) {
    throw new MediaError('FILE_TOO_LARGE', `${Math.round(total / 1048576)} MB exceeds the ${Math.round(opts.maxBytes / 1048576)} MB limit.`);
  }

  if (!res.body) {
    const blob = await res.blob();
    if (opts.onProgress) opts.onProgress(blob.size, blob.size);
    return blob;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      if (received > opts.maxBytes) {
        throw new MediaError('FILE_TOO_LARGE', `More than ${Math.round(opts.maxBytes / 1048576)} MB.`);
      }
      if (opts.onProgress) opts.onProgress(received, total);
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    if (err instanceof MediaError) throw err;
    if (err && err.name === 'AbortError') throw new MediaError('CANCELLED');
    throw new MediaError('NETWORK', String(err && err.message));
  }
  if (received === 0) throw new MediaError('INVALID_FILE', 'The server returned an empty file.');
  return new Blob(chunks, { type: type.split(';')[0] || 'application/octet-stream' });
}

/**
 * Convert a media Blob into a verified MP3.
 * @returns {Promise<{bytes: Uint8Array, report: object}>}
 */
export async function convertToMp3({ blob, ext, bitrate, settings, title, sourceUrl, signal, onProgress }) {
  if (ext && !isConvertibleExt(ext)) throw new MediaError('UNSUPPORTED_FORMAT', `.${ext} files cannot be converted.`);
  const safeExt = /^[a-z0-9]{2,5}$/.test(ext || '') ? ext : 'bin';
  const result = await engine.convert(
    {
      blob,
      inputName: `source.${safeExt}`,
      bitrate,
      sampleRate: settings.mp3SampleRate,
      channels: settings.mp3Channels,
      metadata: settings.embedMetadata
        ? { title: title || '', comment: sourceUrl && /^https?:/.test(sourceUrl) ? `Source: ${new URL(sourceUrl).hostname}` : '' }
        : {},
    },
    { signal, onProgress }
  );

  const bytes = result.data;
  const check = inspectMp3(bytes);
  if (!check.valid) throw new MediaError('CONVERSION_FAILED', check.reason);
  if (check.bitrate !== Number(bitrate)) {
    throw new MediaError('CONVERSION_FAILED', `Encoder produced ${check.bitrate} kbps instead of ${bitrate} kbps.`);
  }
  return {
    bytes,
    report: {
      requestedBitrate: Number(bitrate),
      measuredBitrate: check.bitrate,
      constantBitrate: check.constant,
      sampleRate: check.sampleRate,
      channels: check.channels,
      input: result.input,
      encoderArgs: result.args,
    },
  };
}
