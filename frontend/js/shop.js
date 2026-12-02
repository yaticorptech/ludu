// Shop: spend coins on board and dice themes. Coins are play-money only.
import { $, S, h, toast, ask, fmtCoins, coinIcon } from './state.js';
import { modal, modalOpen } from './ui.js';
import { sfx } from './sound.js';
import * as board from './board.js';
import { createDie } from './dice.js';

/** Paint the board in the theme I have chosen. */
export function applyTheme() {
  if (!S.acct || !S.catalog) return;
  board.setTheme(S.catalog.boards.find((b) => b.id === S.acct.board) || S.catalog.boards[0]);
}

function boardPreview(b) {
  const el = h('div', { class: 'bprev' }, h('i', { class: 'c0' }), h('i', { class: 'c1' }), h('i', { class: 'c3' }), h('i', { class: 'c2' }));
  el.style.setProperty('--cell', b.cell);
  el.style.setProperty('--line', b.line);
  el.style.setProperty('--frame', b.frame);
  el.style.setProperty('--trim', b.trim);
  return el;
}

function dicePreview(d) {
  const die = createDie('div'); // a slowly turning 3D dice
  die.classList.add('show', 'preview');
  die.dataset.theme = d.id;
  die.removeAttribute('aria-label');
  return die;
}

async function buy(it, key) {
  const a = S.acct;
  if (a.coins < it.price) return toast(`You need ${fmtCoins(it.price - a.coins)} more coins — win games or collect the daily bonus`, 3200);
  if (!window.confirm(`Buy “${it.name}” for ${fmtCoins(it.price)} coins?`)) return;
  const res = await ask('shop:buy', { item: key });
  if (res.error) return toast(res.error);
  sfx.coin();
  toast(`${it.name} is yours! 🎉`);
}

async function use(key) {
  const res = await ask('shop:equip', { item: key });
  if (res.error) toast(res.error);
}

function card(type, it) {
  const a = S.acct;
  const key = `${type}:${it.id}`;
  const owned = it.price === 0 || a.owned.includes(key);
  const inUse = a[type] === it.id;
  const btn = inUse
    ? h('button', { class: 'mini used', disabled: true, text: 'In use ✓' })
    : owned
      ? h('button', { class: 'mini ok', text: 'Use', onclick: () => use(key) })
      : h('button', { class: `mini buy${a.coins < it.price ? ' poor' : ''}`, 'aria-label': `Buy for ${it.price} coins`, onclick: () => buy(it, key) }, coinIcon(), ` ${fmtCoins(it.price)}`);
  return h('div', { class: `shop-item${inUse ? ' on' : ''}`, 'data-item': key }, type === 'board' ? boardPreview(it) : dicePreview(it), h('strong', { text: it.name }), btn);
}

function paint() {
  const box = $('#shop-body');
  if (!box || !S.acct || !S.catalog) return;
  box.replaceChildren(
    h('div', { class: 'bal' }, 'You have ', h('b', null, coinIcon(), ` ${fmtCoins(S.acct.coins)}`)),
    h('h4', { text: 'Boards' }),
    h('div', { class: 'shop-grid' }, S.catalog.boards.map((b) => card('board', b))),
    h('h4', { text: 'Dice' }),
    h('div', { class: 'shop-grid' }, S.catalog.dice.map((d) => card('dice', d))),
    h('p', { class: 'hint', text: 'Coins are play-money. You earn them by playing and from the daily bonus — they cannot be bought with money or cashed out.' })
  );
}

export function openShop() {
  modal('Shop 🛍️', h('div', { class: 'opts', id: 'shop-body' }), { id: 'shop' });
  paint();
}

/** My account changed (bought something, earned coins): repaint. */
export function refresh() {
  applyTheme();
  if (modalOpen('shop')) paint();
}
