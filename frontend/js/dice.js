// A real 3D dice: a cube with six faces that tumbles and lands on the number rolled.
import { h } from './state.js';

// [rotateX, rotateY] that turns the cube so face n looks at the player.
// Faces: 1 front, 6 back, 3 right, 4 left, 5 top, 2 bottom (opposite faces add up to 7).
const FACE = { 1: [0, 0], 2: [90, 0], 3: [0, -90], 4: [0, 90], 5: [-90, 0], 6: [0, 180] };
const ROLL_MS = 700;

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
  el.classList.remove('spinning');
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

/**
 * Tumble forwards a few full turns and stop on `value`.
 * Both ends of the animation are written as the same list of turns, so the browser counts every
 * full turn instead of taking the shortest way round (which would barely move the cube).
 */
function spinTo(el, value, ms, spins) {
  const cube = el.firstChild;
  const [fx, fy] = FACE[value];
  el._rot = { x: fx, y: fy };
  el.dataset.v = value;
  cube.style.transition = 'none';
  cube.style.transform = `rotateX(${fx}deg) rotateY(${fy}deg)`; // where it rests afterwards
  if (!cube.animate) return;
  cube.animate(
    [
      { transform: 'scale3d(0.8, 0.8, 0.8) rotateX(-24deg) rotateY(-34deg)' }, // the resting pose
      { transform: `scale3d(1, 1, 1) rotateX(${fx + 360 * spins}deg) rotateY(${fy + 360 * (spins + 1)}deg)` },
    ],
    { duration: ms, easing: 'cubic-bezier(0.2, 0.55, 0.3, 1)' } // fast at first, slowing as it settles
  );
}

/** The player tapped the dice: it starts spinning at once and keeps going until the number arrives. */
export function spin(el) {
  if (!calm()) el.classList.add('spinning');
}

/**
 * Roll the dice where it sits, beside the player on turn: it pops up, tumbles on the spot and
 * settles on the number. `onLand` fires when it comes to rest.
 */
export async function rollDie(el, value, { fast = false, onLand } = {}) {
  if (fast || calm() || !el.animate) {
    setFace(el, value);
    if (onLand) onLand();
    return;
  }
  el.classList.remove('spinning');
  el.classList.add('rolling');
  spinTo(el, value, ROLL_MS * 0.84, 3);
  const shake = el.animate(
    [
      { transform: 'translateY(0) scale(1) rotate(0deg)', easing: 'ease-out' },
      { transform: 'translateY(-24%) scale(1.24) rotate(-9deg)', offset: 0.22, easing: 'ease-in-out' },
      { transform: 'translateY(-6%) scale(1.18) rotate(8deg)', offset: 0.45, easing: 'ease-in-out' },
      { transform: 'translateY(-15%) scale(1.14) rotate(-5deg)', offset: 0.66, easing: 'ease-in' },
      { transform: 'translateY(0) scale(1.1, 0.92) rotate(0deg)', offset: 0.86, easing: 'ease-out' }, // comes to rest
      { transform: 'translateY(0) scale(1) rotate(0deg)' },
    ],
    { duration: ROLL_MS }
  );
  const landing = setTimeout(() => onLand && onLand(), ROLL_MS * 0.86);
  try {
    await shake.finished;
  } catch {
    clearTimeout(landing);
  }
  el.classList.remove('rolling');
  setFace(el, value);
}
