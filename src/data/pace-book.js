// Remembers how full each plan window was at what time, in memory and in a small file, for the forecast (pace.js).
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { addReading, cleanSeries, forecastOf } from './pace.js';

const FILE = 'pace.json';
const WRITE_EVERY = 60_000;
const MOST_WINDOWS = 40;

export function createPaceBook({ dir = null, now = Date.now, log = () => {} } = {}) {
  let book = new Map(); // '<tool>|<window>' -> series
  const said = new Set(); // windows whose last forecast named a time
  let writtenAt = 0;
  let dirty = false;
  let queue = Promise.resolve();
  const file = dir && path.join(dir, FILE);
  const loaded = !file ? Promise.resolve() : readFile(file, 'utf8').then((text) => {
    for (const [key, raw] of Object.entries(JSON.parse(text)?.windows ?? {}).slice(0, MOST_WINDOWS)) {
      const series = cleanSeries(raw, now());
      if (series && !book.has(key)) book.set(key, series);
    }
  }).catch((err) => {
    if (err.code !== 'ENOENT') log(`pace: ${err.name}`);
  });

  function write() {
    if (!file || !dirty) return queue;
    dirty = false;
    writtenAt = now();
    const text = JSON.stringify({ version: 1, windows: Object.fromEntries([...book].map(([key, { r, s }]) => [key, { r, s }])) });
    queue = queue.then(async () => {
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(tmp, text, { mode: 0o600 });
        await rename(tmp, file);
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => {});
        log(`pace: ${err.message}`);
      }
    });
    return queue;
  }

  return {
    loaded,
    /** windows: [{ label, pct, resetsAt, at }] of one tool, `at` when it was measured. */
    observe(kind, windows) {
      const t = now();
      for (const w of windows) {
        const key = `${kind}|${w.label}`;
        const before = book.get(key);
        const after = addReading(before, { t: Math.min(w.at ?? t, t), pct: w.pct, resetsAt: w.resetsAt });
        if (after === before || !after) continue;
        book.set(key, after);
        dirty = true;
      }
      if (!dirty) return;
      if (book.size > MOST_WINDOWS || [...book.values()].some((s) => s.r <= t)) book = new Map([...book].filter(([, s]) => s.r > t).slice(-MOST_WINDOWS));
      if (Math.abs(t - writtenAt) > WRITE_EVERY) write();
    },
    forecast(kind, label) {
      const key = `${kind}|${label}`;
      const result = forecastOf(book.get(key), now(), { on: said.has(key) });
      if (result.runsOutAt === null) said.delete(key);
      else said.add(key);
      return result;
    },
    flush: write,
    clear() {
      book = new Map();
      said.clear();
      dirty = true;
      return write();
    },
  };
}
