// Where everything is on a board with 4, 6 or 8 arms — numbers only, no drawing.
//
// Units are squares. The origin is the centre of the board; x grows to the right, y downwards.
// Each arm is 3 squares wide and 6 long. Looking outwards along an arm, tokens walk out on its
// left lane, cross over at the far end and come back in on the right lane; the middle lane is
// the home column of the arm's colour. A colour's yard lies between its own arm and the next
// one clockwise. With 4 arms this is exactly the classic cross-shaped board.

const TAU = Math.PI * 2;
const snap = (v) => Math.round(v * 1e9) / 1e9 + 0; // 6.499999999 -> 6.5, and never -0

// width of the board in squares, and where the yards sit, by number of arms
const SHAPE = {
  4: { span: 15, yardAt: 4.5 * Math.SQRT2, yardSize: 3, spot: 1, yardScale: 1.3 },
  6: { span: 17.6, yardAt: 6.8, yardSize: 1.8, spot: 0.68, yardScale: 1.1 },
  8: { span: 19.6, yardAt: 8.05, yardSize: 1.5, spot: 0.56, yardScale: 0.95 },
};

/**
 * @param {4|6|8} arms       seats at the table
 * @param {number} viewColor the colour whose yard is drawn bottom-left (the player looking at it)
 */
export function boardGeometry(arms = 4, viewColor = arms - 1) {
  const N = SHAPE[arms] ? arms : 4;
  const shape = SHAPE[N];
  const inner = 1.5 / Math.tan(Math.PI / N); // from the centre to the inner end of an arm
  const trackLen = N * 13;
  const last = trackLen - 2; // a colour's last square on the shared track
  const home = trackLen + 4;

  // one frame per arm: `d` points outwards along it, `r` to its right-hand side
  const frames = Array.from({ length: N }, (_, c) => {
    const t = Math.PI / 2 + ((c - viewColor) * TAU) / N;
    const d = [Math.cos(t), Math.sin(t)];
    return { d, r: [-d[1], d[0]], deg: snap((t * 180) / Math.PI) };
  });
  const arm = (c) => frames[((c % N) + N) % N];
  const at = (c, along, across) => {
    const { d, r } = arm(c);
    return [snap(along * d[0] + across * r[0]), snap(along * d[1] + across * r[1])];
  };
  /** Centre of a square. lane: -1 the way out, 0 the home column, +1 the way back in; i: 0 (inner) … 5 (outer). */
  const cell = (c, lane, i) => at(c, inner + i + 0.5, lane);

  /** Which square of which arm is square `a` of the shared track (0 = red's start square). */
  const trackCell = (a) => {
    const k = Math.floor(a / 13);
    const s = a % 13;
    if (s <= 4) return { arm: k, lane: 1, i: 4 - s }; // from the start square in towards the centre
    if (s <= 10) return { arm: (k + 1) % N, lane: -1, i: s - 5 }; // out along the next arm
    if (s === 11) return { arm: (k + 1) % N, lane: 0, i: 5 }; // across its far end
    return { arm: (k + 1) % N, lane: 1, i: 5 };
  };

  const yard = (c) => {
    const t = (arm(c).deg * Math.PI) / 180 + Math.PI / N; // half-way to the next arm
    const centre = [snap(shape.yardAt * Math.cos(t)), snap(shape.yardAt * Math.sin(t))];
    const q = shape.spot;
    return {
      centre,
      round: N !== 4, // the classic board has square yards in its corners
      size: shape.yardSize, // half the side of a square yard, or the radius of a round one
      scale: shape.yardScale, // how big tokens are drawn while they wait here
      spots: [[-q, -q], [q, -q], [-q, q], [q, q]].map(([x, y]) => [snap(centre[0] + x), snap(centre[1] + y)]),
    };
  };

  /** The four places inside the centre where a colour's finished tokens rest. */
  const homeSpots = (c) => [at(c, 0.72 * inner, 0.58), at(c, 0.72 * inner, 0), at(c, 0.72 * inner, -0.58), at(c, (0.52 / 1.5) * inner, 0)];

  return {
    arms: N,
    span: shape.span,
    inner,
    trackLen,
    last,
    home,
    deg: (c) => arm(c).deg,
    cell,
    trackCell,
    /** Centre of square `a` of the shared track, and how far its arm is turned. */
    track(a) {
      const t = trackCell(a);
      return { p: cell(t.arm, t.lane, t.i), deg: arm(t.arm).deg };
    },
    homeColumn: (c) => [4, 3, 2, 1, 0].map((i) => cell(c, 0, i)),
    isSafe: (a) => a % 13 === 0 || a % 13 === 8,
    startOf: (a) => (a % 13 === 0 ? a / 13 : -1), // whose start square this is, or -1
    yard,
    homeSpots,
    /** The slice of the centre that belongs to a colour: its two corners, then the middle. */
    homeTriangle: (c) => [at(c, inner, -1.5), at(c, inner, 1.5), [0, 0]],
    /** The four corners of an arm. */
    armCorners: (c, pad = 0) => [at(c, inner - pad, -1.5 - pad), at(c, inner + 6 + pad, -1.5 - pad), at(c, inner + 6 + pad, 1.5 + pad), at(c, inner - pad, 1.5 + pad)],
    /** Where a colour turns off the track into its home column, and which way it then walks. */
    entry: (c) => ({ at: cell(c, 0, 5), dir: arm(c).d.map((v) => snap(-v)) }),
    /** Centre of the place a token stands on. rel: -1 yard, 0…last track, then home column, then home. */
    tokenAt(color, rel, token) {
      if (rel === -1) return yard(color).spots[token];
      if (rel >= home) return homeSpots(color)[token];
      if (rel > last) return cell(color, 0, 4 - (rel - last - 1));
      const t = trackCell((color * 13 + rel) % trackLen);
      return cell(t.arm, t.lane, t.i);
    },
  };
}

/** Which seat goes where around the table, for the viewer sitting bottom-left. Rows of [left, right], top to bottom. */
export function seatRows(seats) {
  const half = seats / 2;
  const below = Math.ceil(half / 2); // rows under the board
  const row = (r) => [r, seats - 1 - r]; // r-th seat clockwise on the left, its mirror on the right
  const rows = [];
  for (let r = half - 1; r >= 0; r--) rows.push({ where: r >= below ? 'top' : 'bottom', seats: row(r) });
  return rows;
}
