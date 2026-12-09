/**
 * Selectable option chips (used for video variants and MP3 bitrates).
 * Keyboard accessible radio group.
 */
import { h } from './dom.js';
import { icon } from './icons.js';

let groupCounter = 0;

/**
 * @param {object} o
 * @param {string} o.label
 * @param {{value: any, title: string, detail?: string, badge?: string, disabled?: boolean}[]} o.options
 * @param {any} o.selected
 * @param {(value:any)=>void} o.onChange
 * @param {'chips'|'list'} [o.layout]
 */
export function createQualitySelector({ label, options, selected, onChange, layout = 'chips', name }) {
  const groupName = name || `q-${++groupCounter}`;
  const group = h('div', { class: `quality quality-${layout}`, role: 'radiogroup', 'aria-label': label });
  const buttons = [];

  const select = (value, focus = false) => {
    buttons.forEach((b) => {
      const on = b._value === value;
      b.classList.toggle('is-selected', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    onChange(value);
  };

  options.forEach((opt, idx) => {
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'quality-option',
        role: 'radio',
        name: groupName,
        disabled: opt.disabled,
        title: opt.tooltip || null,
        dataset: { value: String(opt.value) },
        onClick: () => select(opt.value),
        onKeydown: (e) => {
          const enabled = buttons.filter((b) => !b.disabled);
          const i = enabled.indexOf(btn);
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
            e.preventDefault();
            select(enabled[(i + 1) % enabled.length]._value, true);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
            e.preventDefault();
            select(enabled[(i - 1 + enabled.length) % enabled.length]._value, true);
          }
        },
      },
      layout === 'list' ? h('span', { class: 'quality-radio' }, icon('check', 12)) : null,
      h('span', { class: 'quality-title', text: opt.title }),
      opt.detail ? h('span', { class: 'quality-detail', text: opt.detail }) : null,
      opt.badge ? h('span', { class: 'quality-badge', text: opt.badge }) : null
    );
    btn._value = opt.value;
    btn.dataset.index = String(idx);
    buttons.push(btn);
    group.append(btn);
  });

  const initial = options.some((o) => o.value === selected && !o.disabled)
    ? selected
    : (options.find((o) => !o.disabled) || {}).value;
  if (initial !== undefined) {
    buttons.forEach((b) => {
      const on = b._value === initial;
      b.classList.toggle('is-selected', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
  }

  return h('div', { class: 'field' }, h('div', { class: 'field-label', text: label }), group);
}
