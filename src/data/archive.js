// EdgeMeter's own memory of token counts. The tools delete their logs after a while (Claude Code after 30 days),
// so every quarter of an hour x tool x model is kept here: numbers and model names, never paths, prompts or ids.
//
// How a count is decided
//  1. While the app runs, every answer the log reader has ever shown is remembered by its key. It counts once, with
//     its present figures, and still counts when its file is gone or was rewritten. That sum is exact.
//  2. What is on disk when the app starts is the base. Both describe the same quarter hours, so they are never
//     added up: per model and field the higher one counts. A log that vanished cannot lower a figure, a log that is
//     read again cannot raise it.
//  3. A quarter hour is written SETTLE after its end. Until then it is in the logs anyway, and an answer that is
//     still being written may move into the next quarter, which rule 2 could not undo later.
//  4. When the way of counting changes (REV), the logs win over older figures wherever they are still complete,
//     that is, have at least as many answers as the base. Only that can lower a figure.
//  5. Models are kept under a spelling that does not depend on the price table, and the size class of the prompt
//     instead of "long context": new prices or a renamed table entry must not make a second model out of one.
//
// On disk: one small gzip file per UTC month plus its previous version (.bak), and meta.json. A past month is not
// written again, and gzip notices damage by itself.
import { copyFile, mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { labelToMs, localLabel } from './periods.js';
import { idCandidates } from './prices.js';
import { createYielder, hash53, isObj } from './util.js';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

export const SLOT = 900000; // 15 minutes: days and hours of every time zone start on such a boundary
const DAY = 86400000;
const VERSION = 1;
/** Raise it when a parser is corrected in a way that makes counts smaller. */
const REV = 1;
const SETTLE = 10 * 60000;
/** How far back an observation vouches for "nothing was used": as long as Claude Code keeps its logs. */
const REACH = 30 * DAY;
const WRITE_DELAY = 30000;
const META_EVERY = 6 * 3600000;
const MAX_FILE = 256 << 20;
const MONTH_FILE = /^(\d{4}-(?:0[1-9]|1[0-2]))\.json\.gz(\.bak)?$/;
const OURS = /^(?:\d{4}-\d{2}\.json\.gz|meta\.json)(?:\.bak|\.damaged)?(?:\.\d+\.tmp)?$/;

/** Prompt sizes at which any known price list changes its rates. A row says between which two of them it lies. */
export const SIZES = [100000, 128000, 200000, 256000, 272000, 512000];
const sizeClass = (prompt) => {
  let c = 0;
  while (c < SIZES.length && prompt > SIZES[c]) c += 1;
  return c;
};
/** Whether prompts of this class are above a price threshold. A threshold inside a class counts as not reached. */
export const isAbove = (size, threshold) => size > 0 && SIZES[size - 1] >= threshold;

const COUNTS = ['n', 'input', 'output', 'cacheRead', 'write5m', 'write1h', 'searches'];
const BILLED = ['input', 'output', 'cacheRead', 'cacheWrite'];

const plain = (s) => s.replace(/-latest$/, '').replace(/-20\d{2}-?\d{2}-?\d{2}$/, '');
const memo = new Map();
/** One spelling per model, whatever the price table knows. A release date stays: it can have its own price. */
export function stableModel(raw) {
  let id = memo.get(raw);
  if (id === undefined) {
    const list = idCandidates(raw);
    const last = list.at(-1) || 'unknown';
    id = (list.find((c) => !c.includes('/') && plain(c) === last) || last).slice(0, 120);
    if (memo.size > 5000) memo.clear();
    memo.set(raw, id);
  }
  return id;
}

const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);
const slotOf = (ms) => Math.floor(ms / SLOT) * SLOT;
const answers = (rows) => rows.reduce((a, r) => a + r.n, 0);

/** Adds [a, b] to a sorted list of separate intervals. */
export function cover(list, a, b) {
  if (!(b > a)) return list;
  const out = [];
  for (const [x, y] of list) {
    if (y < a || x > b) out.push([x, y]);
    else {
      a = Math.min(a, x);
      b = Math.max(b, y);
    }
  }
  out.push([a, b]);
  return out.sort((p, q) => p[0] - q[0]);
}

function higher(base, live) {
  const out = base.map((r) => ({ ...r }));
  for (const r of live) {
    const o = out.find((x) => x.model === r.model && x.size === r.size && x.fast === r.fast && x.us === r.us);
    if (!o) out.push(r);
    else for (const f of COUNTS) if (r[f] > o[f]) o[f] = r[f];
  }
  return out;
}

/**
 * @param {{ dir: string|null, now?: () => number, log?: (text: string) => void }} options dir: a folder of its own in
 * userData (not in the cache); null keeps everything in memory.
 */
export function createArchive({ dir = null, now = Date.now, log = () => {} } = {}) {
  const logs = new Map(); // kind -> tool
  const billed = new Map(); // provider id -> { days: label -> rows, covered }
  const dirty = new Set(); // months to write
  const written = new Map(); // month -> hash of what is on disk
  const locked = new Set(); // months whose file must not be replaced
  let readOnly = false;
  let clearedAt = 0;
  let metaText = '';
  let metaAt = 0;
  let loading = null;
  let timer = null;
  let closed = false;
  let problem = '';

  const tool = (kind) => {
    let k = logs.get(kind);
    if (!k) {
      k = {
        base: new Map(), live: new Map(), slots: new Map(), // slot -> rows: from disk, from the logs, the result
        known: new Map(), entries: null, floor: 0, covered: [], seen: false,
        revs: new Map(), // month -> way of counting of the base
      };
      logs.set(kind, k);
    }
    return k;
  };
  const bill = (id) => {
    if (!billed.has(id)) billed.set(id, { days: new Map(), covered: [] });
    return billed.get(id);
  };

  // Changes and reads one after the other; files on a lane of their own, so that nobody waits for the disk.
  const lane = () => {
    let last = Promise.resolve();
    return (work) => {
      const run = last.then(work);
      last = run.catch(() => {});
      return run;
    };
  };
  const inTurn = lane();
  const onDisk = lane();
  const step = (work) => inTurn(async () => {
    await ready();
    return work();
  });

  // --- counting ----------------------------------------------------------------------------------------------------

  function settle(k, slot) {
    const base = k.base.get(slot);
    const live = k.live.get(slot);
    if (!base && !live?.length) k.slots.delete(slot);
    else if (!base) k.slots.set(slot, live);
    else if (!live?.length) k.slots.set(slot, base);
    else {
      const outdated = (k.revs.get(monthOf(slot)) ?? REV) !== REV;
      k.slots.set(slot, outdated && answers(live) >= answers(base) ? live : higher(base, live));
    }
  }

  function put(k, r, sign, touched) {
    const slot = slotOf(r.ts);
    const model = stableModel(r.model);
    const size = sizeClass(r.prompt);
    let rows = k.live.get(slot);
    if (!rows) k.live.set(slot, rows = []);
    let row = rows.find((x) => x.model === model && x.size === size && x.fast === r.fast && x.us === r.us);
    if (!row) {
      row = { model, size, fast: r.fast, us: r.us, n: 0, input: 0, output: 0, cacheRead: 0, write5m: 0, write1h: 0, searches: 0 };
      rows.push(row);
    }
    row.n += sign;
    for (let i = 1; i < COUNTS.length; i += 1) row[COUNTS[i]] += sign * Math.round(r[COUNTS[i]]);
    if (row.n === 0) rows.splice(rows.indexOf(row), 1);
    touched.add(slot);
  }

  /** Takes over what a LogSource knows. Call it after every scan; it costs next to nothing when nothing changed. */
  function observe(kind, source, pause = createYielder()) {
    return step(async () => {
      const k = tool(kind);
      const t = now();
      const first = !k.seen;
      k.seen = true;
      if (source.found) k.covered = cover(k.covered, Math.max(clearedAt, t - REACH), t);
      const same = k.entries?.size === source.files.size && [...source.files].every(([key, f]) => k.entries.get(key) === f);
      if (!same) {
        // What left the reader's window stays counted, and must not count again should it be read once more.
        k.floor = Math.max(k.floor, source.prunedFor || 0, clearedAt);
        for (const [key, r] of k.known) if (r.ts < k.floor) k.known.delete(key);
        const best = new Map();
        let n = 0;
        const entries = new Map(source.files);
        for (const f of entries.values()) {
          for (const r of f.recs.values()) {
            if (r.ts < k.floor) continue;
            const b = best.get(r.key);
            // The same choice as in logs.js: copies elsewhere may be unfinished states of the answer.
            if (!b || r.output > b.output || (r.output === b.output && r.ts < b.ts)) best.set(r.key, r);
            const wait = (n += 1) % 5000 === 0 && pause();
            if (wait) await wait;
          }
        }
        const touched = new Set();
        for (const [key, r] of best) {
          const old = k.known.get(key);
          if (old !== r) {
            if (old) put(k, old, -1, touched);
            put(k, r, 1, touched);
            k.known.set(key, r);
          }
          const wait = (n += 1) % 5000 === 0 && pause();
          if (wait) await wait;
        }
        for (const slot of touched) {
          settle(k, slot);
          dirty.add(monthOf(slot));
        }
        k.entries = entries;
      }
      if (first) for (const m of k.revs.keys()) if (k.revs.get(m) !== REV) dirty.add(m);
      if (dirty.size || Math.abs(t - metaAt) > META_EVERY) schedule(WRITE_DELAY);
    });
  }

  /** @returns the day's rows as one figure, for comparing two reports of it */
  const sumOf = (rows) => (rows || []).reduce((a, r) => a + r.amount, 0);

  /**
   * Billed amounts per day from an API or a feed. What the provider says about a day replaces what it said before;
   * days it no longer lists stay. A total without a report per day (OpenRouter) or of unknown days adds nothing.
   * @param p the provider  @param data the result of apis.js or feed.js  @param {{ at: number, period: string, currency: string }} about
   */
  function observeRemote(p, data, { at = now(), period, currency = 'USD' } = {}) {
    return step(() => {
      if (!isObj(data)) return;
      const today = localLabel(at);
      const days = new Map();
      const add = (label, amount, model, cur, tokens) => {
        if (!Number.isFinite(amount)) return;
        const id = model ? stableModel(model) : '';
        if (!days.has(label)) days.set(label, []);
        const rows = days.get(label);
        let row = rows.find((r) => r.model === id && r.currency === cur);
        if (!row) rows.push(row = { model: id, currency: cur, amount: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
        row.amount += amount;
        let sum = 0;
        for (const f of BILLED) {
          const v = Math.round(tokens?.[f] || 0);
          row[f] += v;
          sum += v;
        }
        row.total += Math.max(sum, Math.round(tokens?.total || 0));
      };
      let from = null; // the first day the report is about
      let lowest = null; // a day whose figure can only be too low
      if (p.kind === 'feed') {
        const cur = data.currency || currency;
        if (period === 'today') {
          add(today, data.spent, null, cur, data.tokens);
          from = today;
        } else {
          for (const h of data.history || []) if (localLabel(h.t) <= today) add(localLabel(h.t), h.spent, null, cur);
          // A rolling history may begin in the middle of its first day.
          from = lowest = [...days.keys()].sort()[0] ?? null;
        }
      } else if (data.rows?.length) {
        for (const r of data.rows) add(localLabel(r.t), r.usd, r.model, 'USD', r.tokens);
        from = [...days.keys()].sort()[0] ?? null;
      } else if (data.exact) {
        // Only a running total of the current day: right as of the last time anyone looked.
        add(data.exact.day, data.exact.today, null, 'USD');
        from = lowest = data.exact.day;
      }
      if (from === null) return;
      const b = bill(p.id);
      const oldest = clearedAt ? localLabel(clearedAt) : '';
      const whole = p.kind === 'feed' ? period !== 'today' : Boolean(data.rows?.length);
      if (whole) for (const label of [...b.days.keys()]) if (label >= from && label <= today && !days.has(label)) days.set(label, []);
      for (const [label, rows] of days) {
        if (label < oldest) continue;
        const old = b.days.get(label);
        if (label === lowest && sumOf(old) > sumOf(rows)) continue;
        const next = rows.filter((r) => r.amount !== 0 || r.total > 0);
        if (JSON.stringify(old ?? []) === JSON.stringify(next)) continue;
        if (next.length) b.days.set(label, next);
        else b.days.delete(label);
        dirty.add(label.slice(0, 7));
      }
      b.covered = cover(b.covered, Math.max(clearedAt, labelToMs(from)), Math.max(at, labelToMs(from) + 1));
      if (dirty.size || Math.abs(now() - metaAt) > META_EVERY) schedule(WRITE_DELAY);
    });
  }

  // --- files -------------------------------------------------------------------------------------------------------

  const monthFile = (month) => path.join(dir, `${month}.json.gz`);
  const metaFile = () => path.join(dir, 'meta.json');

  /** The new file is complete on the disk before it takes the place of the old one, which stays beside it. */
  async function replaceFile(file, content) {
    const tmp = `${file}.${process.pid}.tmp`;
    const bak = `${file}.bak.${process.pid}.tmp`;
    let out;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      out = await open(tmp, 'w', 0o600);
      await out.writeFile(content);
      await out.sync();
      await out.close();
      out = null;
      try {
        await copyFile(file, bak);
        await rename(bak, `${file}.bak`);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      await rename(tmp, file);
    } catch (err) {
      await out?.close().catch(() => {});
      await unlink(tmp).catch(() => {});
      await unlink(bak).catch(() => {});
      throw err;
    }
  }

  function encode(month) {
    const start = Date.parse(`${month}-01T00:00:00Z`);
    const end = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1);
    const limit = now() - SLOT - SETTLE;
    let waiting = false;
    const names = [];
    const index = new Map();
    const nameOf = (s) => {
      if (!index.has(s)) index.set(s, names.push(s) - 1);
      return index.get(s);
    };
    const tools = {};
    for (const [kind, k] of logs) {
      const list = [];
      for (const [slot, merged] of k.slots) {
        if (slot < start || slot >= end) continue;
        const fresh = slot > limit;
        if (fresh && k.live.has(slot)) waiting = true;
        for (const r of (fresh ? k.base.get(slot) : merged) || []) {
          list.push([(slot - start) / SLOT, nameOf(r.model), r.size * 4 + (r.fast ? 1 : 0) + (r.us ? 2 : 0), ...COUNTS.map((f) => r[f])]);
        }
      }
      list.sort((a, b) => a[0] - b[0] || (names[a[1]] < names[b[1]] ? -1 : names[a[1]] > names[b[1]] ? 1 : a[2] - b[2]));
      if (list.length) tools[kind] = { rev: k.seen ? REV : k.revs.get(month) ?? REV, rows: list };
    }
    const bills = {};
    for (const [id, b] of billed) {
      const list = [];
      for (const label of [...b.days.keys()].sort()) {
        if (label.slice(0, 7) !== month) continue;
        for (const r of b.days.get(label)) {
          list.push([Number(label.slice(8)), nameOf(r.model), nameOf(r.currency), Number(r.amount.toPrecision(12)), ...BILLED.map((f) => r[f]), r.total]);
        }
      }
      if (list.length) bills[id] = list;
    }
    const empty = !Object.keys(tools).length && !Object.keys(bills).length;
    return { waiting, text: empty ? null : JSON.stringify({ v: VERSION, month, names, tools, bills }) };
  }

  function encodeMeta() {
    const of = (map) => Object.fromEntries([...map].filter(([, x]) => x.covered.length).map(([id, x]) => [id, x.covered]));
    return JSON.stringify({ v: VERSION, clearedAt, tools: of(logs), bills: of(billed) });
  }

  function save() {
    clearTimeout(timer);
    timer = null;
    if (!dir) return Promise.resolve(true);
    return onDisk(async () => {
      if (readOnly) return false;
      const jobs = [];
      let waiting = false;
      const meta = await step(() => {
        for (const month of dirty) {
          if (locked.has(month)) {
            dirty.delete(month);
            continue;
          }
          const { text, waiting: later } = encode(month);
          const hash = text === null ? null : hash53(text);
          if (later) waiting = true;
          if (text !== null && written.get(month) !== hash) jobs.push({ month, text, hash, later });
          else if (!later) dirty.delete(month);
        }
        return encodeMeta();
      });
      let ok = true;
      try {
        for (const { month, text, hash, later } of jobs) {
          await replaceFile(monthFile(month), await gzip(text));
          written.set(month, hash);
          // Whatever changed meanwhile is written next time: comparing costs little.
          if (later) waiting = true;
        }
        if (meta !== metaText && (jobs.length || Math.abs(now() - metaAt) > META_EVERY)) {
          await replaceFile(metaFile(), meta);
          metaText = meta;
          metaAt = now();
        }
      } catch (err) {
        ok = false;
        const text = `history: could not be saved (${err.code || err.message})`;
        if (text !== problem) log(text);
        problem = text;
      }
      if (ok) problem = '';
      if (!ok) schedule(300000);
      else if (dirty.size) schedule(waiting ? SETTLE / 2 : 1000);
      return ok;
    });
  }

  function schedule(delay) {
    if (!dir || closed || readOnly || timer) return;
    timer = setTimeout(() => save().catch((err) => log(`history: ${err.message}`)), delay);
    timer.unref?.();
  }

  const whole = (v) => Number.isSafeInteger(v) && v >= 0;

  /** Throws on anything that is not a file of ours. `newer`: of a later version of the app. */
  function decode(text, month) {
    const d = JSON.parse(text);
    if (isObj(d) && d.v > VERSION) throw Object.assign(new Error('written by a newer version'), { newer: true });
    if (!isObj(d) || d.v !== VERSION || d.month !== month || !Array.isArray(d.names) || !isObj(d.tools) || !isObj(d.bills)) throw new Error('not a history file');
    const start = Date.parse(`${month}-01T00:00:00Z`);
    const name = (i) => {
      if (typeof d.names[i] !== 'string') throw new Error('damaged');
      return d.names[i];
    };
    const tools = Object.entries(d.tools).map(([kind, { rev, rows }]) => [kind, rev, rows.map((a) => {
      if (!Array.isArray(a) || a.length !== 3 + COUNTS.length || !a.every(whole)) throw new Error('damaged');
      const row = { model: name(a[1]), size: a[2] >> 2, fast: (a[2] & 1) === 1, us: (a[2] & 2) === 2 };
      COUNTS.forEach((f, i) => { row[f] = a[3 + i]; });
      return [start + a[0] * SLOT, row];
    })]);
    const bills = Object.entries(d.bills).map(([id, rows]) => [id, rows.map((a) => {
      if (!Array.isArray(a) || a.length !== 5 + BILLED.length || !a.every(Number.isFinite) || a[0] < 1 || a[0] > 31) throw new Error('damaged');
      const row = { model: name(a[1]), currency: name(a[2]), amount: a[3] };
      BILLED.forEach((f, i) => { row[f] = a[4 + i]; });
      row.total = a[8];
      return [`${month}-${String(a[0]).padStart(2, '0')}`, row];
    })]);
    return { tools, bills };
  }

  /** The file, or its previous version if it is damaged or missing. `use` throws if it cannot use the content. */
  async function readFirst(file, use, onLocked) {
    for (const candidate of [file, `${file}.bak`]) {
      let raw;
      try {
        raw = await readFile(candidate);
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        // There is something, only not for us right now: it must not be replaced by less.
        log(`history: ${path.basename(candidate)} cannot be read (${err.code || err.message})`);
        onLocked();
        continue;
      }
      try {
        return await use(raw);
      } catch (err) {
        log(`history: ${path.basename(candidate)} cannot be used (${err.message})`);
        if (err.newer) {
          onLocked();
          return null;
        }
        // Out of the way, so that it does not become the previous version of the next file.
        await rename(candidate, `${file}.damaged`).catch(() => onLocked());
      }
    }
    return null;
  }

  async function load() {
    if (!dir) return;
    let list;
    try {
      list = await readdir(dir);
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        readOnly = true;
        log(`history: the folder cannot be read (${err.code || err.message})`);
      }
      return;
    }
    for (const f of list) if (OURS.test(f) && f.endsWith('.tmp')) await unlink(path.join(dir, f)).catch(() => {});
    const meta = await readFirst(metaFile(), (raw) => {
      const d = JSON.parse(raw.toString('utf8'));
      if (!isObj(d) || !(d.v >= 1)) throw new Error('not a history file');
      metaText = raw.toString('utf8');
      return d;
    }, () => {});
    if (Number.isFinite(meta?.clearedAt) && meta.clearedAt > 0) clearedAt = meta.clearedAt;
    const oldest = clearedAt ? localLabel(clearedAt) : '';
    const months = [...new Set(list.map((f) => MONTH_FILE.exec(f)?.[1]).filter(Boolean))].sort();
    for (const month of months) {
      const d = await readFirst(monthFile(month), async (raw) => {
        const text = (await gunzip(raw, { maxOutputLength: MAX_FILE })).toString('utf8');
        const parsed = decode(text, month);
        written.set(month, hash53(text));
        return parsed;
      }, () => locked.add(month));
      if (!d) continue;
      for (const [kind, rev, rows] of d.tools) {
        const k = tool(kind);
        k.revs.set(month, rev);
        for (const [slot, row] of rows) {
          if (slot < slotOf(clearedAt)) continue;
          if (!k.base.has(slot)) k.base.set(slot, []);
          k.base.get(slot).push(row);
        }
      }
      for (const [id, rows] of d.bills) {
        const { days } = bill(id);
        for (const [label, row] of rows) {
          if (label < oldest) continue;
          if (!days.has(label)) days.set(label, []);
          days.get(label).push(row);
        }
      }
    }
    for (const k of logs.values()) for (const slot of k.base.keys()) settle(k, slot);
    const intervals = (v) => (Array.isArray(v) ? v : []).filter((x) => Array.isArray(x) && x.length === 2 && x.every(Number.isFinite))
      .reduce((a, [x, y]) => cover(a, x, y), []);
    for (const [kind, v] of Object.entries(isObj(meta?.tools) ? meta.tools : {})) tool(kind).covered = intervals(v);
    for (const [id, v] of Object.entries(isObj(meta?.bills) ? meta.bills : {})) bill(id).covered = intervals(v);
    // Without meta.json all that is certain is the time between the first and the last figure.
    for (const k of logs.values()) if (!k.covered.length && k.slots.size) k.covered = [spanOf(k.slots.keys(), SLOT)];
    for (const b of billed.values()) if (!b.covered.length && b.days.size) b.covered = [spanOf([...b.days.keys()].map(labelToMs), 1)];
  }

  function spanOf(times, len) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const x of times) {
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    return [lo, hi + len];
  }

  function ready() {
    loading ||= load().catch((err) => {
      readOnly = true; // better an old history than a broken one
      log(`history: ${err.message}`);
    });
    return loading;
  }

  /**
   * Forgets everything up to this moment, on disk too. The logs that are still there are not read into it again.
   * @returns {Promise<{ ok: boolean, message: string }>}
   */
  function clear() {
    return onDisk(async () => {
      await step(() => {
        clearedAt = now();
        logs.clear();
        billed.clear();
        dirty.clear();
        written.clear();
        locked.clear();
        clearTimeout(timer);
        timer = null;
      });
      if (!dir) return { ok: true, message: 'The history was deleted. It starts again from now.' };
      try {
        // First the note that nothing older counts: if the rest fails, the figures are ignored all the same.
        metaText = encodeMeta();
        await replaceFile(metaFile(), metaText);
        metaAt = now();
        for (const f of await readdir(dir)) {
          if (OURS.test(f) && f !== 'meta.json') await unlink(path.join(dir, f)).catch((err) => { if (err.code !== 'ENOENT') throw err; });
        }
        readOnly = false;
        return { ok: true, message: 'The history was deleted. It starts again from now.' };
      } catch (err) {
        log(`history: could not be deleted (${err.code || err.message})`);
        return { ok: false, message: 'The history could not be deleted completely.' };
      }
    });
  }

  return {
    ready,
    observe,
    observeRemote,
    /**
     * Runs `use` on the present state, never in the middle of a change. It must not keep or alter what it is given:
     * { logs: kind -> { slots: slot -> rows, covered }, billed: id -> { days: 'YYYY-MM-DD' -> rows, covered } }
     */
    read: (use) => step(() => use({ logs, billed })),
    /** Writes what is due now, e.g. before quitting. Nothing is lost without it: the logs still have the rest. */
    flush: save,
    clear,
    /** Stops the timer. */
    close() {
      closed = true;
      clearTimeout(timer);
      timer = null;
    },
  };
}
