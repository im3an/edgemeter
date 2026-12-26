import assert from 'node:assert/strict';
import test from 'node:test';
import { NOTCH, distanceTo, layout, readNotch, resolve, restShape, silhouette, toPath, toPolygon } from '../../src/renderer/motion/notch-shape.js';

const REAL = readNotch({ real: true, width: 185, height: 32 });
const NONE = readNotch({ real: false, width: 185, height: 24 });

function random(seed) {
  let x = seed;
  return (lo = 0, hi = 1) => { x = (x * 48271) % 2147483647; return lo + (x / 2147483647) * (hi - lo); };
}
const wild = (r, notch = r() < 0.7 ? REAL : NONE) => ({
  W: 640, H: r(300, 680), notch, half: r(-20, 360), bottom: r(-10, 760), neck: r(-5, 90), neckY: r(-10, 200),
  r: r(-3, 60), round: r(-0.2, 1.2), sag: r(-5, 60), shoulder: r(-3, 30),
});

function crossings(pts) {
  let found = 0;
  const side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const N = pts.length;
  for (let i = 0; i < N; i += 1) {
    const [a, b] = [pts[i], pts[(i + 1) % N]];
    for (let j = i + 2; j < N; j += 1) {
      if ((j + 1) % N === i) continue;
      const [c, d] = [pts[j], pts[(j + 1) % N]];
      if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0])) continue;
      const [p, q, u, v] = [side(a, b, c), side(a, b, d), side(c, d, a), side(c, d, b)];
      if (p * q < -1e-7 && u * v < -1e-7) found += 1;
    }
  }
  return found;
}

test('any input: finite, inside the window, one closed simple outline, covers the notch', () => {
  const r = random(7);
  for (let k = 0; k < 2500; k += 1) {
    const p = wild(r);
    const shape = silhouette(p);
    const why = JSON.stringify(p);
    assert.doesNotMatch(toPath(shape), /NaN|Infinity|e-/, why);
    const pts = toPolygon(shape, 0.2);
    for (const [x, y] of pts) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), why);
      assert.ok(x > -0.01 && x < 640.01 && y > -0.01 && y < p.H + 0.01, `${x},${y} ${why}`);
    }
    if (k % 4 === 0) assert.equal(crossings(pts), 0, why);
    if (p.notch.real) {
      // The outline of the real notch, corners of 10 px.
      for (let i = 0; i <= 8; i += 1) {
        const a = (i / 8) * (Math.PI / 2);
        const x = 185 / 2 - 10 + 10 * Math.cos(a);
        const y = 22 + 10 * Math.sin(a);
        for (const s of [-1, 1]) assert.ok(distanceTo(shape, 320 + s * x, y) < 0.35, `notch not covered at ${s * x},${y} ${why}`);
      }
      for (const s of [-1, 1]) for (const y of [0.1, 10, 20]) assert.ok(distanceTo(shape, 320 + s * 92.4, y) < 0.01, why);
    }
  }
});

test('neighbouring arcs meet, and meet without a kink', () => {
  const r = random(99);
  for (let k = 0; k < 2500; k += 1) {
    const p = wild(r);
    const { body } = silhouette(p);
    let last = null;
    for (const a of body) {
      if (a.r === 0 || Math.abs(a.a1 - a.a0) < 1e-6) continue;
      const turn = a.a1 > a.a0 ? 1 : -1;
      const start = { x: a.cx + a.r * Math.cos(a.a0), y: a.cy + a.r * Math.sin(a.a0), t: a.a0 + (turn * Math.PI) / 2 };
      if (last) {
        const bend = Math.abs(Math.atan2(Math.sin(start.t - last.t), Math.cos(start.t - last.t)));
        assert.ok(bend < 0.02, `kink of ${bend} ${JSON.stringify(p)}`);
        const gap = Math.hypot(start.x - last.x, start.y - last.y);
        if (gap > 0.05) { // a straight piece: it has to run in the direction both arcs have there
          const dir = Math.atan2(start.y - last.y, start.x - last.x);
          const off = Math.abs(Math.sin(dir - last.t)) * gap;
          assert.ok(off < 0.05 && Math.cos(dir - last.t) > 0, `step of ${off} ${JSON.stringify(p)}`);
        }
      }
      last = { x: a.cx + a.r * Math.cos(a.a1), y: a.cy + a.r * Math.sin(a.a1), t: a.a1 + (turn * Math.PI) / 2 };
    }
  }
});

test('a small change of the input is a small change of the outline', () => {
  const r = random(2024);
  const far = (a, b) => { // the farthest point of a from b
    let most = 0;
    for (const [x, y] of toPolygon(a, 0.2)) {
      if (y < 0.5) continue;
      most = Math.max(most, distanceTo(b, x, y));
    }
    return most;
  };
  let worst = 0;
  for (let k = 0; k < 120; k += 1) {
    const from = wild(r);
    const to = { ...wild(r, from.notch), H: from.H };
    const mix = (t) => ({
      ...from, ...Object.fromEntries(['half', 'bottom', 'neck', 'neckY', 'r', 'round', 'sag', 'shoulder'].map((key) => [key, from[key] + (to[key] - from[key]) * t])),
    });
    let before = silhouette(mix(0));
    const N = 900;
    for (let i = 1; i <= N; i += 1) {
      const now = silhouette(mix(i / N));
      const jump = Math.max(far(now, before), i % 5 ? 0 : far(before, now));
      worst = Math.max(worst, jump);
      // The S of the neck closes steeply (a square root): there, two thirds of a pixel of height may move it by five.
      assert.ok(jump < 6, `jump of ${jump} at ${i / N} ${JSON.stringify([mix((i - 1) / N), mix(i / N)])}`);
      before = now;
    }
  }
});

test('at rest: exactly the notch without ears, flush with the menu bar with them, tiny where there is no notch', () => {
  const bare = resolve({ W: 640, H: 680, notch: REAL, ...restShape({ notch: REAL, left: 0, right: 0 }) });
  assert.deepEqual([bare.half * 2, bare.bottom, bare.shoulder, bare.sag], [185, 32, 0, 0]);
  assert.ok(bare.r <= NOTCH.corner && bare.r >= 9);
  const ears = resolve({ W: 640, H: 680, notch: REAL, ...restShape({ notch: REAL, left: 20, right: 20 }) });
  assert.deepEqual([ears.half, ears.bottom], [92.5 + NOTCH.ear, 32]);
  const tab = resolve({ W: 640, H: 680, notch: NONE, ...restShape({ notch: NONE, left: 20, right: 20 }) });
  assert.ok(tab.half * 2 <= 76 && tab.bottom <= 24);
  const nothing = resolve({ W: 640, H: 680, notch: NONE, ...restShape({ notch: NONE, left: 0, right: 0 }) });
  assert.ok(nothing.half * 2 <= 48 && nothing.bottom <= 8);
});

test('layout: up to 12 rings fit from 360 px up, nothing overlaps, nothing lies behind the notch', () => {
  for (const W of [360, 390, 430, 640]) {
    for (const notch of [REAL, NONE, readNotch({ real: true, width: 220, height: 38 }, W)]) {
      for (const labels of [[64, 34, 30], [70, 58, 50]]) {
        for (let count = 1; count <= 12; count += 1) {
          for (const extra of [null, 0, count]) {
            if (extra !== null && count === 12) continue;
            const p = layout({ W, H: 490, notch, count, labels, extra, cardH: 90, panel: { width: 340, height: 900 } });
            const why = `${W} ${count} ${p.tier} ${p.rows}`;
            assert.equal(p.rings.length, count);
            assert.ok(p.half <= W / 2 - 5 && p.half >= 170 && p.panelHalf >= 170 && p.panelBottom <= 474, why);
            const label = p.slot - p.ring;
            p.rings.forEach((x, i) => {
              assert.ok(x - p.ring / 2 >= W / 2 - p.half + 12 && x + p.ring / 2 + label <= p.gearX - 12, why);
              if (i && p.ringsY[i] === p.ringsY[i - 1]) assert.ok(x - p.rings[i - 1] >= p.slot + 5, why);
              else if (i) assert.equal(p.ringsY[i] - p.ringsY[i - 1], 46);
            });
            if (notch.real) assert.ok(p.rowTop >= notch.height && p.strip === notch.height);
            assert.ok(p.ringsY.at(-1) + 19 < p.trayBottom && p.trayBottom <= notch.height + 70 + 46 * (p.rows - 1), why);
            assert.ok(W < 640 || p.rows === 1, why);
          }
        }
      }
    }
  }
  assert.equal(layout({ W: 640, H: 680, notch: REAL, count: 12 }).tier, 'bare');
  assert.equal(layout({ W: 360, H: 490, notch: REAL, count: 12 }).rows, 2);
  assert.equal(layout({ W: 360, H: 490, notch: REAL, count: 3 }).tier, 'full');
  assert.equal(layout({ W: 640, H: 680, notch: REAL, count: 3 }).tier, 'full');
  assert.equal(layout({ W: 640, H: 680, notch: REAL, count: 1 }).tier, 'named');
});

test('nonsense about the notch does no harm', () => {
  for (const raw of [undefined, null, {}, { real: true }, { real: true, width: NaN, height: 32 }, { real: true, width: 1e9, height: 1e9 }, { real: false }]) {
    const n = readNotch(raw);
    assert.ok(n.width >= 60 && n.width <= 520 && n.height >= 16 && n.height <= 60, JSON.stringify(raw));
  }
});
