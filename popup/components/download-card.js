/**
 * Download manager card. Progress comes from two genuine sources:
 *  - conversion jobs: FFmpeg progress / fetched bytes, stored by the background
 *  - browser downloads: live DownloadItem.bytesReceived from downloads.search()
 */
import { h, clear, safeImageUrl } from './dom.js';
import { icon } from './icons.js';
import { describeError } from '../../utils/errors.js';
import { formatBytes, formatPercent, formatSpeed, formatTime } from '../../utils/format.js';

const STATE_LABEL = {
  waiting: 'Waiting for permission',
  preparing: 'Preparing',
  recording: 'Recording',
  fetching: 'Reading source',
  converting: 'Converting',
  saving: 'Saving',
  downloading: 'Downloading',
  paused: 'Paused',
  complete: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/**
 * @param {object} entry  History entry from the background.
 * @param {object} live   {received, total, speed, canResume} for active browser downloads.
 * @param {object} actions {cancel, pause, resume, retry, open, show, remove}
 */
export function createDownloadCard(entry, live, actions) {
  const state = entry.state;
  const isJob = ['waiting', 'preparing', 'recording', 'fetching', 'converting', 'saving'].includes(state);
  const isActive = isJob || state === 'downloading' || state === 'paused';

  let fraction = null;
  let detail = '';
  if (state === 'fetching') {
    fraction = entry.total ? entry.received / entry.total : null;
    detail = entry.total ? `${formatBytes(entry.received)} of ${formatBytes(entry.total)}` : formatBytes(entry.received);
  } else if (state === 'recording') {
    fraction = entry.progress || 0;
    detail = entry.stage || 'Recording…';
  } else if (state === 'converting') {
    fraction = entry.progress || 0;
    detail = entry.stage || 'Encoding…';
  } else if (state === 'downloading' || state === 'paused') {
    const received = live ? live.received : entry.received;
    const total = live ? live.total : entry.total;
    fraction = total > 0 ? received / total : null;
    detail = total > 0 ? `${formatBytes(received)} of ${formatBytes(total)}` : formatBytes(received || 0);
    const speed = live ? live.speed : entry.speed;
    if (speed && state === 'downloading') detail += ` · ${formatSpeed(speed)}`;
    if (entry.stage && entry.request && entry.request.helper) detail = `${entry.stage} ${detail}`;
  } else if (state === 'complete') {
    fraction = 1;
    const size = entry.fileSize || entry.total || entry.outputSize;
    detail = [size ? formatBytes(size) : '', entry.completedAt ? `Finished ${formatTime(entry.completedAt)}` : ''].filter(Boolean).join(' · ');
  } else if (isJob) {
    detail = entry.stage || '';
  }

  const thumbUrl = safeImageUrl(entry.thumbnail);
  const typeLabel = entry.mode === 'mp3' ? `MP3 · ${entry.bitrate} kbps` : entry.format || entry.ext.toUpperCase();
  const recorded = Boolean(entry.request && entry.request.record);

  const progressBar = h(
    'div',
    {
      class: `progress ${fraction == null && isActive ? 'is-indeterminate' : ''}`,
      role: 'progressbar',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': fraction == null ? null : String(Math.round(fraction * 100)),
    },
    h('div', { class: 'progress-fill', style: { width: fraction == null ? '35%' : `${Math.max(2, Math.min(100, fraction * 100))}%` } })
  );

  const btn = (name, label, onClick, extraClass = '') =>
    h('button', { type: 'button', class: `icon-btn ${extraClass}`, title: label, 'aria-label': label, dataset: { action: name }, onClick: (e) => onClick(e) }, icon(name === 'retry' ? 'refresh' : name === 'resume' ? 'play' : name === 'cancel' || name === 'remove' ? 'x' : name, 15));

  const buttons = [];
  const viaHelper = Boolean(entry.request && entry.request.helper);
  if (state === 'downloading' && !viaHelper) buttons.push(btn('pause', 'Pause', () => actions.pause(entry)));
  if (state === 'paused') buttons.push(btn('resume', 'Resume', () => actions.resume(entry)));
  if (isActive) buttons.push(btn('cancel', 'Cancel', () => actions.cancel(entry), 'is-danger'));
  if (state === 'complete' && (entry.downloadId != null || (viaHelper && entry.filePath))) {
    buttons.push(btn('open', 'Open file', (e) => actions.open(entry, e)));
    buttons.push(btn('folder', 'Show in folder', (e) => actions.show(entry, e)));
  }
  if ((state === 'failed' || state === 'cancelled') && entry.request && entry.request.url && (!entry.error || entry.error.retry !== false || state === 'cancelled')) {
    buttons.push(btn('retry', 'Retry', (e) => actions.retry(entry, e)));
  }
  if (!isActive) buttons.push(btn('remove', 'Remove from list', () => actions.remove(entry)));

  const statusClass = state === 'complete' ? 'is-success' : state === 'failed' ? 'is-error' : state === 'cancelled' ? 'is-muted' : 'is-active';

  return h(
    'article',
    { class: `dl-card ${statusClass}`, dataset: { id: entry.id, state } },
    h(
      'div',
      { class: 'dl-head' },
      h(
        'div',
        { class: `dl-thumb ${entry.mode === 'mp3' || entry.mode === 'audio' ? 'is-audio' : 'is-video'}` },
        thumbUrl ? h('img', { src: thumbUrl, alt: '', referrerpolicy: 'no-referrer', onError: (e) => e.target.remove() }) : null,
        icon(entry.mode === 'video' ? 'film' : 'music', 18)
      ),
      h(
        'div',
        { class: 'dl-body' },
        h('div', { class: 'dl-name', title: entry.filename || entry.title, text: entry.filename || entry.title || 'Untitled' }),
        h(
          'div',
          { class: 'dl-meta' },
          h('span', { class: 'type-chip', text: typeLabel }),
          h('span', { class: `state-label ${statusClass}`, text: STATE_LABEL[state] || state }),
          fraction != null && isActive ? h('span', { class: 'dl-percent', text: formatPercent(fraction) }) : null
        )
      ),
      h('div', { class: 'dl-actions' }, buttons)
    ),
    isActive || state === 'complete' ? progressBar : null,
    detail ? h('div', { class: 'dl-detail', text: recorded && state === 'complete' ? `${detail} · recorded stream` : viaHelper && state === 'complete' ? `${detail} · via yt-dlp` : detail }) : null,
    entry.warning && state === 'complete' ? h('div', { class: 'notice is-warning' }, icon('alert', 14), h('span', { text: entry.warning })) : null,
    entry.error && state === 'failed'
      ? h(
          'div',
          { class: 'notice is-error' },
          icon('alert', 14),
          h('span', { text: describeError(entry.error) })
        )
      : null
  );
}

export function emptyDownloads() {
  return h(
    'div',
    { class: 'empty' },
    h('div', { class: 'empty-icon' }, icon('download', 26)),
    h('h3', { text: 'No downloads yet' }),
    h('p', { text: 'Videos you download and MP3s you extract will appear here with live progress.' })
  );
}

export { clear };
