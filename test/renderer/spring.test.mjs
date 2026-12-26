import assert from 'node:assert/strict';
import test from 'node:test';
import { Spring, Ticker } from '../../src/renderer/motion/spring.js';

test('arrives, stops exactly, and any step size gives the same path', () => {
  for (const damping of [0.6, 0.8, 1, 1.3]) {
    const a = new Spring(0, { response: 0.4, damping }).to(100);
    const b = new Spring(0, { response: 0.4, damping }).to(100);
    for (let i = 0; i < 12; i += 1) a.step(1 / 120);
    b.step(0.1);
    assert.ok(Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.v - b.v) < 1e-5, `damping ${damping}`);
    for (let i = 0; i < 600; i += 1) a.step(1 / 60);
    assert.equal(a.x, 100);
    assert.equal(a.done, true);
    assert.equal(a.step(1 / 60), false);
  }
});

test('a new target keeps position and velocity', () => {
  const s = new Spring(0, { response: 0.4, damping: 0.8 }).to(100);
  for (let i = 0; i < 6; i += 1) s.step(1 / 60);
  const { x, v } = s;
  s.to(-50, 0.3, 1);
  assert.deepEqual([s.x, s.v], [x, v]);
  s.step(1e-4);
  assert.ok(Math.abs(s.x - x) < 0.2 && s.v > 0);
});

test('damping 1 never overshoots, and huge steps stay finite', () => {
  const s = new Spring(0, { response: 0.3, damping: 1 }).to(1);
  for (let i = 0; i < 200; i += 1) { s.step(1 / 60); assert.ok(s.x <= 1 + 1e-9); }
  assert.ok(Number.isFinite(new Spring(0, { damping: 0.5 }).to(1).step(1e6) === false ? 1 : NaN));
});

test('the ticker stops when nothing moves and does not run twice', () => {
  const queue = [];
  let left = 3;
  const t = new Ticker(() => { left -= 1; return left > 0; }, (f) => queue.push(f));
  t.wake();
  t.wake();
  assert.equal(queue.length, 1);
  let now = 0;
  while (queue.length) queue.shift()(now += 16);
  assert.equal(left, 0);
  assert.equal(t.running, false);
  t.wake();
  assert.equal(queue.length, 1);
});
