'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { createServer } = require('../server/index');

let srv;
let base;
const clients = [];

test.before(async () => {
  srv = createServer({ speed: 0, turnMs: 60000 });
  await new Promise((r) => srv.server.listen(0, r));
  base = `http://localhost:${srv.server.address().port}`;
});

test.after(async () => {
  clients.forEach((c) => c.close());
  await srv.close();
});

/** A test player: connects, remembers the latest room snapshot and chat. */
function player(name, { autoplay = false } = {}) {
  const sock = connect(base, { auth: { token: `token-${name}-${Math.random().toString(36).slice(2)}-padding`, name, avatar: 'p02.svg' }, transports: ['websocket'] });
  clients.push(sock);
  const p = { sock, name, id: null, room: null, chat: [], history: null, events: [], autoplay };
  sock.on('me', (m) => (p.id = m.id));
  sock.on('chat:msg', (m) => p.chat.push(m));
  sock.on('chat:history', (h) => (p.history = h));
  sock.on('room:left', () => (p.room = null));
  sock.on('room:update', ({ room, events }) => {
    p.room = room;
    p.events.push(...events);
    if (!p.autoplay || room.status !== 'playing') return;
    const g = room.game;
    const seat = room.seats[g.turn];
    if (!seat || seat.bot || seat.id !== p.id) return;
    if (g.phase === 'roll') sock.emit('game:roll');
    else sock.emit('game:move', { token: g.movable[0] });
  });
  p.ask = (ev, payload = {}) => new Promise((res) => sock.emit(ev, payload, res));
  p.ready = new Promise((res) => sock.on('me', res));
  return p;
}

const until = async (fn, what, ms = 20000) => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

test('friends room: create, join by code, seats, host-only controls', async () => {
  const a = player('Asha');
  const b = player('Bala');
  await Promise.all([a.ready, b.ready]);

  const made = await a.ask('room:create', { kind: 'friends', mode: 'classic' });
  assert.match(made.code, /^[A-Z2-9]{4}$/);
  assert.equal((await b.ask('room:join', { code: 'ZZZZ' })).error, 'Room not found — check the code');
  assert.equal((await b.ask('room:join', { code: made.code.toLowerCase() })).ok, true);
  await until(() => a.room && a.room.seats.filter(Boolean).length === 2, 'both seated');

  assert.equal(a.room.seats[0].name, 'Asha');
  assert.equal(a.room.seats[2].name, 'Bala', 'second player sits opposite');
  assert.equal(a.room.hostId, a.id);
  assert.ok(!JSON.stringify(a.room).includes('token-'), 'secret tokens never leave the server');

  assert.ok((await b.ask('room:start')).error, 'only the host starts');
  assert.ok((await b.ask('room:bot', { seat: 1, on: true })).error);
  await b.ask('room:seat', { seat: 3 });
  await until(() => a.room.seats[3] && a.room.seats[3].name === 'Bala', 'seat switch');
  assert.equal((await b.ask('room:seat', { seat: 0 })).error, 'That seat is taken');

  await a.ask('room:mode', { mode: 'team' });
  assert.ok((await a.ask('room:start')).error, 'team game needs four');
  await a.ask('room:bot', { seat: 1, on: true });
  await a.ask('room:bot', { seat: 2, on: true });
  await until(() => a.room.seats.every(Boolean), 'four seats');
  assert.ok(a.room.seats[1].bot && a.room.seats[2].bot);
  await a.ask('room:leave');
  await b.ask('room:leave');
});

test('chat: text, emoji reaction and voice message reach the other player', async () => {
  const a = player('Chat1');
  const b = player('Chat2');
  await Promise.all([a.ready, b.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends' });
  await b.ask('room:join', { code });

  assert.equal((await a.ask('chat:send', { kind: 'text', text: '   ' })).error, 'Type a message first');
  assert.equal((await a.ask('chat:send', { kind: 'text', text: '  hello   <b>friends</b> 😀 ' })).ok, true);
  await until(() => b.chat.some((m) => m.kind === 'text'), 'text message');
  const text = b.chat.find((m) => m.kind === 'text');
  assert.equal(text.text, 'hello <b>friends</b> 😀');
  assert.equal(text.name, 'Chat1');
  assert.equal(text.seat, 0);

  assert.ok((await a.ask('chat:send', { kind: 'text', text: 'too fast' })).error, 'rate limited');

  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await b.ask('chat:send', { kind: 'react', text: '😂' })).ok, true);
  await until(() => a.chat.some((m) => m.kind === 'react'), 'reaction');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await b.ask('chat:send', { kind: 'react', text: 'not an emoji at all' })).error, 'Bad emoji');

  await new Promise((r) => setTimeout(r, 1300));
  const audio = Buffer.alloc(5000, 7);
  assert.equal((await a.ask('chat:send', { kind: 'voice', audio, mime: 'audio/webm;codecs=opus', dur: 3.2 })).ok, true);
  await until(() => b.chat.some((m) => m.kind === 'voice'), 'voice message');
  const voice = b.chat.find((m) => m.kind === 'voice');
  assert.equal(voice.dur, 3.2);
  const res = await fetch(base + voice.url);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/webm');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), audio);
  assert.equal((await fetch(`${base}/v/${code}/nope`)).status, 404);

  await new Promise((r) => setTimeout(r, 1300));
  assert.ok((await a.ask('chat:send', { kind: 'voice', audio: Buffer.alloc(900 * 1024), mime: 'audio/webm' })).error);
  assert.ok((await a.ask('chat:send', { kind: 'voice', audio, mime: 'text/html' })).error);

  // a late joiner gets the history (text + voice, not the reaction)
  const c = player('Chat3');
  await c.ready;
  await c.ask('room:join', { code });
  await until(() => c.history, 'history');
  assert.deepEqual(c.history.filter((m) => m.kind !== 'sys').map((m) => m.kind), ['text', 'voice']);
  for (const p of [a, b, c]) await p.ask('room:leave');
});

test('classic game between two humans plays to the end with correct turn control', async () => {
  const a = player('P1');
  const b = player('P2');
  await Promise.all([a.ready, b.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends' });
  await b.ask('room:join', { code });
  await a.ask('room:start');
  await until(() => a.room && a.room.status === 'playing', 'game start');

  // the player who is NOT on turn is refused
  const g = a.room.game;
  const off = a.room.seats[g.turn].id === a.id ? b : a;
  assert.equal((await off.ask('game:roll')).error, 'Not your turn');
  assert.equal((await off.ask('game:move', { token: 0 })).error, 'Not your turn');

  const late = player('Late');
  await late.ready;
  assert.equal((await late.ask('room:join', { code })).error, 'That game has already started');

  a.autoplay = b.autoplay = true;
  const on = a.room.seats[g.turn].id === a.id ? a : b;
  on.sock.emit('game:roll');
  await until(() => a.room.status === 'over' && b.room.status === 'over', 'game over');
  const end = a.room.game;
  assert.equal(end.ranks.length, 2);
  assert.ok(end.players[end.ranks[0]].tokens.every((t) => t === 56));
  assert.ok(a.events.some((e) => e.type === 'over'));

  // host sends everyone back to the lobby for another game
  assert.ok((await b.ask('room:again')).error);
  a.autoplay = b.autoplay = false;
  await a.ask('room:again');
  await until(() => b.room.status === 'lobby' && b.room.game === null, 'back to lobby');
  for (const p of [a, b]) await p.ask('room:leave');
});

test('team game: two friends + two computers, team chat stays private, winners are a team', async () => {
  const a = player('T1');
  const b = player('T2');
  const c = player('T3');
  await Promise.all([a.ready, b.ready, c.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends', mode: 'team' });
  await b.ask('room:join', { code }); // seat 2 -> partner of the host
  await c.ask('room:join', { code }); // seat 1 -> rival team
  await a.ask('room:bot', { seat: 3, on: true });
  await a.ask('room:start');
  await until(() => c.room && c.room.status === 'playing', 'team game start');
  assert.equal(a.room.game.teamMode, true);

  await a.ask('chat:send', { kind: 'text', text: 'secret plan', scope: 'team' });
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(b.chat.some((m) => m.text === 'secret plan' && m.scope === 'team'), 'partner sees team chat');
  assert.ok(!c.chat.some((m) => m.text === 'secret plan'), 'rivals do not');

  a.autoplay = b.autoplay = c.autoplay = true;
  const turnSeat = a.room.seats[a.room.game.turn];
  const first = [a, b, c].find((p) => p.id === turnSeat.id);
  if (first) first.sock.emit('game:roll');
  await until(() => a.room.status === 'over', 'team game over', 30000);
  const g = a.room.game;
  assert.ok(g.winnerTeam === 0 || g.winnerTeam === 1);
  for (const col of [0, 1, 2, 3]) {
    if (col % 2 === g.winnerTeam) assert.ok(g.players[col].tokens.every((t) => t === 56));
  }
  for (const p of [a, b, c]) await p.ask('room:leave');
});

test('vs computer and pass & play start immediately; leaving mid-game hands the seat to a computer', async () => {
  const a = player('Solo');
  await a.ready;
  await a.ask('room:create', { kind: 'bots', players: 4 });
  await until(() => a.room && a.room.status === 'playing', 'bots game');
  assert.equal(a.room.seats.filter((s) => s && s.bot).length, 3);
  assert.ok((await a.ask('chat:send', { kind: 'text', text: 'hi' })).error);

  await a.ask('room:create', { kind: 'local', players: 3 });
  await until(() => a.room && a.room.kind === 'local' && a.room.status === 'playing', 'local game');
  assert.deepEqual(a.room.seats.map((s) => s && s.name), ['Red', 'Green', 'Yellow', null]);
  assert.ok(a.room.seats.filter(Boolean).every((s) => s.id === a.id), 'one device controls every seat');
  a.autoplay = true;
  a.sock.emit('game:roll');
  await until(() => a.room.status === 'over', 'local game over', 30000);
  a.autoplay = false;
  await a.ask('room:leave');

  const x = player('Stay');
  const y = player('Quit');
  await Promise.all([x.ready, y.ready]);
  const { code } = await x.ask('room:create', { kind: 'friends' });
  await y.ask('room:join', { code });
  await x.ask('room:start');
  await until(() => x.room.status === 'playing', 'start');
  await y.ask('room:leave');
  await until(() => x.room.seats[2] && x.room.seats[2].bot, 'computer takes over');
  x.autoplay = true;
  const g = x.room.game;
  if (x.room.seats[g.turn].id === x.id) x.sock.emit(g.phase === 'roll' ? 'game:roll' : 'game:move', { token: g.movable[0] });
  await until(() => x.room.status === 'over', 'game finishes against the computer', 30000);
  await x.ask('room:leave');
});

test('reconnecting with the same identity resumes the seat', async () => {
  const token = 'resume-token-0123456789abcdef';
  const mk = () => {
    const sock = connect(base, { auth: { token, name: 'Back', avatar: 'p05.svg' }, transports: ['websocket'] });
    clients.push(sock);
    const p = { sock, room: null };
    sock.on('room:update', ({ room }) => (p.room = room));
    p.ready = new Promise((res) => sock.on('me', res));
    return p;
  };
  const first = mk();
  const me = await first.ready;
  const made = await new Promise((res) => first.sock.emit('room:create', { kind: 'friends' }, res));
  const other = player('Other');
  await other.ready;
  await other.ask('room:join', { code: made.code });
  first.sock.close();
  await until(() => other.room && other.room.seats[0] && other.room.seats[0].connected === false, 'marked offline');

  const second = mk();
  await second.ready;
  await until(() => second.room && second.room.code === made.code, 'auto-resume');
  assert.equal(second.room.seats[0].id, me.id);
  await until(() => other.room.seats[0].connected === true, 'marked online again');
  assert.equal(other.room.hostId, me.id, 'host keeps the room through a short drop');
});

test('turn clock: an idle player is played for automatically, flagged away, and can take control back', async () => {
  const fast = createServer({ speed: 0, turnMs: 40 });
  await new Promise((r) => fast.server.listen(0, r));
  const url = `http://localhost:${fast.server.address().port}`;
  const mk = (name) => {
    const sock = connect(url, { auth: { token: `clock-${name}-0123456789abcdef`, name }, transports: ['websocket'] });
    const p = { sock, room: null, id: null };
    sock.on('me', (m) => (p.id = m.id));
    sock.on('room:update', ({ room }) => (p.room = room));
    p.ask = (ev, payload = {}) => new Promise((res) => sock.emit(ev, payload, res));
    p.ready = new Promise((res) => sock.on('me', res));
    return p;
  };
  const a = mk('Idle1');
  const b = mk('Idle2');
  try {
    await Promise.all([a.ready, b.ready]);
    const { code } = await a.ask('room:create', { kind: 'friends' });
    await b.ask('room:join', { code });
    await a.ask('room:start');
    await until(() => a.room && a.room.status === 'playing', 'start');
    assert.ok(a.room.turnEndsIn > 0 && a.room.turnTotal === 40, 'clients are told how long the turn lasts');
    // nobody touches anything: the clock keeps the game moving
    await until(() => a.room.game.turnNo >= 6, 'turns advance by themselves');
    await until(() => a.room.seats[0].away && a.room.seats[2].away, 'both flagged as away');
    await a.ask('game:back');
    await until(() => a.room.seats[0].away === false, 'back in control');
    assert.equal(a.room.seats[2].away, true);
  } finally {
    a.sock.close();
    b.sock.close();
    await fast.close();
  }
});

test('a message for one player: only that player and the sender get it — text, emoji, sticker and voice', async () => {
  const a = player('Anu');
  const b = player('Bhim');
  const c = player('Chaya');
  await Promise.all([a.ready, b.ready, c.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends', mode: 'classic' });
  await b.ask('room:join', { code });
  await c.ask('room:join', { code });
  await until(() => a.room && a.room.seats.filter(Boolean).length === 3, 'three in the room');
  const seatOf = (p) => a.room.seats.findIndex((s) => s && s.id === p.id);
  const wait = () => new Promise((r) => setTimeout(r, 400)); // longer than the gap the server asks for between messages
  const got = (p, kind) => p.chat.filter((m) => m.kind === kind && m.scope === 'direct');

  // text
  assert.ok((await a.ask('chat:send', { kind: 'text', text: 'psst, only you', scope: 'direct', to: seatOf(b) })).ok);
  await until(() => got(b, 'text').length === 1 && got(a, 'text').length === 1, 'the private message');
  const m = got(b, 'text')[0];
  assert.equal(m.text, 'psst, only you');
  assert.equal(m.name, 'Anu');
  assert.equal(m.to, seatOf(b));
  assert.equal(m.toName, 'Bhim');
  // emoji, sticker, voice
  await wait();
  assert.ok((await a.ask('chat:send', { kind: 'react', text: '😎', scope: 'direct', to: seatOf(b) })).ok);
  await wait();
  assert.ok((await a.ask('chat:send', { kind: 'sticker', sticker: 'lol', scope: 'direct', to: seatOf(b) })).ok);
  await new Promise((r) => setTimeout(r, 1300));
  assert.ok((await a.ask('chat:send', { kind: 'voice', audio: Buffer.alloc(400, 7), mime: 'audio/webm', dur: 2, scope: 'direct', to: seatOf(b) })).ok);
  await until(() => got(b, 'voice').length === 1, 'the private voice message');
  assert.equal(got(b, 'react').length, 1);
  assert.equal(got(b, 'sticker').length, 1);
  assert.equal((await fetch(base + got(b, 'voice')[0].url)).status, 200, 'the clip can be played');

  // the third player saw none of it — not live, and not in the history after coming back
  await wait();
  assert.ok((await a.ask('chat:send', { kind: 'text', text: 'hello all', scope: 'all' })).ok);
  await until(() => c.chat.some((x) => x.text === 'hello all'), 'the public message');
  assert.equal(c.chat.filter((x) => x.scope === 'direct').length, 0);
  assert.equal(c.chat.some((x) => x.text === 'psst, only you'), false);
  await c.ask('room:join', { code }); // asks for the history again
  await until(() => c.history, 'history');
  assert.equal(c.history.some((x) => x.scope === 'direct'), false);
  assert.ok(c.history.some((x) => x.text === 'hello all'));
  // the receiver gets it back in the history
  b.history = null;
  await b.ask('room:join', { code });
  await until(() => b.history, 'history');
  assert.ok(b.history.some((x) => x.text === 'psst, only you' && x.scope === 'direct'));

  // not to yourself, an empty seat or a computer player
  await a.ask('room:bot', { seat: 3, on: true });
  await wait();
  for (const to of [seatOf(a), 3, 7, 'x', undefined]) {
    assert.equal((await a.ask('chat:send', { kind: 'text', text: 'nope', scope: 'direct', to })).error, 'Pick a player to send it to', `to ${to}`);
  }
});

test('emoji and stickers sent at one particular player — a friend or a computer — fly there for all to see', async () => {
  const a = player('Tara');
  const b = player('Uma');
  await Promise.all([a.ready, b.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends', mode: 'classic' });
  await b.ask('room:join', { code });
  await a.ask('room:bot', { seat: 1, on: true });
  await until(() => a.room && a.room.seats.filter(Boolean).length === 3, 'three at the table');
  const mine = a.room.seats.findIndex((s) => s && s.id === a.id);
  const wait = () => new Promise((r) => setTimeout(r, 750));
  const flown = (p) => p.chat.filter((m) => m.kind === 'throw');

  assert.ok((await a.ask('chat:send', { kind: 'throw', to: 1, text: '😂' })).ok, 'an emoji at the computer player');
  await until(() => flown(b).length === 1 && flown(a).length === 1, 'both see it fly');
  assert.deepEqual({ seat: flown(b)[0].seat, to: flown(b)[0].to, text: flown(b)[0].text, scope: flown(b)[0].scope }, { seat: mine, to: 1, text: '😂', scope: 'all' });
  await wait();
  assert.ok((await a.ask('chat:send', { kind: 'throw', to: 1, sticker: 'lol' })).ok, 'a sticker at the computer player');
  await until(() => flown(b).length === 2, 'the sticker');
  assert.equal(flown(b)[1].sticker, 'lol');
  assert.equal(flown(b)[1].text, undefined);
  await wait();
  const other = a.room.seats.findIndex((s) => s && s.id === b.id);
  assert.ok((await a.ask('chat:send', { kind: 'throw', to: other, sticker: 'tulu-gammath' })).ok, 'and at a friend');
  await wait();
  assert.equal((await a.ask('chat:send', { kind: 'throw', to: 1, sticker: 'no-such' })).error, 'Unknown sticker');
  assert.equal((await a.ask('chat:send', { kind: 'throw', to: 1, text: 'hello' })).error, 'You cannot throw that');
  assert.equal((await a.ask('chat:send', { kind: 'throw', to: mine, text: '😂' })).error, 'Pick another player');
  assert.equal((await a.ask('chat:send', { kind: 'throw', to: 3, text: '😂' })).error, 'Pick another player', 'an empty seat');
  await a.ask('room:leave');

  // against the computer: emoji and stickers at a player work, the chat itself stays for games with friends
  const c = player('Vani');
  await c.ready;
  await c.ask('room:create', { kind: 'bots', players: 2 });
  await until(() => c.room && c.room.status === 'playing', 'a game against the computer');
  const bot = c.room.seats.findIndex((s) => s && s.bot);
  assert.ok((await c.ask('chat:send', { kind: 'throw', to: bot, text: '😎' })).ok);
  await until(() => flown(c).length === 1, 'it flies');
  await wait();
  assert.ok((await c.ask('chat:send', { kind: 'throw', to: bot, sticker: 'six' })).ok);
  assert.equal((await c.ask('chat:send', { kind: 'text', text: 'hi' })).error, 'Chat works in games with friends');
  assert.equal((await c.ask('chat:send', { kind: 'sticker', sticker: 'lol' })).error, 'Chat works in games with friends');
});
