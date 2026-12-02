// A real 3D dice: a cube with six faces that tumbles and lands on the number rolled.
import { h } from './state.js';

// [rotateX, rotateY] that turns the cube so face n looks at the player.
// Faces: 1 front, 6 back, 3 right, 4 left, 5 top, 2 bottom (opposite faces add up to 7).
const FACE = { 1: [0, 0], 2: [90, 0], 3: [0, -90], 4: [0, 90], 5: [-90, 0], 6: [0, 180] };
const THROW_MS = 1100;

const calm = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function createDie(tag = 'button') {
  const cube = h('span', { class: 'cube' }, [1, 2, 3, 4, 5, 6].map((n) => h('span', { class: `face f${n}` })));
  const el = h(tag, { class: 'dice', 'data-v': 0, 'aria-label': 'Dice' }, cube);
  el._rot = { x: 0, y: 0 };
  return el;
}

/** Show a number straight away (0 = no number yet: the dice rests at an angle). */
export function setFace(el, value) {
  const cube = el.firstChild;
  el.dataset.v = value || 0;
  cube.style.transition = 'none';
  if (!value) {
    cube.style.transform = ''; // the stylesheet decides the resting pose
    return;
  }
  const [x, y] = FACE[value];
  el._rot = { x, y };
  cube.style.transform = `rotateX(${x}deg) rotateY(${y}deg)`;
}

/** Tumble forwards a few full turns and stop on `value`. */
function spinTo(el, value, ms, spins) {
  const cube = el.firstChild;
  const r = el._rot || { x: 0, y: 0 };
  const [fx, fy] = FACE[value];
  r.x = fx + 360 * (Math.ceil((r.x - fx) / 360) + spins);
  r.y = fy + 360 * (Math.ceil((r.y - fy) / 360) + spins + 1);
  el._rot = r;
  el.dataset.v = value;
  // steady tumbling through the air, slowing only as it settles after the bounce
  cube.style.transition = `transform ${ms}ms cubic-bezier(0.25, 0.35, 0.3, 1)`;
  cube.style.transform = `rotateX(${r.x}deg) rotateY(${r.y}deg)`;
}

/**
 * Throw the dice from the player's seat onto the middle of the board: it grows, tumbles,
 * bounces, shows the number, then goes back to its place. `onLand` fires at the first bounce.
 */
export async function throwDie(el, value, boardEl, { fast = false, onLand } = {}) {
  if (fast || calm() || !el.animate) {
    setFace(el, value);
    if (onLand) onLand();
    return;
  }
  const seat = el.closest('.seat');
  const d = el.getBoundingClientRect();
  const b = boardEl.getBoundingClientRect();
  const dx = b.left + b.width / 2 - (d.left + d.width / 2);
  const dy = b.top + b.height / 2 - (d.top + d.height / 2);
  const k = Math.max(1.4, Math.min(2.6, (b.width * 0.2) / d.width));
  const at = (x, y, s) => `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${s.toFixed(3)})`;

  if (seat) seat.classList.add('throwing');
  el.classList.add('airborne');
  spinTo(el, value, THROW_MS * 0.7, 3);
  const flight = el.animate(
    [
      { transform: at(0, 0, 1), offset: 0, easing: 'cubic-bezier(0.3, 0.6, 0.4, 1)' },
      { transform: at(dx * 0.55, dy * 0.55 - 50, k * 0.95), offset: 0.2, easing: 'ease-in' },
      { transform: at(dx, dy, k), offset: 0.4, easing: 'ease-out' }, // lands
      { transform: at(dx, dy - 18, k * 1.04), offset: 0.49, easing: 'ease-in' }, // bounces
      { transform: at(dx, dy, k), offset: 0.58, easing: 'ease-out' },
      { transform: at(dx, dy - 6, k), offset: 0.63, easing: 'ease-in' },
      { transform: at(dx, dy, k), offset: 0.68 },
      { transform: at(dx, dy, k), offset: 0.84, easing: 'ease-in-out' }, // rests so the number can be read
      { transform: at(0, 0, 1), offset: 1 },
    ],
    { duration: THROW_MS }
  );
  const landing = setTimeout(() => onLand && onLand(), THROW_MS * 0.4);
  try {
    await flight.finished;
  } catch {
    clearTimeout(landing);
  }
  el.classList.remove('airborne');
  if (seat) seat.classList.remove('throwing');
  setFace(el, value);
}
