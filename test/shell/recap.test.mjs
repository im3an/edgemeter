import test from 'node:test';
import assert from 'node:assert/strict';
import { dueRecap } from '../../src/main/recap.js';

const at = (...d) => new Date(...d).getTime();
/** Walks through moments and returns what was sent when. */
const walk = (recap, times, state = null) => times.map((now) => {
  const r = dueRecap({ recap, now, state });
  state = r.state && JSON.parse(JSON.stringify(r.state));
  if (!r.due) return '';
  const d = new Date(r.due.at);
  return `${r.due.kind} ${d.getMonth() + 1}/${d.getDate()}`;
});

test('daily: once a day, not before 8, about the day before', () => {
  assert.deepEqual(walk('daily', [at(2026, 11, 1, 12), at(2026, 11, 2, 0, 5), at(2026, 11, 2, 7, 59), at(2026, 11, 2, 8), at(2026, 11, 2, 8, 5), at(2026, 11, 3, 9), at(2026, 11, 9, 23)]),
    ['', '', '', 'day 12/1', '', 'day 12/2', 'day 12/8']);
  assert.deepEqual(walk('daily', [at(2026, 11, 31, 12), at(2027, 0, 1, 12)]), ['', 'day 12/31']);
});

test('weekly: from Monday 8 on, once, about the week before', () => {
  // 2026-12-07 is a Monday
  assert.deepEqual(walk('weekly', [at(2026, 11, 3, 12), at(2026, 11, 6, 23), at(2026, 11, 7, 7), at(2026, 11, 7, 8), at(2026, 11, 8, 8), at(2026, 11, 13, 20), at(2026, 11, 16, 10)]),
    ['', '', '', 'week 12/6', '', '', 'week 12/13']);
});

test('switched off, switched on, changed, clock set back, clock changes', () => {
  assert.deepEqual(dueRecap({ recap: 'off', now: at(2026, 5, 1, 12), state: { kind: 'daily', sent: '2026-01-01' } }), { due: null, state: null });
  assert.deepEqual(walk('daily', [at(2026, 5, 9, 12)], { kind: 'weekly', sent: '2026-01-01' }), ['']);
  assert.deepEqual(walk('daily', [at(2026, 5, 9, 12), at(2026, 5, 3, 12), at(2026, 5, 9, 13), at(2026, 5, 10, 13)]), ['', '', '', 'day 6/9']);
  assert.deepEqual(walk('daily', [28, 29, 30].map((d) => at(2026, 2, d, 12))), ['', 'day 3/28', 'day 3/29']);
  assert.deepEqual(walk('daily', [at(2026, 5, 9, 12)], { sent: 5 }), ['']);
});
