// The board: drawn as SVG (so it stays sharp at any size), with the tokens and all the moving
// effects as HTML elements floating over it.
import { h, sleep } from './state.js';
import { sfx, buzz } from './sound.js';
import { boardGeometry } from './geometry.js';

const NS = 'http://www.w3.org/2000/svg';
const HEX = ['#e5484d', '#2fb170', '#f2b01e', '#3d7df6', '#ec5fa9', '#17b6c9', '#ff7d33', '#8e5bd9'];
const MAX_SEATS = HEX.length;
const STEP_MS = 160;

let boardEl, svg, layer, glows;
let T = { cell: '#fbf4e4', line: '#cdbf9c', inner: '#fffdf7', star: '#b3a37c', frame: '#2a1f12', trim: '#c9a25a' }; // board theme
let G = boardGeometry(4, 3); // the board in play: 4, 6 or 8 arms, turned so that "my" yard is bottom-left
let view = {}; // colour -> token positions as currently drawn
const toks = []; // toks[colour][token] -> element
const yardGlow = []; // one soft light per yard, lit for the player on turn
let onPick = () => {};

/** Board coordinates (origin in the middle) -> drawing coordinates (origin top-left). */
const D = ([x, y]) => [x + G.span / 2, y + G.span / 2];
const MID = () => [G.span / 2, G.span / 2];

/* ------------------------------------------------------------- colours */

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => {
  const A = rgb(a);
  const B = rgb(b);
  return `#${A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
};
const lighten = (c, t) => mix(c, '#ffffff', t);
const darken = (c, t) => mix(c, '#000000', t);

/* ------------------------------------------------------------- drawing */

function node(tag, attrs, parent = svg) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent.append(el);
  return el;
}

function starPoints(cx, cy, outer) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? outer * 0.45 : outer;
    const a = (Math.PI / 5) * i - Math.PI / 2;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(3)},${(cy + r * Math.sin(a)).toFixed(3)}`);
  }
  return pts.join(' ');
}
const points = (list) => list.map((p) => D(p).map((v) => +v.toFixed(3)).join(',')).join(' ');

function draw() {
  svg.replaceChildren();
  const S = G.span;
  const N = G.arms;
  const big = N > 4; // six or eight arms: round yards between the arms, on a felt table
  svg.setAttribute('viewBox', `0 0 ${S} ${S}`);
  boardEl.style.setProperty('--frame', T.frame);
  boardEl.style.setProperty('--trim', T.trim);

  const defs = node('defs', {});
  const gradient = (kind, id, stops, attrs) => {
    const g = node(kind, { id: `lk-${id}`, ...attrs }, defs);
    for (const [offset, color, opacity] of stops) node('stop', { offset, 'stop-color': color, ...(opacity == null ? {} : { 'stop-opacity': opacity }) }, g);
    return `url(#lk-${id})`;
  };
  const diagonal = { x1: 0, y1: 0, x2: 1, y2: 1 };
  const yard = HEX.map((c, i) => gradient('linearGradient', `yard${i}`, [[0, lighten(c, 0.24)], [0.5, c], [1, darken(c, 0.22)]], diagonal));
  const tint = HEX.map((c, i) => gradient('linearGradient', `tint${i}`, [[0, lighten(c, 0.2)], [1, darken(c, 0.1)]], diagonal));
  const spot = HEX.map((c, i) => gradient('radialGradient', `spot${i}`, [[0, mix(T.inner, c, 0.22)], [0.75, mix(T.inner, c, 0.38)], [1, mix(T.inner, c, 0.6)]], { cx: 0.5, cy: 0.42, r: 0.6 }));
  const tile = gradient('linearGradient', 'tile', [[0, lighten(T.cell, 0.3)], [1, darken(T.cell, 0.03)]], diagonal);
  const gold = gradient('radialGradient', 'gold', [[0, '#fff3b0'], [0.55, '#ffcb3d'], [1, '#d18f0c']], { cx: 0.38, cy: 0.32, r: 0.75 });
  const gloss = gradient('linearGradient', 'gloss', [[0, '#ffffff', 0.16], [0.45, '#ffffff', 0], [0.55, '#000000', 0], [1, '#000000', 0.14]], diagonal);

  if (!big) {
    // the "grout" between the tiles
    node('rect', { x: 0, y: 0, width: S, height: S, fill: T.line });
  } else {
    // a felt table, with the grout only under the arms
    node('rect', { x: 0, y: 0, width: S, height: S, fill: darken(T.frame, 0.12) });
    node('circle', { cx: S / 2, cy: S / 2, r: S / 2 - 0.22, fill: mix(T.frame, T.line, 0.13), stroke: T.trim, 'stroke-opacity': 0.6, 'stroke-width': 0.09 });
    for (let c = 0; c < N; c++) node('polygon', { points: points(G.armCorners(c, 0.05)), fill: T.line });
  }

  // the yards
  for (let c = 0; c < N; c++) {
    const y = G.yard(c);
    const [cx, cy] = D(y.centre);
    const k = y.round ? y.spots[1][0] - y.spots[0][0] : 2; // distance between two spots
    if (!y.round) {
      node('rect', { x: cx - 3, y: cy - 3, width: 6, height: 6, fill: yard[c] });
      node('rect', { x: cx - 2.62, y: cy - 2.62, width: 5.24, height: 5.24, rx: 1.05, fill: 'none', stroke: '#ffffff', 'stroke-opacity': 0.3, 'stroke-width': 0.07 });
      node('rect', { x: cx - 2.2, y: cy - 2.08, width: 4.4, height: 4.4, rx: 0.9, fill: '#000000', 'fill-opacity': 0.22 });
      node('rect', { x: cx - 2.2, y: cy - 2.2, width: 4.4, height: 4.4, rx: 0.9, fill: T.inner });
    } else {
      node('circle', { cx, cy: cy + 0.12, r: y.size, fill: '#000000', 'fill-opacity': 0.3 });
      node('circle', { cx, cy, r: y.size, fill: yard[c] });
      node('circle', { cx, cy, r: y.size * 0.93, fill: 'none', stroke: '#ffffff', 'stroke-opacity': 0.35, 'stroke-width': 0.06 });
      node('circle', { cx, cy, r: y.size * 0.85, fill: T.inner });
    }
    for (const p of y.spots) {
      const [x, yy] = D(p);
      node('circle', { cx: x, cy: yy, r: 0.37 * k, fill: tint[c] });
      node('circle', { cx: x, cy: yy, r: 0.3 * k, fill: spot[c] });
    }
  }

  // the track: raised tiles (turned with their arm on the bigger boards)
  const tileAt = (p, fill, deg) => {
    const [x, y] = D(p);
    const turned = Math.abs(deg % 90) > 1e-6;
    node('rect', { x: x - 0.46, y: y - 0.46, width: 0.92, height: 0.92, rx: 0.14, fill, ...(turned ? { transform: `rotate(${+deg.toFixed(4)} ${+x.toFixed(4)} ${+y.toFixed(4)})` } : {}) });
    return [x, y];
  };
  for (let i = 0; i < G.trackLen; i++) {
    const owner = G.startOf(i);
    const { p, deg } = G.track(i);
    const [x, y] = tileAt(p, owner >= 0 ? tint[owner] : tile, deg);
    if (!G.isSafe(i)) continue;
    if (owner >= 0) node('polygon', { points: starPoints(x, y, 0.33), fill: '#ffffff', 'fill-opacity': 0.95, stroke: darken(HEX[owner], 0.25), 'stroke-width': 0.03, 'stroke-linejoin': 'round' });
    else node('polygon', { points: starPoints(x, y, 0.34), fill: gold, stroke: '#a9770b', 'stroke-width': 0.045, 'stroke-linejoin': 'round' });
  }
  for (let c = 0; c < N; c++) for (const p of G.homeColumn(c)) tileAt(p, tint[c], G.deg(c));

  // little arrows showing where each colour turns towards home
  for (let c = 0; c < N; c++) {
    const { at, dir: d } = G.entry(c);
    const a = D(at);
    const n = [-d[1], d[0]];
    const tip = [a[0] + d[0] * 0.3, a[1] + d[1] * 0.3];
    const back = [a[0] - d[0] * 0.2, a[1] - d[1] * 0.2];
    const pts = [tip, [back[0] + n[0] * 0.27, back[1] + n[1] * 0.27], [back[0] - n[0] * 0.27, back[1] - n[1] * 0.27]];
    node('polygon', { points: pts.map((p) => p.map((v) => v.toFixed(3)).join(',')).join(' '), fill: tint[c], stroke: darken(HEX[c], 0.2), 'stroke-width': 0.03, 'stroke-linejoin': 'round' });
  }

  // home: one slice per colour around a gold medallion
  const [mx, my] = MID();
  node('polygon', { points: points(Array.from({ length: N }, (_, c) => G.homeTriangle(c)[0])), fill: T.line });
  for (let c = 0; c < N; c++) {
    node('polygon', { points: points(G.homeTriangle(c)), fill: yard[c], stroke: lighten(T.cell, 0.4), 'stroke-width': 0.07, 'stroke-linejoin': 'round' });
  }
  node('circle', { cx: mx, cy: my, r: 0.46, fill: lighten(T.cell, 0.4) });
  node('circle', { cx: mx, cy: my, r: 0.38, fill: gold, stroke: '#a9770b', 'stroke-width': 0.04 });
  node('polygon', { points: starPoints(mx, my + 0.02, 0.24), fill: '#ffffff', 'fill-opacity': 0.92 });

  // a soft sheen over everything, light from the top-left
  node('rect', { x: 0, y: 0, width: S, height: S, fill: gloss, 'pointer-events': 'none' });
}

/* -------------------------------------------------------------- layout */

/** Centre of the square a token stands on, in drawing units. */
const centre = (color, rel, token) => D(G.tokenAt(color, rel, token));

function place(el, [x, y]) {
  el.style.left = `${((x - 0.5) / G.span) * 100}%`;
  el.style.top = `${((y - 0.5) / G.span) * 100}%`;
}

function put(el, at, scale) {
  place(el, at);
  el.style.setProperty('--s', scale);
}

/** Position every token; tokens sharing a square shrink and fan out. */
function layout() {
  const groups = new Map();
  const yardScale = G.yard(0).scale;
  for (let c = 0; c < MAX_SEATS; c++) {
    for (let t = 0; t < 4; t++) {
      const el = toks[c][t];
      const rel = view[c] ? view[c][t] : null;
      el.hidden = rel == null;
      if (rel == null) continue;
      if (rel === -1) put(el, centre(c, rel, t), yardScale);
      else if (rel >= G.home) put(el, centre(c, rel, t), 0.56);
      else {
        const p = centre(c, rel, t);
        const key = p.map((v) => v.toFixed(3)).join(',');
        if (!groups.has(key)) groups.set(key, { p, els: [] });
        groups.get(key).els.push(el);
      }
    }
  }
  for (const { p, els } of groups.values()) {
    const n = els.length;
    if (n === 1) {
      put(els[0], p, 1);
      continue;
    }
    const spread = n === 2 ? 0.2 : 0.25;
    const scale = n === 2 ? 0.8 : n <= 4 ? 0.66 : 0.56;
    els.forEach((el, i) => {
      const a = (i / n) * Math.PI * 2 + (n === 2 ? 0 : -Math.PI / 2);
      put(el, [p[0] + spread * Math.cos(a), p[1] + spread * Math.sin(a)], scale);
    });
  }
}

function placeGlows() {
  yardGlow.forEach((glow, c) => {
    glow.hidden = c >= G.arms;
    if (glow.hidden) return;
    const y = G.yard(c);
    const [cx, cy] = D(y.centre);
    glow.classList.toggle('round', y.round);
    glow.style.width = glow.style.height = `${((y.size * 2) / G.span) * 100}%`;
    glow.style.left = `${((cx - y.size) / G.span) * 100}%`;
    glow.style.top = `${((cy - y.size) / G.span) * 100}%`;
  });
}

/* ------------------------------------------------------------- effects */

const cellPx = () => layer.clientWidth / G.span;

function fx(cls, at, color) {
  const el = h('i', { class: `${cls} c${color}` });
  place(el, at);
  layer.append(el);
  return el;
}

/** A ring spreading out from a square (a token landed here). */
function ripple(at, color, cls = 'ripple') {
  const el = fx(cls, at, color);
  el.addEventListener('animationend', () => el.remove());
  setTimeout(() => el.remove(), 900);
}

/** Sparks flying out of a square (capture, or reaching home). */
function burst(at, colors, count, reach, star = false) {
  if (!layer.animate) return;
  const unit = cellPx();
  for (let i = 0; i < count; i++) {
    const el = fx(star ? 'spark star' : 'spark', at, colors[i % colors.length]);
    if (star) el.textContent = '★';
    const a = (i / count) * Math.PI * 2 + Math.random() * 0.5;
    const d = unit * reach * (0.55 + Math.random() * 0.6);
    const fly = el.animate(
      [
        { transform: 'translate(0, 0) scale(1)', opacity: 1 },
        { transform: `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d}px) scale(${star ? 1.3 : 0.4}) rotate(${star ? 200 : 0}deg)`, opacity: 0 },
      ],
      { duration: 520 + Math.random() * 260, easing: 'cubic-bezier(0.1, 0.7, 0.3, 1)', fill: 'forwards' }
    );
    fly.onfinish = () => el.remove();
    setTimeout(() => el.remove(), 1200);
  }
}

function shake() {
  boardEl.classList.remove('shake');
  void boardEl.offsetWidth;
  boardEl.classList.add('shake');
  setTimeout(() => boardEl.classList.remove('shake'), 400);
}

/** One hop: the token leaps up and lands. */
function hop(el, big) {
  const body = el.firstChild;
  if (!body.animate) return;
  body.animate(
    [
      { transform: 'translateY(0) scale(1, 1)' },
      { transform: `translateY(${big ? -62 : -42}%) scale(${big ? 1.3 : 1.18})`, offset: 0.45 },
      { transform: 'translateY(0) scale(1.1, 0.86)', offset: 0.88 },
      { transform: 'translateY(0) scale(1, 1)' },
    ],
    { duration: big ? STEP_MS * 1.6 : STEP_MS, easing: 'ease-out' }
  );
}

/* ------------------------------------------------------------------ api */

export function init(el, pick) {
  boardEl = el;
  svg = el.querySelector('svg');
  layer = el.querySelector('.toks');
  glows = h('div', { class: 'glows' });
  el.insertBefore(glows, layer);
  onPick = pick;
  for (let c = 0; c < MAX_SEATS; c++) {
    yardGlow[c] = h('i', { class: `yglow c${c}` });
    glows.append(yardGlow[c]);
    toks[c] = [];
    for (let t = 0; t < 4; t++) {
      const tok = h('div', { class: `tok c${c}`, 'data-c': c, 'data-t': t, style: `--i:${c * 4 + t}`, hidden: true }, h('b'));
      toks[c][t] = tok;
      layer.append(tok);
    }
  }
  layer.addEventListener('click', (e) => {
    const tok = e.target.closest('.tok.can');
    if (tok) onPick(Number(tok.dataset.t));
  });
  draw();
  placeGlows();
}

/** Repaint the board in another theme (bought in the shop). Tokens are untouched. */
export function setTheme(theme) {
  if (!theme || theme.id === T.id) return;
  T = theme;
  if (svg) draw();
}

/** Start of a game: pick the board for this many seats, turn it so `viewColor` sits bottom-left, and drop the tokens into place. */
export function setup(game, viewColor) {
  G = boardGeometry(game.arms || 4, viewColor);
  boardEl.style.setProperty('--span', G.span);
  boardEl.classList.toggle('big', G.arms > 4);
  draw();
  placeGlows();
  clearMarks();
  layer.classList.add('snap');
  sync(game);
  void layer.offsetWidth; // apply positions without animating
  layer.classList.remove('snap');
  layer.classList.add('intro');
  setTimeout(() => layer.classList.remove('intro'), 1300);
}

/** Make the board match the server's state exactly. */
export function sync(game) {
  view = {};
  for (const c of game.order) view[c] = game.players[c].tokens.slice();
  layout();
}

/** Light up the yard of the player whose turn it is (null = nobody). */
export function setActive(color) {
  yardGlow.forEach((g, c) => g.classList.toggle('on', c === color));
}

function clearMarks() {
  for (const el of layer.querySelectorAll('.dest')) el.remove();
}

/**
 * Mark the tokens I may move, and show where each one would land.
 * `dice` is the number rolled; pass color = null to clear.
 */
export function setMovable(color, list, dice) {
  for (const row of toks) for (const el of row) el.classList.remove('can');
  clearMarks();
  if (color == null || !view[color]) return;
  const seen = new Set();
  for (const t of list) {
    toks[color][t].classList.add('can');
    const from = view[color][t];
    const to = from === -1 ? 0 : from + (dice || 0);
    if (!dice || seen.has(to)) continue;
    seen.add(to);
    fx('dest', to >= G.home ? MID() : centre(color, to, t), color);
  }
}

/** Walk a token square by square, then play out whatever it landed on. */
export async function animateMove(ev, fast) {
  if (!view[ev.color]) return;
  const el = toks[ev.color][ev.token];
  setMovable(null);
  if (!fast) {
    const path = [];
    if (ev.from === -1) path.push(0);
    else for (let r = ev.from + 1; r <= ev.to; r++) path.push(r);
    el.classList.add('moving');
    if (ev.from === -1) {
      // out of the yard: one big leap onto the start square
      put(el, centre(ev.color, 0, ev.token), 1.15);
      hop(el, true);
      sfx.out();
      await sleep(STEP_MS * 1.6);
    } else {
      let n = 0;
      for (const r of path) {
        put(el, centre(ev.color, r, ev.token), r >= G.home ? 0.56 : 1.15);
        hop(el, false);
        sfx.step({ n: n++ });
        await sleep(STEP_MS);
      }
    }
    el.classList.remove('moving');
  }

  view[ev.color][ev.token] = ev.to;
  for (const cap of ev.captures) {
    if (view[cap.color]) view[cap.color][cap.token] = -1;
    toks[cap.color][cap.token].classList.add('fly');
  }
  layout();
  if (fast) {
    for (const cap of ev.captures) toks[cap.color][cap.token].classList.remove('fly');
    return;
  }

  const at = centre(ev.color, ev.to, ev.token);
  if (ev.captures.length) {
    burst(at, [ev.captures[0].color, ev.color], 14, 2.1);
    ripple(at, ev.color, 'ripple big');
    shake();
    sfx.capture();
    buzz([40, 30, 90]);
    await sleep(520);
    for (const cap of ev.captures) toks[cap.color][cap.token].classList.remove('fly');
  } else if (ev.to >= G.home) {
    burst(MID(), [ev.color, 2], 12, 2.4, true);
    ripple(MID(), ev.color, 'ripple big');
    sfx.home();
    buzz([30, 40, 30]);
    await sleep(380);
  } else {
    ripple(at, ev.color);
    if (ev.to <= G.last && ev.from !== -1 && G.isSafe((ev.color * 13 + ev.to) % G.trackLen)) sfx.safe();
  }
}
