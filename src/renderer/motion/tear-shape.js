// Liquid between the body and a ring that leaves it or comes back. Pure geometry: numbers in, outline out. No DOM.
//
// Works on the arcs that silhouette() of shape.js and of notch-shape.js return (`body`), in their own coordinates, so it
// knows nothing about edges: right, left, top and any corner in between are the same case. An outline is a list of arcs
// { cx, cy, r, a0, a1, hollow }; straight lines are what lies between two arcs. Going along it, (ty, -tx) points out of
// the body. Convex arcs run with growing, hollow ones with falling angles.
//
// The outline is what is left after rolling balls, like in shape.js, so every joint is tangent by construction.
//   hill     the disc has just come through the wall: one ball on each side touches wall and disc
//   neck     each of these balls opens into three that touch each other: one in the corner at the wall, a big one along
//            the neck, one in the corner at the disc. The space between the two big ones is the width of the neck
//   pinched  the big balls touch: the neck has no width left, its thinnest point is a needle on either side
//   apart    each side keeps its own balls and a drop at the tip; the tip draws back until the drop has sunk in
// Backwards it is the docking: tips grow towards each other, touch, and the neck fills.

import { clamp, lerp, smooth } from './shape.js';

export const BLOB_R = 32; // the black disc round a ring
export const PINCH = 46; // gap between wall and disc at which the neck is used up

const TAU = 2 * Math.PI;
const EPS = 1e-9;
const sq = (v) => v * v;
/** a, turned by full circles until it lies in [from, from + 2 pi). */
const above = (a, from) => { const d = (a - from) % TAU; return from + (d < 0 ? d + TAU : d); };

/* ---- an outline as a chain of arcs and lines, with a position on it: index + 0..1 ---- */

export function chainOf(body) {
  const segs = [];
  let last = null;
  for (const a of body) {
    const x0 = a.cx + a.r * Math.cos(a.a0);
    const y0 = a.cy + a.r * Math.sin(a.a0);
    if (last && Math.hypot(x0 - last[0], y0 - last[1]) > 1e-4) segs.push(line(last[0], last[1], x0, y0));
    if (a.r > 1e-6 && Math.abs(a.a1 - a.a0) > 1e-9) segs.push({ ...a, hollow: a.a1 < a.a0, arc: true });
    last = [a.cx + a.r * Math.cos(a.a1), a.cy + a.r * Math.sin(a.a1)];
  }
  return segs;
}
function line(x0, y0, x1, y1) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  return { arc: false, x0, y0, x1, y1, len, nx: (y1 - y0) / len, ny: -(x1 - x0) / len };
}
/** A whole circle as an outline. It begins on the far side of `towards`. */
export const circle = (x, y, r, towards = 0) => [{ cx: x, cy: y, r, a0: towards - Math.PI, a1: towards + Math.PI, hollow: false }];

function at(seg, t) {
  if (!seg.arc) return { x: lerp(seg.x0, seg.x1, t), y: lerp(seg.y0, seg.y1, t), nx: seg.nx, ny: seg.ny };
  const a = lerp(seg.a0, seg.a1, t);
  const side = seg.hollow ? -1 : 1;
  return { x: seg.cx + seg.r * Math.cos(a), y: seg.cy + seg.r * Math.sin(a), nx: side * Math.cos(a), ny: side * Math.sin(a) };
}
/** Where on the arc an angle lies, 0..1, or null. */
function onArc(seg, angle) {
  const lo = Math.min(seg.a0, seg.a1);
  const span = Math.abs(seg.a1 - seg.a0);
  let d = above(angle, lo) - lo;
  if (d > span + 1e-7) { if (TAU - d < 1e-7) d = 0; else return null; }
  const t = clamp(d / span, 0, 1);
  return seg.hollow ? 1 - t : t;
}

/** The nearest point of the outline: { pos, x, y, nx, ny, d }, d < 0 when (x, y) is inside. */
export function nearest(chain, x, y) {
  let best = null;
  chain.forEach((seg, i) => {
    let t;
    if (seg.arc) {
      t = onArc(seg, Math.atan2(y - seg.cy, x - seg.cx));
      if (t === null) {
        const [p, q] = [at(seg, 0), at(seg, 1)];
        t = Math.hypot(p.x - x, p.y - y) <= Math.hypot(q.x - x, q.y - y) ? 0 : 1;
      }
    } else t = clamp(((x - seg.x0) * (seg.x1 - seg.x0) + (y - seg.y0) * (seg.y1 - seg.y0)) / sq(seg.len), 0, 1);
    const p = at(seg, t);
    const far = Math.hypot(p.x - x, p.y - y);
    if (!best || far < best.far - 1e-9) best = { ...p, pos: i + t, far };
  });
  if (!best) return null;
  best.d = (x - best.x) * best.nx + (y - best.y) * best.ny < 0 ? -best.far : best.far;
  return best;
}

/** A cosine, or null. Balls that only just touch must not get lost in rounding. */
const graze = (cos) => (Math.abs(cos) <= 1 ? cos : Math.abs(cos) < 1 + 1e-5 ? Math.sign(cos) : null);

/**
 * The ball of radius `rho` that rolls along the outline until its centre is `reach` away from `disc`, on the side before
 * (-1) or after (1) `from`. reach = disc.r + rho: they touch from outside; reach = disc.r - rho: from inside.
 */
function ball(chain, from, disc, rho, side, reach = disc.r + rho) {
  let best = null;
  const take = (i, t) => {
    const pos = i + t;
    if (side < 0 ? pos > from || (best && pos <= best.pos) : pos < from || (best && pos >= best.pos)) return;
    best = { pos, i, t };
  };
  chain.forEach((seg, i) => {
    if (seg.arc) {
      const q = seg.hollow ? seg.r - rho : seg.r + rho;
      if (q < 0.5) return;
      const ex = disc.x - seg.cx;
      const ey = disc.y - seg.cy;
      const e = Math.hypot(ex, ey);
      if (e < EPS) return;
      const cos = graze((q * q + e * e - reach * reach) / (2 * q * e));
      if (cos === null) return;
      const mid = Math.atan2(ey, ex);
      const off = Math.acos(cos);
      for (const a of [mid - off, mid + off]) { const t = onArc(seg, a); if (t !== null) take(i, t); }
      return;
    }
    const ax = seg.x0 + seg.nx * rho - disc.x;
    const ay = seg.y0 + seg.ny * rho - disc.y;
    const dx = (seg.x1 - seg.x0) / seg.len;
    const dy = (seg.y1 - seg.y0) / seg.len;
    const b = ax * dx + ay * dy;
    const root = Math.max(0, b * b - (ax * ax + ay * ay - reach * reach) + 1e-5);
    if (root === 0) return;
    for (const s of [-b - Math.sqrt(root), -b + Math.sqrt(root)]) if (s >= -1e-7 && s <= seg.len + 1e-7) take(i, clamp(s / seg.len, 0, 1));
  });
  if (!best) return null;
  const p = at(chain[best.i], best.t);
  return { ...best, rho, x: p.x + p.nx * rho, y: p.y + p.ny * rho, wall: Math.atan2(-p.ny, -p.nx) };
}

/** Room between the two balls: the width of the neck. Infinity while there is no neck, only a hill. */
function width(a, b, disc) {
  if (!faces(a, b, disc, -1) || !faces(b, a, disc, 1)) return Infinity;
  return Math.hypot(b.x - a.x, b.y - a.y) - a.rho - b.rho;
}
/** Does the free side of the ball look at the other one? */
function faces(a, b, disc, side) {
  const to = Math.atan2(b.y - a.y, b.x - a.x);
  const end = Math.atan2(disc.y - a.y, disc.x - a.x);
  return side < 0 ? above(a.wall, to) - to <= above(a.wall, end) - end : above(to, a.wall) - a.wall <= above(end, a.wall) - a.wall;
}

const part = (seg, i, t0, t1, out) => {
  if (t1 - t0 < 1e-9) return;
  if (seg.arc) out.push({ cx: seg.cx, cy: seg.cy, r: seg.r, a0: lerp(seg.a0, seg.a1, t0), a1: lerp(seg.a0, seg.a1, t1), hollow: seg.hollow });
  else {
    // A line is what lies between two arcs, so its ends are arcs without a radius.
    for (const t of [t0, t1]) { const p = at(seg, t); out.push({ cx: p.x, cy: p.y, r: 0, a0: 0, a1: 0, hollow: false }); }
  }
};
/** Writers draw arcs without the large-arc flag, so none may cover half a circle. */
function split(arcs) {
  const out = [];
  for (const a of arcs) {
    const pieces = Math.ceil(Math.abs(a.a1 - a.a0) / 2.6) || 1;
    for (let i = 0; i < pieces; i += 1) out.push(pieces === 1 ? a : { ...a, a0: lerp(a.a0, a.a1, i / pieces), a1: lerp(a.a0, a.a1, (i + 1) / pieces) });
  }
  return out;
}

const hollow = (c, from, to) => {
  const turn = above(from, to) - to;
  // No ball is touched on more than half its circle: nearly a whole one is nothing, plus rounding.
  return { cx: c.x, cy: c.y, r: c.rho ?? c.r, a0: from, a1: from - (turn > 5 ? 0 : turn), hollow: true };
};
const angle = (from, to) => Math.atan2(to.y - from.y, to.x - from.x);

/** The outline up to ball a, then `middle`, then the outline from ball b on. */
function weld(chain, a, b, middle) {
  const out = [];
  for (let i = 0; i < a.i; i += 1) part(chain[i], i, 0, 1, out);
  part(chain[a.i], a.i, 0, a.t, out);
  out.push(...middle);
  part(chain[b.i], b.i, b.t, 1, out);
  for (let i = b.i + 1; i < chain.length; i += 1) part(chain[i], i, 0, 1, out);
  return split(out);
}
/** One ball on each side and the outer part of the disc. */
function hill(chain, disc, a, b) {
  const inA = angle(a, disc);
  const inB = angle(b, disc);
  return weld(chain, a, b, [
    hollow(a, a.wall, inA),
    { cx: disc.x, cy: disc.y, r: disc.r, a0: inA + Math.PI, a1: above(inB + Math.PI, inA + Math.PI), hollow: false },
    hollow(b, inB, b.wall),
  ]);
}

/* ---- the neck ---- */

/** The ball of a hill for a gap: wide shoulders while the disc comes out, then tight ones, then as wide as it takes. */
export function shoulder(gap, r = BLOB_R) {
  const d = PINCH + r;
  const last = r + d - Math.sqrt(sq(r + d) - (d * d - r * r)); // on a straight wall the balls touch exactly at PINCH
  return lerp(lerp(30, 14, smooth(-50, 0, gap)), last, smooth(-6, PINCH, gap));
}
/**
 * How far along the wall a ring may be that is still held: round the corners of the body, by the screen edge, there is no
 * room for a neck. d = distance of its middle from the wall (negative inside), lo..hi = the straight part of the wall.
 */
export function keep(along, d, lo, hi, r = BLOB_R) {
  const over = lerp(r - 24, -14, smooth(-24, 16, d));
  const [a, b] = [lo + over, hi - over];
  return a > b ? (a + b) / 2 : clamp(along, a, b);
}

/** The three balls of a neck, from the one of the hill. t = how far it has become a neck. */
const strand = (rho, t) => ({ wall: rho * lerp(1, 1.2, t), long: rho * lerp(1, 3.2, t), disc: rho * lerp(1, 0.62, t), shift: 8 * t });

/** The point beside m, `half` away from it: x, y and the direction (ex, ey) in which the ball lies that touches there. */
const beside = (m, half, side, open = 0) => {
  const ex = -side * m.dy * Math.cos(open) + m.dx * Math.sin(open);
  const ey = side * m.dx * Math.cos(open) + m.dy * Math.sin(open);
  return { x: m.x + ex * half, y: m.y + ey * half, ex, ey };
};
const WIDE = 140;
const ballAt = (p, r) => ({ x: p.x + p.ex * r, y: p.y + p.ey * r, r });
/** Radius of the ball that touches the outline, and the point p from its side. Infinity when the outline falls away. */
function fitWall(chain, p) {
  const off = (rho) => nearest(chain, p.x + p.ex * rho, p.y + p.ey * rho).d - rho;
  let lo = 0;
  let hi = WIDE;
  if (off(0) <= 0) return null;
  if (off(hi) >= 0) return Infinity;
  for (let i = 0; i < 30; i += 1) {
    const mid = (lo + hi) / 2;
    if (off(mid) > 0) lo = mid; else hi = mid;
  }
  return lo;
}
/** The same for a disc. */
function fitDisc(disc, p) {
  const vx = p.x - disc.x;
  const vy = p.y - disc.y;
  const under = 2 * (disc.r - vx * p.ex - vy * p.ey);
  const rho = (vx * vx + vy * vy - disc.r * disc.r) / under;
  return under > 1e-6 && rho > 0 ? rho : null;
}

/**
 * Body and disc as one outline.
 *   disc  { x, y, r }
 *   fill  1 = the neck this gap has by nature, 0 = pinched to nothing
 *   lean  -1..1: the foot of the neck stays behind, towards the beginning (-) or the end (+) of the outline
 * Returns { arcs, joined, width, gap, pinch } or null when the gap is too wide. joined: false = the disc is still
 * inside the body and there is nothing to see. pinch = where it would break now.
 */
export function join(chain, disc, { fill = 1, lean = 0 } = {}) {
  const base = nearest(chain, disc.x, disc.y);
  if (!base) return null;
  const gap = base.d - disc.r;
  if (gap <= -2 * disc.r + 1e-3) return { arcs: null, joined: false, width: Infinity, gap };
  const rho = shoulder(gap, disc.r);
  const a = ball(chain, base.pos, disc, rho, -1);
  const b = a && ball(chain, base.pos, disc, rho, 1);
  if (!b) return null;
  const natural = width(a, b, disc);
  if (natural <= 0) return null;
  const f = clamp(fill, 0, 1);
  const t = Math.max(smooth(-2, PINCH * 0.9, gap), smooth(1, 0.8, f)) * smooth(2 * disc.r - 1, 2 * disc.r - 14, natural);
  if (t < 1e-3) return { arcs: hill(chain, disc, a, b), joined: true, width: natural, gap };

  // The point in the middle of the neck, moved towards the disc, where a drop breaks off.
  const rhos = strand(rho, t);
  const across = Math.atan2(b.y - a.y, b.x - a.x);
  const half = Math.max(0.01, (natural * f) / 2);
  const [ox, oy] = [Math.sin(across), -Math.cos(across)];
  const place = (tilt) => {
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, dx: Math.sin(across + tilt), dy: -Math.cos(across + tilt) };
    // It stays clear of the disc, also where a neck that has only just begun is thinner than its gap would allow.
    const ahead = (disc.x - m.x) * ox + (disc.y - m.y) * oy;
    const clear = Math.sqrt(Math.max(0, sq(disc.r + clamp(gap * 0.28, 0.5, 7)) - half * half)) + half * Math.abs(Math.sin(tilt));
    const shift = Math.min(rhos.shift, ahead - clear);
    return { ...m, x: m.x + ox * shift, y: m.y + oy * shift };
  };
  // Close to a corner of the body a leaning neck would miss it: then it leans as far as it can.
  const holds = (tilt) => [-1, 1].every((sd) => fitWall(chain, beside(place(tilt), half, sd)) < WIDE);
  let tilt = clamp(lean, -1, 1) * 0.42 * t;
  if (tilt && !holds(tilt)) {
    let [lo, hi] = [0, 1];
    for (let i = 0; i < 12; i += 1) { const mid = (lo + hi) / 2; if (holds(tilt * mid)) lo = mid; else hi = mid; }
    tilt *= lo;
  }
  const m = place(tilt);
  const middle = neck(chain, base, disc, m, half, rhos);
  const pinch = { sides: [rhos, rhos], ...m };
  if (!middle) return { arcs: hill(chain, disc, a, b), joined: true, width: natural, gap, pinch, plain: true }; // never seen, see the tests
  return { arcs: middle, joined: true, width: 2 * half, gap, pinch };
}

function neck(chain, base, disc, m, half, rhos) {
  const [A, B] = [-1, 1].map((side) => {
    const p = beside(m, half, side);
    const [wall, end] = [fitWall(chain, p), fitDisc(disc, p)];
    if (!wall || !end) return null;
    // A corner ball that is bigger than what fits beside the thinnest point would push the big one out of the neck.
    const big = ballAt(p, Math.max(rhos.long, wall, end));
    const w = Math.min(rhos.wall, wall);
    return { ...big, to: Math.atan2(-p.ey, -p.ex), foot: ball(chain, base.pos, big, w, side, big.r - w), end: corner(big, disc, Math.min(rhos.disc, end), -side) };
  });
  if (!A?.foot || !A.end || !B?.foot || !B.end) return null;
  m.sides = [A, B].map((s) => ({ wall: s.foot.rho, long: s.r, disc: s.end.rho }));
  const a0 = angle(A.end, disc) + Math.PI;
  return weld(chain, A.foot, B.foot, [
    ...side(A, A.foot, null), hollow(A, A.to, along(A, A.end, A.to, -1)), hollow(A.end, along(A, A.end, A.to, -1), angle(A.end, disc)),
    { cx: disc.x, cy: disc.y, r: disc.r, a0, a1: above(angle(B.end, disc) + Math.PI, a0), hollow: false },
    hollow(B.end, angle(B.end, disc), along(B, B.end, B.to, 1)), hollow(B, along(B, B.end, B.to, 1), B.to), ...side(B, null, B.foot),
  ]);
}
/** From the wall to the point `to` of a big ball, or back. */
function side(big, before, after) {
  if (before) {
    const t = along(big, before, big.to, 1);
    return [hollow(before, before.wall, t), hollow(big, t, big.to)];
  }
  const t = along(big, after, big.to, -1);
  return [hollow(big, big.to, t), hollow(after, t, after.wall)];
}
/**
 * The direction in which a ball touches the big ball it lies in. Both can be nearly the same ball, and then rounding
 * alone decides on which side of `to` it is. It must not be the wrong one: that would be a detour of a full circle.
 */
function along(big, small, to, way) {
  if (big.r - small.rho < 1e-4) return to;
  const a = angle(big, small);
  const off = above(a - to, -Math.PI);
  return Math.abs(off) < 1.2 && off * way < 0 ? to : to + off;
}
/** The ball in the corner between a big ball (inside it) and the disc (beside it). */
function corner(A, disc, rho, side) {
  const p = A.r - rho;
  const q = disc.r + rho;
  const ex = disc.x - A.x;
  const ey = disc.y - A.y;
  const e = Math.hypot(ex, ey);
  if (p < 1e-9) return { x: A.x, y: A.y, rho };
  const cos = graze((p * p + e * e - q * q) / (2 * p * e));
  if (cos === null) return null;
  const at0 = Math.atan2(ey, ex) + side * Math.acos(cos);
  return { x: A.x + p * Math.cos(at0), y: A.y + p * Math.sin(at0), rho };
}

/**
 * Where two tips will meet while the ring is still further away than any neck is long: the same shape, stretched.
 */
export function meeting(chain, disc) {
  const base = nearest(chain, disc.x, disc.y);
  if (!base || base.d <= disc.r) return null;
  const gap = base.d - disc.r;
  const dx = (disc.x - base.x) / base.d;
  const dy = (disc.y - base.y) / base.d;
  const rho = shoulder(gap, disc.r);
  const rhos = strand(rho, 1);
  const up = gap * clamp((shoulder(PINCH, disc.r) + rhos.shift) / PINCH, 0, 0.85);
  return { x: base.x + dx * up, y: base.y + dy * up, dx, dy, sides: [rhos, rhos], gap };
}

/* ---- the tips ---- */

const LARGE = 40;
const SHORT = 0.3; // below this a tip is only a small hill that flattens

/**
 * An outline with a tip. k: 1 = all the way to the pinch point and needle sharp, exactly the half of the pinched neck;
 * 0 = gone. On its way back it gets round and blunt, the way surface tension pulls it. `chain` is the body, or the disc
 * with onDisc = true. Returns arcs or null when nothing sticks out.
 */
export function tip(chain, pinch, k, onDisc = false) {
  const s = clamp(k, 0, 1);
  const foot = nearest(chain, pinch.x, pinch.y);
  if (s < 0.004 || !foot || foot.d < 0.5) return null;
  const now = tipAt(foot, pinch, s, onDisc);
  if (s > SHORT) {
    const q = smooth(SHORT, 1, s);
    const [A, B] = [-1, 1].map((sd) => {
      // Seen from the disc, before and after change places.
      const own = pinch.sides[(sd > 0) === onDisc ? 0 : 1];
      const p = resting(chain, foot, now, sd, lerp(LARGE, WIDE, q));
      if (!p) return null;
      const { fit } = p;
      const wall = lerp(fit, Math.min(onDisc ? own.disc : own.wall, fit), q);
      const big = ballAt(p, Math.max(wall, lerp(fit, Math.max(own.long, fit), q)));
      return { ...big, to: Math.atan2(-p.ey, -p.ex), foot: ball(chain, foot.pos, big, wall, sd, big.r - wall) };
    });
    if (A?.foot && B?.foot) {
      return weld(chain, A.foot, B.foot, [
        ...side(A, A.foot, null),
        { cx: now.x, cy: now.y, r: now.r, a0: A.to + Math.PI, a1: above(B.to + Math.PI, A.to + Math.PI), hollow: false },
        ...side(B, null, B.foot),
      ]);
    }
  }
  // Short: the balls keep their size and the drop sinks between them.
  const last = tipAt(foot, pinch, SHORT, onDisc);
  const [ra, rb] = [-1, 1].map((sd) => resting(chain, foot, last, sd)?.fit ?? 12);
  const base = nearest(chain, now.x, now.y);
  if (base.d <= -now.r + 1e-3) return null;
  const a = ball(chain, base.pos, now, ra, -1);
  const b = a && ball(chain, base.pos, now, rb, 1);
  return b ? hill(chain, now, a, b) : null;
}
/** Where the ball beside a drop touches it, and its radius. Where the outline falls away the ball rolls down with it. */
function resting(chain, foot, drop, sd, most = LARGE) {
  const p = beside(drop, drop.r, sd, drop.open);
  const fit = fitWall(chain, p);
  if (fit && fit < most) return { ...p, fit };
  const b = fit && ball(chain, foot.pos, drop, most, sd);
  if (!b) return null;
  const [ex, ey] = [(b.x - drop.x) / (most + drop.r), (b.y - drop.y) / (most + drop.r)];
  return { x: drop.x + ex * drop.r, y: drop.y + ey * drop.r, ex, ey, fit: most };
}
/** The drop at the end of a tip: middle, radius, direction, and how much the sides run towards each other there. */
function tipAt(foot, pinch, s, onDisc) {
  const long = foot.d;
  const r = 0.02 + Math.min(9, long * 0.36) * smooth(0, 0.85, 1 - s);
  const q = smooth(SHORT, 1, s);
  const sign = onDisc ? -1 : 1;
  const dx = lerp(foot.nx, sign * pinch.dx, q);
  const dy = lerp(foot.ny, sign * pinch.dy, q);
  const len = Math.hypot(dx, dy) || 1;
  const up = (long * s - r) / long;
  return { x: lerp(foot.x, pinch.x, up), y: lerp(foot.y, pinch.y, up), r, dx: dx / len, dy: dy / len, open: 0.75 * (1 - q) };
}

/* ---- output ---- */

const n = (v) => Math.round(v * 1000) / 1000;
/** SVG path data for an outline. map: { X: (x, y) => x, Y: (x, y) => y, flip } writes it in other coordinates. */
export function pathOf(arcs, { X = (x) => x, Y = (x, y) => y, flip = false } = {}) {
  let d = '';
  let prev = null;
  for (const a of arcs) {
    const p0 = [a.cx + a.r * Math.cos(a.a0), a.cy + a.r * Math.sin(a.a0)];
    const p1 = [a.cx + a.r * Math.cos(a.a1), a.cy + a.r * Math.sin(a.a1)];
    if (!prev) d = `M${n(X(...p0))} ${n(Y(...p0))}`;
    else if (Math.hypot(p0[0] - prev[0], p0[1] - prev[1]) > 1e-3) d += `L${n(X(...p0))} ${n(Y(...p0))}`;
    if (a.r > 0 && Math.abs(a.a1 - a.a0) > 1e-4) d += `A${n(a.r)} ${n(a.r)} 0 0 ${a.a1 > a.a0 !== flip ? 1 : 0} ${n(X(...p1))} ${n(Y(...p1))}`;
    prev = p1;
  }
  return d && `${d}Z`;
}
/** For the outline of shape.js, whose first coordinate is the distance from the screen edge. */
export const edgeMap = (edge, W) => (edge === 'left' ? {} : { X: (u) => W - u, flip: true });
