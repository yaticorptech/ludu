'use strict';
/**
 * Ludo rules engine — pure game state, no networking.
 *
 * Board model
 *  - The shared track has 52 squares, numbered clockwise from red's start square.
 *  - Each token stores a position RELATIVE to its own colour:
 *      -1        in the yard
 *      0..50     on the shared track (0 = that colour's start square)
 *      51..55    in that colour's home column
 *      56        home
 *  - Colours: 0 red, 1 green, 2 yellow, 3 blue (clockwise). Teams are opposite
 *    seats: red + yellow vs green + blue.
 */
const { randomInt } = require('crypto');

const COLORS = ['red', 'green', 'yellow', 'blue'];
const TRACK_LEN = 52;
const START = [0, 13, 26, 39];
const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]); // start squares + star squares
const YARD = -1;
const LAST_TRACK = 50;
const HOME = 56;
const TOKENS = 4;

const absPos = (color, rel) => (START[color] + rel) % TRACK_LEN;
const onTrack = (rel) => rel >= 0 && rel <= LAST_TRACK;
const teamOf = (color) => color % 2;
const partnerOf = (color) => (color + 2) % 4;

function createGame({ colors, teamMode = false, first } = {}) {
  const order = [...new Set(colors || [])]
    .filter((c) => Number.isInteger(c) && c >= 0 && c < 4)
    .sort((a, b) => a - b);
  if (order.length < 2) throw new Error('Need at least two players');
  if (teamMode && order.length !== 4) throw new Error('Team games need four players');
  const players = {};
  for (const c of order) players[c] = { color: c, tokens: Array(TOKENS).fill(YARD), rank: null, captures: 0 };
  return {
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

const isDone = (state, color) => state.players[color].tokens.every((t) => t === HOME);

/** In team games a player whose own tokens are all home plays their partner's tokens. */
function moveColorFor(state, color) {
  if (state.teamMode && isDone(state, color)) return partnerOf(color);
  return color;
}

function canMove(rel, dice) {
  if (rel === HOME) return false;
  if (rel === YARD) return dice === 6;
  return rel + dice <= HOME;
}

function legalMoves(state, color, dice) {
  const out = [];
  state.players[color].tokens.forEach((rel, i) => {
    if (canMove(rel, dice)) out.push(i);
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
  const player = state.players[color];
  const from = player.tokens[token];
  const to = from === YARD ? 0 : from + dice;
  player.tokens[token] = to;

  const ev = { type: 'move', color, by: state.turn, token, from, to, captures: [] };
  const events = [ev];
  let bonus = dice === 6;

  if (onTrack(to)) {
    const square = absPos(color, to);
    if (!SAFE.has(square)) {
      for (const oc of state.order) {
        if (oc === color) continue;
        if (state.teamMode && teamOf(oc) === teamOf(color)) continue;
        const opp = state.players[oc];
        opp.tokens.forEach((rel, i) => {
          if (onTrack(rel) && absPos(oc, rel) === square) {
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
  if (to === HOME) bonus = true;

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
