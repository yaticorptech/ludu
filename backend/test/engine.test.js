'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../server/engine');
const { chooseMove } = require('../server/bot');

const game = (opts) => E.createGame({ colors: [0, 1, 2, 3], first: 0, ...opts });

test('geometry: starts are 13 apart and every start is safe', () => {
  assert.deepEqual(E.START, [0, 13, 26, 39]);
  for (const s of E.START) assert.ok(E.SAFE.has(s));
  assert.equal(E.SAFE.size, 8);
  // the last shared square for each colour is the one just before its own start, minus one
  assert.equal(E.absPos(0, 50), 50);
  assert.equal(E.absPos(1, 50), 11);
  assert.equal(E.absPos(2, 50), 24);
  assert.equal(E.absPos(3, 50), 37);
});

test('a six is needed to leave the yard; otherwise the turn passes', () => {
  const g = game();
  let r = E.roll(g, 3);
  assert.equal(g.turn, 1);
  assert.equal(g.phase, 'roll');
  assert.ok(r.events.some((e) => e.type === 'nomove'));
  r = E.roll(g, 6);
  assert.equal(g.phase, 'move');
  assert.deepEqual(g.movable, [0, 1, 2, 3]);
  E.move(g, 2);
  assert.equal(g.players[1].tokens[2], 0);
  assert.equal(g.turn, 1, 'six gives another roll');
  assert.equal(g.phase, 'roll');
});

test('three sixes in a row forfeit the turn', () => {
  const g = game();
  E.roll(g, 6);
  E.move(g, 0);
  E.roll(g, 6);
  E.move(g, 0);
  const before = g.players[0].tokens.slice();
  const r = E.roll(g, 6);
  assert.ok(r.events.some((e) => e.type === 'void'));
  assert.deepEqual(g.players[0].tokens, before);
  assert.equal(g.turn, 1);
  assert.equal(g.sixes, 0);
});

test('rolling out of turn or moving an illegal token is rejected', () => {
  const g = game();
  E.roll(g, 6);
  assert.equal(E.roll(g, 2).ok, false);
  assert.equal(E.move(g, 9).ok, false);
  E.move(g, 0);
  assert.equal(E.move(g, 0).ok, false);
});

test('capture sends the victim home and gives a bonus roll', () => {
  const g = game();
  g.players[0].tokens[0] = 10; // red on absolute square 10
  g.players[1].tokens[1] = 1; // green on absolute square 14; red reaches it with a 4
  const r1 = E.roll(g, 4);
  assert.ok(r1.ok);
  assert.equal(g.phase, 'move');
  const r2 = E.move(g, 0);
  const mv = r2.events.find((e) => e.type === 'move');
  assert.deepEqual(mv.captures, [{ color: 1, token: 1, from: 1 }]);
  assert.equal(g.players[1].tokens[1], E.YARD);
  assert.equal(g.players[0].captures, 1);
  assert.equal(g.turn, 0, 'capture gives another roll');
  assert.equal(g.phase, 'roll');
});

test('tokens on safe squares cannot be captured', () => {
  const g = game();
  g.players[0].tokens[0] = 4; // red on absolute 4
  g.players[1].tokens[0] = 47; // green on absolute (13 + 47) % 52 = 8  (a star square)
  E.roll(g, 4);
  const r = E.move(g, 0);
  assert.equal(r.events[0].captures.length, 0);
  assert.equal(g.players[1].tokens[0], 47);
  assert.equal(g.turn, 1);
});

test('team mates are never captured in team mode', () => {
  const g = game({ teamMode: true });
  g.players[0].tokens[0] = 1; // red on absolute 1
  g.players[2].tokens[0] = 29; // yellow (26 + 29) % 52 = 3
  g.players[1].tokens[0] = 42; // green (13 + 42) % 52 = 3
  E.roll(g, 2);
  const r = E.move(g, 0);
  const mv = r.events[0];
  assert.deepEqual(mv.captures, [{ color: 1, token: 0, from: 42 }]);
  assert.equal(g.players[2].tokens[0], 29, 'partner untouched');
});

test('home needs an exact roll and gives a bonus roll', () => {
  const g = game();
  g.players[0].tokens = [53, E.HOME, E.HOME, 20];
  E.roll(g, 5); // 53 + 5 > 56, only the token on 20 may move
  assert.deepEqual(g.movable, [3]);
  E.move(g, 3);
  assert.equal(g.turn, 1);
  g.turn = 0;
  E.roll(g, 3);
  assert.deepEqual(g.movable, [0, 3]);
  const r = E.move(g, 0);
  assert.equal(g.players[0].tokens[0], E.HOME);
  assert.ok(r.events.some((e) => e.type === 'turn' && e.again));
  assert.equal(g.turn, 0);
});

test('classic: finishing order becomes the ranking and the game ends with one player left', () => {
  const g = E.createGame({ colors: [0, 1, 2], first: 0 });
  g.players[0].tokens = [55, E.HOME, E.HOME, E.HOME];
  E.roll(g, 1);
  let r = E.move(g, 0);
  assert.ok(r.events.some((e) => e.type === 'finish' && e.color === 0));
  assert.equal(g.over, false);
  assert.deepEqual(g.ranks, [0]);
  assert.equal(g.turn, 1, 'a finished player does not keep the turn');

  g.players[1].tokens = [55, E.HOME, E.HOME, E.HOME];
  E.roll(g, 1);
  r = E.move(g, 0);
  assert.equal(g.over, true);
  assert.deepEqual(g.ranks, [0, 1, 2]);
  assert.equal(g.players[2].rank, 3);
  assert.equal(E.roll(g, 6).ok, false);
});

test('classic: finished players are skipped in the turn order', () => {
  const g = E.createGame({ colors: [0, 1, 2], first: 2 });
  g.players[0].tokens = [E.HOME, E.HOME, E.HOME, E.HOME];
  g.players[0].rank = 1;
  g.ranks = [0];
  E.roll(g, 2); // yellow, no move
  assert.equal(g.turn, 1, 'red is skipped');
});

test('team: a finished player rolls for their partner, team wins when both are home', () => {
  const g = game({ teamMode: true });
  g.players[0].tokens = [E.HOME, E.HOME, E.HOME, E.HOME];
  g.players[2].tokens = [54, E.HOME, E.HOME, E.HOME];
  assert.equal(E.moveColorFor(g, 0), 2);
  E.roll(g, 2);
  assert.equal(g.moveColor, 2);
  assert.deepEqual(g.movable, [0]);
  const r = E.move(g, 0);
  assert.equal(g.over, true);
  assert.equal(g.winnerTeam, 0);
  assert.deepEqual(g.ranks, [0, 2, 1, 3]);
  assert.ok(r.events.some((e) => e.type === 'over'));
});

test('team: one player finishing does not end the game', () => {
  const g = game({ teamMode: true });
  g.players[0].tokens = [55, E.HOME, E.HOME, E.HOME];
  E.roll(g, 1);
  E.move(g, 0);
  assert.equal(g.over, false);
  assert.equal(g.turn, 0, 'reaching home still gives the bonus roll');
  E.roll(g, 6);
  assert.equal(g.moveColor, 2, 'bonus roll is played with the partner tokens');
});

test('createGame validates players', () => {
  assert.throws(() => E.createGame({ colors: [1] }));
  assert.throws(() => E.createGame({ colors: [0, 1, 2], teamMode: true }));
});

function checkInvariants(g) {
  const bySquare = new Map();
  for (const c of g.order) {
    for (const rel of g.players[c].tokens) {
      assert.ok(rel >= -1 && rel <= E.HOME, `position in range: ${rel}`);
      if (!E.onTrack(rel)) continue;
      const sq = E.absPos(c, rel);
      if (E.SAFE.has(sq)) continue;
      const side = g.teamMode ? E.teamOf(c) : c;
      if (!bySquare.has(sq)) bySquare.set(sq, side);
      assert.equal(bySquare.get(sq), side, `rivals share unsafe square ${sq}`);
    }
  }
}

function playOut(g) {
  let steps = 0;
  while (!g.over) {
    assert.ok(++steps < 30000, 'game should terminate');
    const turnBefore = g.turn;
    if (g.phase === 'roll') {
      assert.ok(E.roll(g).ok);
    } else {
      assert.ok(g.movable.length > 0);
      assert.equal(g.turn, turnBefore);
      assert.ok(E.move(g, chooseMove(g)).ok);
    }
    checkInvariants(g);
  }
  return steps;
}

test('simulation: 200 classic games with 2, 3 and 4 computer players all finish cleanly', () => {
  for (let i = 0; i < 200; i++) {
    const colors = [[0, 2], [0, 1, 2], [0, 1, 2, 3], [1, 3]][i % 4];
    const g = E.createGame({ colors });
    playOut(g);
    assert.equal(g.ranks.length, colors.length);
    assert.deepEqual([...g.ranks].sort(), colors);
    // everyone except the last-placed player has all four tokens home
    g.ranks.slice(0, -1).forEach((c) => assert.ok(E.isDone(g, c)));
    assert.ok(!E.isDone(g, g.ranks[g.ranks.length - 1]));
  }
});

test('simulation: 200 team games finish with exactly one winning team', () => {
  const wins = [0, 0];
  for (let i = 0; i < 200; i++) {
    const g = E.createGame({ colors: [0, 1, 2, 3], teamMode: true });
    playOut(g);
    assert.ok(g.winnerTeam === 0 || g.winnerTeam === 1);
    const winners = g.order.filter((c) => E.teamOf(c) === g.winnerTeam);
    winners.forEach((c) => assert.ok(E.isDone(g, c)));
    wins[g.winnerTeam]++;
  }
  assert.ok(wins[0] > 40 && wins[1] > 40, `both teams should win sometimes: ${wins}`);
});
