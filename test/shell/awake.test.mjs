import test from 'node:test';
import assert from 'node:assert/strict';
import { LIMIT_MS, createAwake } from '../../src/main/awake.js';

const MIN = 60_000;

function setup() {
  let time = 1_000_000;
  let timer = null;
  let next = 1;
  let asked = 0;
  const held = new Set();
  const calls = [];
  const awake = createAwake({
    now: () => time,
    setTimer(fn, ms) { assert.equal(timer, null, 'one timer at a time'); timer = { fn, at: time + ms }; return timer; },
    clearTimer(t) { if (t === timer) timer = null; },
    powerSaveBlocker: {
      start(type) { calls.push(type); held.add(next); return next++; },
      stop(id) { assert.ok(held.delete(id)); calls.push('stop'); },
    },
  });
  return {
    awake, calls,
    held: () => { assert.ok(held.size < 2); return held.size === 1; },
    waiting: () => timer !== null,
    ask: (answerable = true) => ({ id: `request-${asked += 1}`, answerable }),
    pass(ms) {
      const end = time + ms;
      while (timer && timer.at <= end) { const { fn, at } = timer; timer = null; time = at; fn(); }
      time = end;
    },
  };
}

test('held from the first request until the list is empty, with one blocker', () => {
  const s = setup();
  const [a, b] = [s.ask(), s.ask()];
  s.awake.requests([a]);
  s.awake.requests([a, b]);
  assert.deepEqual([s.held(), s.calls], [true, ['prevent-app-suspension']]);
  s.awake.requests([b]);
  assert.equal(s.held(), true);
  s.awake.requests([]);
  assert.deepEqual([s.held(), s.waiting(), s.calls.length], [false, false, 2]);
});

test('at most ten minutes, although the request is still open; a new one starts the time again', () => {
  assert.equal(LIMIT_MS, 10 * MIN);
  const s = setup();
  const a = s.ask();
  s.awake.requests([a]);
  s.pass(10 * MIN - 1);
  assert.equal(s.held(), true);
  s.pass(1);
  assert.deepEqual([s.held(), s.waiting()], [false, false]);
  s.awake.requests([a]); // the list changes, but nothing new has come
  assert.equal(s.held(), false);

  const b = s.ask();
  s.awake.requests([a, b]);
  s.pass(6 * MIN);
  const c = s.ask();
  s.awake.requests([a, b, c]);
  s.pass(6 * MIN);
  assert.equal(s.held(), true, 'ten minutes from the newest');
  s.pass(4 * MIN);
  assert.equal(s.held(), false);
});

test('a request that is only announced neither starts nor prolongs it', () => {
  const s = setup();
  s.awake.requests([s.ask(false)]);
  assert.deepEqual([s.calls, s.waiting()], [[], false]);
  const a = s.ask();
  s.awake.requests([a]);
  s.pass(8 * MIN);
  s.awake.requests([a, s.ask(false)]);
  s.pass(2 * MIN);
  assert.equal(s.held(), false);
});

test('stop releases', () => {
  const s = setup();
  const a = s.ask();
  s.awake.requests([a]);
  s.awake.stop();
  assert.deepEqual([s.held(), s.waiting()], [false, false]);
});

test('a blocker that cannot be started is logged and harmless', () => {
  const lines = [];
  const awake = createAwake({ powerSaveBlocker: { start() { throw new Error('no'); }, stop() { assert.fail(); } }, log: (...a) => lines.push(a), setTimer: () => 1, clearTimer() {} });
  awake.requests([{ id: 'request-1', answerable: true }]);
  awake.stop();
  assert.equal(lines.length, 1);
});
