import assert from 'node:assert/strict';
import test from 'node:test';
import { GEAR_BELOW, RAIL, distanceTo, layout, silhouette, toPath, toPolygon } from '../../src/renderer/motion/shape.js';
import { Spring } from '../../src/renderer/motion/spring.js';

function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const at = (a, t) => [a.cx + a.r * Math.cos(t), a.cy + a.r * Math.sin(t)];

function crosses([a, b], [c, d]) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const e = 1e-7;
  const [d1, d2, d3, d4] = [o(c, d, a), o(c, d, b), o(a, b, c), o(a, b, d)];
  return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
}

function selfIntersects(pts) {
  const n = pts.length;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (crosses([pts[i], pts[(i + 1) % n]], [pts[j], pts[(j + 1) % n]])) return true;
    }
  }
  return false;
}

/** Everything a single frame must satisfy. */
function checkFrame(params, { deep = true } = {}) {
  const shape = silhouette(params);
  const { g, body, gear } = shape;
  const where = JSON.stringify(params);
  assert.doesNotMatch(toPath(shape), /NaN|Infinity|undefined/, where);

  // Every bend keeps its full radius, and neighbours share a tangent: no notch, no kink.
  const nominal = [g.r, g.cardR, g.joint, g.topFillet, g.bottomFillet];
  const tangent = (arc, t) => (arc.hollow ? [Math.sin(t), -Math.cos(t)] : [-Math.sin(t), Math.cos(t)]);
  body.forEach((a, i) => {
    // The bowed wall is the one arc whose radius follows from the others; it is always flatter than the corners.
    assert.ok(nominal.includes(a.r) || (g.bulge > 0 && !a.hollow && a.r > g.r), `radius ${a.r} ${where}`);
    assert.ok(Math.abs(a.a1 - a.a0) <= Math.PI / 2 + 1e-6, `arc of more than a quarter ${where}`);
    assert.ok((a.a1 - a.a0) * (a.hollow ? -1 : 1) >= -1e-6, `arc ${i} runs backwards ${where}`);
    const next = body[i + 1];
    if (!next) return;
    const ta = tangent(a, a.a1);
    const tb = tangent(next, next.a0);
    if (Math.abs(a.a1 - a.a0) > 1e-5 && Math.abs(next.a1 - next.a0) > 1e-5) {
      assert.ok(Math.hypot(ta[0] - tb[0], ta[1] - tb[1]) < 1e-4, `kink ${i} ${where}`);
    }
    const [x0, y0] = at(a, a.a1);
    const [x1, y1] = at(next, next.a0);
    const gap = Math.hypot(x1 - x0, y1 - y0);
    if (gap > 1e-3) {
      const along = ((x1 - x0) * tb[0] + (y1 - y0) * tb[1]) / gap;
      assert.ok(along > 1 - 1e-6, `straight ${i} runs backwards or sideways ${where}`);
    }
  });

  const pts = toPolygon(shape, 0.3);
  for (const [u, v] of pts) assert.ok(u >= -1e-6 && u <= g.W && v >= 0 && v <= g.H, `outside the window ${u} ${v} ${where}`);
  if (g.gear > 0.9) assert.ok(gear.cy + gear.r <= g.H + 0.01 && gear.cx + gear.r < g.W, `gear outside ${where}`);
  if (deep) assert.ok(!selfIntersects(pts), `self-intersection ${where}`);
  return shape;
}

const SIZES = [600, 680, 760];
function randomParams(r) {
  const H = SIZES[Math.floor(r() * 3)];
  const near = () => (r() < 0.4 ? r() * 8 : r() * 300); // small steps are the hard case
  const top = r() * H * 0.7;
  const height = 4 + r() * 500;
  const cardTop = top + near() * (r() < 0.15 ? -1 : 1);
  return {
    W: 480, H, edge: r() < 0.5 ? 'left' : 'right',
    w: r() < 0.3 ? r() * 90 : 10 + r() * 350, top, bottom: top + height,
    ext: r() < 0.4 ? r() * 50 : r() * 260, cardTop: r() < 0.3 ? top + height - 118 - near() : cardTop, cardH: 90 + r() * 30, gear: r() * 1.2,
    soft: r() < 0.4 ? 0 : r() * 1.1 - 0.05, bulge: r() < 0.5 ? 0 : r() * 16, cardR: r() < 0.5 ? 24 : 24 + r() * 40,
  };
}

test('any parameters give a clean outline', () => {
  const r = rng(7);
  for (let i = 0; i < 20000; i += 1) checkFrame(randomParams(r));
});

test('rubbish in, still a drawable outline', () => {
  for (const bad of [NaN, Infinity, -Infinity, -1e9, 1e9, undefined, null]) {
    for (const key of ['w', 'top', 'bottom', 'ext', 'cardTop', 'cardH', 'cardR', 'soft', 'bulge', 'gear', 'W', 'H']) {
      const p = { W: 480, H: 760, w: 72, top: 200, bottom: 490, ext: 200, cardTop: 230, cardH: 118, gear: 1, [key]: bad };
      assert.doesNotMatch(toPath(silhouette(p)), /NaN|Infinity|undefined/, `${key}=${bad}`);
    }
  }
});

/** Largest distance from the points of one closed outline to the other. */
function drift(a, b) {
  const one = (from, to) => {
    let worst = 0;
    for (const [u, v] of from) {
      let best = Infinity;
      for (let i = 0; i < to.length; i += 1) {
        const [x0, y0] = to[i];
        const [x1, y1] = to[(i + 1) % to.length];
        const dx = x1 - x0;
        const dy = y1 - y0;
        const t = Math.max(0, Math.min(1, ((u - x0) * dx + (v - y0) * dy) / (dx * dx + dy * dy || 1)));
        best = Math.min(best, Math.hypot(u - x0 - t * dx, v - y0 - t * dy));
      }
      worst = Math.max(worst, best);
    }
    return worst;
  };
  return Math.max(one(a, b), one(b, a));
}

test('small changes move the outline a little, never a jump', () => {
  const r = rng(21);
  const step = 0.1;
  let worst = 0;
  for (let i = 0; i < 2500; i += 1) {
    const p = randomParams(r);
    const q = { ...p };
    for (const k of ['w', 'top', 'bottom', 'ext', 'cardTop']) q[k] += (r() * 2 - 1) * step;
    const d = drift(toPolygon(silhouette(p), 0.02), toPolygon(silhouette(q), 0.02));
    worst = Math.max(worst, d);
    // Where the rail is too round or too narrow to grow a card from, the card is held back over a few pixels.
    // There a small change of the rail moves the card's far edge by a multiple.
    const { g } = silhouette(p);
    const heldBack = g.ext < p.ext * 0.999 && p.ext > 0;
    const factor = !heldBack ? 6 : p.bulge > 0 ? 1.5 * p.ext / 1.5 + 6 : 1.5 * p.ext / 9 + 6;
    assert.ok(d <= step * factor * 2 + 0.05, `jumped ${d.toFixed(2)}px ${JSON.stringify(p)}`);
  }
  assert.ok(worst > 0);
});

test('the card sliding past the rail end: the step flattens out evenly', () => {
  const base = { W: 480, H: 760, w: 72, top: 200, bottom: 492, ext: 204, cardH: 118, gear: 1 };
  let last = null;
  for (let h = -3; h <= 90; h += 0.05) {
    const pts = toPolygon(checkFrame({ ...base, cardTop: 200 + h }, { deep: false }), 0.02);
    if (last) assert.ok(drift(last, pts) < 0.12, `step ${h}`);
    last = pts;
  }
});

/** Is a point inside body, gear or neck (nonzero = union, all have the same winding)? */
function insideAll(shape) {
  const polys = [toPolygon(shape, 0.05), ...shape.neck];
  const { gear, g } = shape;
  return (u, v) => {
    if (g.gear > 0 && Math.hypot(u - gear.cx, v - gear.cy) <= gear.r) return true;
    return polys.some((poly) => {
      let hit = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
        const [x1, y1] = poly[i];
        const [x0, y0] = poly[j];
        if ((y1 > v) !== (y0 > v) && u < ((x0 - x1) * (v - y1)) / (y0 - y1) + x1) hit = !hit;
      }
      return hit;
    });
  };
}

test('the gear leaves the body without a jump, and nothing is left behind', () => {
  const base = { W: 480, H: 760, w: 72, top: 200, bottom: 492, ext: 0, cardTop: 200, cardH: 118 };
  const cell = 0.5;
  const area = (gear) => {
    const has = insideAll(checkFrame({ ...base, gear }, { deep: false }));
    const out = [];
    for (let u = 0.25; u < 72; u += cell) for (let v = 484.25; v < 560; v += cell) out.push(has(u, v));
    return out;
  };
  let last = null;
  for (let gear = 0; gear <= 1.1; gear += 0.004) {
    const now = area(gear);
    if (last) {
      const changed = now.reduce((a, x, i) => a + (x !== last[i] ? cell * cell : 0), 0);
      // The neck narrows fastest right before it snaps; the gear itself is 1810 px².
      assert.ok(changed < 80, `${changed} px² changed at once at ${gear.toFixed(3)}`);
    }
    last = now;
  }
  assert.equal(silhouette({ ...base, gear: 1 }).neck.length, 0);
});

test('the drop: round, widest in its middle, wall bowed out while it spreads', () => {
  for (const [w, height, soft, bulge] of [[30, 34, 1, 0], [50, 52, 1, 0], [66, 120, 0.8, 8], [72, 220, 0.5, 11], [73, 290, 0.2, 11]]) {
    const params = { W: 480, H: 760, w, top: 380 - height / 2, bottom: 380 + height / 2, soft, bulge };
    checkFrame(params);
    const shape = silhouette(params);
    const pts = toPolygon(shape, 0.02);
    const reach = Math.max(...pts.map(([u]) => u));
    assert.ok(Math.abs(reach - w) < 0.05, `${reach} of ${w}`);
    // Going down the outer side it grows to the middle and shrinks after it: no dent, no flat box.
    const outer = pts.filter(([u, v]) => u > w * 0.6 && v < 380).sort((p, q) => p[1] - q[1]);
    outer.forEach(([u], i) => assert.ok(i === 0 || u >= outer[i - 1][0] - 0.02, 'dent in the wall'));
    if (bulge) {
      const corner = pts.filter(([, v]) => Math.abs(v - (380 - height * 0.3)) < 4).reduce((m, [u]) => Math.max(m, u), 0);
      assert.ok(corner < w - 0.5, `wall is flat: ${corner} at ${w}`);
    }
  }
});

test('the peek pill: a half circle at the end, a skirt no larger than it can carry', () => {
  const { peekW: w, peekH: h } = RAIL;
  for (const dotY of [24, 319, 736]) {
    const { peekTop: top } = layout({ H: 760, anchorY: dotY, count: 3, lines: 1, cardH: 118, panelH: null });
    const params = { W: 480, H: 760, w, top, bottom: top + h, soft: 1 };
    checkFrame(params);
    const shape = silhouette(params);
    assert.equal(shape.g.r, h / 2);
    assert.ok(shape.g.topFillet <= h * 0.5);
    assert.ok(Math.abs(shape.g.top - top) < 0.01 && Math.abs(shape.g.bottom - top - h) < 0.01, 'the pill is not squeezed');
  }
});

test('left is the exact mirror of right', () => {
  const r = rng(3);
  for (let i = 0; i < 300; i += 1) {
    const p = { ...randomParams(r), W: 480 };
    // Absolute x values are the first number of every M and L pair and the sixth argument of every A.
    const xs = (d) => [...d.matchAll(/[ML](-?[\d.]+) |A\S+ \S+ 0 0 \d (-?[\d.]+) /g)].map((m) => Number(m[1] ?? m[2]));
    const body = (edge) => toPath(silhouette({ ...p, edge, gear: 0 }));
    const a = xs(body('left'));
    const b = xs(body('right'));
    assert.equal(a.length, b.length);
    a.forEach((x, k) => assert.ok(Math.abs(480 - x - b[k]) < 0.002));
  }
});

test('interrupted springs: thousands of real frames stay clean', () => {
  const r = rng(99);
  const L = layout({ H: 760, anchorY: 320, count: 3, panelH: 480 });
  const s = Object.fromEntries(Object.entries({ w: 15, top: 311, bottom: 329, ext: 0, cardTop: L.cardTops[0], gear: 0 }).map(([k, v]) => [k, new Spring(v)]));
  const states = [
    () => { s.w.to(15, 0.4, 1); s.top.to(311, 0.36, 1); s.bottom.to(329, 0.36, 1); s.ext.to(0, 0.3, 1); s.gear.to(0, 0.32, 1); },
    () => { s.w.to(72, 0.36, 0.72); s.top.to(L.top, 0.42, 0.78); s.bottom.to(L.bottom, 0.42, 0.78); s.ext.to(0, 0.3, 1); s.gear.to(1, 0.55, 0.74); },
    ...[0, 1, 2].map((i) => () => { states[1](); s.ext.to(204, 0.38, 0.78); s.cardTop.to(L.cardTops[i], 0.36, 0.84); }),
    () => { s.w.to(340, 0.46, 0.86); s.top.to(L.panelTop, 0.46, 0.9); s.bottom.to(L.panelBottom, 0.46, 0.86); s.ext.to(0, 0.3, 1); s.gear.to(1, 0.5, 0.8); },
  ];
  let frames = 0;
  while (frames < 9000) {
    states[Math.floor(r() * states.length)]();
    const count = 1 + Math.floor(r() * 25);
    for (let i = 0; i < count; i += 1) {
      for (const spring of Object.values(s)) spring.step(1 / 120);
      checkFrame({ W: 480, H: 760, cardH: 118, ...Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.x])) }, { deep: frames % 3 === 0 });
      frames += 1;
    }
  }
});

test('hit test agrees with the outline', () => {
  const shape = silhouette({ W: 480, H: 760, w: 72, top: 200, bottom: 492, ext: 204, cardTop: 288, cardH: 118, gear: 1 });
  assert.equal(distanceTo(shape, 36, 250), 0);
  assert.equal(distanceTo(shape, 200, 340), 0);
  assert.equal(distanceTo(shape, shape.gear.cx, shape.gear.cy), 0);
  assert.ok(Math.abs(distanceTo(shape, 82, 240) - 10) < 0.5);
  assert.ok(distanceTo(shape, 200, 200) > 60);
});

test('layout fits every window and count', () => {
  for (const H of [420, 460, 493, 520, 600, 700, 760]) {
    for (const lines of [1, 2]) {
      for (let count = 1; count <= 12; count += 1) {
        for (const anchorY of [0, 40, H / 2, H - 20, H, NaN]) {
          const L = layout({ H, anchorY, count, lines, panelH: 900 });
          const where = JSON.stringify({ H, lines, count, anchorY });
          assert.ok(L.top >= RAIL.topFillet && L.bottom + GEAR_BELOW <= H, where);
          assert.ok(L.panelTop >= RAIL.topFillet && L.panelBottom + GEAR_BELOW <= H, where);
          for (const y of L.cardTops) assert.ok(y >= L.top - 1e-6 && y + 118 <= L.bottom + 1e-6, where);
          // Every ring with its label stays inside the rail and clear of the next one, at every size.
          const below = 22 + (L.labels ? 7 + (L.lines > 1 ? 27 : 15) : 0);
          assert.ok(L.rings[0] - 22 * L.scale >= L.top + 8 && L.rings.at(-1) + below * L.scale <= L.bottom - 8, where);
          if (count > 1) assert.ok(L.pitch >= (22 + below) * L.scale + 2.5, where);
          assert.ok(L.scale >= 0.4 && (!L.labels || L.scale >= 0.8), where);
          if (H >= 600 && count <= 6) assert.ok(L.scale === 1 && L.labels, where);
        }
      }
    }
  }
});
