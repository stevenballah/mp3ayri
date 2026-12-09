/**
 * FFmpeg engine manager (runs in the background page).
 *
 * - Loads the bundled FFmpeg WebAssembly core lazily, only when a conversion starts.
 * - Runs it in a dedicated module Worker (audio/conversion-worker.js).
 * - Runs one conversion at a time (memory safety); others queue.
 * - Cancelling terminates the worker, which is the only way to stop a running
 *   FFmpeg command, and frees its WebAssembly memory.
 * - Shuts the worker down after a short idle period to return memory.
 */
import { MediaError } from '../utils/errors.js';

const IDLE_SHUTDOWN_MS = 45_000;
const LOAD_TIMEOUT_MS = 60_000;

export class FfmpegEngine {
  constructor() {
    this.worker = null;
    this.loadPromise = null;
    this.pending = new Map();
    this.nextId = 1;
    this.queue = Promise.resolve();
    this.idleTimer = null;
    this.onProgress = null;
  }

  #spawn() {
    const worker = new Worker(new URL('./conversion-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data && data.type === 'progress') {
        if (this.onProgress) this.onProgress(data);
        return;
      }
      const p = this.pending.get(data && data.id);
      if (!p) return;
      this.pending.delete(data.id);
      if (data.type === 'result') p.resolve(data.data);
      else p.reject(new MediaError(data.error.code, data.error.detail));
    };
    worker.onerror = (e) => {
      e.preventDefault();
      this.#failAll(new MediaError('FFMPEG_INIT', e.message || 'Worker error'));
      this.#teardown();
    };
    this.worker = worker;
  }

  #request(type, payload = {}, transfer = []) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, ...payload }, transfer);
    });
  }

  #failAll(err) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  #teardown() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this.loadPromise = null;
  }

  async load() {
    clearTimeout(this.idleTimer);
    if (this.loadPromise) return this.loadPromise;
    this.#spawn();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new MediaError('FFMPEG_INIT', 'Timed out loading the audio engine.')), LOAD_TIMEOUT_MS);
    });
    this.loadPromise = Promise.race([
      this.#request('load'),
      timeout,
    ]).finally(() => clearTimeout(timer));
    try {
      await this.loadPromise;
    } catch (err) {
      this.#teardown();
      throw err instanceof MediaError ? err : new MediaError('FFMPEG_INIT', String(err && err.message));
    }
    return true;
  }

  /**
   * Convert a media Blob to MP3.
   * @returns {Promise<{data: Uint8Array, args: string[], input: object, output: object}>}
   */
  convert(job, opts = {}) {
    return this.#queued(
      'convert',
      {
        input: job.blob,
        inputName: job.inputName,
        bitrate: job.bitrate,
        sampleRate: job.sampleRate,
        channels: job.channels,
        metadata: job.metadata || {},
      },
      opts
    );
  }

  /**
   * Run an arbitrary FFmpeg command over mounted Blob inputs.
   * @param {{files: {name: string, data: Blob}[], texts?: {name: string, text: string}[], args: string[], output: string, duration?: number}} job
   */
  run(job, opts = {}) {
    return this.#queued('run', job, opts);
  }

  #queued(type, payload, { onProgress, signal } = {}) {
    const run = async () => {
      if (signal && signal.aborted) throw new MediaError('CANCELLED');
      await this.load();
      this.onProgress = onProgress || null;
      const onAbort = () => {
        this.#failAll(new MediaError('CANCELLED'));
        this.#teardown();
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try {
        return await this.#request(type, payload);
      } finally {
        if (signal) signal.removeEventListener('abort', onAbort);
        this.onProgress = null;
        this.#scheduleIdle();
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  #scheduleIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.pending.size) this.#teardown();
    }, IDLE_SHUTDOWN_MS);
  }
}
