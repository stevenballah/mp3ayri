/**
 * Error catalogue. Every failure surfaced to the user maps to one of these
 * codes, so the UI can show a clear message and decide whether Retry makes sense.
 */

export const ERRORS = {
  NO_MEDIA: { message: 'No downloadable media found on this page.', retry: true },
  PAGE_RESTRICTED: {
    message: 'Firefox does not allow extensions to read this page (browser pages, add-on store, PDF viewer or reader view).',
    retry: false,
  },
  SCAN_FAILED: { message: 'MP3ayri could not scan this page.', retry: true },
  UNSUPPORTED_FORMAT: { message: 'This media format is not supported for this action.', retry: false },
  STREAM_NOT_SUPPORTED: {
    message: 'This media is streamed in segments (HLS/DASH/MediaSource) and cannot be saved as a single file.',
    retry: false,
  },
  DRM_PROTECTED: { message: 'This media is protected by DRM and cannot be downloaded.', retry: false },
  INACCESSIBLE: { message: 'The media file could not be accessed.', retry: true },
  PERMISSION_REQUIRED: {
    message: 'MP3ayri needs your permission to read this media file for conversion.',
    retry: true,
  },
  CORS_BLOCKED: {
    message: 'The website blocked access to this file from the extension (CORS).',
    retry: true,
  },
  HTTP_403: { message: 'Access denied by the server (HTTP 403). The file may require you to be signed in.', retry: true },
  HTTP_404: { message: 'The media file was not found on the server (HTTP 404).', retry: true },
  HTTP_ERROR: { message: 'The server returned an error.', retry: true },
  NETWORK: { message: 'Network failure while fetching the media. Check your connection.', retry: true },
  INTERRUPTED: { message: 'The download was interrupted.', retry: true },
  CONVERSION_FAILED: { message: "MP3ayri couldn't convert this media file.", retry: true },
  NO_AUDIO_TRACK: { message: 'This media file does not contain an audio track.', retry: false },
  UNSUPPORTED_CODEC: { message: 'The audio codec in this file is not supported by the converter.', retry: false },
  FFMPEG_INIT: { message: 'The audio engine (FFmpeg) failed to start.', retry: true },
  OUT_OF_MEMORY: {
    message: 'Not enough memory to process this file in the browser. Try a smaller file or download the video instead.',
    retry: false,
  },
  FILE_TOO_LARGE: { message: 'This file is larger than the conversion size limit set in Settings.', retry: false },
  INVALID_FILE: { message: 'The file is not valid media (the server may have returned a web page or corrupted data).', retry: false },
  CANCELLED: { message: 'Cancelled.', retry: true },
  MISSING_METADATA: { message: 'Media details are incomplete; MP3ayri used defaults.', retry: false },
  INVALID_REQUEST: { message: 'Invalid request.', retry: false },
  RECORDING_FAILED: { message: "MP3ayri couldn't record this stream.", retry: true },
  RECORDING_STALLED: {
    message: 'Recording stopped because playback stalled. Keep the tab open and the video playing, then retry.',
    retry: true,
  },
  NO_PLAYER: { message: 'No playing video was found after the page reloaded. Start the video and retry.', retry: true },
  NOTHING_CAPTURED: { message: 'No stream data was captured. The site may not use MediaSource for this video.', retry: true },
  NO_VIDEO_TRACK: { message: 'The recording does not contain a video track.', retry: false },
  HELPER_PERMISSION: { message: 'Allow MP3ayri to use its Download Helper first.', retry: true },
  HELPER_MISSING: {
    message: 'The MP3ayri Download Helper is not installed. Open Settings → Download helper to set it up.',
    retry: true,
  },
  HELPER_NO_YTDLP: { message: 'The Download Helper is installed but yt-dlp is missing. Run the helper installer again.', retry: true },
  HELPER_NO_VIDEO_URL: {
    message: "MP3ayri couldn't tell which video this is. Open the video on its own page (on TikTok, Share → Copy link, then open that link), and try again.",
    retry: false,
  },
  HELPER_FAILED: { message: "yt-dlp couldn't download this video.", retry: true },
  UNKNOWN: { message: "MP3ayri couldn't process this media file.", retry: true },
};

export class MediaError extends Error {
  /**
   * @param {keyof ERRORS} code
   * @param {string} [detail] Additional context shown under the main message.
   */
  constructor(code, detail) {
    const def = ERRORS[code] || ERRORS.UNKNOWN;
    super(def.message);
    this.name = 'MediaError';
    this.code = ERRORS[code] ? code : 'UNKNOWN';
    this.detail = detail || '';
    this.retry = def.retry;
  }

  toJSON() {
    return { code: this.code, message: this.message, detail: this.detail, retry: this.retry };
  }
}

/** Normalise anything thrown into a serialisable error object. */
export function toErrorInfo(err) {
  if (err instanceof MediaError) return err.toJSON();
  if (err && err.name === 'AbortError') return new MediaError('CANCELLED').toJSON();
  const msg = err && err.message ? String(err.message) : String(err || '');
  if (/out of memory|allocation failed|Cannot enlarge memory|RangeError: Array buffer/i.test(msg)) {
    return new MediaError('OUT_OF_MEMORY', msg).toJSON();
  }
  if (/NetworkError|Failed to fetch|network/i.test(msg)) return new MediaError('NETWORK', msg).toJSON();
  return new MediaError('UNKNOWN', msg.slice(0, 300)).toJSON();
}

export function errorForHttpStatus(status) {
  if (status === 403) return new MediaError('HTTP_403');
  if (status === 401) return new MediaError('HTTP_403', 'HTTP 401');
  if (status === 404) return new MediaError('HTTP_404');
  if (status === 410) return new MediaError('HTTP_404', 'HTTP 410');
  return new MediaError('HTTP_ERROR', `HTTP ${status}`);
}

/** One line for the UI: the message, plus the detail when it adds information. */
export function describeError(err) {
  if (!err) return '';
  const message = err.message || ERRORS.UNKNOWN.message;
  const detail = err.detail ? String(err.detail) : '';
  return detail && !message.includes(detail) ? `${message} (${detail})` : message;
}

/** Map Firefox downloads.InterruptReason values to MP3ayri errors. */
export function errorForInterruptReason(reason) {
  switch (reason) {
    case 'USER_CANCELED':
      return new MediaError('CANCELLED');
    case 'SERVER_FORBIDDEN':
    case 'SERVER_UNAUTHORIZED':
    case 'SERVER_CERT_PROBLEM':
      return new MediaError('HTTP_403', reason);
    case 'SERVER_BAD_CONTENT':
      return new MediaError('HTTP_404', reason);
    case 'SERVER_FAILED':
    case 'SERVER_NO_RANGE':
    case 'SERVER_CONTENT_LENGTH_MISMATCH':
      return new MediaError('HTTP_ERROR', reason);
    case 'NETWORK_FAILED':
    case 'NETWORK_TIMEOUT':
    case 'NETWORK_DISCONNECTED':
    case 'NETWORK_SERVER_DOWN':
    case 'NETWORK_INVALID_REQUEST':
      return new MediaError('NETWORK', reason);
    case 'FILE_NO_SPACE':
      return new MediaError('INTERRUPTED', 'Not enough disk space.');
    case 'FILE_ACCESS_DENIED':
    case 'FILE_FAILED':
      return new MediaError('INTERRUPTED', 'Firefox could not write the file to disk.');
    case 'FILE_BLOCKED':
    case 'FILE_SECURITY_CHECK_FAILED':
    case 'FILE_VIRUS_INFECTED':
      return new MediaError('INTERRUPTED', 'Firefox blocked this file.');
    default:
      return new MediaError('INTERRUPTED', reason || '');
  }
}
