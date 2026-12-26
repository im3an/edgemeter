// The silhouette of the notch mode. Pure geometry: numbers in, outline out. No DOM.
//
// Coordinates: x to the right, y down, both in window pixels; the notch hangs from the top edge at x = W / 2.
// Like in shape.js every bend is an arc of full radius that is tangent to its neighbours, and a step that is too small
// for its arcs covers a smaller angle instead of squeezing a radius. From the top edge down, one side is
//   A  shoulder      concave   where the black leaves the screen edge
//   C  D  the neck   concave, convex   an S that flattens to nothing when neck and body are equally wide
//   E  lower corner  convex
//   F  belly
// What leaves the body at the bottom (a ring that is pulled out) is added by tear.js.
import { clamp, distanceTo, lerp, smooth, toPolygon } from './shape.js';

export { distanceTo, toPolygon };

export const NOTCH = {
  corner: 10, // lower corners of the real thing (14 and 16 inch models)
  shoulder: 6, // concave, at the screen edge, at rest
  wide: 12, // the same once the tray is out
  ear: 40, // how far an ear sticks out beside the notch
  earR: 12,
  r: 26, // lower corners of tray and panels
  joint: 15, // both arcs of the neck
  panelW: 340,
  margin: 6, // black beside the content of a panel
  peek: 36, // how far the peek drops
};
/** Without a notch to hide, the tab can be small. */
export const TAB = { width: 68, height: 22, bare: 44, bareHeight: 7 };

const HALF_PI = Math.PI / 2;
const finite = (v, d) => (Number.isFinite(v) ? v : d);

/** Whatever main reports (or does not), as something to calculate with. */
export function readNotch(raw, W = 640) {
  const real = raw?.real === true && raw.width > 0 && raw.height > 0;
  return {
    real,
    width: real ? clamp(raw.width, 60, W - 120) : TAB.width,
    height: real ? clamp(raw.height, 16, 60) : clamp(finite(raw?.height, 24) - 2, 18, TAB.height),
    quiet: raw?.quiet === true, // a full screen app: only the notch itself
  };
}

/**
 * Makes any input drawable; every limit is a continuous function of the input. The notch is always covered.
 *   half    half the width of the body        bottom  its lower edge, without belly
 *   neck    how much narrower the part at the screen edge is (as far as there is room for the S)
 *   r       radius of the lower corners       round   1 = as round as possible, a drop
 *   sag     how far the belly hangs below `bottom`
 */
export function resolve(p) {
  const W = Math.max(120, finite(p.W, 640));
  const H = Math.max(80, finite(p.H, 680));
  const cx = W / 2;
  const cover = p.notch?.real ? p.notch : null;
  const minHalf = cover ? cover.width / 2 : 8;
  const minBottom = cover ? cover.height : 4;
  const shoulder = clamp(finite(p.shoulder, NOTCH.shoulder), 0, clamp(finite(p.bottom, 0) * 0.5, minBottom * 0.5, 24));
  const half = clamp(finite(p.half, minHalf), minHalf, cx - shoulder - 1);
  const bottom = clamp(finite(p.bottom, minBottom), minBottom, H - 14);

  // Corners never cut into the notch, whose own corners are round too: solved for the distance of the two corner circles.
  const a = half - minHalf;
  const c = bottom - minBottom;
  const allowed = cover ? NOTCH.corner - 1 + a + c + Math.sqrt(2 * a * c) : Infinity;
  const most = Math.max(1, Math.min(half - 1, bottom - shoulder - 0.5));
  const tight = Math.min(Math.max(1, finite(p.r, NOTCH.r)), most);
  const r = Math.min(allowed, lerp(tight, most, clamp(finite(p.round, 0), 0, 1)));

  // The neck: only as deep as the S has height for.
  const span = 2 * NOTCH.joint;
  const room = Math.max(0, bottom - r - shoulder);
  const fits = room >= span ? span + (room - span) * 3 : span - Math.sqrt(span * span - room * room);
  const neck = Math.max(0, Math.min(finite(p.neck, 0), fits, half - minHalf));
  const sin = neck >= span ? 1 : Math.sqrt(1 - (1 - neck / span) ** 2);
  const rise = span * sin; // height of the S
  // It sits just under the menu bar if it can.
  const neckY = clamp(finite(p.neckY, minBottom) - rise * 0.35, shoulder, Math.max(shoulder, bottom - r - rise));

  const flat = half - r;
  let sag = clamp(finite(p.sag, 0), 0, Math.min(30, (half - r) * 0.45, H - 1 - bottom));
  if (sag < 0.02) sag = 0;
  return { W, H, cx, half, bottom, r, neck, neckHalf: half - neck, neckY, rise, sin, shoulder, sag, low: bottom + sag };
}

const arc = (cx, cy, r, a0, a1) => ({ cx, cy, r, a0, a1 });

/** The right side from the screen edge to the bottom, x relative to the middle. */
function side(g) {
  const { half, neckHalf, shoulder, neck, neckY, rise, sin, r, bottom, sag } = g;
  const j = NOTCH.joint;
  const arcs = [];
  if (shoulder > 0.01) arcs.push(arc(neckHalf + shoulder, shoulder, shoulder, -HALF_PI, -Math.PI));
  else arcs.push(arc(neckHalf, 0, 0, 0, 0));
  if (neck > 0.01) {
    const t = neck >= 2 * j ? HALF_PI : Math.asin(clamp(sin, 0, 1));
    arcs.push(arc(neckHalf + j, neckY, j, Math.PI, Math.PI - t));
    arcs.push(arc(half - j, neckY + rise, j, -t, 0));
  }
  let end = HALF_PI;
  const h = half - r;
  if (sag > 0) {
    const q = (h * h + sag * sag) / (2 * sag);
    end = Math.atan2(q - sag, h);
    arcs.push(arc(half - r, bottom - r, r, 0, end));
    arcs.push(arc(0, bottom + sag - q - r, q + r, end, HALF_PI));
  } else arcs.push(arc(half - r, bottom - r, r, 0, end));
  return arcs;
}

/** Everything there is to know about one frame. `body` runs clockwise: right side down, bottom, left side up. */
export function silhouette(params) {
  const g = resolve(params);
  const right = side(g);
  const body = right.map((a) => arc(a.cx + g.cx, a.cy, a.r, a.a0, a.a1));
  for (const a of right.toReversed()) body.push(arc(g.cx - a.cx, a.cy, a.r, Math.PI - a.a1, Math.PI - a.a0));
  return { g, body, gear: { cx: 0, cy: 0, r: 0 }, neck: [] }; // no gear: what distanceTo() of shape.js expects
}

const n = (v) => Math.round(v * 1000) / 1000;

export function toPath({ body }) {
  let d = '';
  let px = 0;
  let py = 0;
  for (const a of body) {
    const x0 = a.cx + a.r * Math.cos(a.a0);
    const y0 = a.cy + a.r * Math.sin(a.a0);
    const x1 = a.cx + a.r * Math.cos(a.a1);
    const y1 = a.cy + a.r * Math.sin(a.a1);
    if (!d) d = `M${n(x0)} ${n(y0)}`;
    else if (Math.abs(x0 - px) > 1e-3 || Math.abs(y0 - py) > 1e-3) d += `L${n(x0)} ${n(y0)}`;
    if (a.r > 0 && Math.abs(a.a1 - a.a0) > 1e-4) d += `A${n(a.r)} ${n(a.r)} 0 0 ${a.a1 > a.a0 ? 1 : 0} ${n(x1)} ${n(y1)}`;
    px = x1;
    py = y1;
  }
  return `${d}Z`;
}

/* ---- where things go ---- */

const TIERS = [
  { name: 'named', ring: 38, gap: 26, least: 18 }, // percentage and, under it, whose it is
  { name: 'full', ring: 38, gap: 26, least: 14 },
  { name: 'small', ring: 32, gap: 16, least: 6 }, // smaller rings, smaller print
  { name: 'bare', ring: 30, gap: 16, least: 7 }, // only rings: the cards say the rest
];
const PAD_L = 18;
const PAD_R = 12;
export const GEAR = 34;

const ROW = 46;

/** The shoulders of the open shape. In a narrow window they give their room to the content. */
export const wideShoulder = (W) => clamp(W / 2 - NOTCH.panelW / 2 - 4, 5, NOTCH.wide);

/**
 * Tray, rings, card and panel for a window.
 *   labels  estimated width of the widest label in the tiers 'named', 'full', 'small'
 *   cardH   height of the open card, 0 = none        panel { width, height } or null
 *   extra   an empty place that is held free at this index (a ring that wants back in), or null
 * One row as long as it fits, even without labels; in a narrow window then two or three.
 */
export function layout({ W, H, notch, count, labels = [64, 34, 30], cardH = 0, panel = null, extra = null, names = 2 }) {
  const strip = notch.real ? notch.height : 0;
  const cx = W / 2;
  const most = cx - wideShoulder(W) - 1;
  const least = Math.min(most, Math.max(NOTCH.panelW / 2 + NOTCH.margin, notch.real ? notch.width / 2 + 62 : 0));
  const slots = Math.max(1, count + (extra === null ? 0 : 1));

  let tier;
  let slot;
  let gap;
  let rows = 0;
  let cols;
  do {
    rows += 1;
    cols = Math.ceil(slots / rows);
    for (const t of TIERS) {
      if (t.name === 'named' && slots > names) continue;
      tier = t;
      slot = t.ring + (t.name === 'bare' ? 0 : 8 + labels[TIERS.indexOf(t)]);
      gap = Math.min(t.gap, (2 * most - PAD_L - PAD_R - GEAR - slot * cols) / cols);
      if (gap >= t.least) break;
    }
  } while (gap < tier.least && rows < 3);
  gap = Math.max(0, gap);
  const need = PAD_L + (slot + gap) * cols + GEAR + PAD_R;
  const half = clamp(need / 2, least, most);
  // Room to spare in a tray that is as narrow as it gets: the rings move apart a little, the rest stays before the gear.
  gap += Math.min(12, (2 * half - need) / cols);
  const pitch = slot + gap;
  const x0 = cx - half + PAD_L + Math.min(8, Math.max(0, 2 * half - need) / 8) + tier.ring / 2;
  const rowTop = strip + (notch.real ? 7 : 13);
  const rowY = rowTop + 19;
  const places = Array.from({ length: slots }, (_, i) => [x0 + pitch * (i % cols), rowY + ROW * Math.floor(i / cols)]);
  const at = extra === null ? places.slice(0, count) : places.filter((_, i) => i !== extra);

  const rowEnd = rowTop + 38 + ROW * (rows - 1);
  const trayBottom = rowEnd + 13;
  const cardTop = rowEnd + 8;
  const maxPanel = H - strip - 16;
  const out = {
    strip, cx, half, rings: at.map((p) => p[0]), ringsY: at.map((p) => p[1]), rows, pitch, ring: tier.ring, tier: tier.name, slot, rowY, rowTop, rowEnd,
    trayBottom, cardTop, cardW: 2 * half, openBottom: cardH ? Math.min(H - 16, cardTop + cardH + 16) : trayBottom,
    gearX: cx + half - PAD_R - GEAR / 2, slotAt: extra === null ? null : places[extra], maxPanel,
  };
  if (panel) {
    out.panelHalf = Math.min(most, panel.width / 2 + NOTCH.margin);
    out.panelTop = strip;
    out.panelBottom = strip + clamp(panel.height, 100, maxPanel);
  }
  return out;
}

/**
 * The resting shape. left, right: how wide the content beside the notch is; both 0 = no ears.
 * The ears are equally wide, or the notch would look out of place.
 */
export function restShape({ notch, left = 0, right = 0, W = 640 }) {
  const bare = !left && !right;
  if (!notch.real) {
    if (bare) return { half: TAB.bare / 2, bottom: TAB.bareHeight, r: 4, shoulder: 3, ear: 0 };
    return { half: Math.max(TAB.width, 8 + left + 6 + right + 10) / 2, bottom: notch.height, r: 11, shoulder: 5, ear: 0 };
  }
  if (bare) return { half: notch.width / 2, bottom: notch.height, r: NOTCH.corner, shoulder: 0, ear: 0 };
  const ear = Math.min(Math.max(NOTCH.ear, left + 19, right + 18), Math.max(24, W / 2 - notch.width / 2 - NOTCH.shoulder - 2));
  return { half: notch.width / 2 + ear, bottom: notch.height, r: NOTCH.earR, shoulder: NOTCH.shoulder, ear };
}

/** Roughly how wide a short text is, without asking the browser: em widths of SF and Inter with tabular figures. */
export function textWidth(text, size) {
  let em = 0;
  for (const c of String(text)) em += /[0-9€$£+<>~]/.test(c) ? 0.64 : c === '%' ? 0.88 : /[.,:' ilI|]/.test(c) ? 0.3 : c === c.toLowerCase() ? 0.56 : 0.7;
  return em * size;
}
