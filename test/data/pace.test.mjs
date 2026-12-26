import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { addReading, cleanSeries, forecastOf } from '../../src/data/pace.js';
import { createPaceBook } from '../../src/data/pace-book.js';
import { engineOn, sandbox, settingsWith } from './helpers.mjs';

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T = new Date(2026, 11, 21, 8).getTime();

/**
 * Lives through one window, minute by minute. rate(minute) = points per minute; a reading is made while there is use.
 * Returns what was said at each minute: [{ m, out (minutes) | null, pace }], and when it really was used up.
 */
function live({ length = 5 * HOUR, rate, whole = true, minutes = length / MIN }) {
  let series = null;
  let pct = 0;
  let truth = null;
  let on = false;
  const said = [];
  for (let m = 0; m < minutes && truth === null; m += 1) {
    const now = T + m * MIN;
    pct = Math.min(100, pct + rate(m));
    if (rate(m) > 0) series = addReading(series, { t: now, pct: whole ? Math.floor(pct) : pct, resetsAt: T + length });
    const { runsOutAt, pace } = forecastOf(series, now, { on });
    on = runsOutAt !== null;
    said.push({ m, out: on ? (runsOutAt - T) / MIN : null, pace });
    if (pct >= 100) truth = m;
  }
  const named = said.filter((x) => x.out !== null);
  const changes = said.filter((x, i) => i > 0 && (x.out === null) !== (said[i - 1].out === null)).length;
  return { said, named, truth, changes, series };
}

test('steady use: named after 20 minutes, right, and without flicker', () => {
  for (const whole of [true, false]) {
    const { named, truth, changes } = live({ rate: () => 0.5, whole });
    assert.ok(named[0].m >= 20 && named[0].m <= 25, `after ${named[0].m} minutes`);
    const wrong = named.find((x) => Math.abs(x.out - truth) > 12 || x.pace !== 'steady');
    assert.equal(wrong, undefined);
    assert.ok(changes <= 2);
  }
});

test('what lasts until the reset gets no forecast, and close to it there is no flicker', () => {
  assert.equal(live({ rate: () => 0.3 }).named.length, 0);
  assert.equal(live({ rate: () => 0.02 }).named.length, 0);
  const close = live({ rate: () => 0.36 });
  assert.ok(close.changes <= 2);
  assert.ok(close.named.every((x) => Math.abs(x.out - close.truth) <= 12));
});

test('bursts and pauses', () => {
  const bursts = live({ rate: (m) => (m % 20 < 10 ? 1 : 0) });
  const late = bursts.named.filter((x) => x.m > 60);
  assert.ok(late.length > 100 && late.every((x) => Math.abs(x.out - bursts.truth) <= 30));

  const stopped = live({ rate: (m) => (m < 25 ? 1 : 0) });
  assert.ok(stopped.named.every((x) => x.m < 60), 'half an hour without use ends it');
  assert.equal(stopped.said.at(-1).out, null);

  const jump = live({ rate: (m) => (m === 10 ? 30 : 0.02) });
  assert.equal(jump.named.length, 0, 'one large step is no pace');

  const faster = live({ rate: (m) => (m < 90 ? 0.15 : 0.9) });
  assert.ok(faster.named.some((x) => x.pace === 'fast'));
});

test('one jump, from another device or an old value put right, is not a pace', () => {
  for (const jump of [10, 20, 30, 40]) for (const at of [30, 100, 160]) {
    let series = null;
    let on = false;
    for (let m = 0; m < 300; m += 1) { // 0.15 a minute: 45 % in five hours
      const now = T + m * MIN;
      series = addReading(series, { t: now, pct: Math.floor(m * 0.15 + (m > at ? jump : 0)), resetsAt: T + 5 * HOUR });
      on = forecastOf(series, now, { on }).runsOutAt !== null;
      assert.ok(!on, `${jump} points at ${at}, said at ${m}`);
    }
  }
  const { named, truth } = live({ rate: (m) => (m === 60 ? 20 : 0.5) }); // fast enough also without the jump
  assert.ok(named.length > 20 && Math.abs(named.at(-1).out - truth) < 5);
});

test('a week is measured over whole days, not over the hours of work', () => {
  const working = (m) => m % 1440 < 600; // 10 hours a day
  assert.equal(live({ length: 7 * DAY, rate: (m) => (working(m) ? 12 / 600 : 0) }).named.length, 0, '84 % after seven days');
  const heavy = live({ length: 7 * DAY, rate: (m) => (working(m) ? 25 / 600 : 0) });
  assert.ok(heavy.named.length > 0 && heavy.named.every((x) => x.m >= 1440 && Math.abs(x.out - heavy.truth) < 1440));
});

test('reset, jumping back, sleep, clock', () => {
  const { series } = live({ rate: () => 0.5, minutes: 60 });
  const now = T + 59 * MIN;
  assert.ok(forecastOf(series, now).runsOutAt);

  // The next window starts from nothing; wavering resets are still the same one.
  let next = addReading(series, { t: now + MIN, pct: 1, resetsAt: T + 10 * HOUR });
  assert.equal(next.s.length, 1);
  assert.equal(forecastOf(next, now + MIN).runsOutAt, null);
  next = addReading(series, { t: now + MIN, pct: 30, resetsAt: series.r + 40_000 });
  assert.ok(next.s.length > 20);
  assert.equal(forecastOf(series, series.r + 1).runsOutAt, null, 'the window is over');

  // A session that shows an old value: silent as long as it is unclear, unharmed when it is over.
  next = addReading(series, { t: now + MIN, pct: 12, resetsAt: series.r });
  assert.equal(forecastOf(next, now + MIN).runsOutAt, null);
  assert.ok(forecastOf(addReading(next, { t: now + 2 * MIN, pct: 31, resetsAt: series.r }), now + 2 * MIN).runsOutAt);
  // If it stays, it is true, and counting starts again.
  for (let m = 2; m < 14; m += 1) next = addReading(next, { t: now + m * MIN, pct: 12, resetsAt: series.r });
  assert.equal(next.s.at(-1)[1], 12);
  assert.equal(forecastOf(next, now + 14 * MIN).runsOutAt, null);

  // Asleep for two hours: nothing to say at first, and then the time asleep counts.
  assert.equal(forecastOf(series, now + 2 * HOUR).runsOutAt, null);
  let woken = series;
  for (let m = 0; m < 12; m += 1) woken = addReading(woken, { t: now + 2 * HOUR + m * MIN, pct: 30 + m / 2, resetsAt: series.r });
  assert.equal(forecastOf(woken, now + 2 * HOUR + 11 * MIN).runsOutAt, null, '36 % after three of five hours');

  // The clock is set back, or readings come from the future.
  assert.equal(forecastOf(series, now - HOUR).runsOutAt, null);
  assert.equal(addReading(series, { t: now - HOUR, pct: 31, resetsAt: series.r }).s.length, 1);
  for (const bad of [{ t: NaN, pct: 1, resetsAt: 1 }, { t: 1, pct: -1, resetsAt: 1 }, { t: 1, pct: 1, resetsAt: null }]) assert.equal(addReading(series, bad), series);
  assert.equal(forecastOf(null, now).runsOutAt, null);
  assert.equal(forecastOf(addReading(series, { t: now, pct: 100, resetsAt: series.r }), now).runsOutAt, null, 'used up already');
});

test('the file: times and percentages only, survives a restart, garbage is ignored', async (t) => {
  const { dir } = sandbox(t);
  let now = T;
  const open = () => createPaceBook({ dir, now: () => now });
  let book = open();
  await book.loaded;
  for (let m = 0; m < 40; m += 1) {
    now = T + m * MIN;
    book.observe('codex', [{ label: '5h', pct: 10 + m / 2, resetsAt: T + 5 * HOUR, at: now }]);
  }
  const said = book.forecast('codex', '5h');
  assert.ok(said.runsOutAt);
  await book.flush();
  const file = path.join(dir, 'pace.json');
  assert.match(readFileSync(file, 'utf8'), /^\{"version":1,"windows":\{"codex\|5h":\{"r":\d+,"s":\[[\d.,[\]]+\]\}\}\}$/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  book = open();
  await book.loaded;
  assert.deepEqual(book.forecast('codex', '5h'), said);
  now = T + 6 * HOUR;
  book = open();
  await book.loaded;
  assert.equal(book.forecast('codex', '5h').runsOutAt, null);
  for (const bad of ['', '[]', '{"windows":{"a|b":{"r":1e99,"s":[[1,5],[0,3]]},"c":5}}', '{"windows":null}']) {
    writeFileSync(file, bad);
    book = open();
    await book.loaded;
    assert.equal(book.forecast('a', 'b').runsOutAt, null);
  }
  assert.equal(cleanSeries({ r: now + 1, s: [[now + HOUR, 5]] }, now), null);
  await book.clear();
  assert.equal(readFileSync(file, 'utf8'), '{"version":1,"windows":{}}');
});

test('from the status line of Claude Code into the snapshot', async (t) => {
  const { dir, write } = sandbox(t);
  const cacheDir = path.join(dir, 'cache');
  write('.claude/projects/-p/a.jsonl', []);
  const c = engineOn(dir, settingsWith({}, ['claude-code']), { time: T, cacheDir });
  const resets = Math.round((T + 5 * HOUR) / 1000);
  let item;
  for (let m = 0; m <= 40; m += 5) {
    c.time = T + m * MIN;
    const file = write('.edgemeter/claude-limits.json', JSON.stringify({ rate_limits: { five_hour: { used_percentage: 20 + m / 2, resets_at: resets } } }));
    utimesSync(file, c.time / 1000, c.time / 1000);
    [item] = (await c.engine.refresh()).items;
    if (m === 0) assert.deepEqual([item.windows[0].runsOutAt, item.windows[0].pace], [null, null]);
  }
  assert.ok(Math.abs(item.windows[0].runsOutAt - (T + 160 * MIN)) <= 10 * MIN);
  assert.equal(item.windows[0].pace, 'steady');
  assert.ok(!('at' in item.windows[0]));
  // Nothing is written any more: the time of the file says so, whatever the engine reads again.
  c.time = T + 75 * MIN;
  [item] = (await c.engine.refresh()).items;
  assert.equal(item.windows[0].runsOutAt, null);
  await c.engine.clearHistory();
  assert.ok(!readFileSync(path.join(cacheDir, 'pace.json'), 'utf8').includes('5h'));
});
