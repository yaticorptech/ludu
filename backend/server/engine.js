'use strict';
/**
 * Ludo rules engine — pure game state, no networking.
 *
 * Board model
 *  - A board has one arm per seat: 4 (the classic cross), 6 or 8. Every arm adds 13 squares to
 *    the shared track, so it has 52, 78 or 104 squares, numbered clockwise from red's start.
 *  - Each token stores a position RELATIVE to its own colour. On the classic board:
 *      -1        in the yard
 *      0..50     on the shared track (0 = that colour's start square)
 *      51..55    in that colour's home column
 *      56        home
 *    On the bigger boards the track part is longer: home is 82 (6 arms) or 108 (8 arms).
 *  - Colours: 0 red, 1 green, 2 yellow, 3 blue, 4 pink, 5 teal, 6 orange, 7 purple (clockwise).
 *    Teams (classic board only) are opposite seats: red + yellow vs green + blue.
 */
const { randomInt } = require('crypto');

const COLORS = ['red', 'green', 'yellow', 'blue', 'pink', 'teal', 'orange', 'purple'];
const SIZES = [4, 6, 8]; // arms a board can have
const YARD = -1;
const TOKENS = 4;

/** The numbers that describe a board with this many arms. */
function geometry(arms) {
  const n = SIZES.includes(arms) ? arms : 4;
  const start = Array.from({ length: n }, (_, c) => c * 13);
  return {
    arms: n,
    trackLen: n * 13,
    start,
    safe: new Set(start.flatMap((s) => [s, s + 8])), // start squares + star squares
    last: n * 13 - 2, // last square on the shared track, relative to the colour
    home: n * 13 + 4,
  };
}
const GEO = Object.fromEntries(SIZES.map((n) => [n, geometry(n)]));
const geo = (state) => GEO[state.arms] || GEO[4];

// the classic board's numbers, by name
const { trackLen: TRACK_LEN, start: START, safe: SAFE, last: LAST_TRACK, home: HOME } = GEO[4];

/** `arms` is 4 unless given; pass state.arms for the bigger boards. */
const absPos = (color, rel, arms = 4) => (GEO[arms].start[color] + rel) % GEO[arms].trackLen;
const onTrack = (rel, arms = 4) => rel >= 0 && rel <= GEO[arms].last;
const teamOf = (color) => color % 2;
const partnerOf = (color) => (color + 2) % 4;

function createGame({ colors, teamMode = false, first, arms = 4 } = {}) {
  if (!SIZES.includes(arms)) throw new Error('A board has 4, 6 or 8 arms');
  const order = [...new Set(colors || [])]
    .filter((c) => Number.isInteger(c) && c >= 0 && c < arms)
    .sort((a, b) => a - b);
  if (order.length < 2) throw new Error('Need at least two players');
  if (teamMode && (order.length !== 4 || arms !== 4)) throw new Error('Team games need four players');
  const players = {};
  for (const c of order) players[c] = { color: c, tokens: Array(TOKENS).fill(YARD), rank: null, captures: 0 };
  return {
    arms,
    home: GEO[arms].home, // where a token's journey ends, for whoever draws the board
    teamMode: !!teamMode,
    order,
    players,
    turn: order.includes(first) ? first : order[randomInt(order.length)],
    phase: 'roll', // 'roll' | 'move' | 'over'
    dice: null,
    sixes: 0, // consecutive sixes by the current player
    movable: [], // token indexes that may move (phase === 'move')
    moveColor: null, // whose tokens are being moved (partner's, once your own are home)
    ranks: [], // colours in finishing order
    winnerTeam: null,
    over: false,
    turnNo: 0,
  };
}

const isDone = (state, color) => state.players[color].tokens.every((t) => t === geo(state).home);

/** In team games a player whose own tokens are all home plays their partner's tokens. */
function moveColorFor(state, color) {
  if (state.teamMode && isDone(state, color)) return partnerOf(color);
  return color;
}

function canMove(rel, dice, home) {
  if (rel === home) return false;
  if (rel === YARD) return dice === 6;
  return rel + dice <= home;
}

function legalMoves(state, color, dice) {
  const out = [];
  const { home } = geo(state);
  state.players[color].tokens.forEach((rel, i) => {
    if (canMove(rel, dice, home)) out.push(i);
  });
  return out;
}

function passTurn(state, events) {
  const n = state.order.length;
  let idx = state.order.indexOf(state.turn);
  for (let i = 0; i < n; i++) {
    idx = (idx + 1) % n;
    const c = state.order[idx];
    if (state.teamMode || !isDone(state, c)) {
      state.turn = c;
      break;
    }
  }
  state.sixes = 0;
  state.phase = 'roll';
  state.movable = [];
  state.moveColor = null;
  state.turnNo++;
  events.push({ type: 'turn', color: state.turn });
}

function rollAgain(state, events) {
  state.phase = 'roll';
  state.movable = [];
  state.moveColor = null;
  events.push({ type: 'turn', color: state.turn, again: true });
}

/** Roll the dice for the current player. `value` is only passed by tests. */
function roll(state, value) {
  if (state.over || state.phase !== 'roll') return { ok: false, error: 'Not time to roll' };
  const dice = Number.isInteger(value) && value >= 1 && value <= 6 ? value : randomInt(1, 7);
  const color = state.turn;
  const events = [{ type: 'roll', color, dice }];
  state.dice = dice;
  state.sixes = dice === 6 ? state.sixes + 1 : 0;

  if (state.sixes === 3) {
    events.push({ type: 'void', color });
    passTurn(state, events);
    return { ok: true, events };
  }

  const mc = moveColorFor(state, color);
  const movable = legalMoves(state, mc, dice);
  if (movable.length === 0) {
    events.push({ type: 'nomove', color, dice });
    if (dice === 6) rollAgain(state, events);
    else passTurn(state, events);
    return { ok: true, events };
  }
  state.moveColor = mc;
  state.movable = movable;
  state.phase = 'move';
  return { ok: true, events };
}

/** Move one of the tokens listed in `state.movable`. */
function move(state, token) {
  if (state.over || state.phase !== 'move') return { ok: false, error: 'Not time to move' };
  if (!state.movable.includes(token)) return { ok: false, error: 'That token cannot move' };

  const color = state.moveColor;
  const dice = state.dice;
  const { arms, safe, home } = geo(state);
  const player = state.players[color];
  const from = player.tokens[token];
  const to = from === YARD ? 0 : from + dice;
  player.tokens[token] = to;

  const ev = { type: 'move', color, by: state.turn, token, from, to, captures: [] };
  const events = [ev];
  let bonus = dice === 6;

  if (onTrack(to, arms)) {
    const square = absPos(color, to, arms);
    if (!safe.has(square)) {
      for (const oc of state.order) {
        if (oc === color) continue;
        if (state.teamMode && teamOf(oc) === teamOf(color)) continue;
        const opp = state.players[oc];
        opp.tokens.forEach((rel, i) => {
          if (onTrack(rel, arms) && absPos(oc, rel, arms) === square) {
            opp.tokens[i] = YARD;
            ev.captures.push({ color: oc, token: i, from: rel });
          }
        });
      }
      if (ev.captures.length) {
        bonus = true;
        state.players[state.turn].captures += ev.captures.length;
      }
    }
  }
  if (to === home) bonus = true;

  if (isDone(state, color)) {
    events.push({ type: 'finish', color });
    if (state.teamMode) {
      if (isDone(state, partnerOf(color))) {
        state.winnerTeam = teamOf(color);
        state.ranks = state.order
          .filter((c) => teamOf(c) === state.winnerTeam)
          .concat(state.order.filter((c) => teamOf(c) !== state.winnerTeam));
        state.over = true;
      }
    } else {
      state.ranks.push(color);
      player.rank = state.ranks.length;
      const left = state.order.filter((c) => !isDone(state, c));
      if (left.length <= 1) {
        for (const c of left) {
          state.ranks.push(c);
          state.players[c].rank = state.ranks.length;
        }
        state.over = true;
      }
    }
  }

  if (state.over) {
    state.phase = 'over';
    state.movable = [];
    state.moveColor = null;
    events.push({ type: 'over', ranks: state.ranks.slice(), winnerTeam: state.winnerTeam });
    return { ok: true, events };
  }

  const stillPlaying = state.teamMode || !isDone(state, state.turn);
  if (bonus && stillPlaying) rollAgain(state, events);
  else passTurn(state, events);
  return { ok: true, events };
}

module.exports = {
  COLORS,
  SIZES,
  geometry: (arms) => GEO[arms] || GEO[4],
  TRACK_LEN,
  START,
  SAFE,
  YARD,
  LAST_TRACK,
  HOME,
  TOKENS,
  absPos,
  onTrack,
  teamOf,
  partnerOf,
  createGame,
  isDone,
  moveColorFor,
  legalMoves,
  roll,
  move,
};
