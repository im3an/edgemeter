import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SLOT, createArchive } from '../../src/data/archive.js';
import { createFx } from '../../src/data/fx.js';
import { createInsights } from '../../src/data/insights.js';
import { LogSource } from '../../src/data/logs.js';
import { createPrices } from '../../src/data/prices.js';
import { claudeParser } from '../../src/data/providers/claude.js';
import { normalizeSettings } from '../../src/shared/defaults.js';
import { PRICES } from '../data/helpers.mjs';

export const HOUR = 3600000;
export const DAY = 24 * HOUR;

export function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'edgemeter-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Runs the test in a time zone and puts the old one back. */
export function zone(t, name) {
  const old = process.env.TZ;
  process.env.TZ = name;
  t.after(() => {
    if (old === undefined) delete process.env.TZ;
    else process.env.TZ = old;
  });
}

export function random(seed) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (n) => Math.floor(next() * n);
  next.pick = (list) => list[next.int(list.length)];
  return next;
}

let keys = 0;
/** An answer as the parsers emit it. */
export const answer = (ts, more = {}) => ({
  key: keys += 1, ts, model: 'claude-opus-5-6', input: 100, output: 10, cacheRead: 0, write5m: 0, write1h: 0, searches: 0, prompt: 100, fast: false, us: false, ...more,
});
/** As much of a LogSource as the archive looks at. files: name -> answers */
export const sourceOf = (files, more = {}) => ({
  found: true, prunedFor: 0, ...more,
  files: new Map(Object.entries(files).map(([name, list]) => [name, { recs: new Map(list.map((r) => [r.key, r])) }])),
});

/** slot -> model -> [n, input, output, cacheRead, 5m, 1h, searches], whatever prompt sizes they are spread over. */
export const dump = (archive, kind = 'claude-code') => archive.read(({ logs }) => {
  const out = {};
  for (const slot of [...(logs.get(kind)?.slots.keys() || [])].sort((a, b) => a - b)) {
    for (const r of logs.get(kind).slots.get(slot)) {
      const o = ((out[slot] ||= {})[r.model] ||= [0, 0, 0, 0, 0, 0, 0]);
      [r.n, r.input, r.output, r.cacheRead, r.write5m, r.write1h, r.searches].forEach((v, i) => { o[i] += v; });
    }
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).sort())]));
});
export const inputOf = async (archive, kind) => Object.values(await dump(archive, kind)).flatMap(Object.values).reduce((a, r) => a + r[1], 0);
export const billedOf = (archive, id) => archive.read(({ billed }) => Object.fromEntries([...(billed.get(id)?.days || [])]
  .sort(([a], [b]) => (a < b ? -1 : 1)).map(([label, rows]) => [label, rows.reduce((a, r) => a + r.amount, 0)])));

export function claudeSource(home) {
  return new LogSource({ parser: claudeParser, roots: [path.join(home, 'projects')] });
}
export function writeLog(home, name, lines) {
  const file = path.join(home, 'projects', 'p', `${name}.jsonl`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  return file;
}

/** Insights over an archive in memory, with a clock and settings to turn. US dollars and the round prices of test/data. */
export function insightsOn({ time, settings = {}, archive, locale = 'en-US' }) {
  const ctl = { time };
  const now = () => ctl.time;
  ctl.archive = archive || createArchive({ now });
  ctl.settings = normalizeSettings({ currency: 'USD', ...settings }, { locale: 'en-US' });
  const quiet = { fetch: async () => { throw new Error('offline'); }, now, log() {} };
  ctl.prices = createPrices({ ...quiet, bundled: PRICES });
  ctl.fx = createFx(quiet);
  ctl.insights = createInsights({ archive: ctl.archive, prices: ctl.prices, fx: ctl.fx, getSettings: () => ctl.settings, now, locale });
  ctl.get = (range = 'week', providerId = null) => ctl.insights.getInsights({ range, providerId });
  return ctl;
}
export const plan = (kind, price, name = 'Max') => ({ providers: [{ id: kind, kind, enabled: true, plan: { name, price } }] });
export { SLOT, createArchive };
