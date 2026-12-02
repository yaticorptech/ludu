// Sound effects, all made in the browser with the Web Audio API — original sounds, no audio
// files to download or license. Each effect is built from a few layers (a wooden knock, a
// bell, a rattle of noise…) and sent through a small room reverb and a limiter so the mix
// stays even on phone speakers.
import { store } from './state.js';

let ctx = null;
let live = null; // the bus (mixer) of the live audio context
let muted = !!store.get('muted');

const rand = (lo, hi) => lo + Math.random() * (hi - lo);

/* ---------------------------------------------------------------- mixer */

function noiseBuffer(c) {
  const buf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}

function roomImpulse(c, seconds, decay) {
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

function makeBus(c) {
  const dry = c.createGain();
  dry.gain.value = 0.85;
  const limiter = c.createDynamicsCompressor();
  limiter.threshold.value = -8;
  limiter.knee.value = 8;
  limiter.ratio.value = 5;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.18;
  dry.connect(limiter).connect(c.destination);

  const wet = c.createGain(); // send to the reverb
  const room = c.createConvolver();
  room.buffer = roomImpulse(c, 1.2, 2.8);
  const roomLevel = c.createGain();
  roomLevel.gain.value = 0.3;
  wet.connect(room).connect(roomLevel).connect(dry);
  return { c, dry, wet, noise: noiseBuffer(c) };
}

function route(B, node, wet) {
  node.connect(B.dry);
  if (wet) {
    const send = B.c.createGain();
    send.gain.value = wet;
    node.connect(send).connect(B.wet);
  }
}

function envelope(B, t, attack, dur, vol) {
  const g = B.c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  return g;
}

/* --------------------------------------------------------- instruments */

/** A pitched tone, optionally gliding from f to f2 and softened by a low-pass filter. */
function tone(B, { t, f, f2, dur, vol, type = 'sine', attack = 0.004, wet = 0, lp = 0 }) {
  const osc = B.c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(f, t);
  if (f2) osc.frequency.exponentialRampToValueAtTime(f2, t + dur);
  const g = envelope(B, t, attack, dur, vol);
  if (lp) {
    const filter = B.c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = lp;
    osc.connect(filter).connect(g);
  } else {
    osc.connect(g);
  }
  route(B, g, wet);
  osc.start(t);
  osc.stop(t + dur + 0.05);
}

/** Filtered noise: rattles, whooshes, shimmer. */
function hiss(B, { t, dur, vol, f, f2, q = 1, type = 'bandpass', attack = 0.002, wet = 0 }) {
  const src = B.c.createBufferSource();
  src.buffer = B.noise;
  src.loop = true;
  const filter = B.c.createBiquadFilter();
  filter.type = type;
  filter.Q.value = q;
  filter.frequency.setValueAtTime(f, t);
  if (f2) filter.frequency.exponentialRampToValueAtTime(f2, t + dur);
  const g = envelope(B, t, attack, dur, vol);
  src.connect(filter).connect(g);
  route(B, g, wet);
  src.start(t, Math.random());
  src.stop(t + dur + 0.05);
}

/** A struck bell: a few out-of-tune overtones that die away at different speeds. */
function bell(B, t, f, vol, dur = 0.9, wet = 0.5) {
  [
    [1, 1, 1],
    [2.76, 0.42, 0.6],
    [5.4, 0.18, 0.35],
    [8.93, 0.07, 0.2],
  ].forEach(([ratio, level, life]) => tone(B, { t, f: f * ratio, dur: dur * life, vol: vol * level, wet, attack: 0.003 }));
}

/** A wooden mallet note (marimba-like): used for token hops. */
function mallet(B, t, f, vol, wet = 0.18) {
  tone(B, { t, f, dur: 0.2, vol, wet, attack: 0.002 });
  tone(B, { t, f: f * 4.02, dur: 0.045, vol: vol * 0.32, attack: 0.001 });
  hiss(B, { t, dur: 0.012, vol: vol * 0.35, f: 3200, type: 'highpass', attack: 0.001 });
}

/** One dice knock on a wooden table. */
function clack(B, t, vol, pitch = 1, heavy = false) {
  hiss(B, { t, dur: 0.035, vol: vol * 0.9, f: 2500 * pitch, q: 1.3, attack: 0.001, wet: 0.12 });
  tone(B, { t, f: 560 * pitch, f2: 250 * pitch, dur: 0.055, vol: vol * 0.55, type: 'triangle', attack: 0.001, wet: 0.12 });
  if (heavy) tone(B, { t, f: 150, f2: 70, dur: 0.11, vol: vol * 0.7, attack: 0.002 });
}

/** A bright brass-like note for the fanfare. */
function brass(B, t, f, dur, vol) {
  for (const detune of [1, 1.006]) tone(B, { t, f: f * detune, dur, vol: vol * 0.5, type: 'sawtooth', attack: 0.018, lp: 2200, wet: 0.35 });
  tone(B, { t, f: f * 2, dur: dur * 0.8, vol: vol * 0.12, type: 'square', attack: 0.02, lp: 3000 });
}

const PENTATONIC = [0, 2, 4, 7, 9];
/** Hop number n of a move, as a note climbing a cheerful five-note scale. */
const hopNote = (n) => 523.25 * Math.pow(2, (PENTATONIC[n % 5] + 12 * Math.floor(n / 5)) / 12);

/* -------------------------------------------------------------- effects */

const FX = {
  // a button or token was touched
  tap(B, t) {
    tone(B, { t, f: 1500, f2: 950, dur: 0.035, vol: 0.34, type: 'triangle', attack: 0.001 });
  },
  // the dice is shaken, thrown, lands on the board (at about 0.44 s) and settles
  roll(B, t) {
    [0, 0.05, 0.1, 0.155, 0.215, 0.28, 0.35].forEach((d) => clack(B, t + d + rand(-0.008, 0.008), rand(0.2, 0.34), rand(0.9, 1.4)));
    clack(B, t + 0.44, 0.85, 0.8, true);
    clack(B, t + 0.64, 0.5, 1.0, true);
    clack(B, t + 0.75, 0.28, 1.18);
    clack(B, t + 0.81, 0.14, 1.32);
  },
  // one hop of a token; `n` is the hop number within the move, so a move plays a rising run
  step(B, t, { n = 0 } = {}) {
    mallet(B, t, hopNote(Math.min(n, 11)), 0.58);
  },
  // a token leaves the yard
  out(B, t) {
    tone(B, { t, f: 260, f2: 880, dur: 0.15, vol: 0.34, type: 'triangle' });
    bell(B, t + 0.11, 1046.5, 0.26, 0.6, 0.5);
  },
  // landing on a star / start square
  safe(B, t) {
    bell(B, t, 1568, 0.34, 0.8, 0.7);
  },
  // rolled a six
  six(B, t) {
    bell(B, t, 1318.5, 0.28, 0.5, 0.6);
    bell(B, t + 0.09, 1760, 0.3, 0.75, 0.6);
    hiss(B, { t: t + 0.04, dur: 0.45, vol: 0.05, f: 7000, type: 'highpass', wet: 0.7 });
  },
  // a token is knocked off the board and flies home
  capture(B, t) {
    // phone speakers cannot play deep bass, so the hit also has a mid "pow" and a sharp crack
    tone(B, { t, f: 175, f2: 42, dur: 0.3, vol: 0.9 });
    tone(B, { t, f: 640, f2: 170, dur: 0.17, vol: 0.75, type: 'triangle', attack: 0.001 });
    hiss(B, { t, dur: 0.045, vol: 0.6, f: 3200, type: 'highpass', attack: 0.001 });
    hiss(B, { t, dur: 0.1, vol: 0.6, f: 1500, type: 'lowpass', attack: 0.001 });
    tone(B, { t: t + 0.02, f: 1300, f2: 150, dur: 0.24, vol: 0.26, type: 'sawtooth', lp: 2600, wet: 0.2 });
    hiss(B, { t: t + 0.15, dur: 0.36, vol: 0.2, f: 500, f2: 2800, q: 2.4, wet: 0.4, attack: 0.06 });
  },
  // a token reaches home
  home(B, t) {
    [783.99, 987.77, 1174.66, 1567.98].forEach((f, i) => bell(B, t + i * 0.075, f, 0.28, 0.95, 0.7));
    hiss(B, { t: t + 0.1, dur: 0.6, vol: 0.05, f: 6500, type: 'highpass', wet: 0.8, attack: 0.05 });
  },
  // it is my turn
  turn(B, t) {
    bell(B, t, 880, 0.2, 0.5, 0.5);
    bell(B, t + 0.12, 1174.66, 0.22, 0.7, 0.5);
  },
  // rolled, but nothing can move
  nomove(B, t) {
    tone(B, { t, f: 233, f2: 185, dur: 0.13, vol: 0.32, type: 'triangle' });
    tone(B, { t: t + 0.14, f: 185, f2: 139, dur: 0.2, vol: 0.32, type: 'triangle' });
  },
  // three sixes: turn lost
  skip(B, t) {
    [392, 330, 262].forEach((f, i) => tone(B, { t: t + i * 0.12, f, dur: 0.16, vol: 0.26, type: 'square', lp: 1800 }));
  },
  // the game begins
  start(B, t) {
    [0, 1, 2, 4].forEach((n, i) => mallet(B, t + i * 0.07, hopNote(n), 0.4));
    bell(B, t + 0.32, 1046.5, 0.26, 0.9, 0.6);
  },
  // victory fanfare
  win(B, t) {
    [392, 523.25, 659.25, 783.99].forEach((f, i) => brass(B, t + i * 0.13, f, 0.16, 0.42));
    [523.25, 659.25, 783.99, 1046.5].forEach((f) => brass(B, t + 0.56, f, 1.0, 0.28));
    [1046.5, 1318.5, 1568, 2093].forEach((f, i) => bell(B, t + 0.56 + i * 0.06, f, 0.16, 1.2, 0.8));
    hiss(B, { t: t + 0.56, dur: 1.0, vol: 0.05, f: 6500, type: 'highpass', wet: 0.8, attack: 0.05 });
  },
  // the game ended and I did not win
  lose(B, t) {
    [523.25, 466.16, 392].forEach((f, i) => bell(B, t + i * 0.24, f, 0.22, 0.8, 0.7));
  },
  // coins earned / spent
  coin(B, t) {
    tone(B, { t, f: 987.77, dur: 0.07, vol: 0.2, type: 'square', lp: 5000 });
    tone(B, { t: t + 0.07, f: 1318.5, dur: 0.36, vol: 0.2, type: 'square', lp: 5000, wet: 0.3 });
    bell(B, t + 0.07, 2637, 0.14, 0.5, 0.5);
  },
  // a chat message arrives
  pop(B, t) {
    tone(B, { t, f: 420, f2: 980, dur: 0.075, vol: 0.6 });
    hiss(B, { t, dur: 0.01, vol: 0.14, f: 4000, type: 'highpass', attack: 0.001 });
  },
  // something thrown through the air…
  whoosh(B, t) {
    hiss(B, { t, dur: 0.34, vol: 0.9, f: 420, f2: 3200, q: 1.6, attack: 0.08, wet: 0.2 });
  },
  // …and landing
  splat(B, t) {
    hiss(B, { t, dur: 0.16, vol: 0.9, f: 900, type: 'lowpass', attack: 0.001 });
    tone(B, { t, f: 210, f2: 55, dur: 0.2, vol: 0.6 });
    tone(B, { t, f: 520, f2: 140, dur: 0.14, vol: 0.5, type: 'triangle', attack: 0.001 });
    hiss(B, { t: t + 0.03, dur: 0.1, vol: 0.4, f: 1700, q: 6 });
  },
  // the turn clock is running out
  tick(B, t) {
    tone(B, { t, f: 1900, dur: 0.04, vol: 0.45, attack: 0.001 });
    hiss(B, { t, dur: 0.008, vol: 0.2, f: 3500, type: 'highpass', attack: 0.001 });
  },
};

/* ------------------------------------------------------------- playback */

function audio() {
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    ctx = new C();
    live = makeBus(ctx);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return live;
}

/** sfx.roll(), sfx.step({ n: 2 }), sfx.win() … */
export const sfx = {};
for (const name of Object.keys(FX)) {
  sfx[name] = (opts) => {
    if (muted) return;
    const B = audio();
    if (!B) return;
    try {
      FX[name](B, B.c.currentTime + 0.012, opts);
    } catch (err) {
      console.warn('sound failed', name, err);
    }
  };
}

export const isMuted = () => muted;
export function setMuted(v) {
  muted = !!v;
  store.set('muted', muted);
}
/** Browsers only allow sound after a tap; call this from the first one. */
export function unlockAudio() {
  audio();
}

/** A short buzz on phones that support it (Android). */
export function buzz(pattern) {
  if (!muted && navigator.vibrate) navigator.vibrate(pattern);
}

/**
 * Render every effect silently and measure it (peak level, loudness, length). Used by the
 * tests to catch an effect that is silent, clipping, or far louder than the rest.
 */
export async function measure() {
  const out = {};
  for (const name of Object.keys(FX)) {
    const rate = 44100;
    const off = new OfflineAudioContext(1, rate * 3, rate);
    FX[name](makeBus(off), 0.02, {});
    const data = (await off.startRendering()).getChannelData(0);
    let peak = 0;
    let sum = 0;
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i]);
      if (v > peak) peak = v;
      sum += v * v;
      if (v > 0.004) last = i;
    }
    const len = Math.max(1, last);
    let active = 0;
    for (let i = 0; i < len; i++) active += data[i] * data[i];
    out[name] = { peak: +peak.toFixed(3), rms: +Math.sqrt(active / len).toFixed(4), ms: Math.round((last / rate) * 1000) };
  }
  return out;
}
