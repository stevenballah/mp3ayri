/**
 * Detected-media card: thumbnail, metadata, and the VIDEO / MP3 action drawers.
 */
import { h, clear, safeImageUrl } from './dom.js';
import { icon } from './icons.js';
import { describeError } from '../../utils/errors.js';
import { createQualitySelector } from './quality-selector.js';
import { formatBytes, formatDuration, formatResolution } from '../../utils/format.js';
import { qualityLabel, isConvertibleExt, formatInfo, MP3_BITRATES } from '../../utils/media-types.js';

const ORIGIN_LABEL = {
  element: 'In-page player',
  network: 'Loaded by page',
  link: 'Linked file',
  meta: 'Page metadata',
};

export function usableVariants(item) {
  return item.variants.filter((v) => v.type === 'direct' || v.type === 'data');
}

function formatLabel(ext) {
  const info = formatInfo(ext);
  return info ? info.label : (ext || '').toUpperCase() || 'Unknown';
}

function variantTitle(v, item, single) {
  if (item.kind === 'audio') return single ? 'Original file' : formatLabel(v.ext);
  const q = qualityLabel(v.height);
  if (single) return q ? `Original · ${q}` : 'Original quality';
  return q || v.label || formatLabel(v.ext);
}

function variantDetail(v, item) {
  const parts = [formatLabel(v.ext)];
  if (v.width && v.height) parts.push(`${v.width}×${v.height}`);
  if (v.size) parts.push(formatBytes(v.size));
  if (item.duration && !v.size && v.isCurrent) parts.push(formatDuration(item.duration));
  return parts.join(' · ');
}

/** Sort: highest resolution first, then larger files. */
function sortVariants(variants) {
  return [...variants].sort((a, b) => (b.height || 0) - (a.height || 0) || (b.size || 0) - (a.size || 0));
}

export function createMediaCard(item, ctx) {
  const usable = sortVariants(usableVariants(item));
  const ok = item.status === 'ok' && usable.some((v) => !v.problem);
  const primary = usable.find((v) => v.isCurrent && !v.problem) || usable.find((v) => !v.problem) || usable[0];
  const isVideo = item.kind === 'video';

  // ---------------------------------------------------------------- header part
  const thumbUrl = safeImageUrl(item.thumbnail);
  const thumb = h(
    'div',
    { class: `media-thumb ${isVideo ? 'is-video' : 'is-audio'}` },
    thumbUrl
      ? h('img', {
          src: thumbUrl,
          alt: '',
          loading: 'lazy',
          referrerpolicy: 'no-referrer',
          onError: (e) => e.target.remove(),
        })
      : null,
    h('span', { class: 'media-thumb-icon' }, icon(isVideo ? 'film' : 'waves', 26)),
    item.duration ? h('span', { class: 'media-duration', text: formatDuration(item.duration) }) : null,
    item.playing ? h('span', { class: 'media-live', title: 'Currently playing' }, h('i'), 'Playing') : null
  );

  const resolution = formatResolution(item.width || (primary && primary.width), item.height || (primary && primary.height));
  const size = primary && primary.size ? formatBytes(primary.size) : '';
  const metaParts = [
    resolution || (primary && primary.height ? qualityLabel(primary.height) : ''),
    primary && item.status !== 'recordable' ? formatLabel(primary.ext) : '',
    item.duration ? formatDuration(item.duration) : '',
    size,
  ].filter(Boolean);

  const body = h(
    'div',
    { class: 'media-body' },
    h(
      'div',
      { class: 'media-kicker' },
      h('span', { class: `kind-pill ${isVideo ? 'is-video' : 'is-audio'}`, text: isVideo ? 'Video' : 'Audio' }),
      h('span', { class: 'media-origin', text: item.status === 'recordable' ? 'Streamed' : ORIGIN_LABEL[item.origin] || 'Detected' }),
      item.frameDomain ? h('span', { class: 'media-origin', title: 'Found inside an embedded frame', text: `· ${item.frameDomain}` }) : null
    ),
    h('h3', { class: 'media-title', title: item.displayTitle, text: item.displayTitle }),
    h(
      'div',
      { class: 'media-meta' },
      metaParts.map((p, i) => [i ? h('span', { class: 'dot', text: '·' }) : null, h('span', { text: p })]),
      usable.length > 1 ? h('span', { class: 'meta-chip', text: `${usable.length} qualities` }) : null
    )
  );

  const recordable = item.status === 'recordable';
  const card = h(
    'article',
    { class: `media-card ${ok || recordable ? '' : 'is-disabled'}`, dataset: { id: item.id } },
    h('div', { class: 'media-head' }, thumb, body)
  );

  if (recordable) {
    appendStreamActions(card, item, ctx);
    return card;
  }

  // ---------------------------------------------------------------- status notices
  if (!ok) {
    const reason =
      item.statusReason ||
      (usable.length && usable.every((v) => v.problem) ? usable[0].problem : 'This media is not available as a downloadable file.');
    card.append(
      h(
        'div',
        { class: `notice ${item.status === 'drm' ? 'is-locked' : 'is-warning'}` },
        icon(item.status === 'drm' ? 'lock' : 'alert', 14),
        h('span', { text: reason })
      )
    );
    return card;
  }
  if (item.mediaError) {
    card.append(h('div', { class: 'notice is-info' }, icon('info', 14), h('span', { text: item.mediaError })));
  }

  // ---------------------------------------------------------------- actions
  const convertible = usable.some((v) => !v.problem && isConvertibleExt(v.ext || (isVideo ? 'mp4' : 'mp3')));
  const drawer = h('div', { class: 'media-drawer', hidden: true });
  let openMode = null;

  const btnDownload = h(
    'button',
    { type: 'button', class: 'btn btn-secondary', dataset: { action: 'video' }, 'aria-expanded': 'false', onClick: () => toggle('download') },
    icon('download', 15),
    h('span', { text: isVideo ? 'Download Video' : 'Download Audio' })
  );
  const btnMp3 = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-accent',
      dataset: { action: 'mp3' },
      'aria-expanded': 'false',
      disabled: !convertible,
      title: convertible ? null : `MP3 extraction is not supported for ${formatLabel(primary && primary.ext)} files.`,
      onClick: () => toggle('mp3'),
    },
    icon('music', 15),
    h('span', { text: isVideo ? 'Extract MP3' : 'Convert to MP3' })
  );
  card.append(h('div', { class: 'media-actions' }, btnDownload, btnMp3), drawer);

  function toggle(mode) {
    if (openMode === mode) {
      openMode = null;
      drawer.hidden = true;
    } else {
      openMode = mode;
      drawer.hidden = false;
      clear(drawer);
      drawer.append(mode === 'download' ? buildDownloadDrawer() : buildMp3Drawer());
      drawer.classList.remove('is-entering');
      void drawer.offsetWidth;
      drawer.classList.add('is-entering');
    }
    btnDownload.classList.toggle('is-active', openMode === 'download');
    btnMp3.classList.toggle('is-active', openMode === 'mp3');
    btnDownload.setAttribute('aria-expanded', String(openMode === 'download'));
    btnMp3.setAttribute('aria-expanded', String(openMode === 'mp3'));
  }

  function statusLine() {
    return h('div', { class: 'drawer-status', role: 'status', 'aria-live': 'polite' });
  }

  function setStatus(el, kind, text, withLink) {
    clear(el);
    el.className = `drawer-status is-${kind}`;
    el.append(icon(kind === 'error' ? 'alert' : kind === 'success' ? 'checkCircle' : 'info', 14), h('span', { text }));
    if (withLink) {
      el.append(h('button', { type: 'button', class: 'link-btn', text: 'View in Downloads', onClick: () => ctx.showDownloads() }));
    }
  }

  function preferredVariant() {
    const candidates = usable.filter((v) => !v.problem);
    const s = ctx.settings;
    if (s.rememberVideoOption && s.lastVideoQuality != null) {
      const match = candidates.find((v) => String(v.height || 'original') === String(s.lastVideoQuality));
      if (match) return match;
    }
    if (s.preferOriginalQuality || !primary) return candidates[0];
    return primary;
  }

  // ------------------------------------------------------------ download drawer
  function buildDownloadDrawer() {
    let chosen = preferredVariant();
    const single = usable.length === 1;
    const startBtn = h('button', { type: 'button', class: 'btn btn-primary btn-block', dataset: { action: 'start-download' } });
    const status = statusLine();
    const confirmBox = h('div', { class: 'confirm', hidden: true });

    const updateLabel = () => {
      clear(startBtn);
      const q = isVideo ? qualityLabel(chosen.height) : '';
      startBtn.append(icon('download', 15), h('span', { text: `Download ${q ? q + ' ' : ''}${formatLabel(chosen.ext)}${chosen.size ? ` · ${formatBytes(chosen.size)}` : ''}` }));
    };

    const selector = createQualitySelector({
      label: single ? 'Available quality' : 'Choose quality',
      layout: 'list',
      selected: chosen,
      options: usable.map((v) => ({
        value: v,
        title: variantTitle(v, item, single),
        detail: v.problem || variantDetail(v, item),
        badge: v.isCurrent && !single ? 'Playing' : '',
        disabled: Boolean(v.problem),
        tooltip: v.problem || null,
      })),
      onChange: (v) => {
        chosen = v;
        confirmBox.hidden = true;
        updateLabel();
      },
    });

    const start = async (confirmed = false) => {
      const s = ctx.settings;
      const threshold = s.largeFileThresholdMB * 1048576;
      if (!confirmed && s.confirmLargeDownloads && chosen.size > threshold) {
        clear(confirmBox);
        confirmBox.append(
          h('p', { text: `This file is ${formatBytes(chosen.size)}. Download it anyway?` }),
          h(
            'div',
            { class: 'confirm-actions' },
            h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onClick: () => (confirmBox.hidden = true) }),
            h('button', { type: 'button', class: 'btn btn-primary', dataset: { action: 'confirm-download' }, text: 'Download', onClick: () => start(true) })
          )
        );
        confirmBox.hidden = false;
        return;
      }
      confirmBox.hidden = true;
      startBtn.disabled = true;
      setStatus(status, 'info', 'Starting download…');
      const res = await ctx.onDownload(item, chosen);
      startBtn.disabled = false;
      if (res.ok) setStatus(status, 'success', 'Download started.', true);
      else setStatus(status, 'error', describeError(res.error));
    };
    startBtn.addEventListener('click', () => start(false));
    updateLabel();
    return h('div', { class: 'drawer-inner' }, selector, confirmBox, startBtn, status);
  }

  // ------------------------------------------------------------ MP3 drawer
  function buildMp3Drawer() {
    const candidates = usable.filter((v) => !v.problem && isConvertibleExt(v.ext || (isVideo ? 'mp4' : 'mp3')));
    // Default source: the variant the page is playing, else the smallest file
    // (audio tracks are normally identical across video renditions).
    let source =
      candidates.find((v) => v.isCurrent) ||
      [...candidates].sort((a, b) => (a.size || Infinity) - (b.size || Infinity) || (a.height || 0) - (b.height || 0))[0];
    const s = ctx.settings;
    let bitrate = s.rememberLastQuality && s.lastBitrate ? s.lastBitrate : s.defaultBitrate;
    const startBtn = h('button', { type: 'button', class: 'btn btn-accent btn-block', dataset: { action: 'start-mp3' } });
    const status = statusLine();
    const estimate = h('div', { class: 'drawer-hint' });
    const limitNote = h('div', { class: 'notice is-warning', hidden: true });

    const refresh = () => {
      clear(startBtn);
      startBtn.append(icon('music', 15), h('span', { text: `Extract MP3 · ${bitrate} kbps` }));
      const parts = ['Output: MP3', 'constant bitrate', `${bitrate} kbps`];
      if (item.duration) parts.push(`≈ ${formatBytes(Math.round((item.duration * bitrate * 1000) / 8))}`);
      estimate.textContent = parts.join(' · ');
      const max = s.maxConversionSizeMB * 1048576;
      const tooBig = source && source.size > max;
      limitNote.hidden = !tooBig;
      if (tooBig) {
        clear(limitNote);
        limitNote.append(
          icon('alert', 14),
          h('span', { text: `This file is ${formatBytes(source.size)}. The in-browser conversion limit is ${s.maxConversionSizeMB} MB (Settings → Audio).` })
        );
      }
      startBtn.disabled = Boolean(tooBig);
    };

    const parts = [];
    if (candidates.length > 1) {
      parts.push(
        createQualitySelector({
          label: 'Extract audio from',
          layout: 'chips',
          selected: source,
          options: candidates.map((v) => ({
            value: v,
            title: variantTitle(v, item, false),
            detail: v.size ? formatBytes(v.size) : '',
          })),
          onChange: (v) => {
            source = v;
            refresh();
          },
        })
      );
    }
    parts.push(
      createQualitySelector({
        label: 'Audio quality',
        layout: 'chips',
        name: `bitrate-${item.id}`,
        selected: bitrate,
        options: MP3_BITRATES.map((b) => ({ value: b, title: `${b}`, detail: 'kbps', badge: b === 320 ? 'Best' : '' })),
        onChange: (b) => {
          bitrate = b;
          refresh();
        },
      })
    );
    const note = h(
      'p',
      { class: 'drawer-note' },
      icon('info', 13),
      h('span', { text: 'Higher bitrate settings do not restore quality that was already lost in the original recording.' })
    );

    startBtn.addEventListener('click', async (event) => {
      startBtn.disabled = true;
      setStatus(status, 'info', 'Preparing conversion…');
      // ctx.onConvert must request any needed host permission synchronously,
      // inside this click handler (Firefox requires a user gesture).
      const res = await ctx.onConvert(item, source, bitrate, event);
      startBtn.disabled = false;
      if (res.ok) setStatus(status, 'success', res.waiting ? 'Waiting for permission. Conversion starts once allowed.' : 'Conversion started.', true);
      else setStatus(status, 'error', describeError(res.error));
    });
    refresh();
    return h('div', { class: 'drawer-inner' }, ...parts, estimate, limitNote, note, startBtn, status);
  }

  return card;
}

/**
 * Actions for streamed (MediaSource) media: record while it plays.
 * The page reloads and plays from the start; the background joins the stream.
 */
/**
 * Streamed (MediaSource) media: fast download through the MP3ayri Download
 * Helper (yt-dlp) when it is installed; otherwise offer to set it up.
 * Recording while it plays stays available as a fallback.
 */
function appendStreamActions(card, item, ctx) {
  const helper = ctx.helper;
  const fallback = h('div', { class: 'record-fallback', hidden: true });
  const recordLink = h('button', {
    type: 'button',
    class: 'link-btn link-btn-left',
    dataset: { action: 'show-record' },
    text: 'Or record it while it plays',
    onClick: () => {
      fallback.hidden = !fallback.hidden;
      if (!fallback.hidden && !fallback.firstChild) appendRecordActions(fallback, item, ctx, { compact: true });
    },
  });

  if (!helper || helper.loading) {
    card.append(h('div', { class: 'notice is-info' }, h('span', { class: 'pulse' }), h('span', { text: 'Checking the Download Helper…' })));
    return;
  }

  if (!helper.installed) {
    card.append(
      h(
        'div',
        { class: 'notice is-info' },
        icon('info', 14),
        h('span', {
          text: helper.permission
            ? "Streamed video. Fast downloads use the free MP3ayri Download Helper (yt-dlp), which isn't installed on this computer yet."
            : 'Streamed video. Fast downloads use the free MP3ayri Download Helper (yt-dlp). Set it up once to download videos and MP3s from YouTube and similar sites.',
        })
      ),
      h(
        'div',
        { class: 'media-actions single' },
        h(
          'button',
          { type: 'button', class: 'btn btn-primary btn-block', dataset: { action: 'helper-setup' }, onClick: (e) => ctx.onHelperSetup(e) },
          icon('download', 15),
          h('span', { text: 'Set up fast downloads' })
        )
      ),
      recordLink,
      fallback
    );
    return;
  }

  const drawer = h('div', { class: 'media-drawer', hidden: true });
  let openMode = null;
  const btnVideo = h(
    'button',
    { type: 'button', class: 'btn btn-secondary', dataset: { action: 'helper-video' }, 'aria-expanded': 'false', onClick: () => toggle('video') },
    icon('download', 15),
    h('span', { text: 'Download Video' })
  );
  const btnMp3 = h(
    'button',
    { type: 'button', class: 'btn btn-accent', dataset: { action: 'helper-mp3' }, 'aria-expanded': 'false', onClick: () => toggle('mp3') },
    icon('music', 15),
    h('span', { text: 'Download MP3' })
  );
  // Available qualities, read by yt-dlp, shown right on the card.
  const qualityRow = h('div', { class: 'quality-row' }, h('span', { class: 'pulse' }), h('span', { class: 'quality-row-text', text: 'Reading available qualities…' }));
  card.append(qualityRow, h('div', { class: 'media-actions' }, btnVideo, btnMp3), drawer, recordLink, fallback);
  ctx.helperInfo(item).then((res) => {
    clear(qualityRow);
    if (!res.ok) {
      qualityRow.classList.add('is-error');
      qualityRow.append(icon('alert', 13), h('span', { class: 'quality-row-text', text: describeError(res.error) }));
      return;
    }
    const qs = res.data.qualities || [];
    if (res.data.isLive) qualityRow.append(h('span', { class: 'quality-row-text', text: 'Live stream: use “Or record it while it plays”.' }));
    else if (!qs.length) qualityRow.append(h('span', { class: 'quality-row-text', text: res.data.hasAudio ? 'Audio only' : 'Single quality' }));
    else {
      qualityRow.append(h('span', { class: 'quality-row-label', text: 'Available' }));
      qs.slice(0, 8).forEach((q) => qualityRow.append(h('span', { class: `q-chip ${q.hdr ? 'is-hdr' : ''}`, title: qualityDetail(q), text: helperQualityLabel(q) })));
      if (qs.length > 8) qualityRow.append(h('span', { class: 'q-chip', text: `+${qs.length - 8}` }));
    }
  });

  function toggle(mode) {
    openMode = openMode === mode ? null : mode;
    drawer.hidden = !openMode;
    clear(drawer);
    if (openMode) drawer.append(openMode === 'video' ? videoDrawer() : mp3Drawer());
    btnVideo.classList.toggle('is-active', openMode === 'video');
    btnMp3.classList.toggle('is-active', openMode === 'mp3');
    btnVideo.setAttribute('aria-expanded', String(openMode === 'video'));
    btnMp3.setAttribute('aria-expanded', String(openMode === 'mp3'));
  }

  function statusLine() {
    return h('div', { class: 'drawer-status', role: 'status', 'aria-live': 'polite' });
  }

  function showResult(el, res, okText) {
    clear(el);
    el.className = `drawer-status is-${res.ok ? 'success' : 'error'}`;
    el.append(icon(res.ok ? 'checkCircle' : 'alert', 14), h('span', { text: res.ok ? okText : describeError(res.error) }));
  }

  function videoDrawer() {
    const inner = h('div', { class: 'drawer-inner' });
    const loading = h('div', { class: 'drawer-hint' }, h('span', { class: 'pulse' }), ' Reading available qualities…');
    inner.append(loading);
    ctx.helperInfo(item).then((res) => {
      clear(inner);
      if (!res.ok) {
        const st = statusLine();
        showResult(st, res, '');
        inner.append(st);
        return;
      }
      const meta = res.data;
      if (meta.isLive) {
        inner.append(h('div', { class: 'notice is-warning' }, icon('alert', 14), h('span', { text: 'This is a live stream. It can only be recorded while it plays.' })));
        return;
      }
      let height = null;
      const qs = meta.qualities || [];
      const options = [
        { value: null, title: 'Best', detail: qs.length ? [helperQualityLabel(qs[0]), qualityDetail(qs[0])].filter(Boolean).join(' · ') : 'highest available', badge: qs.length && qs[0].hdr ? 'HDR' : '' },
        ...qs.map((q) => ({ value: q.height, title: helperQualityLabel(q), detail: qualityDetail(q), badge: q.hdr ? 'HDR' : '' })),
      ];
      const start = h('button', { type: 'button', class: 'btn btn-primary btn-block', dataset: { action: 'start-helper' } });
      const label = () => {
        clear(start);
        const q = qs.find((x) => x.height === height);
        start.append(icon('download', 15), h('span', { text: `Download ${q ? helperQualityLabel(q) : 'best quality'}${q && q.size ? ` · ≈ ${formatBytes(q.size)}` : ''}` }));
      };
      const st = statusLine();
      start.addEventListener('click', async () => {
        start.disabled = true;
        const res2 = await ctx.onHelperDownload(item, { mode: 'video', height });
        start.disabled = false;
        showResult(st, res2, 'Download started. Follow it in Downloads.');
      });
      label();
      inner.append(
        createQualitySelector({
          label: 'Choose quality',
          layout: 'list',
          selected: null,
          options,
          onChange: (v) => {
            height = v;
            label();
          },
        }),
        h('p', { class: 'drawer-note' }, icon('info', 13), h('span', { text: 'Video and audio are saved together in one file. Sizes are estimates from the site.' })),
        start,
        st
      );
    });
    return inner;
  }

  function mp3Drawer() {
    const s = ctx.settings;
    let bitrate = s.rememberLastQuality && s.lastBitrate ? s.lastBitrate : s.defaultBitrate;
    const start = h('button', { type: 'button', class: 'btn btn-accent btn-block', dataset: { action: 'start-helper' } });
    const label = () => {
      clear(start);
      start.append(icon('music', 15), h('span', { text: `Download MP3 · ${bitrate} kbps` }));
    };
    const st = statusLine();
    start.addEventListener('click', async () => {
      start.disabled = true;
      const res = await ctx.onHelperDownload(item, { mode: 'mp3', bitrate });
      start.disabled = false;
      showResult(st, res, 'Download started. Follow it in Downloads.');
    });
    label();
    return h(
      'div',
      { class: 'drawer-inner' },
      createQualitySelector({
        label: 'Audio quality',
        layout: 'chips',
        name: `helper-bitrate-${item.id}`,
        selected: bitrate,
        options: MP3_BITRATES.map((b) => ({ value: b, title: `${b}`, detail: 'kbps', badge: b === 320 ? 'Best' : '' })),
        onChange: (b) => {
          bitrate = b;
          label();
        },
      }),
      h('p', { class: 'drawer-note' }, icon('info', 13), h('span', { text: 'Higher bitrate settings do not restore quality that was already lost in the original recording.' })),
      start,
      st
    );
  }
}

/** "1080p60", "4K", "8K60" */
function helperQualityLabel(q) {
  const base = q.height >= 4320 ? '8K' : q.height >= 2160 ? '4K' : `${q.height}p`;
  return q.fps > 30 ? `${base}${q.fps}` : base;
}

/** "MP4 · H.264 · 60 fps · ≈ 229 MB" */
function qualityDetail(q) {
  return [q.container, q.codec, q.fps ? `${q.fps} fps` : '', q.size ? `≈ ${formatBytes(q.size)}` : ''].filter(Boolean).join(' · ');
}

function appendRecordActions(card, item, ctx) {
  const isVideo = item.kind === 'video';
  const speed = ctx.settings.recordingSpeed || 2;
  const minutes = item.duration ? Math.max(1, Math.ceil(item.duration / speed / 60)) : 0;
  card.append(
    h(
      'div',
      { class: 'notice is-info' },
      icon('info', 14),
      h('span', {
        text: `Streamed video, so there's no file to download. MP3ayri records it while it plays: the page reloads and plays from the start, muted, at ${speed}×${minutes ? ` (about ${minutes} min)` : ''}.`,
      })
    )
  );
  const drawer = h('div', { class: 'media-drawer', hidden: true });
  let openMode = null;
  const btnVideo = h(
    'button',
    { type: 'button', class: 'btn btn-secondary', dataset: { action: 'record-video' }, 'aria-expanded': 'false', disabled: !isVideo, onClick: () => toggle('video') },
    icon('video', 15),
    h('span', { text: 'Record Video' })
  );
  const btnMp3 = h(
    'button',
    { type: 'button', class: 'btn btn-accent', dataset: { action: 'record-mp3' }, 'aria-expanded': 'false', onClick: () => toggle('mp3') },
    icon('music', 15),
    h('span', { text: 'Record MP3' })
  );
  card.append(h('div', { class: 'media-actions' }, btnVideo, btnMp3), drawer);

  function toggle(mode) {
    openMode = openMode === mode ? null : mode;
    drawer.hidden = !openMode;
    clear(drawer);
    if (openMode) drawer.append(build(openMode));
    btnVideo.classList.toggle('is-active', openMode === 'video');
    btnMp3.classList.toggle('is-active', openMode === 'mp3');
    btnVideo.setAttribute('aria-expanded', String(openMode === 'video'));
    btnMp3.setAttribute('aria-expanded', String(openMode === 'mp3'));
  }

  function build(mode) {
    const s = ctx.settings;
    let bitrate = s.rememberLastQuality && s.lastBitrate ? s.lastBitrate : s.defaultBitrate;
    const status = h('div', { class: 'drawer-status', role: 'status', 'aria-live': 'polite' });
    const start = h('button', { type: 'button', class: `btn ${mode === 'mp3' ? 'btn-accent' : 'btn-primary'} btn-block`, dataset: { action: 'start-record' } });
    const label = () => {
      clear(start);
      start.append(icon(mode === 'mp3' ? 'music' : 'video', 15), h('span', { text: mode === 'mp3' ? `Record MP3 · ${bitrate} kbps` : 'Record Video' }));
    };
    const parts = [];
    if (mode === 'mp3') {
      parts.push(
        createQualitySelector({
          label: 'Audio quality',
          layout: 'chips',
          name: `rec-bitrate-${item.id}`,
          selected: bitrate,
          options: MP3_BITRATES.map((b) => ({ value: b, title: `${b}`, detail: 'kbps', badge: b === 320 ? 'Best' : '' })),
          onChange: (b) => {
            bitrate = b;
            label();
          },
        }),
        h('p', { class: 'drawer-note' }, icon('info', 13), h('span', { text: 'Higher bitrate settings do not restore quality that was already lost in the original recording.' }))
      );
    } else {
      parts.push(
        h('p', { class: 'drawer-hint', text: 'Saved in the quality the player streams, without re-encoding (usually WebM or MP4). Choose the quality in the site\'s player first for best results.' })
      );
    }
    parts.push(h('p', { class: 'drawer-note' }, icon('info', 13), h('span', { text: "Keep the tab open and don't skip around while recording. DRM-protected videos can't be recorded." })));
    start.addEventListener('click', async () => {
      start.disabled = true;
      clear(status);
      // ctx.onRecord requests the site permission synchronously inside this click.
      const res = await ctx.onRecord(item, mode, bitrate);
      start.disabled = false;
      status.className = `drawer-status is-${res.ok ? 'success' : 'error'}`;
      status.append(icon(res.ok ? 'checkCircle' : 'alert', 14), h('span', { text: res.ok ? 'Recording started. Follow it in Downloads.' : describeError(res.error) }));
    });
    label();
    return h('div', { class: 'drawer-inner' }, ...parts, start, status);
  }
}

export function createSkeletonCard() {
  return h(
    'div',
    { class: 'media-card skeleton', 'aria-hidden': 'true' },
    h(
      'div',
      { class: 'media-head' },
      h('div', { class: 'media-thumb sk' }),
      h('div', { class: 'media-body' }, h('div', { class: 'sk sk-line w40' }), h('div', { class: 'sk sk-line w90' }), h('div', { class: 'sk sk-line w60' }))
    ),
    h('div', { class: 'media-actions' }, h('div', { class: 'sk sk-btn' }), h('div', { class: 'sk sk-btn' }))
  );
}
