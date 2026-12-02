// Shared client state + tiny DOM helpers.
export const APP_NAME = 'Ludo Katte';
export const COLOR_NAMES = ['Red', 'Green', 'Yellow', 'Blue', 'Pink', 'Teal', 'Orange', 'Purple'];
/** Address of the game server, set in /config.js. Empty = the address this page came from. */
export const SERVER = String(window.LUDO_SERVER || '').replace(/\/+$/, '');

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * S.room is the latest snapshot from the server; S.me is my public player id.
 * S.acct is my saved account (coins, stats, themes), S.catalog what the shop and sticker
 * tray offer, S.auth which logins this server has switched on.
 */
export const S = { socket: null, me: null, room: null, rx: 0, acct: null, catalog: null, auth: null };

export const fmtCoins = (n) => Number(n || 0).toLocaleString('en-IN');
/** Our own gold coin, so it looks the same on every phone (the coin emoji is grey on iPhones). */
export const coinIcon = () => h('span', { class: 'coin', 'aria-hidden': 'true' });

/** The seat (colour) I sit in, in a room with friends. */
export function mySeat() {
  const r = S.room;
  return r ? r.seats.findIndex((s) => s && !s.bot && !s.local && s.id === S.me) : -1;
}

export const store = {
  get(key) {
    try {
      return JSON.parse(localStorage.getItem('ludo.' + key));
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem('ludo.' + key, JSON.stringify(value));
    } catch {
      /* private mode: carry on without saving */
    }
  },
};

/** h('div', { class: 'x', onclick: fn }, child, 'text') */
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

/**
 * A player's picture. `id` is the name of a file in /avatars — the server's catalog lists the ones
 * to choose from. Until a picture is known (or if it fails to load) the round stays plain.
 */
export function setAvatar(el, id) {
  const file = /^[\w-]+\.(svg|png|jpe?g|webp)$/i.test(id || '') ? id : '';
  if (el.dataset.avatar === file) return el; // already showing it: seats are redrawn on every move
  el.dataset.avatar = file;
  el.replaceChildren();
  if (file) el.append(h('img', { src: `/avatars/${file}`, alt: '', draggable: 'false', onerror: (e) => e.target.remove() }));
  return el;
}
export const avatar = (id, cls) => setAvatar(h('div', { class: cls ? `av ${cls}` : 'av' }), id);

let toastTimer;
export function toast(msg, ms = 2400) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), ms);
}

/** Does this device control the seat of that colour? (pass & play controls several) */
export function controls(color) {
  const seat = S.room && S.room.seats[color];
  return !!seat && !seat.bot && seat.id === S.me;
}

/** My own colour, or null when spectating / pass & play. */
export function myColor() {
  const r = S.room;
  if (!r || r.kind === 'local') return null;
  const i = r.seats.findIndex((s) => s && !s.bot && s.id === S.me);
  return i >= 0 ? i : null;
}

export function ask(event, payload = {}) {
  return new Promise((resolve) => {
    if (!S.socket || !S.socket.connected) return resolve({ error: 'No connection — trying to reconnect…' });
    S.socket.timeout(8000).emit(event, payload, (err, res) => resolve(err ? { error: 'Server is not responding' } : res || { ok: true }));
  });
}

export const fmtTime = (sec) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
