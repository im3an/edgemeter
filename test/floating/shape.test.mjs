// The liquid outline: properties that must hold for every frame of a pull, a break and a docking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { silhouette } from '../../src/renderer/motion/shape.js';
import { silhouette as notchSilhouette } from '../../src/renderer/motion/notch-shape.js';
import { BLOB_R, PINCH, chainOf, circle, edgeMap, join, keep, meeting, nearest, pathOf, tip } from '../../src/renderer/motion/tear-shape.js';

const R = BLOB_R;
const TAU = 2 * Math.PI;
const rail = (o = {}) => silhouette({ W: 480, H: 760, edge: 'right', w: 72, top: 200, bottom: 460, gear: 1, ...o }).body;
const tray = (o = {}) => notchSilhouette({ W: 640, H: 680, half: 230, bottom: 96, r: 26, neck: 0, shoulder: 12, notch: { real: true, width: 185, height: 32 }, ...o }).body;
const bodies = {
  rail: rail(), short: rail({ top: 300, bottom: 418 }), small: rail({ w: 66, top: 250, bottom: 420 }),
  card: rail({ ext: 204, cardTop: 260, cardH: 118 }), notch: tray(), tab: tray({ half: 120, bottom: 60 }),
};

/** The outline as points, and a check that every joint is closed and tangent. */
function walk(arcs, label) {
  const pts = [];
  let prev = null;
  for (const a of arcs) {
    for (const v of [a.cx, a.cy, a.r, a.a0, a.a1]) assert.ok(Number.isFinite(v), `${label}: finite`);
    assert.ok(Math.abs(a.a1 - a.a0) < Math.PI, `${label}: an arc over ${Math.abs(a.a1 - a.a0)} cannot be written`);
    const way = a.a1 >= a.a0 ? 1 : -1;
    const at = (t) => [a.cx + a.r * Math.cos(t), a.cy + a.r * Math.sin(t)];
    const p = at(a.a0);
    const point = a.r < 1e-9;
    const dir = (t) => t + (way * Math.PI) / 2;
    if (prev) {
      const gap = Math.hypot(p[0] - prev.x, p[1] - prev.y);
      const straight = gap > 0.05 ? Math.atan2(p[1] - prev.y, p[0] - prev.x) : null;
      const angles = [prev.dir, straight, point || a.r * Math.abs(a.a1 - a.a0) < 0.005 ? null : dir(a.a0)].filter((x) => x !== null);
      for (let i = 1; i < angles.length; i += 1) {
        const turn = Math.abs(angles[i] - angles[i - 1] - TAU * Math.round((angles[i] - angles[i - 1]) / TAU));
        assert.ok(turn < 0.03, `${label}: a kink of ${((turn * 180) / Math.PI).toFixed(1)} degrees at ${p.map((v) => v.toFixed(1))}`);
      }
      if (straight !== null) prev.dir = straight;
    }
    const steps = Math.max(1, Math.ceil(Math.abs(a.a1 - a.a0) * Math.sqrt(Math.max(a.r, 1)) * 1.2));
    for (let i = 0; i <= steps; i += 1) {
      const q = at(a.a0 + ((a.a1 - a.a0) * i) / steps);
      if (!pts.length || Math.hypot(q[0] - pts.at(-1)[0], q[1] - pts.at(-1)[1]) > 1e-3) pts.push(q);
    }
    const e = at(a.a1);
    const own = point || a.r * Math.abs(a.a1 - a.a0) < 0.005 ? prev?.dir ?? null : dir(a.a1);
    prev = { x: e[0], y: e[1], dir: own };
  }
  return pts;
}

function crossing(pts) {
  const side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i + 1 < pts.length; i += 1) {
    const [a, b] = [pts[i], pts[i + 1]];
    for (let j = i + 2; j + 1 < pts.length; j += 1) {
      const [c, d] = [pts[j], pts[j + 1]];
      if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0])
        || Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue;
      const [p, q, r, s] = [side(a, b, c), side(a, b, d), side(c, d, a), side(c, d, b)];
      if (p * q < -1e-9 && r * s < -1e-9) return a;
    }
  }
  return null;
}
const sound = (arcs, label) => {
  const pts = walk(arcs, label);
  const bad = crossing(pts);
  assert.equal(bad, null, `${label}: crosses itself at ${bad?.map((v) => v.toFixed(1))}`);
  return pts;
};
const far = (from, to) => Math.max(...from.map(([x, y]) => {
  let best = Infinity;
  for (let i = 0; i + 1 < to.length; i += 1) {
    const [x0, y0] = to[i];
    const [dx, dy] = [to[i + 1][0] - x0, to[i + 1][1] - y0];
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(x - x0 - t * dx, y - y0 - t * dy));
  }
  return best;
}));
/** The furthest any point of one outline is from the other. */
const apart = (p, q) => Math.max(far(p, q), far(q, p));
const near = (p) => p.filter(([x, y]) => Math.abs(x) < 2e3 && Math.abs(y) < 2e3);

/** Where the ring is after `way` px. The straight part of each wall: */
const FLAT = { rail: [224, 436], short: [324, 394], small: [274, 396], card: [284, 354], notch: [116, 524], tab: [226, 414] };
const WALL = { rail: 72, short: 72, small: 66, card: 276, notch: 96, tab: 60 };
function where(name, from, a, way) {
  const p = [from[0] + Math.cos(a) * way, from[1] + Math.sin(a) * way];
  const i = name === 'notch' || name === 'tab' ? 0 : 1;
  p[i] = keep(p[i], p[1 - i] - WALL[name], ...FLAT[name]);
  return { x: p[0], y: p[1], r: R };
}

/** Starts of a pull: a ring in the body and the ways it can go. */
function* pulls() {
  for (const v of [242, 282, 330, 390, 418]) for (const a of [-1.2, -0.8, -0.4, 0, 0.3, 0.9, 1.25]) yield { name: 'rail', from: [36, v], a };
  for (const v of [342, 359, 376]) for (const a of [-0.9, 0, 0.9]) yield { name: 'short', from: [36, v], a };
  for (const v of [290, 340, 380]) for (const a of [-0.5, 0.5]) yield { name: 'small', from: [33, v], a };
  for (const v of [290, 330]) for (const a of [-0.3, 0.2]) yield { name: 'card', from: [240, v], a };
  for (const x of [130, 160, 250, 320, 420, 500]) for (const a of [-1.1, -0.5, 0, 0.6, 1.1]) yield { name: 'notch', from: [x, 60], a: Math.PI / 2 + a };
  for (const x of [250, 320, 380]) for (const a of [-0.6, 0, 0.6]) yield { name: 'tab', from: [x, 26], a: Math.PI / 2 + a };
}

test('a pull in any direction stays one clean outline that moves smoothly until the neck has no width left', () => {
  let count = 0;
  for (const { name, from, a } of pulls()) {
    const chain = chainOf(bodies[name]);
    for (const lean of [0, -1, 0.6]) {
      let prev = null;
      let last = null;
      for (let way = 0; way < 400; way += 1.5) {
        const disc = where(name, from, a, way);
        const j = join(chain, disc, { lean });
        const label = `${name} ${from} angle ${a.toFixed(2)} lean ${lean} way ${way}`;
        if (!j) { assert.ok(last, `${label}: broke before it began`); break; }
        assert.ok(!j.plain, `${label}: no neck could be built`);
        const pts = near(sound(j.arcs ?? bodies[name], label));
        if (prev && way % 6 === 0) {
          const moved = apart(pts, prev);
          assert.ok(moved < 16, `${label}: jumped by ${moved.toFixed(1)}`); // 6 px of travel
          prev = pts;
        } else prev ??= pts;
        last = j;
        count += 1;
      }
      assert.ok(last.width < 11, `${name} ${from} angle ${a.toFixed(2)} lean ${lean}: broke while ${last.width.toFixed(1)} wide`);
      assert.ok(last.gap > 20 && last.gap <= PINCH + 0.01, `gap ${last.gap}`);
    }
  }
  assert.ok(count > 5000);
});

test('the neck gets thinner all the way, and is used up at PINCH on a straight wall', () => {
  const chain = chainOf(bodies.rail);
  let before = Infinity;
  for (let gap = 0; gap < PINCH; gap += 0.5) {
    const { width } = join(chain, { x: 72 + R + gap, y: 330, r: R });
    assert.ok(width < before, `gap ${gap}`);
    before = width;
  }
  assert.ok(before < 2.5);
  assert.equal(join(chain, { x: 72 + R + PINCH + 0.1, y: 330, r: R }), null);
});

test('at the break the two halves are exactly the pinched neck', () => {
  for (const pull of pulls()) {
    const { name, from, a } = pull;
    const chain = chainOf(bodies[name]);
    for (const lean of [0, 0.8]) {
      for (const gap of [18, 30, 40]) {
        const disc = placed(chain, pull, gap);
        if (!disc) continue;
        const j = join(chain, disc, { lean, fill: 0 });
        if (!j?.pinch) continue;
        const label = `${name} ${from} ${a.toFixed(2)} gap ${gap} lean ${lean}`;
        const whole = near(walk(j.arcs, label));
        const body = tip(chain, j.pinch, 1);
        const ring = tip(chainOf(circle(disc.x, disc.y, R, Math.atan2(j.pinch.y - disc.y, j.pinch.x - disc.x))), j.pinch, 1, true);
        assert.ok(body && ring, label);
        const both = [...near(sound(body, `${label} body`)), ...sound(ring, `${label} ring`)];
        const off = far(whole, both);
        assert.ok(off < 0.4, `${label}: ${off.toFixed(2)} px off`);
      }
    }
  }
});
/** The disc on its way, at a certain gap. */
function placed(chain, { name, from, a }, gap) {
  for (let way = 0; way < 400; way += 0.25) {
    const disc = where(name, from, a, way);
    if (nearest(chain, disc.x, disc.y).d - R >= gap) return disc;
  }
  return null;
}

test('tips draw back smoothly to nothing', () => {
  for (const pull of pulls()) {
    const { name, from, a } = pull;
    const chain = chainOf(bodies[name]);
    const disc = placed(chain, pull, 36);
    const pinch = disc && join(chain, disc, { lean: 0.5, fill: 0 })?.pinch;
    if (!pinch) continue;
    const alone = chainOf(circle(disc.x, disc.y, R, Math.atan2(pinch.y - disc.y, pinch.x - disc.x)));
    for (const [c, onDisc, rest] of [[chain, false, bodies[name]], [alone, true, null]]) {
      let prev = null;
      for (let k = 1; k >= 0; k -= 0.02) {
        const label = `${name} ${from} ${a.toFixed(2)} ${onDisc ? 'ring' : 'body'} k ${k.toFixed(2)}`;
        const arcs = tip(c, pinch, k, onDisc) ?? rest;
        if (!arcs) break;
        const pts = near(sound(arcs, label));
        if (prev) assert.ok(apart(pts, prev) < 3.2, `${label}: jumped by ${apart(pts, prev).toFixed(1)}`);
        prev = pts;
      }
    }
  }
});

test('docking: tips reach for each other, meet, and the neck fills without a jump', () => {
  for (const [name, x, y] of [['rail', 1, 0], ['notch', 0, 1]]) {
    const chain = chainOf(bodies[name]);
    const wall = name === 'rail' ? [72, 300] : [300, 96];
    let prev = null;
    for (let gap = 90; gap > 34; gap -= 1) {
      const disc = { x: wall[0] + x * (gap + R), y: wall[1] + y * (gap + R), r: R };
      const k = Math.min(1, (90 - gap) / 56);
      const pts = near(sound(tip(chain, meeting(chain, disc), k) ?? bodies[name], `${name} gap ${gap}`));
      if (prev) assert.ok(apart(pts, prev) < 4, `${name} gap ${gap}: jumped by ${apart(pts, prev)}`);
      prev = pts;
    }
    const disc = { x: wall[0] + x * (34 + R), y: wall[1] + y * (34 + R), r: R };
    prev = null;
    for (let fill = 0; fill <= 1; fill += 0.02) {
      const pts = near(sound(join(chain, disc, { fill }).arcs, `${name} fill ${fill}`));
      if (prev) assert.ok(apart(pts, prev) < 2.2, `${name} fill ${fill.toFixed(2)}: jumped by ${apart(pts, prev)}`);
      prev = pts;
    }
  }
});

test('left and right are mirrored, and every path can be written', () => {
  const chain = chainOf(bodies.rail);
  const { arcs } = join(chain, { x: 130, y: 330, r: R });
  const right = pathOf(arcs, edgeMap('right', 480));
  const left = pathOf(arcs, edgeMap('left', 480));
  assert.match(right, /^M[\d.\s-]+[LA]/);
  assert.ok(!/NaN|Infinity|undefined/.test(right + left));
  const flags = (d) => [...d.matchAll(/A\S+ \S+ 0 0 (\d)/g)].map((m) => m[1]).join('');
  assert.equal(flags(right), flags(left).replace(/\d/g, (f) => (f === '1' ? '0' : '1')));
});
