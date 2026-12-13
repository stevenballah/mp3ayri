/**
 * Settings form shared by the popup Settings tab and the full options page.
 * Every control writes straight to browser.storage.local.
 */
import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { getSettings, updateSettings, resetSettings } from '../../utils/storage.js';
import { sendToBackground, MSG } from '../../utils/messaging.js';
import { buildZip } from '../../utils/zip.js';
import { helperLinks, HELPER_EXE_NAME } from '../../utils/helper-config.js';

const HELPER_FILES = {
  win: ['mp3ayri_helper.py', 'helper_formats.py', 'helper_updater.py', 'helper_setup.py', 'install.ps1', 'install.cmd', 'uninstall.ps1', 'uninstall.cmd'],
  other: ['mp3ayri_helper.py', 'helper_formats.py', 'helper_updater.py', 'install.sh', 'uninstall.sh'],
};

const SETUP_SCRIPT = 'MP3ayri-Helper-Setup.sh';

/** Quote a path for sh, e.g. /Users/me/it's.sh -> '/Users/me/it'\''s.sh' */
export function shellQuote(path) {
  return `'${String(path).replace(/'/g, "'\\''")}'`;
}

function timeAgo(seconds) {
  if (!seconds) return 'never';
  const mins = Math.round((Date.now() / 1000 - seconds) / 60);
  if (mins < 2) return 'just now';
  if (mins < 120) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

/** Status, setup download and yt-dlp updates for the Download Helper. */
function helperBlock(onToast) {
  const statusText = h('span', { class: 'setting-hint', text: 'Checking…' });
  const updateText = h('span', { class: 'setting-hint', text: '' });
  const steps = h('ol', { class: 'helper-steps', hidden: true });
  const setupArea = h('div', { class: 'setting-row-actions' });
  const updateBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-small', dataset: { action: 'helper-update' }, text: 'Update yt-dlp now', hidden: true, onClick: updateNow });
  const links = helperLinks();
  let os = 'win';

  const root = h(
    'div',
    { class: 'helper-block', id: 'helper' },
    h(
      'div',
      { class: 'setting-row' },
      h('span', { class: 'setting-text' }, h('span', { class: 'setting-label', text: 'Status' }), statusText),
      h('button', { type: 'button', class: 'btn btn-ghost btn-small', dataset: { action: 'helper-check' }, text: 'Check', onClick: () => check(true) })
    ),
    h(
      'div',
      { class: 'setting-row', hidden: true, dataset: { row: 'updates' } },
      h('span', { class: 'setting-text' }, h('span', { class: 'setting-label', text: 'yt-dlp updates' }), updateText),
      updateBtn
    ),
    h(
      'div',
      { class: 'setting-row' },
      h(
        'span',
        { class: 'setting-text' },
        h('span', { class: 'setting-label', text: 'Fast downloads from YouTube and 1,000+ sites' }),
        h('span', {
          class: 'setting-hint',
          text: 'A small free helper app runs yt-dlp for MP3ayri and keeps it updated automatically. You are responsible for following each site’s terms.',
        })
      ),
      setupArea
    ),
    steps
  );

  async function check(ask) {
    if (ask) {
      // Must be requested inside the click.
      const granted = await browser.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false);
      if (!granted) {
        statusText.textContent = 'Permission to use the helper was not granted.';
        return;
      }
    }
    statusText.textContent = 'Checking…';
    const res = await sendToBackground(MSG.HELPER_STATUS);
    const st = res.ok ? res.data : { installed: false, permission: false };
    const updatesRow = root.querySelector('[data-row="updates"]');
    updatesRow.hidden = !st.installed;
    updateBtn.hidden = !st.installed;
    if (!st.permission) statusText.textContent = 'Not enabled yet. Click Check to allow MP3ayri to use the helper.';
    else if (!st.installed) statusText.textContent = 'Not installed on this computer. Download the setup below.';
    else {
      statusText.textContent = `Ready · helper ${st.version} · yt-dlp ${st.ytdlp || 'missing!'} · ffmpeg ${st.ffmpeg ? 'found' : 'NOT found (run the setup again)'} · saves to ${st.downloadDir}`;
      const u = st.update || {};
      updateText.textContent = `Automatic, at most daily and whenever a site changes. Last check: ${timeAgo(u.lastCheck)}${u.channel === 'nightly' ? ' · nightly channel' : ''}${u.lastResult ? ` · ${u.lastResult}` : ''}`;
      if (onToast && ask) onToast('Download helper is ready');
    }
  }

  async function updateNow() {
    updateBtn.disabled = true;
    updateText.textContent = 'Updating yt-dlp…';
    const res = await sendToBackground(MSG.HELPER_UPDATE, {});
    updateBtn.disabled = false;
    if (res.ok && res.data.ok) {
      updateText.textContent = `${res.data.message} · yt-dlp ${res.data.ytdlp}`;
      if (onToast) onToast('yt-dlp is up to date');
    } else {
      updateText.textContent = `Update failed: ${res.ok ? res.data.message : res.error.message}`;
    }
  }

  function showSteps(items) {
    clear(steps);
    items.forEach((t) => steps.append(h('li', {}, t)));
    steps.hidden = false;
  }

  async function downloadExe(btn) {
    btn.disabled = true;
    btn.textContent = 'Downloading…';
    try {
      const id = await browser.downloads.download({ url: links.windowsExe, filename: HELPER_EXE_NAME, conflictAction: 'overwrite', saveAs: false });
      const done = await waitForDownload(id);
      if (!done.ok) throw new Error(done.error);
      clear(setupArea);
      setupArea.append(
        h('button', {
          type: 'button',
          class: 'btn btn-primary btn-small',
          dataset: { action: 'helper-run-setup' },
          text: 'Run setup',
          // downloads.open must run directly inside the click.
          onClick: () => browser.downloads.open(id).catch(() => browser.downloads.show(id)),
        })
      );
      showSteps([
        'Click “Run setup” (or open MP3ayri-Helper-Setup.exe from your Downloads folder).',
        'If Windows SmartScreen appears, choose “More info” → “Run anyway” (the setup is not code-signed yet).',
        'Wait for “Done!” – the setup installs yt-dlp (and ffmpeg if needed) and connects them to Firefox.',
        'Come back here: the status updates automatically, or click Check.',
      ]);
      waitUntilInstalled();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Download setup (.exe)';
      showSteps([
        `The setup could not be downloaded (${String((err && err.message) || err)}).`,
        `Open ${links.releases} and download ${HELPER_EXE_NAME} manually, or use the script installer below.`,
      ]);
    }
  }

  function waitForDownload(id) {
    return new Promise((resolve) => {
      const listener = (delta) => {
        if (delta.id !== id || !delta.state) return;
        if (delta.state.current === 'complete' || delta.state.current === 'interrupted') {
          browser.downloads.onChanged.removeListener(listener);
          browser.downloads.search({ id }).then(([item]) => resolve(item && item.state === 'complete' ? { ok: true } : { ok: false, error: (item && item.error) || 'interrupted' }));
        }
      };
      browser.downloads.onChanged.addListener(listener);
    });
  }

  let polling = false;
  async function waitUntilInstalled() {
    if (polling) return;
    polling = true;
    for (let i = 0; i < 200 && document.body.contains(root); i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const res = await sendToBackground(MSG.HELPER_STATUS);
      if (res.ok && res.data.installed) {
        polling = false;
        steps.hidden = true;
        await check(false);
        if (onToast) onToast('Download helper is ready');
        return;
      }
    }
    polling = false;
  }

  /** macOS / Linux: save one setup script, then show the Terminal command to run it. */
  async function downloadSetupScript(btn) {
    btn.disabled = true;
    btn.textContent = 'Downloading…';
    try {
      const bundle = await (await fetch(browser.runtime.getURL('assets/helper-bundle.json'))).json();
      const url = URL.createObjectURL(new Blob([bundle.files[SETUP_SCRIPT]], { type: 'text/x-shellscript' }));
      let id;
      try {
        id = await browser.downloads.download({ url, filename: SETUP_SCRIPT, conflictAction: 'overwrite', saveAs: false });
        const done = await waitForDownload(id);
        if (!done.ok) throw new Error(done.error);
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
      const [item] = await browser.downloads.search({ id });
      const command = `sh ${item && item.filename ? shellQuote(item.filename) : `~/Downloads/${SETUP_SCRIPT}`}`;
      btn.disabled = false;
      btn.textContent = 'Download setup again';
      const copyBtn = h('button', { type: 'button', class: 'btn btn-primary btn-small', dataset: { action: 'helper-copy-command' }, text: 'Copy command' });
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(command);
          copyBtn.textContent = 'Copied';
        } catch {
          copyBtn.textContent = 'Select the command and copy it';
        }
      });
      const isMac = os === 'mac';
      showSteps([
        isMac ? 'Open Terminal: press ⌘ Space, type Terminal, press Return.' : 'Open a terminal window.',
        h('span', { class: 'helper-command' }, h('code', { text: command }), copyBtn),
        `Paste the command (${isMac ? '⌘V' : 'Ctrl+Shift+V'}) and press Return.`,
        'Wait for “Done!”. The setup downloads yt-dlp and ffmpeg (about 100 MB), checks them against their published checksums, and connects them to Firefox. No admin password is needed.',
        isMac ? 'If macOS asks to install “Command Line Developer Tools”, click Install, then run the command again. This adds Python, which the helper needs.' : 'The helper needs Python 3. If the setup says it is missing, install it and run the command again.',
        'Come back here: the status updates by itself, or click Check.',
      ]);
      waitUntilInstalled();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Download setup';
      showSteps([`The setup could not be saved (${String((err && err.message) || err)}). Try the installer files (.zip) instead.`]);
    }
  }

  async function saveScriptInstaller() {
    const names = os === 'win' ? HELPER_FILES.win : HELPER_FILES.other;
    const bundle = await (await fetch(browser.runtime.getURL('assets/helper-bundle.json'))).json();
    const enc = new TextEncoder();
    const files = names.map((name) => ({ name: `MP3ayri-helper/${name}`, data: enc.encode(bundle.files[name]) }));
    const url = URL.createObjectURL(new Blob([buildZip(files)], { type: 'application/zip' }));
    try {
      await browser.downloads.download({ url, filename: 'MP3ayri-helper.zip', conflictAction: 'uniquify', saveAs: false });
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    showSteps(
      os === 'win'
        ? [
            'Right-click MP3ayri-helper.zip in Downloads → Extract All…',
            'Double-click install.cmd in the extracted folder (needs Python 3).',
            'Come back here: the status updates automatically, or click Check.',
          ]
        : [
            'Extract MP3ayri-helper.zip from your Downloads folder.',
            'In a terminal: sh ~/Downloads/MP3ayri-helper/install.sh   (needs Python 3; it downloads yt-dlp and ffmpeg)',
            'Come back here: the status updates automatically, or click Check.',
          ]
    );
    if (onToast) onToast('Installer saved to Downloads');
    waitUntilInstalled();
  }

  browser.runtime.getPlatformInfo().then((info) => {
    os = info.os;
    clear(setupArea);
    if (os === 'win') {
      const exeBtn = h('button', { type: 'button', class: 'btn btn-primary btn-small', dataset: { action: 'helper-exe' }, text: 'Download setup (.exe)' });
      exeBtn.addEventListener('click', () => downloadExe(exeBtn));
      setupArea.append(
        exeBtn,
        h('button', { type: 'button', class: 'link-btn', dataset: { action: 'helper-installer' }, text: 'or script installer (.zip)', onClick: saveScriptInstaller })
      );
    } else {
      const setupBtn = h('button', { type: 'button', class: 'btn btn-primary btn-small', dataset: { action: 'helper-setup-script' }, text: 'Download setup' });
      setupBtn.addEventListener('click', () => downloadSetupScript(setupBtn));
      setupArea.append(
        setupBtn,
        h('button', { type: 'button', class: 'link-btn', dataset: { action: 'helper-installer' }, text: 'or installer files (.zip)', onClick: saveScriptInstaller })
      );
    }
  });

  check(false);
  return root;
}

const SECTIONS = [
  {
    id: 'general',
    title: 'General',
    icon: 'settings',
    fields: [
      { key: 'autoScan', type: 'toggle', label: 'Scan automatically when MP3ayri opens' },
      {
        key: 'notifyOnDetect',
        type: 'toggle',
        label: 'Notify when new media is detected',
        hint: 'For media that appears on a page after you opened MP3ayri, such as a video that loads later.',
      },
      { key: 'rememberLastQuality', type: 'toggle', label: 'Remember last selected MP3 quality' },
      { key: 'confirmLargeDownloads', type: 'toggle', label: 'Confirm before downloading large files' },
      {
        key: 'largeFileThresholdMB',
        type: 'select',
        label: 'Large file threshold',
        options: [[100, '100 MB'], [250, '250 MB'], [500, '500 MB'], [1000, '1 GB'], [2000, '2 GB']],
      },
      {
        key: 'saveAs',
        type: 'select',
        label: 'Default download behaviour',
        options: [[false, 'Save automatically'], [true, 'Ask where to save']],
      },
    ],
  },
  {
    id: 'video',
    title: 'Video',
    icon: 'film',
    fields: [
      { key: 'preferOriginalQuality', type: 'toggle', label: 'Prefer original (highest) quality' },
      { key: 'rememberVideoOption', type: 'toggle', label: 'Remember last selected video quality' },
      {
        key: 'filenameTemplate',
        type: 'select',
        label: 'Filename format',
        options: [
          ['{title}', 'Title'],
          ['{site}_{title}', 'Site_Title'],
          ['{title}_{date}', 'Title_Date'],
          ['{site}_{title}_{date}', 'Site_Title_Date'],
        ],
      },
      {
        key: 'recordingSpeed',
        type: 'select',
        label: 'Recording speed for streamed video',
        hint: 'Streamed videos (YouTube and similar) are recorded while they play, muted.',
        options: [[1, '1× (real time)'], [2, '2× (recommended)'], [4, '4×']],
      },
      {
        key: 'appendResolution',
        type: 'select',
        label: 'Add resolution to filename',
        options: [['auto', 'When several qualities exist'], ['always', 'Always'], ['never', 'Never']],
      },
    ],
  },
  {
    id: 'audio',
    title: 'Audio',
    icon: 'music',
    fields: [
      {
        key: 'defaultBitrate',
        type: 'select',
        label: 'Default MP3 bitrate',
        options: [[320, '320 kbps'], [256, '256 kbps'], [192, '192 kbps'], [128, '128 kbps'], [96, '96 kbps']],
      },
      { type: 'static', label: 'MP3 output format', value: 'MP3 · MPEG-1 Layer III · constant bitrate (LAME)' },
      {
        key: 'mp3SampleRate',
        type: 'select',
        label: 'Sample rate',
        options: [['source', 'Same as source'], [44100, '44.1 kHz'], [48000, '48 kHz']],
      },
      {
        key: 'mp3Channels',
        type: 'select',
        label: 'Channels',
        options: [['source', 'Same as source'], ['stereo', 'Stereo'], ['mono', 'Mono']],
      },
      { key: 'embedMetadata', type: 'toggle', label: 'Write title tag (ID3) into MP3 files' },
      {
        key: 'maxConversionSizeMB',
        type: 'select',
        label: 'Conversion and recording size limit',
        hint: 'Conversion happens in browser memory. Larger files may fail on devices with little RAM.',
        options: [[128, '128 MB'], [256, '256 MB'], [512, '512 MB'], [768, '768 MB'], [1024, '1 GB']],
      },
    ],
  },
  {
    id: 'downloads',
    title: 'Downloads',
    icon: 'download',
    fields: [
      { key: 'showCompleted', type: 'toggle', label: 'Show completed downloads in the list' },
      { key: 'notifyOnDownload', type: 'toggle', label: 'Notify when a download finishes' },
      { key: 'notifyOnConversion', type: 'toggle', label: 'Notify when an MP3 is ready' },
      { key: 'notifyOnError', type: 'toggle', label: 'Notify when something fails' },
      { key: 'useSubfolder', type: 'toggle', label: 'Save files into an "MP3ayri" subfolder' },
      { type: 'action', id: 'clear-history', label: 'Clear completed history', button: 'Clear' },
    ],
  },
  {
    id: 'helper',
    title: 'Download helper (YouTube & streaming sites)',
    icon: 'download',
    fields: [{ type: 'helper' }],
  },
  {
    id: 'privacy',
    title: 'Privacy',
    icon: 'shield',
    fields: [
      {
        type: 'list',
        items: [
          'No analytics and no tracking.',
          'Media is never uploaded. MP3 conversion runs locally in your browser.',
          'MP3ayri reads a page only when you open it, and asks before reading media from other sites.',
          'Recording a streamed video needs your permission for that site; the recorder is removed when it finishes.',
          'Settings and download history stay in this browser profile.',
        ],
      },
      { type: 'action', id: 'reset', label: 'Restore default settings', button: 'Reset' },
    ],
  },
];

function controlId(key) {
  return `setting-${key}`;
}

export async function renderSettingsForm(container, { onToast } = {}) {
  let settings = await getSettings();
  clear(container);

  const save = async (key, value) => {
    settings = await updateSettings({ [key]: value });
    if (onToast) onToast('Settings saved');
  };

  for (const section of SECTIONS) {
    const rows = section.fields.map((f) => {
      if (f.type === 'toggle') {
        const input = h('input', {
          type: 'checkbox',
          id: controlId(f.key),
          class: 'toggle-input',
          checked: Boolean(settings[f.key]),
          dataset: { setting: f.key },
          onChange: (e) => save(f.key, e.target.checked),
        });
        return h(
          'label',
          { class: 'setting-row', for: controlId(f.key) },
          h('span', { class: 'setting-text' }, h('span', { class: 'setting-label', text: f.label }), f.hint ? h('span', { class: 'setting-hint', text: f.hint }) : null),
          h('span', { class: 'toggle' }, input, h('span', { class: 'toggle-track' }, h('span', { class: 'toggle-thumb' })))
        );
      }
      if (f.type === 'select') {
        const select = h(
          'select',
          {
            id: controlId(f.key),
            class: 'select',
            dataset: { setting: f.key },
            onChange: (e) => save(f.key, f.options[Number(e.target.value)][0]),
          },
          f.options.map(([value, label], i) => h('option', { value: String(i), selected: settings[f.key] === value, text: label }))
        );
        return h(
          'div',
          { class: 'setting-row' },
          h('label', { class: 'setting-text', for: controlId(f.key) }, h('span', { class: 'setting-label', text: f.label }), f.hint ? h('span', { class: 'setting-hint', text: f.hint }) : null),
          select
        );
      }
      if (f.type === 'static') {
        return h('div', { class: 'setting-row' }, h('span', { class: 'setting-text' }, h('span', { class: 'setting-label', text: f.label }), h('span', { class: 'setting-hint', text: f.value })));
      }
      if (f.type === 'helper') return helperBlock(onToast);
      if (f.type === 'list') {
        return h('ul', { class: 'privacy-list' }, f.items.map((t) => h('li', {}, icon('check', 13), h('span', { text: t }))));
      }
      if (f.type === 'action') {
        const button = h('button', {
          type: 'button',
          class: 'btn btn-ghost btn-small',
          dataset: { action: f.id },
          text: f.button,
          onClick: async () => {
            if (f.id === 'clear-history') {
              await sendToBackground(MSG.JOBS_CLEAR_COMPLETED);
              if (onToast) onToast('Completed history cleared');
            } else if (f.id === 'reset') {
              settings = await resetSettings();
              await renderSettingsForm(container, { onToast });
              if (onToast) onToast('Defaults restored');
            }
          },
        });
        return h('div', { class: 'setting-row' }, h('span', { class: 'setting-text' }, h('span', { class: 'setting-label', text: f.label })), button);
      }
      return null;
    });
    container.append(
      h(
        'section',
        { class: 'settings-section', dataset: { section: section.id } },
        h('h2', { class: 'settings-title' }, icon(section.icon, 15), h('span', { text: section.title })),
        h('div', { class: 'settings-card' }, rows)
      )
    );
  }
}
