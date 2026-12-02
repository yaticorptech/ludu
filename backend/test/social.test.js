'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { createServer } = require('../server/index');

let srv;
let base;
const clients = [];

test.before(async () => {
  srv = createServer({ speed: 0, turnMs: 60000, otpMode: 'demo' });
  await new Promise((r) => srv.server.listen(0, r));
  base = `http://localhost:${srv.server.address().port}`;
});
test.after(async () => {
  clients.forEach((c) => c.close());
  await srv.close();
});

function player(name, { token } = {}) {
  const sock = connect(base, { auth: { token: token || `tok-${name}-${Math.random().toString(36).slice(2)}-padding-padding`, name, avatar: 'p02.svg' }, transports: ['websocket'] });
  clients.push(sock);
  const p = { sock, name, id: null, me: null, acct: null, room: null, chat: [], rewards: [], invites: [], notices: [], signals: [], left: [], friendsChanged: 0, autoplay: false };
  sock.on('me', (m) => { p.id = m.id; p.me = m; p.acct = m.account; });
  sock.on('acct', (a) => (p.acct = a));
  sock.on('chat:msg', (m) => p.chat.push(m));
  sock.on('reward', (r) => p.rewards.push(r));
  sock.on('invite', (i) => p.invites.push(i));
  sock.on('notice', (n) => p.notices.push(n));
  sock.on('friends:changed', () => p.friendsChanged++);
  sock.on('rtc:signal', (s) => p.signals.push(s));
  sock.on('rtc:left', (s) => p.left.push(s.id));
  sock.on('room:left', () => (p.room = null));
  sock.on('room:update', ({ room }) => {
    p.room = room;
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
const until = async (fn, what, ms = 30000) => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test('on connect the phone gets its account, the catalog and which logins are available', async () => {
  const a = player('Acct');
  await a.ready;
  assert.equal(a.me.account.coins, 500);
  assert.equal(a.me.account.name, 'Acct');
  assert.equal(a.me.account.daily.available, true);
  assert.deepEqual(a.me.auth, { phone: 'demo', google: null, required: false });
  assert.ok(a.me.catalog.boards.length >= 3 && a.me.catalog.stickers.length >= 8 && a.me.catalog.throws.length >= 5);

  const daily = await a.ask('acct:daily');
  assert.equal(daily.amount, 100);
  await until(() => a.acct.coins === 600, 'coins pushed after the bonus');
  assert.ok((await a.ask('acct:daily')).error);

  await a.ask('profile', { name: 'Renamed', avatar: 'p07.svg' });
  await until(() => a.acct.name === 'Renamed', 'profile saved');
  assert.equal(a.acct.avatar, 'p07.svg');
});

test('a finished friends game pays coins, counts a win and a loss, and shows on the leaderboard', async () => {
  const a = player('Win1');
  const b = player('Win2');
  await Promise.all([a.ready, b.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends' });
  await b.ask('room:join', { code });
  await a.ask('room:start');
  await until(() => a.room && a.room.status === 'playing', 'start');
  a.autoplay = b.autoplay = true;
  const g = a.room.game;
  (a.room.seats[g.turn].id === a.id ? a : b).sock.emit('game:roll');
  await until(() => a.room.status === 'over' && a.rewards.length === 1 && b.rewards.length === 1, 'results paid');
  a.autoplay = b.autoplay = false;

  const end = a.room.game;
  const winner = a.room.seats[end.ranks[0]].id === a.id ? a : b;
  const loser = winner === a ? b : a;
  assert.equal(winner.rewards[0].won, true);
  assert.equal(winner.rewards[0].ranked, true);
  assert.equal(winner.rewards[0].lines[0].label, 'Win');
  assert.equal(loser.rewards[0].lines[0].label, 'Played');
  await until(() => winner.acct.stats.games === 1 && loser.acct.stats.games === 1, 'stats pushed');
  assert.equal(winner.acct.stats.wins, 1);
  assert.equal(loser.acct.stats.wins, 0);
  assert.equal(winner.acct.coins, 500 + winner.rewards[0].earned);
  assert.ok(winner.rewards[0].earned >= 100);

  const top = await winner.ask('lb:get', { scope: 'all' });
  assert.ok(top.rows.some((r) => r.me && r.wins === 1 && r.rank >= 1));
  const mine = await loser.ask('lb:get', { scope: 'friends' });
  assert.deepEqual(mine.rows.map((r) => r.me), [true], 'friends ranking starts with just you');
  for (const p of [a, b]) await p.ask('room:leave');
});

test('quitting a running friends game counts as a loss; a game vs the computer is not ranked', async () => {
  const a = player('Stay');
  const b = player('Quit');
  await Promise.all([a.ready, b.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends' });
  await b.ask('room:join', { code });
  await a.ask('room:start');
  await until(() => b.room && b.room.status === 'playing', 'start');
  await b.ask('room:leave');
  await until(() => b.acct.stats.games === 1, 'loss saved for the quitter');
  assert.equal(b.acct.stats.wins, 0);
  await a.ask('room:leave');

  await a.ask('room:create', { kind: 'bots', players: 2 });
  await until(() => a.room && a.room.status === 'playing', 'bots game');
  a.autoplay = true;
  if (a.room.seats[a.room.game.turn].id === a.id) a.sock.emit('game:roll');
  await until(() => a.room.status === 'over' && a.rewards.length === 1, 'bots game over');
  a.autoplay = false;
  assert.equal(a.rewards[0].ranked, false);
  await until(() => a.acct.stats.botGames === 1, 'computer game counted separately');
  assert.equal(a.acct.stats.games, 1, 'only the abandoned friends game is in the ranked count');
  await a.ask('room:leave');
});

test('pass & play saves nothing', async () => {
  const a = player('Local');
  await a.ready;
  await a.ask('room:create', { kind: 'local', players: 2 });
  await until(() => a.room && a.room.status === 'playing', 'local game');
  a.autoplay = true;
  a.sock.emit('game:roll');
  await until(() => a.room.status === 'over', 'local over');
  a.autoplay = false;
  await pause(30);
  assert.equal(a.rewards.length, 0);
  assert.deepEqual(a.acct.stats, { games: 0, wins: 0, captures: 0, botGames: 0, botWins: 0 });
  await a.ask('room:leave');
});

test('stickers and throws: validated, delivered, and only stickers stay in the chat history', async () => {
  const a = player('Fun1');
  const b = player('Fun2');
  await Promise.all([a.ready, b.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends' });
  await b.ask('room:join', { code });

  assert.ok((await a.ask('chat:send', { kind: 'sticker', sticker: 'not-a-sticker' })).error);
  await pause(360);
  assert.ok((await a.ask('chat:send', { kind: 'sticker', sticker: 'lol' })).ok);
  await until(() => b.chat.some((m) => m.kind === 'sticker'), 'sticker');
  assert.equal(b.chat.find((m) => m.kind === 'sticker').sticker, 'lol');

  await pause(720);
  assert.equal((await a.ask('chat:send', { kind: 'throw', to: 0, text: '🍅' })).error, 'Pick another player', 'not at yourself');
  await pause(720);
  assert.ok((await a.ask('chat:send', { kind: 'throw', to: 1, text: '🍅' })).error, 'not at an empty seat');
  await pause(720);
  assert.equal((await a.ask('chat:send', { kind: 'throw', to: 2, text: '<img>' })).error, 'You cannot throw that');
  await pause(720);
  assert.ok((await a.ask('chat:send', { kind: 'throw', to: 2, text: '🍅' })).ok);
  await until(() => b.chat.some((m) => m.kind === 'throw'), 'throw');
  const thrown = b.chat.find((m) => m.kind === 'throw');
  assert.deepEqual([thrown.seat, thrown.to, thrown.text], [0, 2, '🍅']);

  const c = player('Fun3');
  let history = null;
  c.sock.on('chat:history', (h) => (history = h));
  await c.ready;
  await c.ask('room:join', { code });
  await until(() => history, 'history');
  assert.deepEqual(history.filter((m) => m.kind !== 'sys').map((m) => m.kind), ['sticker']);
  for (const p of [a, b, c]) await p.ask('room:leave');
});

test('live talk: the newcomer is told who to call, signals pass only between people on the call', async () => {
  const a = player('Talk1');
  const b = player('Talk2');
  const c = player('Talk3');
  await Promise.all([a.ready, b.ready, c.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends' });
  await b.ask('room:join', { code });
  await c.ask('room:join', { code });

  const j1 = await a.ask('rtc:join');
  assert.deepEqual(j1.peers, []);
  assert.ok(Array.isArray(j1.ice) && j1.ice[0].urls);
  const j2 = await b.ask('rtc:join');
  assert.deepEqual(j2.peers, [a.id], 'the second person calls the first');
  await until(() => c.room.talk.length === 2, 'everyone sees who is talking');

  await b.ask('rtc:signal', { to: a.id, data: { sdp: { type: 'offer', sdp: 'v=0' } } });
  await until(() => a.signals.length === 1, 'offer relayed');
  assert.deepEqual(a.signals[0], { from: b.id, data: { sdp: { type: 'offer', sdp: 'v=0' } } });
  assert.ok((await c.ask('rtc:signal', { to: a.id, data: { x: 1 } })).error, 'not on the call -> refused');
  assert.ok((await b.ask('rtc:signal', { to: c.id, data: { x: 1 } })).error, 'cannot signal someone who is not on the call');
  assert.ok((await b.ask('rtc:signal', { to: a.id, data: { blob: 'x'.repeat(20000) } })).error, 'oversized signals are refused');
  assert.equal(a.signals.length, 1);

  b.sock.emit('rtc:mute', { muted: true });
  await until(() => a.room.talk.some((t) => t.id === b.id && t.muted), 'mute shown to others');

  await b.ask('rtc:leave');
  await until(() => a.left.includes(b.id) && a.room.talk.length === 1, 'leaving ends the call for that player');
  a.sock.close();
  await until(() => c.left.includes(a.id) && c.room.talk.length === 0, 'a dropped connection leaves the call too');

  const solo = player('TalkSolo');
  await solo.ready;
  await solo.ask('room:create', { kind: 'bots', players: 2 });
  assert.ok((await solo.ask('rtc:join')).error, 'no live talk against the computer');
  for (const p of [b, c, solo]) await p.ask('room:leave');
});

test('friends: add by code, accept, see who is online, invite to a room with one tap', async () => {
  const a = player('Host');
  const b = player('Pal');
  await Promise.all([a.ready, b.ready]);

  assert.ok((await a.ask('friend:add', { code: 'ZZZZZZ' })).error);
  const add = await a.ask('friend:add', { code: b.acct.code });
  assert.equal(add.relation, 'outgoing');
  await until(() => b.notices.length === 1 && b.friendsChanged >= 1, 'request arrives');
  let list = (await b.ask('friend:list')).friends;
  assert.deepEqual(list.map((f) => [f.name, f.relation, f.online]), [['Host', 'incoming', false]]);

  assert.ok((await a.ask('friend:invite', { id: b.id })).error, 'not friends yet');
  await b.ask('friend:accept', { id: a.id });
  await until(() => a.notices.some((n) => n.text.includes('accepted')), 'accept notice');
  list = (await a.ask('friend:list')).friends;
  assert.deepEqual(list.map((f) => [f.name, f.relation, f.online]), [['Pal', 'friend', true]]);
  assert.equal((await a.ask('player:card', { id: b.id })).card.relation, 'friend');

  assert.equal((await a.ask('friend:invite', { id: b.id })).error, 'Create a room first');
  const { code } = await a.ask('room:create', { kind: 'friends', mode: 'team' });
  assert.ok((await a.ask('friend:invite', { id: b.id })).ok);
  await until(() => b.invites.length === 1, 'invite delivered');
  assert.deepEqual(b.invites[0], { from: { id: a.id, name: 'Host', avatar: 'p02.svg' }, code, mode: 'team' });
  assert.ok((await a.ask('friend:invite', { id: b.id })).error, 'no invite spam');
  await b.ask('room:join', { code: b.invites[0].code });
  await until(() => a.room.seats.filter(Boolean).length === 2, 'friend joined from the invite');

  // presence: friends are told when someone goes offline
  const before = a.friendsChanged;
  b.sock.close();
  await until(() => a.friendsChanged > before, 'offline notice');
  list = (await a.ask('friend:list')).friends;
  assert.equal(list[0].online, false);
  await a.ask('friend:remove', { id: b.id });
  assert.deepEqual((await a.ask('friend:list')).friends, []);
  await a.ask('room:leave');
});

test('shop: a new dice is shown to everyone at the table', async () => {
  const a = player('Shop1');
  const b = player('Shop2');
  await Promise.all([a.ready, b.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends' });
  await b.ask('room:join', { code });
  assert.equal(b.room.seats[0].dice, 'classic');
  assert.ok((await a.ask('shop:buy', { item: 'board:royal' })).error);
  assert.ok((await a.ask('shop:buy', { item: 'dice:gold' })).ok);
  await until(() => b.room.seats[0].dice === 'gold', 'dice visible to the other player');
  await until(() => a.acct.coins === 200 && a.acct.dice === 'gold', 'account updated');
  assert.ok((await a.ask('shop:equip', { item: 'dice:classic' })).ok);
  await until(() => b.room.seats[0].dice === 'classic', 'switched back');
  for (const p of [a, b]) await p.ask('room:leave');
});

test('login from a second device restores the account; login is blocked while in a room', async () => {
  const a = player('Owner');
  await a.ready;
  const { code } = await a.ask('room:create', { kind: 'friends' });
  assert.equal((await a.ask('acct:otp:request', { phone: '9876500001' })).error, 'Leave the room first');
  await a.ask('room:leave');
  const sent = await a.ask('acct:otp:request', { phone: '9876500001' });
  assert.match(sent.demoCode, /^\d{6}$/);
  assert.deepEqual(await a.ask('acct:otp:verify', { phone: '9876500001', code: sent.demoCode }), { ok: true, switched: false });
  await until(() => a.acct.linked.phone, 'linked');
  await a.ask('acct:daily');

  const token2 = 'second-device-token-0123456789abcdef';
  const b = player('Other phone', { token: token2 });
  await b.ready;
  assert.notEqual(b.id, a.id);
  srv.accounts.run('UPDATE otps SET sent_at = 0'); // skip the 30 s resend wait in the test
  const sent2 = await b.ask('acct:otp:request', { phone: '9876500001' });
  assert.deepEqual(await b.ask('acct:otp:verify', { phone: '9876500001', code: sent2.demoCode }), { ok: true, switched: true });
  b.sock.close();
  const again = player('Other phone', { token: token2 });
  await again.ready;
  assert.equal(again.id, a.id, 'same account on the second device');
  assert.equal(again.acct.coins, 600);
  assert.equal(code.length, 4);
});
