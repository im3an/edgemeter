import test from 'node:test';
import assert from 'node:assert/strict';
import { createPointerGuard } from '../../src/main/pointer-guard.js';

const IN = { x: 1100, y: 300 };
const OUT = { x: 200, y: 300 };

function setup(cursor = OUT) {
  const h = { t: 0, cursor, passThrough: null, moves: [], leaves: 0, pings: 0, timers: new Map(), id: 0, answer: true };
  h.guard = createPointerGuard({
    getCursor: () => h.cursor,
    getBounds: () => ({ x: 1000, y: 0, width: 480, height: 760 }),
    setPassThrough: (v) => { h.passThrough = v; },
    sendMove: (p) => h.moves.push(p),
    sendLeave: () => { h.leaves += 1; },
    ping: () => { h.pings += 1; if (h.answer) h.guard.pong(h.guard.state().wanted); },
    now: () => h.t,
    setTimer: (fn, ms) => { h.id += 1; h.timers.set(h.id, { fn, at: h.t + ms }); return h.id; },
    clearTimer: (id) => h.timers.delete(id),
  });
  h.run = (ms) => {
    const end = h.t + ms;
    for (;;) {
      const next = [...h.timers].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      h.timers.delete(next[0]);
      h.t = next[1].at;
      next[1].fn();
    }
    h.t = end;
  };
  h.guard.reset();
  h.guard.start();
  return h;
}

test('starts as pass-through; takes and returns clicks at once when asked', () => {
  const h = setup(IN);
  assert.equal(h.passThrough, true);
  h.run(300);
  h.guard.want(true);
  assert.equal(h.passThrough, false);
  h.run(60_000);
  assert.equal(h.passThrough, false);
  h.guard.want(false);
  assert.equal(h.passThrough, true);
});

test('a stuck wish does not eat clicks once the cursor has left, and works again when it returns', () => {
  const h = setup(IN);
  h.run(100);
  h.guard.want(true);
  h.cursor = OUT;
  h.run(400);
  assert.equal(h.passThrough, true);
  assert.equal(h.leaves, 1);
  h.cursor = IN;
  h.run(250);
  assert.equal(h.passThrough, false);
  assert.equal(h.moves.length, 2);
});

test('an unused mouse is looked at only five times a second', () => {
  const h = setup();
  h.run(10_000);
  const before = h.id;
  h.run(10_000);
  assert.equal(h.id - before, 50);
});

test('a hung page loses the clicks and gets them back when it answers', () => {
  const h = setup(IN);
  h.run(100);
  h.guard.want(true);
  h.answer = false;
  h.run(2500);
  assert.equal(h.passThrough, false);
  h.run(3000);
  assert.equal(h.passThrough, true);
  h.answer = true;
  h.run(2000);
  assert.equal(h.passThrough, false);
});

test('reset and stop always end in pass-through', () => {
  const h = setup(IN);
  h.run(100);
  h.guard.want(true);
  h.passThrough = false;
  h.guard.reset();
  assert.equal(h.passThrough, true);
  h.run(1000);
  assert.equal(h.passThrough, true);
  h.guard.want(true);
  h.guard.stop();
  assert.equal(h.passThrough, true);
  assert.equal(h.timers.size, 0);
  h.guard.start();
  h.run(10);
  assert.equal(h.passThrough, false);
});

test('a press or drag may leave the window, but not for ever', () => {
  const h = setup(IN);
  h.run(100);
  h.guard.want(true);
  h.guard.native('mouseDown');
  h.cursor = OUT;
  h.run(5000);
  assert.equal(h.passThrough, false);
  h.guard.native('mouseUp');
  h.run(500);
  assert.equal(h.passThrough, true);
  h.cursor = IN;
  h.run(500);
  h.guard.dragging(true);
  h.cursor = OUT;
  h.run(11_000);
  assert.equal(h.passThrough, true);
});

test('moves are supplied only where native ones are missing', () => {
  const h = setup();
  h.run(1000);
  assert.equal(h.moves.length, 0);
  h.cursor = IN;
  h.run(250);
  assert.equal(h.moves.length, 1);
  h.run(1000);
  assert.equal(h.moves.length, 1, 'a resting cursor sends nothing');
  h.cursor = { x: 1101, y: 300 };
  h.guard.native('mouseMove');
  h.run(50);
  assert.equal(h.moves.length, 1, 'the page already knows');
  h.cursor = OUT;
  h.run(300);
  assert.equal(h.leaves, 1);
});
