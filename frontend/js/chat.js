// Chat: text, emoji reactions, stickers, things thrown at a player, and voice messages.
// All free, all relayed by our own server.
import { $, $$, S, h, toast, store, fmtTime, ask, avatar, SERVER } from './state.js';
import { sfx } from './sound.js';

const QUICK = ['😂', '😍', '😎', '😭', '😡', '👏', '🔥', '🙏', '👍', '💔', '🎉', '😜', '🤣', '😱', '🥳', '😈'];
const PHRASES = ['Good luck! 🤞', 'Well played 👏', 'Nice move!', 'Hurry up ⏳', 'Oops 😅', 'Thanks 🙏', 'Revenge time 😈', 'So close!', 'One more game?'];
const EMOJIS = (
  '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 😘 😋 😜 🤪 🤗 🤔 🤫 😐 😏 😒 🙄 😬 😴 😷 🥵 🥶 🥳 😎 🤓 😕 😟 😮 😳 🥺 😢 😭 😱 😤 😡 🤬 😈 💀 💩 🤡 👻 👽 🤖 ' +
  '🙌 👏 👍 👎 👊 ✌️ 🤞 🤝 🙏 💪 ❤️ 💔 💯 💥 🔥 ⭐ 🎉 🎲 🏆 🥇 👑 💰 🍀 🌹 ☕ 🍕 🍰'
).split(' ');
const MAX_SEC = 30;
const MAX_BYTES = 780 * 1024;
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

let hooks = { anchor: () => null };
let open = false;
let unread = 0;
let scope = 'all'; // who gets what I send: 'all', 'team' (my team only) or 'direct' (one player only)
let target = null; // for 'direct': the seat of that player
let teamAllowed = false;
const dest = () => (scope === 'direct' ? { scope, to: target } : { scope });
let autoplay = store.get('autoplay') !== false;

/* ------------------------------------------------------------ playback */

const player = new Audio();
const blobUrls = new Map(); // message url -> object url
const queue = []; // voice messages waiting to auto-play
let nowPlaying = null; // { el }

function stopPlayback() {
  player.pause();
  if (nowPlaying && nowPlaying.el) nowPlaying.el.classList.remove('playing');
  nowPlaying = null;
}

async function play(m, el, silentErrors) {
  stopPlayback();
  nowPlaying = { el };
  const mine = nowPlaying;
  try {
    let url = blobUrls.get(m.url);
    if (!url) {
      const res = await fetch(SERVER + m.url); // the clip is kept on the game server
      if (!res.ok) throw new Error('expired');
      url = URL.createObjectURL(await res.blob());
      blobUrls.set(m.url, url);
    }
    if (nowPlaying !== mine) return; // the user tapped something else meanwhile
    player.src = url;
    if (el) el.classList.add('playing');
    await player.play();
  } catch (err) {
    if (nowPlaying !== mine) return;
    stopPlayback();
    if (err && err.message === 'expired' && el) el.classList.add('dead');
    if (!silentErrors) toast(err && err.message === 'expired' ? 'This voice message has expired' : 'Could not play this voice message');
    playNext();
  }
}

function playNext() {
  if (nowPlaying) return;
  const next = queue.shift();
  if (next) play(next.m, next.el, true);
}

player.addEventListener('ended', () => {
  stopPlayback();
  playNext();
});

/* ----------------------------------------------------------- recording */

let rec = null;

async function startRecording() {
  if (rec) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
    // Browsers only allow live recording on https:// (or localhost). Fall back to the phone's own recorder.
    toast('Opening your recorder — pick or record a clip to send');
    $('#voice-file').click();
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  } catch (err) {
    toast(err && err.name === 'NotAllowedError' ? 'Allow microphone access to send voice messages' : 'No microphone found');
    return;
  }
  // WebM/Opus first: it is what Chrome and Android record most reliably. Safari only offers MP4.
  // A format can claim support and still fail to encode, so fall through to the next one on error.
  const formats = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].filter((t) => MediaRecorder.isTypeSupported(t));
  formats.push(''); // last resort: let the browser choose
  const r = { mr: null, stream, chunks: [], t0: performance.now(), dur: 0, cancelled: false, failed: false, dest: dest() };
  rec = r;

  const begin = (i) => {
    let mr;
    try {
      mr = new MediaRecorder(stream, formats[i] ? { mimeType: formats[i], audioBitsPerSecond: 32000 } : undefined);
    } catch {
      return i + 1 < formats.length ? begin(i + 1) : false;
    }
    let broken = false;
    r.mr = mr;
    r.chunks = [];
    r.t0 = performance.now();
    mr.addEventListener('dataavailable', (e) => {
      if (e.data && e.data.size) r.chunks.push(e.data);
    });
    mr.addEventListener('error', () => {
      broken = true;
      if (r.stopping || i + 1 >= formats.length || !begin(i + 1)) {
        r.failed = true;
        finishRecording(r);
      }
    });
    mr.addEventListener('stop', () => {
      if (!broken && r.mr === mr) finishRecording(r);
    });
    mr.start();
    return true;
  };
  if (!begin(0)) {
    r.failed = true;
    finishRecording(r);
    return;
  }

  stopPlayback();
  $('#rec-time').textContent = '0:00';
  $('#rec').hidden = false;
  r.timer = setInterval(() => {
    const s = (performance.now() - r.t0) / 1000;
    $('#rec-time').textContent = fmtTime(s);
    $('#rec-fill').style.transform = `scaleX(${Math.min(1, s / MAX_SEC)})`;
    if (s >= MAX_SEC) stopRecording(false);
  }, 150);
}

function stopRecording(cancel) {
  const r = rec;
  if (!r || r.stopping) return;
  r.stopping = true;
  r.cancelled = cancel;
  r.dur = (performance.now() - r.t0) / 1000;
  clearInterval(r.timer);
  try {
    r.mr.stop();
  } catch {
    finishRecording(r);
  }
}

function finishRecording(r) {
  if (r.finished) return;
  r.finished = true;
  clearInterval(r.timer);
  r.stream.getTracks().forEach((t) => t.stop());
  if (rec === r) rec = null;
  $('#rec').hidden = true;
  $('#rec-fill').style.transform = 'scaleX(0)';
  if (r.cancelled) return;
  if (r.failed) return toast('Voice recording is not supported in this browser');
  if (r.dur < 0.6) return toast('Too short — tap the mic, speak, then tap Send');
  sendVoice(new Blob(r.chunks, { type: r.mr.mimeType || 'audio/webm' }), r.dur, r.dest);
}

async function sendVoice(blob, dur, to) {
  if (!blob.size) return toast('The recording was empty');
  if (blob.size > MAX_BYTES) return toast('That voice message is too long (30 seconds max)');
  const audio = await blob.arrayBuffer();
  const res = await ask('chat:send', { kind: 'voice', audio, mime: blob.type || 'audio/webm', dur: Math.round(dur * 10) / 10, ...to });
  if (res.error) toast(res.error);
}

function pickedFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!file.type.startsWith('audio/')) return toast('Please choose an audio recording');
  const probe = new Audio();
  const to = dest();
  const url = URL.createObjectURL(file);
  let done = false;
  const go = (dur) => {
    if (done) return;
    done = true;
    URL.revokeObjectURL(url);
    sendVoice(file, Number.isFinite(dur) ? Math.min(dur, MAX_SEC) : 0, to);
  };
  probe.addEventListener('loadedmetadata', () => go(probe.duration));
  probe.addEventListener('error', () => go(0));
  setTimeout(() => go(0), 1500);
  probe.src = url;
}

/* ------------------------------------------------------------ messages */

function bubble(anchor, text) {
  if (!anchor) return;
  let el = anchor.querySelector(':scope > .bubble');
  if (!el) {
    el = h('div', { class: 'bubble' });
    anchor.append(el);
  }
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('on'), 3800);
}

function floatEmoji(anchor, emoji) {
  const box = anchor
    ? anchor.getBoundingClientRect()
    : { left: innerWidth / 2 - 20, top: innerHeight - 150, width: 40, height: 40 };
  const el = h('div', { class: 'float', text: emoji });
  const y = box.top + box.height / 2;
  el.style.left = `${box.left + box.width / 2}px`;
  el.style.top = `${y}px`;
  el.style.setProperty('--dy', y < innerHeight / 2 ? '70px' : '-90px');
  $('#fx').append(el);
  el.addEventListener('animationend', () => el.remove());
}

/** A sticker: a big emoji with a caption, animated. Used in the tray, the chat and over the board. */
export function stickerEl(id) {
  const st = (S.catalog ? S.catalog.stickers : []).find((s) => s.id === id);
  if (!st) return h('div', { class: 'sticker', text: '❔' });
  return h('div', { class: `sticker a-${st.anim}` }, h('b', { text: st.emoji }), h('span', { text: st.text }));
}

function popSticker(anchor, id) {
  const box = anchor ? anchor.getBoundingClientRect() : { left: innerWidth / 2 - 40, top: innerHeight / 2, width: 80, height: 40 };
  const y = box.top + box.height / 2;
  const wrap = h('div', { class: 'sticker-pop' }, stickerEl(id));
  wrap.style.left = `${Math.min(innerWidth - 70, Math.max(70, box.left + box.width / 2))}px`;
  wrap.style.top = `${y + (y < innerHeight / 2 ? 78 : -78)}px`;
  $('#fx').append(wrap);
  setTimeout(() => wrap.remove(), 2600);
}

const middle = (el) => {
  if (!el) return null;
  const b = el.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
};

/** Something flies from one player's seat to another's and goes splat — or, for a sticker, opens up beside them. */
function fly(fromEl, toEl, emoji, sticker) {
  const a = middle(fromEl) || { x: innerWidth / 2, y: innerHeight - 110 };
  const b = middle(toEl) || { x: innerWidth / 2, y: 140 };
  const el = h('div', { class: 'thrown', text: emoji });
  el.style.left = `${a.x}px`;
  el.style.top = `${a.y}px`;
  $('#fx').append(el);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lift = -70 - Math.abs(dx) * 0.2;
  sfx.whoosh();
  const land = () => {
    el.remove();
    if (toEl) {
      toEl.classList.add('hit');
      setTimeout(() => toEl.classList.remove('hit'), 520);
    }
    if (sticker) {
      popSticker(toEl, sticker);
      sfx.pop();
      return;
    }
    const mark = h('div', { class: 'splat', text: emoji });
    mark.style.left = `${b.x}px`;
    mark.style.top = `${b.y}px`;
    $('#fx').append(mark);
    mark.addEventListener('animationend', () => mark.remove());
    sfx.splat();
  };
  if (!el.animate) return land();
  const flight = el.animate(
    [
      { transform: 'translate(-50%, -50%) scale(0.5) rotate(0deg)' },
      { transform: `translate(calc(-50% + ${dx / 2}px), calc(-50% + ${dy / 2 + lift}px)) scale(1.6) rotate(220deg)` },
      { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1) rotate(430deg)` },
    ],
    { duration: 680, easing: 'cubic-bezier(0.35, 0, 0.75, 1)', fill: 'forwards' }
  );
  flight.onfinish = land;
  flight.oncancel = land;
}

/** Throw something at the player sitting in `seat`. */
export async function throwAt(seat, emoji) {
  const res = await ask('chat:send', { kind: 'throw', to: seat, text: emoji });
  if (res.error) toast(res.error);
}

/** Send a sticker at one particular player: it flies to their seat and opens up beside them. */
export async function stickerAt(seat, id) {
  const res = await ask('chat:send', { kind: 'throw', to: seat, sticker: id });
  if (res.error) toast(res.error);
}

function voiceButton(m) {
  const btn = h(
    'button',
    { class: 'voice', type: 'button', 'aria-label': 'Play voice message' },
    h('span', { class: 'play' }),
    h('span', { class: 'wave' }, ...Array.from({ length: 14 }, (_, i) => h('i', { style: `height:${30 + ((m.id * 7 + i * 13) % 60)}%` }))),
    h('span', { class: 'dur', text: m.dur ? fmtTime(m.dur) : '🎤' })
  );
  btn.addEventListener('click', () => {
    queue.length = 0;
    if (nowPlaying && nowPlaying.el === btn) stopPlayback();
    else play(m, btn, false);
  });
  return btn;
}

function messageEl(m) {
  if (m.kind === 'sys') return { row: h('div', { class: 'msg sys', text: m.text }) };
  const mine = m.from === S.me;
  const voice = m.kind === 'voice' ? voiceButton(m) : null;
  const label = mine
    ? m.scope === 'team'
      ? 'to my team'
      : m.scope === 'direct'
        ? `🔒 only to ${m.toName}`
        : ''
    : m.name + (m.scope === 'team' ? ' · team only' : m.scope === 'direct' ? ' · 🔒 only to you' : '');
  const row = h(
    'div',
    { class: `msg c${m.seat}${mine ? ' mine' : ''}${m.scope === 'direct' ? ' direct' : ''}` },
    !mine && avatar(m.avatar, 'sm'),
    m.kind === 'sticker'
      ? h('div', { class: 'bub plain' }, label && h('div', { class: 'who', text: label }), stickerEl(m.sticker))
      : h('div', { class: 'bub' }, label && h('div', { class: 'who', text: label }), voice || h('div', { class: 'txt', text: m.text }))
  );
  return { row, voice };
}

function setUnread(n) {
  unread = n;
  const badge = $('#unread');
  badge.hidden = n === 0;
  badge.textContent = n > 9 ? '9+' : String(n);
}

/** A message arrived (or is being replayed from history). */
export function receive(m, fromHistory = false) {
  const mine = m.from === S.me;
  if (m.kind === 'react') {
    floatEmoji(hooks.anchor(m.seat), m.text);
    if (!mine) sfx.pop();
    return;
  }
  if (m.kind === 'throw') {
    const st = m.sticker && S.catalog ? S.catalog.stickers.find((s) => s.id === m.sticker) : null;
    fly(hooks.anchor(m.seat), hooks.anchor(m.to), st ? st.emoji : m.text, st ? m.sticker : null);
    return;
  }
  const list = $('#msgs');
  const { row, voice } = messageEl(m);
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  list.append(row);
  $('#msgs-empty').hidden = true;
  if (atBottom || mine || fromHistory) list.scrollTop = list.scrollHeight;
  if (fromHistory || m.kind === 'sys') return;

  if (!mine) {
    sfx.pop();
    if (!open) setUnread(unread + 1);
  }
  if (m.kind === 'sticker') popSticker(hooks.anchor(m.seat), m.sticker);
  else bubble(hooks.anchor(m.seat), (m.scope === 'direct' ? '🔒 ' : '') + (m.kind === 'voice' ? `🎤 Voice message${m.dur ? ' ' + fmtTime(m.dur) : ''}` : m.text));
  if (m.kind === 'voice' && !mine && autoplay && !rec) {
    queue.push({ m, el: voice });
    playNext();
  }
}

export function loadHistory(list) {
  $('#msgs').replaceChildren();
  $('#msgs-empty').hidden = list.length > 0;
  list.forEach((m) => receive(m, true));
}

/** Entering a different room: forget the old conversation. */
export function reset() {
  queue.length = 0;
  stopPlayback();
  if (rec) stopRecording(true);
  $('#msgs').replaceChildren();
  $('#msgs-empty').hidden = false;
  setUnread(0);
  setOpen(false);
  setScope('all');
}

/** Show the chat bar only in games with friends; team-only chat only in team games. */
export function setContext({ visible, team }) {
  $('#dock').hidden = !visible;
  document.body.classList.toggle('has-dock', visible);
  if (!visible) {
    setOpen(false);
    if (rec) stopRecording(true);
  }
  teamAllowed = !!team;
  renderTargets();
}

/** The "To" row: everyone, my team, or one particular player — and what the message box says about it. */
function renderTargets() {
  const r = S.room;
  const others = r ? r.seats.map((s, c) => ({ s, c })).filter(({ s }) => s && !s.bot && s.id && s.id !== S.me) : [];
  if (scope === 'direct' && !others.some((o) => o.c === target)) scope = 'all'; // that player has left
  if (scope === 'team' && !teamAllowed) scope = 'all';
  if (scope !== 'direct') target = null;
  const chip = (cls, on, pick, ...label) => h('button', { type: 'button', class: `to ${cls}${on ? ' on' : ''}`, 'aria-pressed': on ? 'true' : 'false', onclick: pick }, label);
  const row = $('#to-row');
  row.hidden = !others.length; // nobody else here yet: nothing to choose
  const chips = [h('span', { class: 'to-label', text: 'To' }), chip('plain', scope === 'all', () => setScope('all'), 'Everyone')];
  if (teamAllowed) chips.push(chip('plain', scope === 'team', () => setScope('team'), 'My team'));
  for (const { s, c } of others) chips.push(chip(`c${c}`, scope === 'direct' && target === c, () => setScope('direct', c), avatar(s.avatar, 'sm'), h('span', { text: s.name })));
  row.replaceChildren(...chips);
  const one = scope === 'direct' && r ? r.seats[target] : null;
  $('#msg').placeholder = one ? `Message ${one.name} only` : scope === 'team' ? 'Message your team only' : 'Type a message';
  $('#to-emoji').hidden = !one;
  if (one) $('#to-note').textContent = `🔒 Only ${one.name} sees what you send now — messages, emoji, stickers and voice.`;
}

function setScope(s, seat = null) {
  scope = s;
  target = s === 'direct' ? seat : null;
  renderTargets();
}

/** Open the chat set up to write to one particular player (from that player's card). */
export function openTo(seat) {
  setOpen(true);
  setScope('direct', seat);
  $('#msg').focus();
}

function setOpen(v) {
  open = v;
  $('#sheet').hidden = !v;
  if (v) {
    setUnread(0);
    const list = $('#msgs');
    list.scrollTop = list.scrollHeight;
  } else {
    $('#picker').hidden = true;
    $('#msg').blur();
    if (scope === 'direct') setScope('all'); // writing to one player is chosen afresh each time
  }
}

/** Fill the sticker tray once the server has told us which stickers exist. */
export function setCatalog() {
  const trays = { fun: $('#sticker-grid'), tulu: $('#tulu-grid') };
  for (const el of Object.values(trays)) el.replaceChildren();
  for (const st of S.catalog ? S.catalog.stickers : []) {
    const tray = trays[st.pack] || trays.fun;
    const label = st.en ? `${st.text} — ${st.en}` : st.text;
    const btn = h('button', { type: 'button', title: st.en || null, 'aria-label': `Send sticker: ${label}` }, stickerEl(st.id));
    btn.addEventListener('click', async () => {
      const res = await ask('chat:send', { kind: 'sticker', sticker: st.id, ...dest() });
      if (res.error) toast(res.error);
      else $('#picker').hidden = true;
    });
    tray.append(btn);
  }
}

async function sendText(text) {
  const clean = text.trim();
  if (!clean) return false;
  const res = await ask('chat:send', { kind: 'text', text: clean, ...dest() });
  if (res.error) {
    toast(res.error);
    return false;
  }
  return true;
}

export function init(options) {
  hooks = options;

  const quick = $('#quick');
  for (const e of QUICK) {
    quick.append(h('button', { type: 'button', text: e, 'aria-label': `Send ${e}`, onclick: () => ask('chat:send', { kind: 'react', text: e }) }));
  }
  // the same emoji, for the one player picked in the "To" row
  const toEmoji = $('#to-emoji');
  toEmoji.append(h('p', { class: 'to-note', id: 'to-note' }));
  const strip = h('div', { class: 'to-strip' });
  for (const e of QUICK) {
    strip.append(
      h('button', {
        type: 'button',
        text: e,
        'aria-label': `Send ${e} to this player only`,
        onclick: async () => {
          const res = await ask('chat:send', { kind: 'react', text: e, ...dest() });
          if (res.error) toast(res.error);
        },
      })
    );
  }
  toEmoji.append(strip);
  const phrases = $('#phrases');
  for (const p of PHRASES) phrases.append(h('button', { type: 'button', text: p, onclick: () => sendText(p) }));

  const input = $('#msg');
  const grid = $('#emoji-grid');
  for (const e of EMOJIS) {
    grid.append(
      h('button', {
        type: 'button',
        text: e,
        onclick: () => {
          const at = input.selectionStart == null ? input.value.length : input.selectionStart;
          input.value = input.value.slice(0, at) + e + input.value.slice(input.selectionEnd == null ? at : input.selectionEnd);
          const pos = at + e.length;
          input.setSelectionRange(pos, pos);
        },
      })
    );
  }
  const picker = $('#picker');
  $('#emoji-toggle').addEventListener('click', () => (picker.hidden = !picker.hidden));
  $$('#picker-tabs button').forEach((b) =>
    b.addEventListener('click', () => {
      $$('#picker-tabs button').forEach((x) => x.classList.toggle('on', x === b));
      $('#sticker-grid').hidden = b.dataset.tab !== 'stickers';
      $('#tulu-grid').hidden = b.dataset.tab !== 'tulu';
      grid.hidden = b.dataset.tab !== 'emoji';
    })
  );

  $('#composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value;
    if (!text.trim()) return;
    input.value = '';
    if (!(await sendText(text))) input.value = text;
  });

  $('#dock-chat').addEventListener('click', () => setOpen(true));
  $('#sheet-close').addEventListener('click', () => setOpen(false));
  $('#dock-mic').addEventListener('click', startRecording);
  $('#sheet-mic').addEventListener('click', startRecording);
  $('#rec-cancel').addEventListener('click', () => stopRecording(true));
  $('#rec-send').addEventListener('click', () => stopRecording(false));
  $('#voice-file').addEventListener('change', pickedFile);

  const auto = $('#autoplay');
  auto.checked = autoplay;
  auto.addEventListener('change', () => {
    autoplay = auto.checked;
    store.set('autoplay', autoplay);
    if (!autoplay) queue.length = 0;
  });

  // phones only allow audio to start after a tap: prime the player on the first one
  document.addEventListener(
    'pointerdown',
    () => {
      if (nowPlaying) return;
      player.src = SILENCE;
      player.play().then(() => !nowPlaying && player.pause()).catch(() => {});
    },
    { once: true }
  );
}
