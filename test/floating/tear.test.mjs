// The feel, in numbers: rubber band, thresholds, hysteresis, throwing, displays. No browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { silhouette } from '../../src/renderer/motion/shape.js';
import { FEEL, FLOAT_WINDOW, Follow, Speed, breakGap, createFloats, createTear, displayAt, gapTo, held, nearness, reorder, room, rubber } from '../../src/renderer/motion/tear.js';
import { BLOB_R } from '../../src/renderer/motion/tear-shape.js';

test('rubber band: follows at first, then ever less, never backwards', () => {
  let last = 0;
  let step = 1;
  for (let d = 1; d < 1500; d += 1) {
    const x = rubber(d);
    assert.ok(x > last && x < d && x - last <= step + 1e-9);
    [step, last] = [x - last, x];
  }
  assert.ok(rubber(5) > 4.4);
  assert.ok(held([0, 40])[1] < 40 && held([-30, 0])[0] > -9);
});

test('a quick pull breaks earlier; reaching out begins long before the touch', () => {
  assert.equal(breakGap(0), FEEL.out);
  assert.equal(breakGap(9000), FEEL.flick);
  assert.ok(breakGap(1600) < FEEL.out && breakGap(1600) > FEEL.flick);
  assert.equal(nearness(FEEL.near), 0);
  assert.equal(nearness(FEEL.touch), 1);
  assert.ok(FEEL.touch < FEEL.out, 'touch and break are apart');
});

test('speed: who pauses before letting go does not throw', () => {
  const s = new Speed();
  for (let t = 0; t <= 100; t += 10) s.add(t * 2, 0, t);
  assert.ok(Math.abs(s.at(100)[0] - 2000) < 1);
  assert.deepEqual(s.at(200), [0, 0]);
});

test('Follow: a new target makes no jump, and the speed dies down', () => {
  const p = new Follow(0, 0);
  p.jump(10, 0);
  p.turn(100, 0, 0.3, 0.6);
  assert.equal(p.x, 10);
  let most = 0;
  let steps = 0;
  while (p.step(1 / 120)) { most = Math.max(most, p.x); steps += 1; assert.ok(steps < 400); }
  assert.ok(most > 101 && most < 118, `overshoot ${most}`);
  assert.deepEqual([p.x, p.vx], [100, 0]);
});

/* ---- the body ---- */

function rig({ live = true, calm = false } = {}) {
  const calls = [];
  const events = [];
  let cb = null;
  const edge = { onFloating(f) { cb = f; return () => { cb = null; }; } };
  for (const k of ['floatStart', 'floatMove', 'floatEnd', 'floatDock']) edge[k] = (...a) => calls.push([k, ...a]);
  const tear = createTear({ edge, side: 'right', calm: () => calm, homeOf: () => [36, 300], indexOf: () => 2, onEvent: (name) => events.push(name) });
  const { body } = silhouette({ W: 480, H: 620, edge: 'right', w: 72, top: 120, bottom: 480 });
  const frame = (dt = 1 / 60) => { const moving = tear.step(dt); return { moving, ...tear.dress(body) }; };
  let t = 0;
  const at = (u, v) => { t += 16; return [[u, v], { screenX: 1000 - u, screenY: v, timeStamp: t }]; };
  frame();
  return { tear, calls, events, frame, at, tell: (list) => cb(list.map((e) => ({ id: 'a', x: 480 - e.u, y: e.v, near: 0, phase: 'held', attached: false, live, vx: 0, vy: 0, ...e }))), wait: (ms) => { t += ms; } };
}

test('press: small moves are a click, along the wall is the host’s, away pulls', () => {
  const r = rig();
  assert.ok(r.tear.press('a', [36, 300]));
  assert.equal(r.tear.move(...r.at(40, 303)), 'wait');
  assert.equal(r.tear.end(...r.at(40, 303)), 'click');
  r.tear.press('a', [36, 300]);
  assert.equal(r.tear.move(...r.at(39, 330)), 'along');
  assert.equal(r.tear.end(...r.at(39, 330)), 'none');
  r.tear.press('a', [36, 300]);
  assert.equal(r.tear.move(...r.at(60, 304)), 'pull');
  assert.equal(r.tear.end(...r.at(60, 304)), 'back');
  let n = 0;
  while (r.frame().moving) assert.ok((n += 1) < 200);
  assert.equal(r.tear.busy(), false);
  assert.deepEqual(r.calls, []);
});

test('held still after the snap, for long: every later move still reaches main', async () => {
  for (const live of [true, false]) {
    const r = rig({ live });
    r.tear.press('a', [36, 300]);
    for (let u = 40; u < 420; u += 6) { r.tear.move(...r.at(u, 300)); r.frame(); }
    assert.equal(r.calls[0][0], 'floatStart');
    r.tell([{ u: 420, v: 300 }]);
    for (let i = 0; i < 180; i += 1) r.frame();
    r.wait(3000);
    const before = r.calls.length;
    assert.equal(r.tear.move(...r.at(430, 310)), 'pull');
    assert.equal(r.calls.length, before + 1);
    assert.equal(r.calls.at(-1)[0], 'floatMove');
    assert.equal(r.tear.end(...r.at(430, 310)), 'float');
    assert.equal(r.calls.at(-1)[0], 'floatEnd');
    assert.ok(r.calls.at(-1)[1].vx === 0, 'not thrown');
  }
});

test('docking: touch, swallow, floatDock once with the place in the row', async () => {
  const r = rig();
  for (let u = 190; u > 100; u -= 3) { r.tell([{ u, v: 300, near: nearness(u - 72 - BLOB_R), attached: u - 72 - BLOB_R < FEEL.touch }]); r.frame(); }
  assert.ok(r.events.includes('touch'));
  assert.equal(r.tear.guest().id, 'a');
  assert.ok(r.tear.floating('a'));
  r.tell([{ u: 100, v: 300, near: 1, phase: 'dock' }]);
  r.tell([{ u: 100, v: 300, near: 1, phase: 'dock' }]);
  await null;
  assert.deepEqual(r.calls, [['floatDock', 'a', 2]]);
  r.tell([]);
  assert.equal(r.tear.floating('a'), false);
  let n = 0;
  while (r.frame().moving) assert.ok((n += 1) < 200);
  assert.equal(r.events.filter((e) => e === 'swallow').length, 1);
  assert.equal(r.tear.busy(), false);
});

/* ---- the rings that are off ---- */

const DESK = [
  { id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 800 } },
  { id: 2, bounds: { x: 1440, y: -200, width: 1920, height: 1080 }, workArea: { x: 1440, y: -175, width: 1920, height: 1055 } },
];
const DOCK = { side: 'right', x: 1368, y: 200, width: 72, height: 360 };
function desk({ dock = DOCK, calm = false } = {}) {
  const d = { all: DESK, dock, rested: [], lost: [] };
  d.floats = createFloats({ displays: () => d.all, dock: () => d.dock, calm: () => calm, onRest: (id) => d.rested.push(id), onLost: (id) => d.lost.push(id) });
  d.settle = (each = () => {}) => { let n = 0; while (d.floats.step(1 / 120)) { each(d.floats.list()[0]); assert.ok((n += 1) < 1500, 'it never ends'); } return n; };
  d.ring = () => d.floats.list()[0];
  return d;
}
const inside = (r, all = DESK) => { const a = room(displayAt(all, r.x, r.y)); return r.x >= a.x0 - 1 && r.x <= a.x1 + 1 && r.y >= a.y0 - 1 && r.y <= a.y1 + 1; };

test('thrown in any direction it comes to rest in view, on whole points', () => {
  for (let i = 0; i < 40; i += 1) {
    const d = desk({ dock: null });
    const a = (i / 40) * 2 * Math.PI;
    const v = 300 + i * 130;
    d.floats.put('a', { x: 700, y: 400, displayId: 1 });
    d.floats.grab('a', { x: 705, y: 402 });
    d.floats.end('a', { vx: Math.cos(a) * v, vy: Math.sin(a) * v });
    let far = 0;
    d.settle((r) => { const b = room(displayAt(DESK, r.x, r.y)); far = Math.max(far, b.x0 - r.x, r.x - b.x1, b.y0 - r.y, r.y - b.y1); });
    const r = d.ring();
    assert.equal(r.phase, 'rest');
    assert.ok(inside(r), JSON.stringify(r));
    assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y));
    assert.ok(far < 140, `far out: ${far}`);
    assert.equal(d.floats.step(1 / 60), false);
    assert.deepEqual(d.rested, ['a']);
  }
});

test('near the body: attaches at the touch, lets go only much further out', () => {
  const d = desk();
  d.floats.put('a', { x: 900, y: 380, displayId: 1 });
  d.floats.grab('a', { x: 900, y: 380 });
  const switches = [];
  let was = false;
  const go = (from, to) => { for (let x = from; from < to ? x <= to : x >= to; x += from < to ? 2 : -2) { d.floats.move('a', { x, y: 380 }); d.floats.step(1 / 60); const { attached } = d.ring(); if (attached !== was) { switches.push(gapTo(DOCK, x, 380).gap); was = attached; } } };
  go(900, 1320);
  go(1320, 900);
  assert.equal(switches.length, 2);
  assert.ok(switches[0] <= FEEL.touch && switches[0] > FEEL.touch - 4);
  assert.ok(switches[1] > FEEL.touch * 2, `lets go at ${switches[1]}`);
  // Trembling on the threshold does not flicker.
  go(900, 1300);
  const n = switches.length;
  for (let i = 0; i < 40; i += 1) { d.floats.move('a', { x: 1296 + (i % 2) * 6, y: 380 }); d.floats.step(1 / 60); if (d.ring().attached !== was) { was = !was; switches.push(0); } }
  assert.ok(switches.length <= n + 1);
});

test('let go at the body it docks; if nobody takes it, it is reported', () => {
  const d = desk();
  d.floats.put('a', { x: 900, y: 380, displayId: 1 });
  d.floats.grab('a', { x: 900, y: 380 });
  d.floats.move('a', { x: 1300, y: 380 });
  d.floats.step(1 / 60);
  d.floats.end('a', {});
  assert.equal(d.ring().phase, 'dock');
  for (let i = 0; i < 60; i += 1) d.floats.step(1 / 60);
  assert.deepEqual([d.lost, d.floats.list()], [['a'], []]);
});

test('displays: into view when one goes, back when it returns, saved where it was wanted', () => {
  const d = desk({ dock: null });
  d.floats.put('a', { x: 2400, y: 100, displayId: 2 });
  assert.deepEqual([d.ring().x, d.ring().y], [2400, 100]);
  d.all = DESK.slice(0, 1);
  d.floats.settle();
  assert.ok(inside(d.ring(), d.all));
  assert.deepEqual(d.floats.saved(), [{ id: 'a', x: 2400, y: 100, displayId: 2 }]);
  d.all = DESK;
  d.floats.settle();
  assert.deepEqual([d.ring().x, d.ring().y], [2400, 100]);
});

test('two rings do not rest on each other', () => {
  const d = desk({ dock: null });
  d.floats.put('b', { x: 700, y: 400, displayId: 1 });
  d.floats.put('a', { x: 300, y: 400, displayId: 1 });
  d.floats.grab('a', { x: 300, y: 400 });
  d.floats.move('a', { x: 706, y: 404 });
  d.floats.end('a', {});
  d.settle();
  const [b, a] = d.floats.list();
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 2 * BLOB_R - 2, `${a.x} ${a.y}`);
});

test('reduced motion: no glide, straight to where it was let go', () => {
  const d = desk({ dock: null, calm: true });
  d.floats.put('a', { x: 700, y: 400, displayId: 1 });
  d.floats.grab('a', { x: 700, y: 400 });
  d.floats.move('a', { x: 500, y: 300 });
  d.floats.end('a', { vx: 4000, vy: 0 });
  d.settle();
  assert.deepEqual([d.ring().x, d.ring().y], [500, 300]);
});

test('reorder: where it was dropped; the switched off tools keep their places', () => {
  const list = ['a', 'x', 'b', 'c'].map((id) => ({ id }));
  const ids = (r) => r.map((p) => p.id).join('');
  assert.equal(ids(reorder(list, 'a', 1, ['a', 'b', 'c'])), 'xbac');
  assert.equal(ids(reorder(list, 'c', 0, ['a', 'b'])), 'caxb');
  assert.equal(ids(reorder(list, 'a', 9, ['b', 'c'])), 'xbca');
  assert.equal(reorder(list, 'b', 1, ['a', 'c']), list);
  assert.equal(reorder(list, 'nope', 1, ['a', 'c']), list);
});

test('the window has room for disc and card', () => {
  assert.ok(FLOAT_WINDOW.width / 2 >= BLOB_R + 240 && FLOAT_WINDOW.height / 2 >= BLOB_R + 61);
});

/* ---- making room for a permission request ---- */

const ASK = { x: 1020, y: 200, width: 420, height: 380 };
const touches = (r, b = { x0: -BLOB_R, y0: -BLOB_R, x1: BLOB_R, y1: BLOB_R }, q = ASK, m = FEEL.clear) => r.x + b.x0 < q.x + q.width + m - 1e-6 && r.x + b.x1 > q.x - m + 1e-6 && r.y + b.y0 < q.y + q.height + m - 1e-6 && r.y + b.y1 > q.y - m + 1e-6;

test('a question: rings on it glide to the nearest free place in time and come back; what is saved stays', () => {
  let seed = 7;
  const random = (n) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let i = 0; i < 60; i += 1) {
    const d = desk();
    const n = 1 + random(12);
    for (let k = 0; k < n; k += 1) d.floats.put(`r${k}`, { x: 960 + random(440), y: 100 + random(600), displayId: 1 });
    const before = d.floats.list();
    const saved = JSON.stringify(d.floats.saved());
    d.floats.avoid(ASK);
    let t = 0;
    let free = 0;
    while (d.floats.step(1 / 120)) { t += 1 / 120; if (d.floats.list().some((r) => touches(r, undefined, ASK, 0))) free = t; assert.ok(t < 3); }
    assert.ok(free < 0.5, `covered for ${free} s`);
    const during = d.floats.list();
    during.forEach((r, k) => {
      assert.ok(!touches(r) && inside(r) && r.opacity === 1 && r.phase === 'rest', JSON.stringify(r));
      if (!touches(before[k])) assert.deepEqual([r.x, r.y], [before[k].x, before[k].y], 'whoever is not in the way stays');
      else for (const o of during) if (o !== r) assert.ok(Math.max(Math.abs(o.x - r.x), Math.abs(o.y - r.y)) >= 2 * BLOB_R + 5, 'not on another ring');
    });
    assert.equal(JSON.stringify(d.floats.saved()), saved);
    d.floats.avoid(null);
    d.settle();
    assert.deepEqual(d.floats.list().map((r) => [r.x, r.y]), before.map((r) => [r.x, r.y]));
    assert.equal(JSON.stringify(d.floats.saved()), saved);
    assert.deepEqual(d.rested, [], 'nothing to save');
  }
});

test('a question: the shortest way, no jump, and a new one on the way back', () => {
  const d = desk();
  d.floats.put('a', { x: 1050, y: 400, displayId: 1 });
  d.floats.avoid(ASK);
  let last = d.ring();
  d.settle((r) => { assert.ok(Math.hypot(r.x - last.x, r.y - last.y) < 14); last = r; });
  assert.deepEqual([d.ring().x, d.ring().y], [1020 - FEEL.clear - BLOB_R, 400]);
  d.floats.avoid(null);
  for (let i = 0; i < 12; i += 1) d.floats.step(1 / 120);
  d.floats.avoid({ ...ASK, height: 300 });
  d.settle();
  assert.ok(!touches(d.ring()));
  d.floats.avoid(null);
  d.settle();
  assert.deepEqual([d.ring().x, d.ring().y], [1050, 400]);
});

test('a question: a ring in the hand is left alone, but dropped or thrown there it slides off, and that is its place', () => {
  for (const v of [{ vx: 0, vy: 0 }, { vx: 900, vy: 200 }, { vx: -2600, vy: 100 }]) {
    const d = desk();
    d.floats.put('a', { x: 1200, y: 400, displayId: 1 });
    d.floats.grab('a', { x: 1200, y: 400 });
    d.floats.avoid(ASK);
    d.floats.move('a', { x: 1210, y: 410 });
    for (let i = 0; i < 60; i += 1) d.floats.step(1 / 120);
    assert.deepEqual([d.ring().x, d.ring().y, d.ring().phase], [1210, 410, 'held']);
    d.floats.end('a', v);
    d.settle();
    assert.ok(!touches(d.ring()));
    const [s] = d.floats.saved();
    assert.deepEqual([s.x, s.y], [d.ring().x, d.ring().y]);
    const at = [d.ring().x, d.ring().y];
    d.floats.avoid(null);
    d.settle();
    assert.deepEqual([d.ring().x, d.ring().y], at);
    assert.deepEqual(d.lost, [], 'and nothing docks at a question');
  }
});

test('a question: an open card counts, a closed one may not open over it', () => {
  const d = desk();
  const cards = { a: { x0: -BLOB_R, x1: BLOB_R + 240, y0: -BLOB_R, y1: BLOB_R + 44 } };
  d.floats = createFloats({ displays: () => d.all, dock: () => DOCK, boxOf: (id) => cards[id] ?? null });
  d.floats.put('a', { x: 800, y: 400, displayId: 1 });
  assert.equal(d.floats.space('a').shut, false);
  d.floats.avoid(ASK);
  d.settle();
  assert.ok(!touches(d.ring(), cards.a) && d.ring().x < 800);
  d.floats.put('b', { x: 960, y: 600, displayId: 1 });
  assert.ok(d.floats.space('b').right < 60 && !d.floats.space('b').shut, 'room on the left');
  d.floats.put('c', { x: 1100, y: 660, displayId: 1 });
  assert.equal(d.floats.space('c').shut, true, 'right below it');
  delete cards.a;
  const [x] = [d.ring().x];
  d.floats.recheck();
  d.settle();
  assert.equal(d.ring().x, x, 'no to and fro');
});

test('a question: without a free place it fades away and comes back; a display that changes does not bring it onto it', () => {
  const small = [{ id: 1, bounds: { x: 0, y: 0, width: 600, height: 400 }, workArea: { x: 0, y: 0, width: 600, height: 400 } }];
  const d = desk({ dock: null });
  d.all = small;
  d.floats.put('a', { x: 300, y: 200, displayId: 1 });
  const saved = JSON.stringify(d.floats.saved());
  const all = { x: 30, y: 30, width: 540, height: 340 };
  d.floats.avoid(all);
  assert.ok(d.floats.busy());
  d.settle();
  assert.equal(d.ring().opacity, 0);
  assert.ok(!d.floats.busy());
  d.all = DESK;
  d.floats.settle();
  d.settle();
  assert.equal(d.ring().opacity, 1);
  assert.ok(!touches(d.ring(), undefined, all));
  assert.equal(JSON.stringify(d.floats.saved()), saved);
  d.all = small;
  d.floats.settle();
  d.settle();
  assert.equal(d.ring().opacity, 0);
  d.floats.avoid(null);
  d.settle();
  assert.deepEqual([d.ring().x, d.ring().y, d.ring().opacity], [300, 200, 1]);
});

test('a question with reduced motion: it fades over, never seen on the way', () => {
  const d = desk({ calm: true });
  d.floats.put('a', { x: 1100, y: 400, displayId: 1 });
  for (const rect of [ASK, null]) {
    const places = new Set();
    let dark = false;
    d.floats.avoid(rect);
    d.settle((r) => { places.add(`${r.x},${r.y}`); dark ||= r.opacity === 0; });
    assert.ok(dark && places.size === 2, [...places].join(' '));
    assert.equal(d.ring().opacity, 1);
    assert.equal(touches(d.ring()), rect === null);
  }
  assert.deepEqual(d.floats.saved()[0], { id: 'a', x: 1100, y: 400, displayId: 1 });
});

test('a question: a ring on its way out or in does not end up on it', () => {
  const d = desk();
  d.floats.launch('a', { x: 1368, y: 380 });
  d.floats.step(1 / 60);
  d.floats.avoid(ASK);
  d.settle();
  assert.ok(!touches(d.ring()));
  d.floats.avoid(null);
  d.settle();
  d.floats.recall('a');
  d.floats.step(1 / 60);
  d.floats.avoid(ASK);
  assert.deepEqual([d.floats.list(), d.lost], [[], ['a']]);
});
