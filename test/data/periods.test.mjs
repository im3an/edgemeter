import test from 'node:test';
import assert from 'node:assert/strict';
import { bucketIndex, dayStart, forecast, labelToMs, longestStart, periodRange } from '../../src/data/periods.js';

const HOUR = 3600000;
function inZone(tz, fn) {
  const old = process.env.TZ;
  process.env.TZ = tz;
  try { fn(); } finally {
    if (old === undefined) delete process.env.TZ;
    else process.env.TZ = old;
  }
}

test('days are local', () => {
  inZone('America/Los_Angeles', () => {
    const now = Date.parse('2026-12-26T03:00:00Z'); // still the 25th there
    const r = periodRange('today', now);
    assert.equal(new Date(r.start).toISOString(), '2026-12-25T08:00:00.000Z');
    assert.equal(r.end - r.start, 24 * HOUR);
    assert.equal(r.bounds.length, 25);
  });
  inZone('Asia/Kolkata', () => {
    const r = periodRange('today', Date.parse('2026-12-25T19:00:00Z')); // 00:30 on the 26th
    assert.equal(new Date(r.start).toISOString(), '2026-12-25T18:30:00.000Z');
  });
});

test('days of 23 and 25 hours', () => {
  inZone('Europe/Berlin', () => {
    const spring = periodRange('today', Date.parse('2026-03-29T10:00:00Z'));
    assert.equal(spring.end - spring.start, 23 * HOUR);
    assert.equal(spring.bounds.length, 24);
    const autumn = periodRange('today', Date.parse('2026-10-25T10:00:00Z'));
    assert.equal(autumn.end - autumn.start, 25 * HOUR);
    assert.equal(autumn.bounds.length, 26);
    const week = periodRange('7d', Date.parse('2026-10-27T10:00:00Z'));
    assert.equal(week.bounds.length, 8);
    assert.ok(week.bounds.every((t) => new Date(t).getHours() === 0));
  });
  inZone('Australia/Lord_Howe', () => { // changes by half an hour
    const r = periodRange('today', Date.parse('2026-10-04T05:00:00Z'));
    assert.equal(r.end - r.start, 23.5 * HOUR);
    assert.equal(r.bounds.at(-1), r.end);
  });
  inZone('America/Santiago', () => { // midnight does not exist on this day
    const now = Date.parse('2026-09-06T15:00:00Z');
    const r = periodRange('30d', now);
    assert.equal(r.bounds.length, 31);
    assert.ok(r.bounds.every((t, i) => !i || t > r.bounds[i - 1]));
    assert.equal(bucketIndex(r.bounds, now), 29);
  });
});

test('period shapes and budget shares', () => {
  inZone('UTC', () => {
    const now = Date.parse('2026-02-10T12:00:00Z');
    assert.equal(periodRange('today', now).share, 1 / 30);
    assert.equal(periodRange('7d', now).share, 7 / 30);
    assert.equal(periodRange('30d', now).share, 1);
    const m = periodRange('month', now);
    assert.equal(m.share, 1);
    assert.equal(m.end, Date.parse('2026-03-01T00:00:00Z'));
    assert.equal(m.bounds.length, 11); // ten days so far
    assert.equal(longestStart(now), Date.parse('2026-01-12T00:00:00Z'));
    assert.equal(longestStart(Date.parse('2026-03-31T23:00:00Z')), Date.parse('2026-03-01T00:00:00Z'));
    assert.equal(labelToMs('2026-02-10'), dayStart(now));
  });
});

test('bucketIndex', () => {
  const b = [0, 10, 20, 30];
  assert.deepEqual([-1, 0, 9, 10, 29, 30].map((t) => bucketIndex(b, t)), [-1, 0, 0, 1, 2, -1]);
});

test('forecast needs enough of the period', () => {
  inZone('UTC', () => {
    const at = (s) => Date.parse(s);
    const day = periodRange('today', at('2026-02-10T12:00:00Z'));
    assert.equal(forecast('today', day, at('2026-02-10T03:00:00Z'), 5), null);
    assert.equal(forecast('today', day, at('2026-02-10T12:00:00Z'), 5), 10);
    assert.equal(forecast('today', day, at('2026-02-10T12:00:00Z'), 0), null);
    const month = periodRange('month', at('2026-04-10T00:00:00Z'));
    assert.equal(forecast('month', month, at('2026-04-02T12:00:00Z'), 9), null);
    assert.equal(forecast('month', month, at('2026-04-11T00:00:00Z'), 10), 30);
    const week = periodRange('7d', at('2026-04-10T12:00:00Z'));
    assert.ok(Math.abs(forecast('7d', week, at('2026-04-10T12:00:00Z'), 13) - 14) < 1e-9);
  });
});
