'use strict';
// The website's board geometry (frontend/js/geometry.js): the classic board must be exactly where
// it always was, and the six- and eight-armed boards must hang together.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const E = require('../server/engine');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'js', 'geometry.js')).href);
const near = (a, b, what) => assert.ok(Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6, `${what}: ${a} vs ${b}`);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// the classic board as it was drawn before, on a 15 x 15 grid: [column, row] of each square
const TRACK = [
  [1, 6], [2, 6], [3, 6], [4, 6], [5, 6], [6, 5], [6, 4], [6, 3], [6, 2], [6, 1], [6, 0], [7, 0], [8, 0],
  [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [9, 6], [10, 6], [11, 6], [12, 6], [13, 6], [14, 6], [14, 7], [14, 8],
  [13, 8], [12, 8], [11, 8], [10, 8], [9, 8], [8, 9], [8, 10], [8, 11], [8, 12], [8, 13], [8, 14], [7, 14], [6, 14],
  [6, 13], [6, 12], [6, 11], [6, 10], [6, 9], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8], [0, 7], [0, 6],
];
const HOMECOL = [
  [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
  [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
  [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
  [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],
];
const YARD_ORIGIN = [[0, 0], [9, 0], [9, 9], [0, 9]];
const HOME_SPOTS_RED = [[6.42, 6.92], [6.42, 7.5], [6.42, 8.08], [6.98, 7.5]];
const grid = (g, p) => [p[0] + g.span / 2, p[1] + g.span / 2];

test('classic board: every square, yard and home spot is where it was', async () => {
  const { boardGeometry } = await load();
  const g = boardGeometry(4, 3); // blue bottom-left: the board as printed
  assert.equal(g.span, 15);
  assert.equal(g.home, E.HOME);
  assert.equal(g.last, E.LAST_TRACK);
  TRACK.forEach(([x, y], i) => {
    near(grid(g, g.track(i).p), [x + 0.5, y + 0.5], `track square ${i}`);
    assert.equal(Math.abs(g.track(i).deg % 90), 0, 'no turned tiles on the classic board');
    assert.equal(g.isSafe(i), E.SAFE.has(i));
    assert.equal(g.startOf(i), E.START.indexOf(i));
  });
  for (let c = 0; c < 4; c++) {
    HOMECOL[c].forEach(([x, y], j) => near(grid(g, g.homeColumn(c)[j]), [x + 0.5, y + 0.5], `home column ${c}/${j}`));
    const y = g.yard(c);
    near(grid(g, y.centre), [YARD_ORIGIN[c][0] + 3, YARD_ORIGIN[c][1] + 3], `yard ${c}`);
    assert.equal(y.round, false);
    assert.equal(y.size, 3);
    assert.equal(y.scale, 1.3);
    assert.deepEqual(y.spots.map((p) => grid(g, p)).sort(), [[2, 2], [4, 2], [2, 4], [4, 4]].map(([dx, dy]) => [YARD_ORIGIN[c][0] + dx, YARD_ORIGIN[c][1] + dy]).sort(), `yard spots ${c}`);
    // a token's whole journey, as the engine counts it
    for (let rel = 0; rel <= E.LAST_TRACK; rel++) near(grid(g, g.tokenAt(c, rel, 0)), TRACK[E.absPos(c, rel)].map((v) => v + 0.5), `colour ${c} rel ${rel}`);
    for (let j = 0; j < 5; j++) near(grid(g, g.tokenAt(c, E.LAST_TRACK + 1 + j, 0)), HOMECOL[c][j].map((v) => v + 0.5), `colour ${c} home column ${j}`);
  }
  HOME_SPOTS_RED.forEach((p, t) => near(grid(g, g.tokenAt(0, E.HOME, t)), p, `red home spot ${t}`));
  near(grid(g, g.entry(0).at), [0.5, 7.5], 'red turns in at the left edge');
  assert.deepEqual(g.entry(0).dir, [1, 0]);
  assert.deepEqual(g.homeTriangle(0).map((p) => grid(g, p)).sort(), [[6, 6], [6, 9], [7.5, 7.5]].sort());

  // turned for another player: that player's yard is bottom-left
  for (let v = 0; v < 4; v++) near(grid(boardGeometry(4, v), boardGeometry(4, v).yard(v).centre), [3, 12], `yard of the viewer ${v}`);
});

test('six- and eight-armed boards: one unbroken track, nothing overlapping, everything inside the board', async () => {
  const { boardGeometry } = await load();
  for (const arms of [6, 8]) {
    const eg = E.geometry(arms);
    for (const view of [0, arms - 1]) {
      const g = boardGeometry(arms, view);
      assert.equal(g.home, eg.home);
      assert.equal(g.last, eg.last);
      assert.equal(g.trackLen, eg.trackLen);
      const squares = [];
      for (let i = 0; i < g.trackLen; i++) {
        const { p } = g.track(i);
        squares.push(p);
        assert.equal(g.isSafe(i), eg.safe.has(i), `safe ${i}`);
        assert.equal(g.startOf(i), eg.start.indexOf(i));
        // each step is to a neighbouring square (the hop from one arm to the next is a short diagonal)
        const step = dist(p, g.track((i + 1) % g.trackLen).p);
        assert.ok(step > 0.7 && step < 1.6, `${arms} arms: step ${i} -> ${i + 1} is ${step.toFixed(2)} squares`);
      }
      for (let c = 0; c < arms; c++) {
        const col = g.homeColumn(c);
        squares.push(...col);
        assert.ok(Math.abs(dist(g.tokenAt(c, g.last, 0), col[0]) - 1) < 1e-6, 'the home column starts next to the last track square');
        assert.ok(Math.abs(dist(g.entry(c).at, g.tokenAt(c, g.last, 0))) < 1e-6);
        for (let j = 0; j < 5; j++) near(g.tokenAt(c, g.last + 1 + j, 0), col[j], `home column ${c}/${j}`);
        const y = g.yard(c);
        assert.equal(y.round, true);
        // the yard touches neither the squares nor the edge of the board
        for (const p of squares) assert.ok(dist(p, y.centre) > y.size + 0.5, `${arms} arms: yard ${c} overlaps a square`);
        assert.ok(Math.abs(y.centre[0]) + y.size <= g.span / 2 && Math.abs(y.centre[1]) + y.size <= g.span / 2, `${arms} arms: yard ${c} inside the board`);
        assert.equal(new Set(y.spots.map(String)).size, 4);
        for (const s of y.spots) assert.ok(dist(s, y.centre) < y.size * 0.75, 'spots inside the yard');
        assert.equal(new Set(g.homeSpots(c).map(String)).size, 4);
        // the yard is next to the colour's own start square
        assert.ok(dist(y.centre, g.tokenAt(c, 0, 0)) < dist(y.centre, g.tokenAt((c + 2) % arms, 0, 0)));
      }
      // no two squares in the same place, and all of them on the board
      for (let i = 0; i < squares.length; i++) {
        assert.ok(Math.abs(squares[i][0]) + 0.5 <= g.span / 2 && Math.abs(squares[i][1]) + 0.5 <= g.span / 2, `${arms} arms: square ${i} inside the board`);
        for (let j = i + 1; j < squares.length; j++) assert.ok(dist(squares[i], squares[j]) > 0.9, `${arms} arms: squares ${i} and ${j} overlap`);
      }
      // the viewer's yard is bottom-left; yards are split evenly left and right
      const mine = g.yard(view).centre;
      assert.ok(mine[0] < 0 && mine[1] > 0, `${arms} arms: my yard is bottom-left`);
      const left = Array.from({ length: arms }, (_, c) => g.yard(c).centre).filter((p) => p[0] < 0).length;
      assert.equal(left, arms / 2);
    }
  }
});

test('seats around the table: mine bottom-left, the others clockwise', async () => {
  const { seatRows } = await load();
  const flat = (n) => seatRows(n).map((r) => `${r.where}:${r.seats.join(',')}`);
  assert.deepEqual(flat(4), ['top:1,2', 'bottom:0,3']);
  assert.deepEqual(flat(6), ['top:2,3', 'bottom:1,4', 'bottom:0,5']);
  assert.deepEqual(flat(8), ['top:3,4', 'top:2,5', 'bottom:1,6', 'bottom:0,7']);
});
