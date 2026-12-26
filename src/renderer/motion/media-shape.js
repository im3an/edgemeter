// The black round a finished picture and the liquid between it and the body. Pure geometry: numbers in, outlines out.
//
// Same rule as everywhere: every hollow is a ball that touches the body and the box, so all joints are tangent, and
// nothing is squeezed. The box keeps the radius of its corners at any size. It is drawn as outlines of their own over the
// body's (`fill-rule: nonzero`, all of them run the same way), so there is no seam that could open.
//   coming out   the balls sit in the corners between the wall and the sides of the box
//   free         they roll round its inner corners; from then on the neck has a width, which gets less as the gap grows
import { clamp, lerp, smooth } from './shape.js';
import { nearest } from './tear-shape.js';

export const POP = {
  frame: 4, // black round the picture
  r: 16, // corners of the box
  gap: 15, // between wall and box when it has come to rest
  neck: 8, // half the width of the neck there
  seed: 32, // the size of the box while it is inside
};

const HALF_PI = Math.PI / 2;
const point = (x, y) => ({ cx: x, cy: y, r: 0, a0: 0, a1: 0, hollow: false });

/** How big a picture of this shape is shown. Equal areas, so that a wide and a tall one weigh the same. */
export function pictureSize(ratio, side = 78) {
  const k = Math.sqrt(clamp(Number.isFinite(ratio) && ratio > 0 ? ratio : 1, 0.56, 1.78));
  return { w: Math.round(side * k), h: Math.round(side / k) };
}

/** A rounded box round (x, y), in the direction every outline runs. */
export function boxArcs({ x, y, w, h, r = POP.r }) {
  const q = Math.min(r, w / 2, h / 2);
  const [X, Y] = [w / 2 - q, h / 2 - q];
  return [[X, -Y, -HALF_PI], [X, Y, 0], [-X, Y, HALF_PI], [-X, -Y, Math.PI]].map(([dx, dy, a]) => ({ cx: x + dx, cy: y + dy, r: q, a0: a, a1: a + HALF_PI, hollow: false }));
}

/** Distance of a point from the box, negative inside. */
export function boxDistance({ x, y, w, h, r = POP.r }, px, py) {
  const q = Math.min(r, w / 2, h / 2);
  const [dx, dy] = [Math.abs(px - x) - w / 2 + q, Math.abs(py - y) - h / 2 + q];
  return Math.hypot(Math.max(0, dx), Math.max(0, dy)) + Math.min(0, Math.max(dx, dy)) - q;
}

/**
 * Half the width of the neck for a gap: as wide as the box while it touches the wall, thin when it is out, thinner still
 * when it swings too far.
 */
export const waist = (gap, half) => (gap <= POP.gap ? lerp(half, POP.neck, smooth(0, POP.gap * 0.92, gap) ** 0.8) : Math.max(4, POP.neck - (gap - POP.gap) * 0.32));

/**
 * The liquid between the body (`chain`, see chainOf) and the box. dir = the way out, one of the four main directions.
 * Returns { arcs, gap, width } or null when nothing is between them: still inside, or too far away.
 */
export function bridge(chain, box, dir) {
  const [dx, dy] = dir;
  const [nx, ny] = [-dy, dx]; // across
  const long = dx ? box.w : box.h;
  const wide = dx ? box.h : box.w;
  const r = Math.min(box.r ?? POP.r, long / 2, wide / 2);
  const wall = foot(chain, box.x - dx * 200, box.y - dy * 200, dx, dy, 200 + long);
  if (wall === null) return null;
  const gap = 200 - wall - long / 2; // from the wall to the near side of the box
  if (gap <= -long + 0.05) return null;
  // (p, q): p away from the near side of the box, q across from its middle.
  const at = (p, q) => [box.x + dx * (p - long / 2) + nx * q, box.y + dy * (p - long / 2) + ny * q];
  const off = (c) => nearest(chain, c[0], c[1]).d;
  const flat = wide / 2 - r;

  const sides = [-1, 1].map((side) => {
    // While it touches, and the first moment after that, the balls lie beside the box: that is as wide as a neck can start.
    const first = rolling(gap < 0 ? lerp(10, r, smooth(-1.6 * r, 0, gap)) : r + gap)(side);
    if (gap <= 0 || !first) return first ?? (gap > 0 ? gauged(waist(gap, Math.min(wide / 2, 20)))(side) : null);
    return gauged(waist(gap, Math.abs(first.q) - first.rho))(side) ?? first;
  });
  if (!sides[0] || !sides[1]) return null;

  /** A ball of this size rolls round the box, from the middle of its near side outwards, until it touches the wall, too. */
  function rolling(rho) {
    const turn = HALF_PI * (r + rho);
    const track = (s) => { // the centre after a way of s
      if (s <= flat) return [-rho, s];
      if (s <= flat + turn) { const a = (s - flat) / (r + rho); return [r - (r + rho) * Math.cos(a), flat + (r + rho) * Math.sin(a)]; }
      const up = s - flat - turn;
      const straight = long - 2 * r;
      if (up <= straight) return [r + up, wide / 2 + rho];
      const a = Math.min(HALF_PI, (up - straight) / (r + rho));
      return [long - r + (r + rho) * Math.sin(a), flat + (r + rho) * Math.cos(a)];
    };
    return (side) => {
      let lo = 0;
      let hi = flat + 2 * turn + long - 2 * r;
      const miss = (s) => { const [p, q] = track(s); return off(at(p, q * side)) - rho; };
      if (miss(hi) < 0) return null;
      if (miss(0) > 0) return null;
      for (let i = 0; i < 26; i += 1) { const mid = (lo + hi) / 2; if (miss(mid) < 0) lo = mid; else hi = mid; }
      const [p, q] = track(hi);
      return { p, q: q * side, rho };
    };
  }
  /** The ball beside a neck of this half width: as big as it takes to touch box and wall. */
  function gauged(m) {
    const track = (rho) => {
      const over = m + rho - flat;
      return over <= 0 ? -rho : r - Math.sqrt(Math.max(0, (r + rho) ** 2 - over * over));
    };
    return (side) => {
      let lo = 0;
      let hi = 90;
      const miss = (rho) => off(at(track(rho), (m + rho) * side)) - rho;
      if (miss(0) <= 0 || miss(hi) > 0) return null;
      for (let i = 0; i < 26; i += 1) { const mid = (lo + hi) / 2; if (miss(mid) > 0) lo = mid; else hi = mid; }
      return { p: track(lo), q: (m + lo) * side, rho: lo };
    };
  }

  const joints = sides.map(({ p, q, rho }) => {
    const [x, y] = at(p, q);
    const near = nearest(chain, x, y);
    // Where it touches the box: straight towards the nearest point of the box's inner frame.
    const cp = clamp(p, r, long - r);
    const cq = clamp(q, -flat, flat);
    const [ex, ey] = at(cp, cq);
    return { x, y, rho, pos: near.pos, wall: Math.atan2(near.y - y, near.x - x), end: Math.atan2(ey - y, ex - x), foot: [near.x, near.y] };
  });
  const [a, b] = joints[0].pos <= joints[1].pos ? joints : joints.toReversed();
  const arcs = [
    hollow(a, a.wall, a.end), hollow(b, b.end, b.wall),
    point(b.foot[0] - dx * 3, b.foot[1] - dy * 3), point(a.foot[0] - dx * 3, a.foot[1] - dy * 3),
  ];
  return { arcs, gap, width: Math.abs(sides[1].q - sides[0].q) - sides[0].rho - sides[1].rho };
}

/** Where a line from far inside the body leaves it: the way from (x, y) along the direction, or null. */
function foot(chain, x, y, dx, dy, most) {
  let best = null;
  for (const s of chain) {
    if (s.arc) {
      const [ex, ey] = [x - s.cx, y - s.cy];
      const half = ex * dx + ey * dy;
      const root = half * half - (ex * ex + ey * ey - s.r * s.r);
      if (root < 0) continue;
      for (const t of [-half - Math.sqrt(root), -half + Math.sqrt(root)]) {
        const a = Math.atan2(y + dy * t - s.cy, x + dx * t - s.cx);
        const lo = Math.min(s.a0, s.a1);
        const turn = (((a - lo) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        if (turn <= Math.abs(s.a1 - s.a0) + 1e-6 || turn > 2 * Math.PI - 1e-6) take(t);
      }
      continue;
    }
    const den = s.nx * dx + s.ny * dy;
    if (Math.abs(den) < 1e-6) continue;
    const t = ((s.x0 - x) * s.nx + (s.y0 - y) * s.ny) / den;
    const along = ((x + dx * t - s.x0) * (s.x1 - s.x0) + (y + dy * t - s.y0) * (s.y1 - s.y0)) / s.len;
    if (along >= -1e-6 && along <= s.len + 1e-6) take(t);
  }
  function take(t) { if (t > 0 && t < most + 200 && (best === null || t > best)) best = t; }
  return best;
}

const above = (a, from) => { const d = (a - from) % (2 * Math.PI); return from + (d < 0 ? d + 2 * Math.PI : d); };
/** Along the ball from one touching point to the other, on the side that looks at the neck. */
function hollow(c, from, to) {
  const turn = above(from, to) - to;
  return { cx: c.x, cy: c.y, r: c.rho, a0: from, a1: from - (turn > 5 ? 0 : turn), hollow: true };
}
