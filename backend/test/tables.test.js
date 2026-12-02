'use strict';
// Tables for more than four: the six- and eight-armed boards, and rooms that seat up to eight.
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const E = require('../server/engine');
const { chooseMove } = require('../server/bot');
const { createServer } = require('../server/index');

/* ------------------------------------------------------------ the rules */

test('board sizes: every arm adds 13 squares, a start square and a star', () => {
  assert.deepEqual(E.SIZES, [4, 6, 8]);
  for (const arms of E.SIZES) {
    const g = E.geometry(arms);
    assert.equal(g.trackLen, arms * 13);
    assert.equal(g.start.length, arms);
    assert.equal(g.safe.size, arms * 2);
    assert.equal(g.home, g.last + 6, 'five home-column squares, then home');
    for (let c = 0; c < arms; c++) {
      assert.equal(E.absPos(c, 0, arms), g.start[c]);
      // the last square of the lap is the one just before the arm's own start square… minus one
      assert.equal(E.absPos(c, g.last, arms), (g.start[c] - 2 + g.trackLen) % g.trackLen);
    }
  }
  assert.equal(E.geometry(4).home, 56, 'the classic board is unchanged');
  assert.equal(E.geometry(6).home, 82);
  assert.equal(E.geometry(8).home, 108);
  assert.throws(() => E.createGame({ colors: [0, 1], arms: 5 }));
  assert.throws(() => E.createGame({ colors: [0, 1, 2, 3], arms: 6, teamMode: true }), /four players/);
  assert.deepEqual(E.createGame({ colors: [0, 5, 4, 9], arms: 6 }).order, [0, 4, 5], 'seats that do not exist are left out');
});

test('eight-armed board: the long way round, exact roll to get home, captures and safe squares', () => {
  const g = E.createGame({ colors: [0, 3, 7], arms: 8, first: 7 });
  assert.equal(g.arms, 8);
  assert.equal(g.home, 108);
  const { last, home } = E.geometry(8);

  // purple (7) starts 13 squares before red's start; red's token sits 5 squares after its own start
  g.players[0].tokens[0] = 5; // absolute square 5: not a safe one
  g.players[7].tokens[0] = 12; // absolute square 91 + 12 = 103
  assert.equal(E.absPos(7, 12, 8), 103);
  E.roll(g, 6); // 103 + 6 = 109 -> wraps to square 5
  const res = E.move(g, 0);
  assert.deepEqual(res.events[0].captures, [{ color: 0, token: 0, from: 5 }]);
  assert.equal(g.players[0].tokens[0], E.YARD);
  assert.equal(g.turn, 7, 'a capture gives another roll');

  // a safe square protects: blue (3) stands on a star (its start + 8)
  g.players[3].tokens[0] = 8; // absolute 39 + 8 = 47, a star
  g.players[7].tokens[1] = 47 - 91 + 104 - 3; // three squares before it
  assert.equal(E.absPos(7, g.players[7].tokens[1], 8), 44);
  E.roll(g, 3);
  const safe = E.move(g, 1);
  assert.deepEqual(safe.events[0].captures, []);
  assert.equal(g.players[3].tokens[0], 8);

  // into the home column and home with the exact number
  const h = E.createGame({ colors: [0, 4], arms: 8, first: 4 });
  h.players[4].tokens = [last, home - 2, home, home];
  E.roll(h, 3);
  assert.deepEqual(h.movable, [0], 'three is too many for the token two short of home');
  E.move(h, 0);
  assert.equal(h.players[4].tokens[0], last + 3, 'in the home column');
  assert.equal(E.onTrack(last + 3, 8), false);
});

function checkInvariants(g) {
  const { arms, safe, home } = E.geometry(g.arms);
  const bySquare = new Map();
  for (const c of g.order) {
    for (const rel of g.players[c].tokens) {
      assert.ok(rel >= -1 && rel <= home, `position in range: ${rel}`);
      if (!E.onTrack(rel, arms)) continue;
      const sq = E.absPos(c, rel, arms);
      if (safe.has(sq)) continue;
      if (!bySquare.has(sq)) bySquare.set(sq, c);
      assert.equal(bySquare.get(sq), c, `rivals share unsafe square ${sq}`);
    }
  }
}

test('simulation: games of 5, 6, 7 and 8 computer players all finish cleanly', () => {
  const tables = [
    { arms: 6, colors: [0, 1, 2, 3, 4] },
    { arms: 6, colors: [0, 1, 2, 3, 4, 5] },
    { arms: 8, colors: [0, 1, 2, 4, 5, 6, 7] },
    { arms: 8, colors: [0, 1, 2, 3, 4, 5, 6, 7] },
  ];
  for (let i = 0; i < 60; i++) {
    const { arms, colors } = tables[i % tables.length];
    const g = E.createGame({ colors, arms });
    let steps = 0;
    while (!g.over) {
      assert.ok(++steps < 200000, 'game should terminate');
      if (g.phase === 'roll') assert.ok(E.roll(g).ok);
      else assert.ok(E.move(g, chooseMove(g)).ok);
      checkInvariants(g);
    }
    assert.deepEqual([...g.ranks].sort(), colors);
    g.ranks.slice(0, -1).forEach((c) => assert.ok(E.isDone(g, c)));
  }
});

/* ------------------------------------------------------------ the rooms */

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

function player(name, { autoplay = false } = {}) {
  const sock = connect(base, { auth: { token: `table-${name}-${Math.random().toString(36).slice(2)}-padding`, name }, transports: ['websocket'] });
  clients.push(sock);
  const p = { sock, name, id: null, room: null };
  sock.on('room:left', () => (p.room = null));
  sock.on('room:update', ({ room }) => {
    p.room = room;
    if (!autoplay || room.status !== 'playing') return;
    const g = room.game;
    const seat = room.seats[g.turn];
    if (!seat || seat.bot || seat.id !== p.id) return;
    if (g.phase === 'roll') sock.emit('game:roll');
    else sock.emit('game:move', { token: g.movable[0] });
  });
  p.ask = (ev, payload = {}) => new Promise((res) => sock.emit(ev, payload, res));
  p.ready = new Promise((res) => sock.on('me', (m) => res((p.id = m.id))));
  return p;
}
const until = async (fn, what, ms = 30000) => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const names = (room) => room.seats.map((s) => (s ? s.name : null));

test('a full table makes room: the 5th friend gets a table of six, the 7th a table of eight', async () => {
  const ps = Array.from({ length: 9 }, (_, i) => player(`F${i + 1}`));
  await Promise.all(ps.map((p) => p.ready));
  const [host] = ps;
  const { code } = await host.ask('room:create', { kind: 'friends', mode: 'classic' });
  await until(() => host.room, 'the lobby');
  assert.equal(host.room.size, 4);

  for (let i = 1; i <= 3; i++) assert.ok((await ps[i].ask('room:join', { code })).ok);
  await until(() => host.room.seats.filter(Boolean).length === 4, 'four seated');
  assert.equal(host.room.size, 4);
  assert.deepEqual(names(host.room), ['F1', 'F3', 'F2', 'F4'], 'the second player sits opposite the first');

  assert.ok((await ps[4].ask('room:join', { code })).ok, 'a fifth player is welcome');
  await until(() => host.room.size === 6, 'a table of six');
  assert.deepEqual(names(host.room).slice(0, 4), ['F1', 'F3', 'F2', 'F4'], 'nobody already seated is moved');
  assert.equal(host.room.seats.filter(Boolean).length, 5);
  assert.ok((await ps[5].ask('room:join', { code })).ok);
  assert.ok((await ps[6].ask('room:join', { code })).ok, 'and a seventh');
  await until(() => host.room.size === 8, 'a table of eight');
  assert.ok((await ps[7].ask('room:join', { code })).ok);
  await until(() => host.room.seats.every(Boolean), 'eight seated');
  assert.equal((await ps[8].ask('room:join', { code })).error, 'Room is full');

  // only the host changes the table; too many people do not fit a smaller one
  assert.equal((await ps[1].ask('room:size', { size: 4 })).error, 'Only the host can do that');
  assert.equal((await host.ask('room:size', { size: 6 })).error, 'Too many players for a smaller table');
  assert.equal((await host.ask('room:size', { size: 5 })).error, 'A table has 4, 6 or 8 seats');
  assert.equal((await host.ask('room:mode', { mode: 'team' })).error, 'Team 2 v 2 is for four players — there are more at this table');

  // eight friends play on the eight-armed board
  await host.ask('room:start');
  await until(() => host.room.status === 'playing', 'the game');
  assert.equal(host.room.game.arms, 8);
  assert.equal(host.room.game.home, 108);
  assert.deepEqual(host.room.game.order, [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('the host sets the table: bigger for computer players, smaller again, team games stay at four', async () => {
  const a = player('Host');
  const b = player('Pal');
  await Promise.all([a.ready, b.ready]);
  const { code } = await a.ask('room:create', { kind: 'friends', mode: 'classic' });
  await b.ask('room:join', { code });
  assert.equal((await a.ask('room:bot', { seat: 5, on: true })).error, 'Bad seat', 'no sixth seat at a table of four');

  await a.ask('room:size', { size: 8 });
  await until(() => a.room.size === 8, 'eight seats');
  assert.deepEqual(names(a.room), ['Host', null, 'Pal', null, null, null, null, null]);
  await b.ask('room:seat', { seat: 7 });
  for (const seat of [1, 4, 5, 6]) assert.equal((await a.ask('room:bot', { seat, on: true })).error, undefined);
  await until(() => a.room.seats.filter(Boolean).length === 6, 'four computers');
  assert.equal(new Set(a.room.seats.filter((s) => s && s.bot).map((s) => s.name)).size, 4, 'each computer player has its own name');
  assert.equal((await a.ask('room:size', { size: 4 })).error, 'Too many players for a smaller table');
  assert.equal((await a.ask('room:mode', { mode: 'team' })).error, 'Team 2 v 2 is for four players — there are more at this table');

  // a table of six: the two who sat on seats 6 and 7 move to free seats
  await a.ask('room:size', { size: 6 });
  await until(() => a.room.size === 6, 'six seats');
  assert.equal(a.room.seats.filter(Boolean).length, 6);
  assert.ok(a.room.seats.some((s) => s && s.id === b.id), 'the friend is still at the table');

  // six players: the six-armed board
  await a.ask('room:start');
  await until(() => a.room.status === 'playing', 'the game');
  assert.equal(a.room.game.arms, 6);
  assert.equal(a.room.game.home, 82);
  await a.ask('room:leave');

  // team mode pulls a bigger table back to four when the players fit
  const c = player('Cap');
  await c.ready;
  await c.ask('room:create', { kind: 'friends', mode: 'classic' });
  await c.ask('room:size', { size: 6 });
  await until(() => c.room && c.room.size === 6, 'six seats');
  assert.equal((await c.ask('room:mode', { mode: 'team' })).error, undefined);
  await until(() => c.room.mode === 'team', 'team mode');
  assert.equal(c.room.size, 4);
  assert.equal((await c.ask('room:size', { size: 6 })).error, 'Team 2 v 2 is played at a table of four');
});

test('a big table with few players plays on the smallest board that fits', async () => {
  const a = player('Solo', { autoplay: true });
  await a.ready;
  await a.ask('room:create', { kind: 'friends', mode: 'classic' });
  await a.ask('room:size', { size: 8 });
  await until(() => a.room && a.room.size === 8, 'eight seats');
  await a.ask('room:seat', { seat: 6 });
  await a.ask('room:bot', { seat: 2, on: true });
  await a.ask('room:bot', { seat: 3, on: true });
  await until(() => a.room.seats.filter(Boolean).length === 3, 'three at the table');
  await a.ask('room:start');
  await until(() => a.room.status !== 'lobby', 'the game');
  assert.equal(a.room.game.arms, 4, 'three players: the classic board');
  assert.equal(a.room.size, 4);
  assert.deepEqual(a.room.seats.map((s) => (s ? (s.bot ? 'bot' : s.name) : null)), ['bot', 'bot', 'Solo', null], 'same order around the table');
});

test('one person and seven computers play an eight-player game to the end', async () => {
  const a = player('Lone', { autoplay: true });
  await a.ready;
  await a.ask('room:create', { kind: 'friends', mode: 'classic' });
  await a.ask('room:size', { size: 8 });
  await until(() => a.room && a.room.size === 8, 'eight seats');
  for (let seat = 1; seat < 8; seat++) await a.ask('room:bot', { seat, on: true });
  await a.ask('room:start');
  await until(() => a.room.status === 'over', 'the end of the game', 60000);
  const g = a.room.game;
  assert.equal(g.arms, 8);
  assert.equal(g.ranks.length, 8);
  assert.deepEqual([...g.ranks].sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
});
