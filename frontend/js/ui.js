// Small shared UI pieces: the bottom-sheet modal and option rows.
import { $, h } from './state.js';

export function closeModal(id) {
  const m = $('#modal-root .modal');
  if (m && (!id || m.dataset.id === id)) m.remove();
}

export const modalOpen = (id) => {
  const m = $('#modal-root .modal');
  return !!m && (!id || m.dataset.id === id);
};

export function modal(title, body, { id = '', closable = true } = {}) {
  closeModal();
  const wrap = h(
    'div',
    { class: 'modal', 'data-id': id },
    h(
      'div',
      { class: 'modal-box' },
      h('div', { class: 'modal-head' }, h('h3', { text: title }), closable && h('button', { class: 'icon', text: '✕', 'aria-label': 'Close', onclick: () => closeModal() })),
      body
    )
  );
  if (closable) wrap.addEventListener('click', (e) => e.target === wrap && closeModal());
  $('#modal-root').append(wrap);
  return wrap;
}

export const option = (emoji, title, sub, onclick) =>
  h('button', { class: 'opt', onclick }, h('b', { text: emoji }), h('span', null, h('strong', { text: title }), h('em', { text: sub })));

export async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    done();
  } catch {
    window.prompt('Copy this', text);
  }
}
