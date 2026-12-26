// The silhouette. Pure geometry: numbers in, outline out. No DOM.
//
// Coordinates: u = distance from the screen edge (0 = edge), v = down. Left and right edge only differ when the outline
// is written out, so one is the exact mirror of the other.
//
// The outline is what is left after rolling balls around a rail and a card. Every bend is a circular arc of full
// radius that is tangent to its neighbours; nothing is ever "squeezed" by shrinking a radius. When a step gets smaller
// than its two radii, the arcs simply cover a smaller angle and turn into a shallow S, which flattens to nothing as the
// step disappears. That is why there is no notch when the card's top slides past the rail's top.

export const RAIL = {
  dotW: 15, dotH: 18, dotR: 9,
  w: 72,
  r: 24, // convex corners of rail, card and panel
  joint: 22, // concave: card meets rail
  topFillet: 28, // concave: rail meets the screen edge, above
  bottomFillet: 33, // and below, where the gear nests in the curve
  gearR: 24,
  panelW: 340,
  peekW: 226,
  peekH: 58,
};
export const GEAR_BELOW = RAIL.bottomFillet + RAIL.gearR; // how far the gear reaches below the rail

const HALF_PI = Math.PI / 2;
const EPS = 1e-6;
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const finite = (v, d) => (Number.isFinite(v) ? v : d);

/**
 * Makes any input drawable. Springs overshoot and several of them move at once, so the limits live here
 * rather than in the callers. Every limit is a continuous function of the input.
 *   soft   1 = corners as round as the height allows (dot, drop, pill), 0 = the rail's own radius
 *   bulge  how far the outer wall bows out between the corners, px
 *   cardR  corner radius of the card, for a rounder leading edge while it moves
 */
export function resolve(p) {
  const W = Math.max(80, finite(p.W, 480));
  const H = Math.max(80, finite(p.H, 760));
  const w = clamp(finite(p.w, RAIL.dotW), 0, W - 2);
  // The skirt that joins the screen edge grows quickly with the width, but never dwarfs a small body.
  const spread = clamp((w - RAIL.dotW) / 42, 0, 1);
  const wantTop = finite(p.top, H / 2);
  const wantBottom = finite(p.bottom, H / 2);
  const skirt = Math.max(RAIL.dotR, clamp(wantBottom - wantTop, 0, 200) * 0.36);
  const topFillet = Math.min(lerp(RAIL.dotR, RAIL.topFillet, spread), skirt);
  const bottomFillet = Math.min(lerp(RAIL.dotR, RAIL.bottomFillet, spread), skirt);

  const wantGear = clamp(finite(p.gear, 0), 0, 1.15);
  const below = Math.max(bottomFillet, wantGear > 0 ? lerp(bottomFillet, GEAR_BELOW + 6, clamp(wantGear, 0, 1)) : 0);
  const minTop = topFillet + 1;
  const maxBottom = Math.max(minTop + 4, H - below - 1);
  const top = clamp(wantTop, minTop, maxBottom - 4);
  const bottom = clamp(wantBottom, top + 4, maxBottom);
  const height = bottom - top;
  const half = height / 2;
  const tight = Math.min(RAIL.r, half);
  const wantExt = clamp(finite(p.ext, 0), 0, Math.max(0, W - 2 - w));
  // A card needs a piece of flat end, so while there is one the corners stay smaller than they could be.
  const round = lerp(tight, half, clamp(finite(p.soft, 0), 0, 1));
  const r = lerp(round, Math.min(round, Math.max(tight, w - Math.max(topFillet, bottomFillet) - 9)), smooth(0, 40, wantExt));
  const wantBulge = Math.min(clamp(finite(p.bulge, 0), 0, 40), (half - r) * 0.45, Math.max(0, w - RAIL.dotW) * 0.4);

  // Card and gear need a flat piece of rail end to grow out of; without one they stay inside.
  const flat = w - r;
  const ext = wantExt
    * smooth(0, 9, flat - topFillet) * smooth(0, 9, flat - bottomFillet) * (1 - smooth(0, 1.5, wantBulge));
  const bulge = Math.max(0, wantBulge - 1.5);
  const gear = wantGear * smooth(0, 6, flat - bulge - bottomFillet) * smooth(RAIL.bottomFillet - 5, RAIL.bottomFillet - 1, bottomFillet);

  const cardH = clamp(finite(p.cardH, 0), Math.min(2 * RAIL.r, height), height);
  const cardTop = clamp(finite(p.cardTop, top), top, bottom - cardH);
  // The card starts with the rail's radius and finds its own as it comes out.
  const ownR = clamp(finite(p.cardR, RAIL.r), 4, cardH / 2);
  const cardR = lerp(Math.min(r, cardH / 2), ownR, smooth(0, 60, ext));
  return {
    W, H, w, top, bottom, r, bulge, ext, cardTop, cardBottom: cardTop + cardH, cardR, gear,
    topFillet, bottomFillet, joint: RAIL.joint, edge: p.edge === 'left' ? 'left' : 'right',
  };
}

const arc = (cx, cy, r, a0, a1, hollow = false) => ({ cx, cy, r, a0, a1, hollow });

/**
 * One half of the body, from the screen edge to the outermost wall, in a frame where the end of the rail is y = 0
 * and the body lies at y > 0. The other half is the same thing upside down.
 *   A: ball in the corner between screen edge and rail (concave)   B: corner of the rail (convex)
 *   C: ball in the corner between rail and card (concave)          D: corner of the card (convex)
 *   W: the outer wall, when it bows out (convex, very large radius)
 */
function halfOutline({ fillet, r, cardR, joint, w, half, bulge, step, ext }) {
  const arcs = [];
  const bx = w - bulge - r;
  const by = r;

  let start = -HALF_PI;
  if (fillet <= bx) {
    arcs.push(arc(fillet, -fillet, fillet, Math.PI, HALF_PI, true));
  } else {
    const reach = r + fillet;
    const ay = by - Math.sqrt(Math.max(0, reach * reach - (fillet - bx) ** 2));
    start = Math.atan2(ay - by, fillet - bx);
    arcs.push(arc(fillet, ay, fillet, Math.PI, start + Math.PI, true));
  }

  if (bulge > 0.02) {
    // The wall is a circle around a point on the body's middle line that touches both corners from outside.
    const h = half - r;
    const q = (bulge * bulge + h * h) / (2 * bulge);
    const lean = -Math.asin(clamp(h / q, 0, 1));
    if (start < lean) arcs.push(arc(bx, by, r, start, lean));
    else {
      // So narrow that the skirt meets the wall itself, not the corner.
      const R = q + r;
      const wx = w - R;
      const ay = half - Math.sqrt(Math.max(0, (R + fillet) ** 2 - (fillet - wx) ** 2));
      const a = Math.atan2(ay - half, fillet - wx);
      arcs[0] = arc(fillet, ay, fillet, Math.PI, a + Math.PI, true);
      arcs.push(arc(wx, half, R, a, 0));
      return arcs;
    }
    arcs.push(arc(w - q - r, half, q + r, lean, 0));
    return arcs;
  }
  if (ext <= EPS) {
    arcs.push(arc(bx, by, r, start, 0));
    return arcs;
  }

  const dx = w + ext - cardR;
  const dy = step + cardR;
  const sb = r + joint;
  const sd = cardR + joint;
  // Resting on wall and ledge is the plain case; too little room and the ball leans on a corner instead.
  let cx = w + joint;
  let cy = step - joint;
  let onWall = true;
  let onLedge = true;
  if (cy < by || cx > dx) {
    const ledgeX = bx + Math.sqrt(Math.max(0, sb * sb - (by - cy) ** 2));
    const wallY = dy - Math.sqrt(Math.max(0, sd * sd - (cx - dx) ** 2));
    if (cy < by && ledgeX <= dx) {
      cx = ledgeX;
      onWall = false;
    } else if (cx > dx && wallY >= by) {
      cy = wallY;
      onLedge = false;
    } else {
      // Too tight for either: the ball rests on both corners.
      const ex = dx - bx;
      const ey = dy - by;
      const d = Math.max(EPS, Math.hypot(ex, ey));
      const along = (sb * sb - sd * sd + d * d) / (2 * d);
      const h = Math.sqrt(Math.max(0, sb * sb - along * along));
      cx = bx + (along * ex + h * ey) / d;
      cy = by + (along * ey - h * ex) / d;
      onWall = false;
      onLedge = false;
    }
  }
  const leaveB = onWall ? 0 : Math.atan2(cy - by, cx - bx);
  const enterD = onLedge ? -HALF_PI : Math.atan2(cy - dy, cx - dx);
  arcs.push(arc(bx, by, r, start, leaveB));
  arcs.push(arc(cx, cy, joint, leaveB + Math.PI, enterD + Math.PI, true));
  arcs.push(arc(dx, dy, cardR, enterD, 0));
  return arcs;
}

const pointOn = (a, t) => [a.cx + a.r * Math.cos(t), a.cy + a.r * Math.sin(t)];

function bodyOutline(g) {
  const common = { r: g.r, cardR: g.cardR, joint: g.joint, w: g.w, half: (g.bottom - g.top) / 2, bulge: g.bulge, ext: g.ext };
  const upper = halfOutline({ ...common, fillet: g.topFillet, step: g.cardTop - g.top });
  const lower = halfOutline({ ...common, fillet: g.bottomFillet, step: g.bottom - g.cardBottom });
  const arcs = upper.map((a) => arc(a.cx, a.cy + g.top, a.r, a.a0, a.a1, a.hollow));
  for (const a of lower.reverse()) arcs.push(arc(a.cx, g.bottom - a.cy, a.r, -a.a1, -a.a0, a.hollow));
  return arcs;
}

/* ---- the gear: a circle that leaves the body through the curve under the rail ---- */

const DIAG = Math.SQRT1_2;
const TRAVEL = 52;

/** Where the gear button is. `shown` 0..1 tells how far it has come out. */
export function gearCircle(g) {
  const ox = g.bottomFillet;
  const oy = g.bottom + g.bottomFillet;
  const s = (1 - g.gear) * TRAVEL;
  const r = RAIL.gearR * lerp(0.3, 1, smooth(0, 0.72, g.gear));
  return { ox, oy, s, r, cx: ox - s * DIAG, cy: oy - s * DIAG, shown: smooth(0.72, 1, g.gear) };
}

/**
 * Liquid between gear and body. Everything is symmetric about the diagonal through the corner, so one side is
 * computed and mirrored. Balls of radius `rho` fill the crevice; as the gap opens they close in on the axis, meet
 * (the neck is pinched off) and leave two small points that sink back into the surfaces.
 */
function neckOutline(g, gear) {
  const { ox, oy, s, r } = gear;
  const R = g.bottomFillet;
  if (s <= EPS || r <= EPS) return [];
  const mirror = ([x, y]) => [ox + (y - oy), oy + (x - ox)];
  const root = [0, g.bottom - 12];
  const rho = lerp(1.8, 4, smooth(9, 18, s));

  const inner = R - rho;
  const cos = (inner * inner + s * s - (r + rho) ** 2) / (2 * s * inner);
  // Gap already wider than the balls, or just about to meet on the axis: pinched off.
  const sin = cos < 1 ? Math.sqrt(Math.max(0, 1 - cos * cos)) : 0;
  if (s < inner * Math.max(cos, 0) && inner * sin < rho) {
    const touch = Math.sqrt((r + rho) ** 2 - rho * rho);
    const apart = Math.sqrt(inner * inner - rho * rho) - touch; // s at the moment of the pinch
    const tip = rho * clamp(s / apart, 0, 1) ** 1.5;
    if (tip < 0.05) return [];
    const axis = -Math.PI * 0.75;
    const wall = Math.asin(tip / (R - tip));
    const knob = Math.asin(tip / (r + tip));
    const make = (px, py, dist, off, sign, deep) => {
      // Two balls side by side, touching each other on the axis and both touching the surface.
      const a = axis + off;
      const b = axis - off;
      const c1 = [px + dist * Math.cos(a), py + dist * Math.sin(a)];
      const c2 = [px + dist * Math.cos(b), py + dist * Math.sin(b)];
      const t1 = sign > 0 ? a : a + Math.PI;
      const t2 = sign > 0 ? b : b + Math.PI;
      return [
        ...sweep(c1, tip, t1, axis - HALF_PI, 6), ...sweep(c2, tip, axis + HALF_PI, t2, 6), deep,
      ];
    };
    return [
      make(ox, oy, R - tip, wall, 1, root),
      make(gear.cx, gear.cy, r + tip, knob, -1, [gear.cx, gear.cy]),
    ];
  }
  if (cos >= 1) return [];

  let ball;
  let onWall;
  const alpha = Math.acos(clamp(cos, -1, 1));
  if (alpha <= Math.PI / 4) {
    const a = -Math.PI * 0.75 + alpha;
    ball = [ox + inner * Math.cos(a), oy + inner * Math.sin(a)];
    onWall = a;
  } else {
    const by = g.bottom + rho;
    const reach = (r + rho) ** 2 - (by - gear.cy) ** 2;
    if (reach <= 0) return [];
    ball = [gear.cx + Math.sqrt(reach), by];
    onWall = -HALF_PI;
  }
  let onGear = Math.atan2(gear.cy - ball[1], gear.cx - ball[0]);
  // The free side of the ball faces the neck: sweep from the wall to the gear past the axis.
  while (onGear > onWall) onGear -= 2 * Math.PI;
  const side = sweep(ball, rho, onWall, onGear, 12);
  return [[root, ...side, [gear.cx, gear.cy], ...side.map(mirror).reverse()]];
}

function sweep([cx, cy], r, a0, a1, n) {
  const d = wrap(a1 - a0);
  const out = [];
  for (let i = 0; i <= n; i += 1) {
    const a = a0 + (d * i) / n;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}
const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/* ---- output ---- */

/** Everything there is to know about one frame. */
export function silhouette(params) {
  const g = resolve(params);
  const body = bodyOutline(g);
  const gear = gearCircle(g);
  return { g, body, gear, neck: g.gear > 0 ? neckOutline(g, gear) : [] };
}

const n = (v) => Math.round(v * 1000) / 1000;

/** SVG path data. One path: the body, then gear and neck as further subpaths (same fill, fill-rule nonzero). */
export function toPath({ g, body, gear, neck }) {
  const flip = g.edge === 'right';
  const X = (u) => n(flip ? g.W - u : u);
  const sweepFlag = (a) => (a.hollow === flip ? 1 : 0);
  let d = '';
  let prev = null;
  for (const a of body) {
    const [x0, y0] = pointOn(a, a.a0);
    const [x1, y1] = pointOn(a, a.a1);
    if (!prev) d += `M${X(x0)} ${n(y0)}`;
    else if (Math.abs(x0 - prev[0]) > 1e-3 || Math.abs(y0 - prev[1]) > 1e-3) d += `L${X(x0)} ${n(y0)}`;
    if (Math.abs(a.a1 - a.a0) > 1e-4) d += `A${n(a.r)} ${n(a.r)} 0 0 ${sweepFlag(a)} ${X(x1)} ${n(y1)}`;
    prev = [x1, y1];
  }
  d += 'Z';
  if (g.gear > 0) {
    const r = n(gear.r);
    const f = flip ? 0 : 1;
    d += `M${n(X(gear.cx) - gear.r)} ${n(gear.cy)}a${r} ${r} 0 1 ${f} ${n(2 * r)} 0a${r} ${r} 0 1 ${f} ${n(-2 * r)} 0Z`;
    for (const poly of neck) d += `M${orient(poly).map(([x, y]) => `${X(x)} ${n(y)}`).join('L')}Z`;
  }
  return d;
}

/** Same winding as the body for every subpath, so overlaps never cancel out. */
function orient(poly) {
  let area = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    area += x0 * y1 - x1 * y0;
  }
  return area > 0 ? poly : poly.slice().reverse();
}

/** The body as points (u, v), for hit tests and property tests. */
export function toPolygon({ body }, maxSag = 0.05) {
  const pts = [];
  const push = (p) => {
    const q = pts.at(-1);
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4) pts.push(p);
  };
  for (const a of body) {
    const span = Math.abs(a.a1 - a.a0);
    if (span < 1e-6) { push(pointOn(a, a.a0)); push(pointOn(a, a.a1)); continue; }
    const stepAngle = 2 * Math.acos(Math.max(0, 1 - maxSag / Math.max(a.r, maxSag)));
    const count = Math.max(1, Math.ceil(span / stepAngle));
    for (let i = 0; i <= count; i += 1) push(pointOn(a, lerp(a.a0, a.a1, i / count)));
  }
  return pts;
}

/** Distance from (u, v) to the silhouette; 0 when inside. */
export function distanceTo(shape, u, v) {
  const { gear, g } = shape;
  let best = g.gear > 0 ? Math.max(0, Math.hypot(u - gear.cx, v - gear.cy) - gear.r) : Infinity;
  if (best === 0) return 0;
  const poly = (shape.polygon ??= toPolygon(shape, 0.3));
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [x1, y1] = poly[i];
    const [x0, y0] = poly[j];
    if ((y1 > v) !== (y0 > v) && u < ((x0 - x1) * (v - y1)) / (y0 - y1) + x1) inside = !inside;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = dx * dx + dy * dy;
    const t = len ? clamp(((u - x0) * dx + (v - y0) * dy) / len, 0, 1) : 0;
    best = Math.min(best, Math.hypot(u - x0 - t * dx, v - y0 - t * dy));
  }
  return inside ? 0 : best;
}

/* ---- where things go ---- */

export const LABEL_GAP = 7;
export const RING = 44;
/** Labels are 13 px; below this scale they are left out rather than drawn too small. */
export const MIN_LABEL_SCALE = 0.8;

/**
 * Rail, ring and card positions for a window. `count` rings, `lines` of label text, `cardH` the card's height.
 * The rail is centred on anchorY as far as the window allows. When there are more rings than fit at full size, `scale`
 * drops below 1 and finally `labels` turns false; rings never leave the rail.
 */
export function layout({ H, anchorY, count, lines = 1, cardH = 118, panelH = null }) {
  const label = lines > 1 ? 27 : 15;
  const block = RING + LABEL_GAP + label;
  const minTop = RAIL.topFillet + 4;
  const maxBottom = H - GEAR_BELOW - 7;
  const room = maxBottom - minTop;
  const c = Math.max(1, count);
  const gaps = c - 1;
  let pad = 20;
  let pitch = block + 28;
  let scale = 1;
  let labels = true;
  if (block + pitch * gaps + 2 * pad - 2 > room) {
    pad = 14;
    pitch = gaps ? Math.min(pitch, (room - 2 * pad + 2 - block) / gaps) : pitch;
  }
  if (gaps && pitch < block + 10) {
    // Two-line labels that would crowd the next ring lose their second line: the ring already shows it.
    if (lines > 1) return layout({ H, anchorY, count, lines: 1, cardH, panelH });
    // Too many for full size: rings and labels shrink together, and when the text would get too small to read, it goes.
    pad = 13;
    const fit = (size, gap) => (room - 2 * pad + 2) / (size * c + gap * gaps);
    scale = fit(block, 10);
    labels = scale >= MIN_LABEL_SCALE;
    if (!labels) scale = Math.min(0.9, fit(RING, 9));
    scale = clamp(scale, 0.3, 1);
    pitch = labels ? (block + 10) * scale : (RING + 9) * scale;
  }
  const each = (labels ? block : RING) * scale; // height of one ring with its label, as drawn
  const need = () => each + pitch * gaps + 2 * pad - 2;
  const height = Math.min(room, Math.max(need(), cardH));
  const anchor = finite(anchorY, H / 2);
  const place = (h) => clamp(anchor - h / 2, minTop, Math.max(minTop, maxBottom - h));
  const top = place(height);
  const first = top + (height - (each + pitch * gaps)) / 2 + (labels ? 1 : 0);
  const rings = Array.from({ length: count }, (_, i) => first + pitch * i + (RING / 2) * scale);
  const mid = (each - RING * scale) / 2; // from a ring's centre down to the middle of ring and label
  const cardTops = rings.map((y) => clamp(y + mid - cardH / 2, top, top + height - cardH));
  const dotY = clamp(anchor, 24, H - 24);
  const out = { top, bottom: top + height, rings, cardTops, pitch, lines, scale, labels, mid, dotY, peekTop: clamp(dotY - RAIL.peekH / 2, RAIL.topFillet, H - RAIL.peekH - RAIL.bottomFillet), maxPanel: room };
  if (panelH !== null) {
    const h = clamp(panelH, 120, room);
    out.panelTop = place(h);
    out.panelBottom = out.panelTop + h;
  }
  return out;
}
