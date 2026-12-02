'use strict';
/** Computer player: scores every legal move and plays the best one. */
const E = require('./engine');

/** How many enemy tokens could land on `square` with one roll (1..6). */
function threats(state, color, square) {
  const { arms, trackLen, last } = E.geometry(state.arms);
  let n = 0;
  for (const oc of state.order) {
    if (oc === color) continue;
    if (state.teamMode && E.teamOf(oc) === E.teamOf(color)) continue;
    for (const rel of state.players[oc].tokens) {
      if (!E.onTrack(rel, arms)) continue;
      const gap = (square - E.absPos(oc, rel, arms) + trackLen) % trackLen;
      if (gap >= 1 && gap <= 6 && rel + gap <= last) n++;
    }
  }
  return n;
}

function scoreMove(state, token) {
  const { arms, safe, last, home } = E.geometry(state.arms);
  const color = state.moveColor;
  const dice = state.dice;
  const from = state.players[color].tokens[token];
  const to = from === E.YARD ? 0 : from + dice;
  let score = to * 0.4;

  if (to === home) score += 80;
  if (from === E.YARD) score += 45;
  if (to > last && from <= last) score += 30; // into the home column: safe for good

  if (E.onTrack(to, arms)) {
    const square = E.absPos(color, to, arms);
    if (safe.has(square)) {
      score += 25;
    } else {
      for (const oc of state.order) {
        if (oc === color) continue;
        if (state.teamMode && E.teamOf(oc) === E.teamOf(color)) continue;
        for (const rel of state.players[oc].tokens) {
          if (E.onTrack(rel, arms) && E.absPos(oc, rel, arms) === square) score += 100 + rel; // capture, prefer far-travelled victims
        }
      }
      score -= threats(state, color, square) * 9;
    }
  }
  if (E.onTrack(from, arms)) {
    const here = E.absPos(color, from, arms);
    if (!safe.has(here)) score += threats(state, color, here) * 14; // run away from danger
  }
  return score;
}

function chooseMove(state) {
  let best = state.movable[0];
  let bestScore = -Infinity;
  for (const t of state.movable) {
    const s = scoreMove(state, t) + Math.random() * 0.5;
    if (s > bestScore) {
      bestScore = s;
      best = t;
    }
  }
  return best;
}

module.exports = { chooseMove, scoreMove };
