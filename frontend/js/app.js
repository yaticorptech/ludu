// Ludo Katte — screens, lobby and the game table.
import { $, $$, S, h, toast, sleep, store, clamp, controls, myColor, ask, fmtCoins, coinIcon, avatar, setAvatar, COLOR_NAMES, APP_NAME, SERVER } from './state.js';
import { modal, closeModal, option } from './ui.js';
import * as board from './board.js';
import { seatRows } from './geometry.js';
import * as chat from './chat.js';
import * as talk from './talk.js';
import * as account from './account.js';
import * as friends from './friends.js';
import * as shop from './shop.js';
import * as dice from './dice.js';
import * as sound from './sound.js';
import * as installer from './install.js';
import { sfx, buzz, isMuted, setMuted, unlockAudio } from './sound.js';

const medal = (place) => ['🥇', '🥈', '🥉'][place] || `${place + 1}th`; // place 0 = the winner
const TURN_GLOW = ['#dc2228', '#12964a', '#f6b500', '#1c6fe8', '#ec5fa9', '#17b6c9', '#ff7d33', '#8e5bd9']; // light behind the board, by player colour

/* ------------------------------------------------------------- profile */

let profile = store.get('profile');
if (!profile || !profile.name) {
  profile = { name: `Guest${1000 + Math.floor(Math.random() * 9000)}`, avatar: '' }; // the server picks a first picture
  store.set('profile', profile);
}
let token = store.get('token');
if (!token) {
  token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
  store.set('token', token);
}

function showProfile() {
  $('#name').value = profile.name;
  setAvatar($('#av-btn'), profile.avatar);
}

function saveProfile() {
  const typed = $('#name').value.replace(/\s+/g, ' ').trim().slice(0, 16);
  const changed = (typed && typed !== profile.name) || (S.acct && S.acct.avatar !== profile.avatar);
  if (typed) profile.name = typed;
  showProfile();
  store.set('profile', profile);
  if (changed && S.socket && S.socket.connected) S.socket.emit('profile', profile);
}

function showRules() {
  const rules = [
    ['🎲', 'Roll a 6 to bring a token out of your yard.'],
    ['🔁', 'A 6, a capture, or reaching home gives you another roll. Three 6s in a row and the turn is lost.'],
    ['💥', "Land on a rival's token to send it back to its yard."],
    ['⭐', 'Tokens on star squares and coloured start squares are safe.'],
    ['🏠', 'You need the exact number to enter home. First to get all 4 tokens home wins.'],
    ['🤝', 'Team 2 v 2: partners sit opposite each other and cannot capture one another. Once your tokens are home, your rolls move your partner’s tokens. Both partners must finish to win.'],
    ['💬', 'Chat is free: text, emoji, stickers and voice messages. Tap 📞 to talk live. Tap a player to throw something at them or add them as a friend.'],
    ['💰', 'Coins are play-money: win games and collect the daily bonus, then spend them on boards and dice in the shop.'],
  ];
  modal('How to play', h('div', { class: 'rules' }, rules.map(([e, t]) => h('p', null, h('b', { text: e }), h('span', { text: t })))));
}

function pickAvatar() {
  if (!S.catalog) return toast('Connecting… try again in a moment');
  const grid = h(
    'div',
    { class: 'av-grid' },
    S.catalog.avatars.map((a, i) =>
      setAvatar(
        h('button', {
          class: a === profile.avatar ? 'on' : '',
          'aria-label': `Avatar ${i + 1}`,
          onclick: () => {
            profile.avatar = a;
            saveProfile();
            closeModal();
          },
        }),
        a
      )
    )
  );
  modal('Choose your avatar', grid);
}

/* ---------------------------------------------------------------- home */

async function createRoom(opts) {
  saveProfile();
  closeModal();
  const res = await ask('room:create', opts);
  if (res.error) toast(res.error);
  if (res.login) account.gate();
}

async function joinRoom(code) {
  saveProfile();
  const res = await ask('room:join', { code });
  if (res.error) toast(res.error);
  else closeModal();
  if (res.login) account.gate();
  return res;
}

const homeActions = {
  friends() {
    modal(
      'Play with friends',
      h(
        'div',
        { class: 'opts' },
        option('🎯', 'Classic', 'Every player for themselves · 2 to 8 players', () => createRoom({ kind: 'friends', mode: 'classic' })),
        option('🤝', 'Team 2 v 2', 'You and a partner against two rivals', () => createRoom({ kind: 'friends', mode: 'team' })),
        h('p', { class: 'hint', text: 'You get a room code to share. Chat, stickers, voice messages and live talk are free inside the room.' })
      )
    );
  },
  join() {
    const input = h('input', { class: 'code-in', maxlength: 4, placeholder: 'CODE', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', inputmode: 'text' });
    const go = () => {
      const code = input.value.trim().toUpperCase();
      if (code.length < 4) return toast('Enter the 4-letter room code');
      joinRoom(code);
    };
    input.addEventListener('input', () => (input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '')));
    input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
    modal('Join a room', h('div', { class: 'opts' }, h('p', { class: 'hint', text: 'Ask your friend for their room code.' }), input, h('button', { class: 'btn primary big', text: 'Join', onclick: go })));
    input.focus();
  },
  bots() {
    modal(
      'Play vs computer',
      h(
        'div',
        { class: 'opts' },
        option('1️⃣', '1 opponent', 'Quick head-to-head', () => createRoom({ kind: 'bots', players: 2 })),
        option('2️⃣', '2 opponents', 'Three-player game', () => createRoom({ kind: 'bots', players: 3 })),
        option('3️⃣', '3 opponents', 'Full board', () => createRoom({ kind: 'bots', players: 4 })),
        option('🤝', 'Team 2 v 2', 'You + a computer partner vs two computers', () => createRoom({ kind: 'bots', mode: 'team' }))
      )
    );
  },
  local() {
    modal(
      'Pass & play',
      h(
        'div',
        { class: 'opts' },
        option('2️⃣', '2 players', 'Red vs Yellow', () => createRoom({ kind: 'local', players: 2 })),
        option('3️⃣', '3 players', 'Red, Green and Yellow', () => createRoom({ kind: 'local', players: 3 })),
        option('4️⃣', '4 players', 'Everyone for themselves', () => createRoom({ kind: 'local', players: 4 })),
        option('🤝', 'Team 2 v 2', 'Red + Yellow vs Green + Blue', () => createRoom({ kind: 'local', mode: 'team' })),
        h('p', { class: 'hint', text: 'One phone, passed around the table.' })
      )
    );
  },
  'friends-list': () => friends.openFriends(),
  leaderboard: () => account.openLeaderboard(friends.openFriends),
  shop: () => shop.openShop(),
};

/* --------------------------------------------------------------- lobby */

const inviteLink = () => `${location.origin}/?room=${S.room.code}`;
const inviteText = () => `Join my Ludo game on ${APP_NAME}! Room code ${S.room.code}`;
const onCall = (id) => !!(S.room && S.room.talk && id && S.room.talk.some((t) => t.id === id));

function lobbySeat(c) {
  const r = S.room;
  const s = r.seats[c];
  const host = r.hostId === S.me;
  const card = h('div', { class: `lseat c${c} ${s ? 'full' : 'empty'}`, 'data-color': c });
  if (r.mode === 'team') card.append(h('span', { class: 'tag', text: c % 2 === 0 ? 'Team A' : 'Team B' }));
  if (s) {
    const me = s.id === S.me;
    const status = s.bot ? 'Computer' : !s.connected ? 'Offline' : s.id === r.hostId ? '👑 Host' : 'Ready';
    card.append(avatar(s.avatar), h('div', { class: 'nm', text: s.name + (me ? ' (you)' : '') }), h('div', { class: 'st', text: status + (onCall(s.id) ? ' · 🎙️' : '') }));
    card.addEventListener('click', () => friends.openCard(c));
    if (host && !me) {
      card.append(
        h('button', {
          class: 'x',
          text: '✕',
          'aria-label': `Remove ${s.name}`,
          onclick: async (e) => {
            e.stopPropagation();
            const res = await ask(s.bot ? 'room:bot' : 'room:kick', { seat: c, on: false });
            if (res.error) toast(res.error);
          },
        })
      );
    }
  } else {
    card.append(
      h('div', { class: 'av ghost', text: '+' }),
      h('div', { class: 'nm', text: COLOR_NAMES[c] }),
      h(
        'div',
        { class: 'acts' },
        h('button', { class: 'mini', text: r.size > 4 ? 'Sit' : 'Sit here', 'aria-label': `Sit on ${COLOR_NAMES[c]}`, onclick: () => ask('room:seat', { seat: c }) }),
        host && h('button', { class: 'mini alt', text: r.size > 4 ? '+ CPU' : '+ Computer', 'aria-label': `Add a computer player on ${COLOR_NAMES[c]}`, onclick: () => ask('room:bot', { seat: c, on: true }) })
      )
    );
  }
  return card;
}

function renderLobby() {
  const r = S.room;
  const host = r.hostId === S.me;
  const n = r.seats.filter(Boolean).length;
  $('#lb-code').textContent = r.code;
  $$('#lb-mode button').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === r.mode);
    b.disabled = !host;
  });
  $$('#lb-size button').forEach((b) => {
    const size = Number(b.dataset.size);
    b.classList.toggle('on', size === r.size);
    b.disabled = !host || (r.mode === 'team' && size > 4);
  });
  $('#lb-hint').textContent =
    r.mode === 'team'
      ? 'Team A (Red + Yellow) plays Team B (Green + Blue). Tap an empty seat to switch teams.'
      : 'Every player for themselves. 2 to 8 players — the table grows when more friends join.';
  // drawn like the board, clockwise: the first half of the seats on top, the rest back along the bottom
  const order = r.seats.map((_, c) => (c < r.size / 2 ? c : r.size + r.size / 2 - 1 - c));
  $('#lb-seats').className = `lseats s${r.size}`;
  $('#lb-seats').replaceChildren(...order.map(lobbySeat));

  const ready = r.mode === 'team' ? n === 4 : n >= 2;
  const start = $('#lb-start');
  start.hidden = !host;
  start.disabled = !ready;
  $('#lb-wait').textContent = host
    ? ready
      ? ''
      : r.mode === 'team'
        ? 'Team games need 4 players — invite friends or add computer players.'
        : 'Waiting for at least one more player…'
    : 'Waiting for the host to start the game…';
}

/* ---------------------------------------------------------------- game */

const panels = []; // panels[colour] -> { el, av, nm, st, dice, bar, mic }
let gameKey = null;
let overShown = null;
let lastAlert = '';
let rollSent = false;
let reward = null; // coins earned in the game that just ended

/** One player's place beside the board: avatar, name, what they are doing, and the dice when it is their turn. */
function seatPanel(el, c) {
  const P = { el, av: h('div', { class: 'av' }), nm: h('div', { class: 'nm' }), st: h('div', { class: 'st' }), dice: dice.createDie(), bar: h('i'), mic: h('span', { class: 'mic', hidden: true }) };
  el.className = `seat c${c}`;
  el.append(P.av, h('div', { class: 'meta' }, P.nm, P.st), P.dice, h('div', { class: 'tbar' }, P.bar), P.mic);
  P.dice.addEventListener('click', (e) => {
    e.stopPropagation();
    tryRoll(c);
  });
  el.onclick = () => friends.openCard(c);
  return P;
}

function setupGame() {
  const r = S.room;
  const n = r.seats.length; // 4, 6 or 8 places around the board
  const mine = myColor();
  const viewColor = mine == null ? n - 1 : mine;
  const scr = $('#scr-game');
  scr.classList.toggle('t6', n === 6);
  scr.classList.toggle('t8', n === 8);
  $('.table').style.setProperty('--rows', n / 2);
  panels.length = 0;
  // my own seat is bottom-left; the others follow clockwise, up the left side and down the right
  const above = [];
  const below = [];
  seatRows(n).forEach((row, i) => {
    const pair = row.seats.map((k, side) => {
      const c = (viewColor + k) % n;
      const el = h('div', { class: 'seat empty', 'data-pos': `${row.where[0]}${side ? 'r' : 'l'}`, style: `grid-area: ${i + 1} / ${side ? 3 : 1}` });
      if (r.seats[c] && r.game.players[c]) panels[c] = seatPanel(el, c);
      return el;
    });
    (row.where === 'top' ? above : below).push(h('div', { class: 'prow' }, pair));
  });
  $('#seats-top').replaceChildren(...above);
  $('#seats-bot').replaceChildren(...below);
  shop.applyTheme();
  board.setup(r.game, viewColor);
  closeModal();
  lastAlert = '';
  lastTick = 0;
  if (r.game.turnNo === 0 && !r.game.over) sfx.start();
  if (reward && (reward.code !== r.code || reward.gameNo !== r.gameNo)) reward = null;
}

async function tryRoll(color) {
  const r = S.room;
  if (!r || r.status !== 'playing' || rollSent) return;
  const g = r.game;
  if (g.turn !== color || g.phase !== 'roll' || !controls(color)) return;
  rollSent = true;
  panels[color].dice.classList.remove('ready'); // it has been picked up: stop inviting another tap
  dice.spin(panels[color].dice); // and it spins straight away, while the server rolls
  sfx.roll();
  const res = await ask('game:roll');
  if (res.error) {
    rollSent = false;
    panels[color].dice.classList.remove('spinning');
    renderGame();
  }
}

async function pickToken(t) {
  const r = S.room;
  if (!r || r.status !== 'playing') return;
  const g = r.game;
  if (g.phase !== 'move' || !controls(g.turn) || !g.movable.includes(t)) return;
  board.setMovable(null);
  const res = await ask('game:move', { token: t });
  if (res.error) renderGame();
}

function note(color, text) {
  const P = panels[color];
  if (!P) return;
  let el = P.el.querySelector(':scope > .bubble');
  if (!el) {
    el = h('div', { class: 'bubble' });
    P.el.append(el);
  }
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('on'), 1800);
}

/** The dice rolls where it sits, beside the player on turn, and shows the number. */
async function showRoll(color, value, fast) {
  const P = panels[color];
  if (!P) return;
  for (const Q of panels) if (Q && Q !== P) Q.dice.classList.remove('show');
  P.dice.classList.add('show');
  P.dice.classList.remove('ready', 'wait', 'six');
  if (!fast) {
    if (!P.dice.classList.contains('spinning')) sfx.roll(); // my own tap already started the rattle
    if (controls(color)) buzz(18);
  }
  await dice.rollDie(P.dice, value, {
    fast,
    onLand: () => {
      if (fast || value !== 6) return;
      P.dice.classList.add('six');
      sfx.six();
    },
  });
}

async function playEvent(ev, fast) {
  switch (ev.type) {
    case 'roll':
      await showRoll(ev.color, ev.dice, fast);
      break;
    case 'move':
      await board.animateMove(ev, fast);
      if (!fast && ev.captures.length) note(ev.by, '💥 Captured!');
      break;
    case 'nomove':
      if (!fast) {
        note(ev.color, 'No move');
        sfx.nomove();
        await sleep(600);
      }
      break;
    case 'void':
      if (!fast) {
        note(ev.color, 'Three 6s — turn lost');
        sfx.skip();
        await sleep(650);
      }
      break;
    case 'finish':
      if (!fast) {
        note(ev.color, '🏁 All home!');
        await sleep(550);
      }
      break;
    case 'turn':
      setActive(ev.color);
      break;
    default:
      break;
  }
}

function setActive(color) {
  panels.forEach((P, c) => {
    if (!P) return;
    P.el.classList.toggle('active', c === color);
    if (c !== color) P.dice.classList.remove('show', 'ready', 'wait', 'six');
  });
  board.setActive(color);
  if (color != null) $('#scr-game').style.setProperty('--turn', TURN_GLOW[color]);
}

function statusText(c) {
  const r = S.room;
  const g = r.game;
  const s = r.seats[c];
  const pl = g.players[c];
  const mine = controls(c);
  const active = !g.over && g.turn === c;
  if (!g.teamMode && pl.rank && (g.over || pl.tokens.every((t) => t === g.home))) return `${medal(pl.rank - 1)} place`;
  if (g.over && g.teamMode) return c % 2 === g.winnerTeam ? '🏆 Winner' : '';
  if (active) {
    if (mine) return g.phase === 'roll' ? (r.kind === 'local' ? 'Tap dice' : 'Your turn') : 'Move!';
    return g.phase === 'roll' ? 'Rolling…' : 'Moving…';
  }
  if (!s.bot && !s.local && !s.connected) return 'Offline';
  if (s.away) return 'Auto-play';
  if (g.teamMode) {
    const team = c % 2 === 0 ? 'Team A' : 'Team B';
    const me = myColor();
    if (me == null) return team;
    return c === me ? `You · ${team}` : c % 2 === me % 2 ? `Partner · ${team}` : team;
  }
  if (s.bot) return 'Computer';
  return mine && r.kind !== 'local' ? 'You' : '';
}

/** Who is on the live call, who is muted, who is speaking right now. */
function renderTalk() {
  const r = S.room;
  if (!r) return;
  const call = new Map((r.talk || []).map((t) => [t.id, t]));
  panels.forEach((P, c) => {
    if (!P) return;
    const s = r.seats[c];
    const t = s && !s.bot && s.id ? call.get(s.id) : null;
    P.mic.hidden = !t;
    if (t) P.mic.textContent = t.muted ? '🔇' : '🎙️';
    P.el.classList.toggle('speaking', !!t && !t.muted && talk.isSpeaking(s.id));
  });
}

function renderGame() {
  const r = S.room;
  const g = r && r.game;
  if (!g) return;
  rollSent = false;
  $('#g-sub').textContent = r.kind === 'friends' ? (r.mode === 'team' ? 'TEAM 2 v 2 · ROOM' : 'ROOM') : r.mode === 'team' ? 'TEAM 2 v 2' : 'CLASSIC';
  $('#g-code').textContent = r.kind === 'friends' ? r.code : r.kind === 'bots' ? 'vs Computer' : 'Pass & Play';

  for (let c = 0; c < r.seats.length; c++) {
    const P = panels[c];
    const s = r.seats[c];
    if (!P || !s) continue;
    const active = !g.over && g.turn === c;
    const mine = controls(c);
    P.el.classList.toggle('active', active);
    P.el.classList.toggle('mine', mine && r.kind !== 'local');
    P.el.classList.toggle('off', !s.bot && !s.connected);
    P.el.classList.toggle('tappable', r.kind !== 'local'); // tap a player to send them an emoji or sticker
    setAvatar(P.av, s.avatar);
    P.nm.textContent = s.name;
    P.st.textContent = statusText(c);
    P.dice.dataset.theme = s.dice || 'classic';
    P.dice.classList.toggle('show', active);
    P.dice.classList.toggle('ready', active && mine && g.phase === 'roll');
    P.dice.classList.toggle('wait', active && !mine && g.phase === 'roll');
    if (!active || g.phase !== 'move' || g.dice !== 6) P.dice.classList.remove('six');
    if (active) {
      const shown = g.phase === 'move' ? g.dice : 0;
      if (Number(P.dice.dataset.v) !== shown) dice.setFace(P.dice, shown);
    }
  }

  board.sync(g);
  board.setActive(g.over ? null : g.turn);
  if (!g.over) $('#scr-game').style.setProperty('--turn', TURN_GLOW[g.turn]);
  const myMove = !g.over && g.phase === 'move' && controls(g.turn);
  board.setMovable(myMove ? g.moveColor : null, g.movable, g.dice);

  const mineNow = !g.over && controls(g.turn);
  const key = `${gameKey}:${g.turnNo}:${g.turn}:${g.phase}`;
  if (mineNow && g.phase === 'roll' && key !== lastAlert && r.kind !== 'local') {
    sfx.turn();
    buzz(50);
  }
  lastAlert = key;

  const me = myColor();
  $('#g-away').hidden = !(me != null && r.seats[me].away && r.status === 'playing');

  renderTalk();
  if (g.over && overShown !== gameKey) {
    overShown = gameKey;
    showGameOver(true);
  }
  tick();
}

let lastTick = 0; // which second of the countdown we last ticked for

function tick() {
  const r = S.room;
  const g = r && r.game;
  panels.forEach((P, c) => {
    if (!P) return;
    let f = 0;
    if (g && r.status === 'playing' && g.turn === c && r.turnEndsIn != null && r.turnTotal) {
      const left = r.turnEndsIn - (performance.now() - S.rx);
      f = clamp(left / r.turnTotal, 0, 1);
      // my clock is running out: tick for each of the last five seconds
      const sec = Math.ceil(left / 1000);
      if (controls(c) && sec >= 1 && sec <= 5 && sec !== lastTick && !document.hidden) {
        lastTick = sec;
        sfx.tick();
      }
      if (sec > 5) lastTick = 0;
    }
    P.bar.style.transform = `scaleX(${f})`;
    P.bar.classList.toggle('low', f > 0 && f < 0.25);
  });
}
setInterval(tick, 200);

function confetti() {
  const fx = $('#fx');
  const colors = ['#e5484d', '#2fb170', '#f2b01e', '#3d7df6', '#ffffff'];
  for (let i = 0; i < 60; i++) {
    const p = h('i', { class: 'confetti' });
    p.style.left = `${Math.random() * 100}%`;
    p.style.background = colors[i % colors.length];
    p.style.animationDelay = `${Math.random() * 0.8}s`;
    p.style.animationDuration = `${2.2 + Math.random() * 1.6}s`;
    fx.append(p);
    p.addEventListener('animationend', () => p.remove());
  }
}

function rewardBox() {
  const r = S.room;
  if (!reward || reward.code !== r.code || reward.gameNo !== r.gameNo) return null;
  return h(
    'div',
    { class: 'earned', id: 'earned' },
    h('div', { class: 'earned-top' }, h('span', { text: 'You earned' }), h('b', null, `+${fmtCoins(reward.earned)} `, coinIcon())),
    h('small', { text: reward.lines.map((l) => `${l.label} +${l.coins}`).join(' · ') + (reward.ranked ? '' : ' · not ranked') })
  );
}

function showGameOver(celebrate = false) {
  const r = S.room;
  const g = r.game;
  const host = r.hostId === S.me;
  const name = (c) => r.seats[c].name;
  let title;
  const rows = [];
  if (g.teamMode) {
    const win = g.order.filter((c) => c % 2 === g.winnerTeam);
    const lose = g.order.filter((c) => c % 2 !== g.winnerTeam);
    title = controls(win[0]) || controls(win[1]) ? (r.kind === 'local' ? 'Game over' : 'Your team wins! 🎉') : 'Game over';
    rows.push(h('div', { class: 'rank win' }, h('b', { text: '🏆' }), h('span', { text: `${name(win[0])} & ${name(win[1])}` }), h('em', { text: 'Winners' })));
    rows.push(h('div', { class: 'rank' }, h('b', { text: '🥈' }), h('span', { text: `${name(lose[0])} & ${name(lose[1])}` }), h('em', { text: 'Runners-up' })));
  } else {
    title = controls(g.ranks[0]) && r.kind !== 'local' ? 'You win! 🎉' : `${name(g.ranks[0])} wins!`;
    g.ranks.forEach((c, i) => {
      const caps = g.players[c].captures;
      rows.push(h('div', { class: `rank c${c}${i === 0 ? ' win' : ''}` }, h('b', { text: medal(i) }), avatar(r.seats[c].avatar, 'sm'), h('span', { text: name(c) }), h('em', { text: `${caps} capture${caps === 1 ? '' : 's'}` })));
    });
  }
  const body = h(
    'div',
    { class: 'over' },
    rows,
    rewardBox(),
    host ? h('button', { class: 'btn primary big', text: r.kind === 'friends' ? 'Play again' : 'New game', onclick: () => ask('room:again') }) : h('p', { class: 'hint', text: 'The host can start another game.' }),
    h('button', { class: 'btn ghost', text: 'Exit to home', onclick: () => leaveRoom(false) })
  );
  modal(title, body, { id: 'over' });
  if (celebrate) {
    const winners = g.teamMode ? g.order.filter((c) => c % 2 === g.winnerTeam) : [g.ranks[0]];
    if (r.kind === 'local' || winners.some((c) => controls(c))) {
      sfx.win();
      confetti();
      buzz([60, 50, 60, 50, 140]);
    } else {
      sfx.lose();
    }
    if (rewardBox()) setTimeout(() => sfx.coin(), 1700);
  }
}

async function leaveRoom(confirmFirst) {
  const r = S.room;
  if (!r) return;
  if (confirmFirst && r.status === 'playing') {
    const msg = r.kind === 'friends' ? 'Leave the game? It counts as a loss, and a computer player takes over your tokens.' : 'Leave this game?';
    if (!window.confirm(msg)) return;
  }
  closeModal();
  await ask('room:leave');
}

function showMenu() {
  const soundBtn = h('button', {
    class: 'opt',
    onclick: () => {
      setMuted(!isMuted());
      soundBtn.querySelector('strong').textContent = isMuted() ? 'Sound is off' : 'Sound is on';
      soundBtn.querySelector('b').textContent = isMuted() ? '🔇' : '🔊';
      $('#g-sound').textContent = isMuted() ? '🔇' : '🔊';
    },
  });
  soundBtn.append(h('b', { text: isMuted() ? '🔇' : '🔊' }), h('span', null, h('strong', { text: isMuted() ? 'Sound is off' : 'Sound is on' }), h('em', { text: 'Dice, moves and alerts' })));
  const finished = S.room && S.room.status === 'over';
  modal(
    'Menu',
    h(
      'div',
      { class: 'opts' },
      finished && option('🏆', 'Results', 'See the final standings and play again', () => showGameOver()),
      soundBtn,
      option('📖', 'How to play', 'Rules in one minute', showRules),
      option('🚪', 'Leave game', 'Go back to the home screen', () => leaveRoom(true))
    )
  );
}

/* -------------------------------------------------------- server events */

function show(name) {
  for (const s of ['home', 'lobby', 'game']) $(`#scr-${s}`).hidden = s !== name;
  document.body.classList.toggle('in-game', name === 'game');
}

let chain = Promise.resolve();
let pending = 0;
let currentCode = null;

function goHome(message) {
  S.room = null;
  currentCode = null;
  gameKey = null;
  talk.leave(false);
  chat.setContext({ visible: false, team: false });
  chat.reset();
  closeModal();
  show('home');
  account.refresh();
  if (message) toast(message, 3200);
}

async function applyUpdate({ room, events, rx }) {
  if (room.code !== currentCode) return; // already left this room
  S.room = room;
  S.rx = rx;
  const seated = room.seats.some((s) => s && !s.bot && s.id === S.me);
  chat.setContext({ visible: room.kind === 'friends', team: room.mode === 'team' && room.status !== 'lobby' && seated });
  talk.sync(room);

  if (room.status === 'lobby') {
    gameKey = null;
    closeModal('over');
    show('lobby');
    renderLobby();
    return;
  }

  show('game');
  const key = `${room.code}#${room.gameNo}`;
  if (key !== gameKey) {
    gameKey = key;
    setupGame(); // board already shows the latest state, nothing to replay
  } else {
    const fast = pending > 3 || document.hidden;
    for (const ev of events || []) await playEvent(ev, fast);
  }
  if (S.room === room) renderGame();
}

/** The server sent my account (on connect, and whenever coins, stats or themes change). */
function gotAccount(acct) {
  S.acct = acct;
  if (acct.name !== profile.name || acct.avatar !== profile.avatar) {
    profile = { name: acct.name, avatar: acct.avatar };
    store.set('profile', profile);
    if (document.activeElement !== $('#name')) showProfile();
    else setAvatar($('#av-btn'), profile.avatar);
  }
  account.refresh();
  shop.refresh();
}

function connect() {
  const socket = io(SERVER || undefined, { auth: (cb) => cb({ token, name: profile.name, avatar: profile.avatar }) });
  S.socket = socket;

  socket.on('me', (me) => {
    S.me = me.id;
    S.catalog = me.catalog;
    S.auth = me.auth;
    chat.setCatalog();
    gotAccount(me.account);
    friends.reload();
    $('#conn').className = 'conn on';
    $('#conn').textContent = 'Online';
    // a server that asks for a login shows its welcome screen first; an invite link waits for it
    account.gate(() => {
      const code = new URLSearchParams(location.search).get('room');
      if (code) {
        history.replaceState(null, '', location.pathname);
        joinRoom(code);
      } else {
        setTimeout(() => account.maybeOfferDaily(), 700);
      }
    });
  });
  socket.on('acct', gotAccount);
  socket.on('reward', (r) => (reward = r));
  socket.on('notice', (n) => n && n.text && toast(n.text, 3200));
  socket.on('friends:changed', () => friends.reload());
  socket.on('invite', (inv) => friends.onInvite(inv, joinRoom));
  socket.on('rtc:signal', (msg) => talk.onSignal(msg));
  socket.on('rtc:left', ({ id }) => talk.onLeft(id));
  socket.on('disconnect', () => {
    $('#conn').className = 'conn';
    $('#conn').textContent = 'Reconnecting…';
    if (talk.isJoined()) {
      talk.leave(false);
      toast('Connection lost — tap 📞 to talk again once you are back', 3500);
    } else if (S.room) toast('Connection lost — reconnecting…');
  });
  socket.on('room:update', (msg) => {
    if (msg.room.code !== currentCode) {
      currentCode = msg.room.code;
      chat.reset();
    }
    msg.rx = performance.now();
    pending++;
    chain = chain
      .then(() => applyUpdate(msg))
      .catch((err) => console.error(err))
      .finally(() => pending--);
  });
  socket.on('room:left', () => goHome());
  socket.on('room:closed', () => goHome('That room was closed'));
  socket.on('kicked', () => goHome('The host removed you from the room'));
  socket.on('replaced', () => {
    socket.io.opts.reconnection = false;
    goHome();
    modal('Opened somewhere else', h('p', { class: 'hint', text: 'This account is now open in another tab or device. Reload this page to play here.' }), { closable: false });
  });
  socket.on('chat:history', (list) => chat.loadHistory(list));
  socket.on('chat:msg', (m) => chat.receive(m));
}

/* ----------------------------------------------------------------- boot */

function boot() {
  showProfile();
  $('#name').addEventListener('change', saveProfile);
  $('#name').addEventListener('keydown', (e) => e.key === 'Enter' && e.target.blur());
  $('#av-btn').addEventListener('click', pickAvatar);
  $$('#scr-home [data-act]').forEach((b) => b.addEventListener('click', () => homeActions[b.dataset.act]()));
  $('#btn-rules').addEventListener('click', showRules);
  $('#coins-btn').addEventListener('click', () => shop.openShop());
  $('#daily-btn').addEventListener('click', () => account.openDaily());
  $('#acct-btn').addEventListener('click', () => account.openAccount());

  $('#lb-leave').addEventListener('click', () => leaveRoom(false));
  const lobbyAsk = async (event, payload) => {
    const res = await ask(event, payload);
    if (res.error) toast(res.error);
  };
  $$('#lb-mode button').forEach((b) => b.addEventListener('click', () => lobbyAsk('room:mode', { mode: b.dataset.mode })));
  $$('#lb-size button').forEach((b) => b.addEventListener('click', () => lobbyAsk('room:size', { size: Number(b.dataset.size) })));
  $('#lb-start').addEventListener('click', async () => {
    const res = await ask('room:start');
    if (res.error) toast(res.error);
  });
  $('#lb-wa').addEventListener('click', () => window.open(`https://wa.me/?text=${encodeURIComponent(`${inviteText()}\n${inviteLink()}`)}`, '_blank', 'noopener'));
  $('#lb-friends').addEventListener('click', () => friends.openFriends());
  $('#lb-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(inviteLink());
      toast('Invite link copied');
    } catch {
      window.prompt('Copy this invite link', inviteLink());
    }
  });
  const shareBtn = $('#lb-share');
  if (navigator.share) shareBtn.addEventListener('click', () => navigator.share({ title: APP_NAME, text: inviteText(), url: inviteLink() }).catch(() => {}));
  else shareBtn.hidden = true;

  $('#g-menu').addEventListener('click', showMenu);
  $('#g-sound').textContent = isMuted() ? '🔇' : '🔊';
  $('#g-sound').addEventListener('click', () => {
    setMuted(!isMuted());
    $('#g-sound').textContent = isMuted() ? '🔇' : '🔊';
  });
  $('#g-away button').addEventListener('click', () => ask('game:back'));

  board.init($('#board'), pickToken);
  chat.init({
    // where on screen a seat's messages, stickers and thrown things appear
    anchor: (seatNo) => (S.room && S.room.status === 'lobby' ? $(`.lseat[data-color="${seatNo}"]`) : panels[seatNo] && panels[seatNo].el),
  });
  talk.init(() => {
    if (!S.room) return;
    if (S.room.status === 'lobby') renderLobby();
    else renderTalk();
  });
  document.addEventListener('pointerdown', unlockAudio, { once: true });
  // every button answers a touch with a small click
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest && e.target.closest('button, .tok.can, .lseat.full, .seat.tappable')) sfx.tap();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && S.room && S.room.status !== 'lobby') renderGame();
  });
  installer.init();
  window.ludo = { talk, sound, state: S }; // handy in the browser console
  connect();
}

boot();
