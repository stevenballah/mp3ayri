import { renderSettingsForm } from '../popup/components/settings-form.js';
import { h, clear } from '../popup/components/dom.js';
import { icon } from '../popup/components/icons.js';
import { onSettingsChanged } from '../utils/storage.js';

const root = document.getElementById('settings-root');
let timer = null;

function toast(text) {
  const el = document.getElementById('toast');
  clear(el);
  el.append(icon('checkCircle', 14), h('span', { text }));
  el.classList.add('is-visible');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('is-visible'), 1800);
}

document.getElementById('version').textContent = `MP3ayri ${browser.runtime.getManifest().version}`;
renderSettingsForm(root, { onToast: toast }).then(() => {
  if (location.hash === '#helper') document.getElementById('helper')?.scrollIntoView({ block: 'center' });
});

// Keep this page in sync if settings change in the popup.
let rerenderTimer = null;
onSettingsChanged(() => {
  if (document.activeElement && root.contains(document.activeElement)) return;
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(() => renderSettingsForm(root, { onToast: toast }), 150);
});
