/** Popup header: brand, current domain and scan status. */
import { h, clear } from './dom.js';
import { icon, logo } from './icons.js';

export function createHeader({ onSettings }) {
  const domainEl = h('span', { class: 'domain-text', text: '…' });
  const statusEl = h('span', { class: 'scan-status', role: 'status', 'aria-live': 'polite' });

  const root = h(
    'header',
    { class: 'app-header' },
    h(
      'div',
      { class: 'brand' },
      logo(34),
      h('div', { class: 'brand-text' }, h('h1', { class: 'brand-name', text: 'MP3ayri' }), h('p', { class: 'brand-tagline', text: 'Your media. Your format. Your choice.' }))
    ),
    h('button', { type: 'button', class: 'icon-btn header-settings', title: 'Settings', 'aria-label': 'Settings', onClick: onSettings }, icon('settings', 17)),
    h('div', { class: 'header-bar' }, h('span', { class: 'domain' }, icon('globe', 13), domainEl), statusEl)
  );

  return {
    root,
    setDomain(domain) {
      domainEl.textContent = domain || 'Unknown page';
      domainEl.title = domain || '';
    },
    /** @param {'scanning'|'found'|'none'|'error'|'idle'} kind */
    setStatus(kind, text) {
      clear(statusEl);
      statusEl.className = `scan-status is-${kind}`;
      if (kind === 'scanning') statusEl.append(h('span', { class: 'pulse' }));
      else if (kind === 'found') statusEl.append(icon('check', 12));
      else if (kind === 'error') statusEl.append(icon('alert', 12));
      statusEl.append(h('span', { text }));
    },
  };
}
