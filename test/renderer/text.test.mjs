import assert from 'node:assert/strict';
import test from 'node:test';
import { condense, describe, extraLine, money, peekText, percent, resetTime, sparkPath, tokens } from '../../src/renderer/surfaces/sidebar.js';

const item = (over) => ({
  title: 'Claude Opus 5.6', status: 'ok', message: '', pct: 73, spent: 2.44, budget: 3.33, left: 0.89, tokens: { total: 5 }, windows: [], forecast: null, ...over,
});
const now = new Date(2026, 11, 26, 12, 0).getTime();

test('numbers', () => {
  assert.match(money(2.4, 'EUR'), /2[.,]40/);
  assert.doesNotMatch(money(1284.4, 'EUR'), /[.,]40/);
  assert.equal(money(null, 'EUR'), '–');
  assert.match(money(3, 'not a currency'), /3\.00/);
  assert.match(tokens(1.23e6), /^1[.,]2M$/);
  assert.match(tokens(999_600), /^1M$/);
  assert.equal(tokens(12), '12');
  assert.match(percent(112.4), /^112\s?%$/);
  assert.match(percent(5000), /^>/);
});

test('the quiet line picks what matters', () => {
  assert.equal(extraLine(item({ status: 'error', message: 'Key rejected.', forecast: 9 }), 'EUR', now), 'Key rejected.');
  assert.match(extraLine(item({ forecast: 4.1 }), 'EUR', now), /^On pace for .*4[.,]10/);
  const windows = [{ label: '5h', pct: 62, resetsAt: now + 3600e3 }, { label: 'Week', pct: 31, resetsAt: null }];
  assert.match(extraLine(item({ windows }), 'EUR', now), /^5h 62\s?% · resets /);
  assert.match(extraLine(item({ windows, forecast: 4.1 }), 'EUR', now), /^On pace/);
  assert.match(extraLine(item({ windows, forecast: 3 }), 'EUR', now), /^5h/);
  // A window that has already reset says nothing about now.
  assert.equal(extraLine(item({ windows: [{ label: '5h', pct: 90, resetsAt: now - 1 }] }), 'EUR', now), '');
  assert.equal(extraLine(item({}), 'EUR', now), '');
  assert.notEqual(resetTime(now + 3600e3, now), resetTime(now + 3 * 86400e3, now));
});

test('VoiceOver text', () => {
  assert.match(describe(item({ status: 'warn' }), 'EUR'), /73\s?% used, .*spent, .*left, close to the limit/);
  assert.match(describe(item({ status: 'over', left: -0.4 }), 'EUR'), /over budget$/);
  assert.equal(describe(item({ status: 'setup', spent: 0, tokens: null, message: 'Run codex once.' }), 'EUR'), 'Claude Opus 5.6, Run codex once.');
});

test('sparkline', () => {
  assert.equal(sparkPath([], 40, 11), null);
  assert.equal(sparkPath([0, 0, 0], 40, 11), null);
  const { d, end } = sparkPath([0, 3, 1, 1, 6, 0], 40, 11);
  assert.doesNotMatch(d, /NaN/);
  assert.equal(end[0], 40);
  // Pairs of x y; every y, control points included, stays inside the box.
  const values = d.match(/-?[\d.]+/g).map(Number);
  values.forEach((v, i) => { if (i % 2) assert.ok(v >= 0 && v <= 11, `${v}`); });
  const history = Array.from({ length: 24 }, (_, i) => ({ t: now + (i - 12) * 3600e3, spent: 1 }));
  const c = condense(history, now, 12);
  assert.equal(c.reduce((a, b) => a + b, 0), 13); // nothing from the future, nothing lost
});

test('the pill says what happened in two short lines', () => {
  const now = Date.now();
  const item = { name: 'Claude Code', status: 'warn', pct: 80.4, spent: 2.66, left: 0.67, message: '', windows: [] };
  assert.deepEqual(peekText(item, 'EUR', now), { title: 'Claude Code 80%', line: `${money(0.67, 'EUR')} left today` });
  assert.equal(peekText({ ...item, status: 'over', pct: 112, left: -0.4 }, 'EUR', now, 'month').line, `${money(0.4, 'EUR')} over this month`);
  assert.equal(peekText({ ...item, left: 1 }, 'EUR', now, '7d').line, `${money(1, 'EUR')} left`);
  assert.deepEqual(peekText({ ...item, status: 'error', message: 'Could not reach the server.' }, 'EUR', now), { title: 'Claude Code', line: 'Could not reach the server.' });
  assert.equal(peekText({ name: 'Codex', status: 'loading', pct: null, spent: 0 }, 'EUR', now).line, 'Reading your usage…', 'no made-up zero');
  // Without a budget the ring shows a plan limit; then that is what was crossed.
  const limit = { ...item, left: null, pct: 91, windows: [{ label: '5h', pct: 91, resetsAt: now + 3600e3 }] };
  assert.equal(peekText(limit, 'EUR', now).line, `5h limit · resets ${resetTime(now + 3600e3, now)}`);
  for (const x of [item, limit]) assert.doesNotMatch(peekText(x, 'EUR', now).line, /undefined|null|NaN/);
});
