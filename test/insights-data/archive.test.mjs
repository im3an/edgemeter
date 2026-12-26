import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { cover, isAbove, stableModel } from '../../src/data/archive.js';
import { createPrices } from '../../src/data/prices.js';
import { claudeLine } from '../data/helpers.mjs';
import { DAY, HOUR, SLOT, answer, billedOf, claudeSource, createArchive, dump, inputOf, random, sourceOf, tempDir, writeLog, zone } from './helpers.mjs';

const NOW = Date.UTC(2026, 11, 26, 16, 20);

test('answers are summed per quarter hour, model and tool, and nothing else is on the disk', async (t) => {
  const dir = tempDir(t);
  const a = createArchive({ dir, now: () => NOW });
  const at = NOW - 5 * HOUR;
  await a.observe('claude-code', sourceOf({
    '/Users/somebody/secret-project.jsonl': [answer(at), answer(at + 60000, { cacheRead: 7 }), answer(at, { model: 'claude-haiku-5-5' }), answer(at + SLOT)],
  }));
  await a.observe('codex', sourceOf({ x: [answer(at, { model: 'gpt-5.5' })] }));
  const slot = Math.floor(at / SLOT) * SLOT;
  assert.deepEqual(await dump(a), {
    [slot]: { 'claude-haiku-5-5': [1, 100, 10, 0, 0, 0, 0], 'claude-opus-5-6': [2, 200, 20, 7, 0, 0, 0] },
    [slot + SLOT]: { 'claude-opus-5-6': [1, 100, 10, 0, 0, 0, 0] },
  });
  assert.equal(await a.flush(), true);
  assert.deepEqual(readdirSync(dir).sort(), ['2026-12.json.gz', 'meta.json']);
  assert.equal(statSync(path.join(dir, '2026-12.json.gz')).mode & 0o777, 0o600);
  const text = zlib.gunzipSync(readFileSync(path.join(dir, '2026-12.json.gz'))).toString() + readFileSync(path.join(dir, 'meta.json'), 'utf8');
  assert.doesNotMatch(text, /secret|somebody|Users|jsonl/);
  const b = createArchive({ dir, now: () => NOW });
  assert.deepEqual(await dump(b), await dump(a));
  a.close();
  b.close();
});

test('a log that vanished, was rewritten or is read again changes nothing while the app runs', async () => {
  const a = createArchive({ now: () => NOW });
  const [x, y, z] = [answer(NOW - DAY), answer(NOW - DAY), answer(NOW - HOUR)];
  await a.observe('claude-code', sourceOf({ a: [x, y], b: [z] }));
  await a.observe('claude-code', sourceOf({ b: [z] }));
  assert.equal(await inputOf(a), 300);
  await a.observe('claude-code', sourceOf({ a: [{ ...x }], b: [{ ...z }], fork: [{ ...x }, { ...y }] }));
  assert.equal(await inputOf(a), 300);
  // The answer grew, and its last line is in the next quarter of an hour.
  await a.observe('claude-code', sourceOf({ b: [{ ...z, ts: z.ts + SLOT, input: 150 }] }));
  assert.equal(await inputOf(a), 350);
  assert.equal(Object.keys(await dump(a)).length, 2);
});

test('after a restart without logs or cache the history is still there, and reading the logs again does not double it', async (t) => {
  const dir = tempDir(t);
  let time = NOW;
  const now = () => time;
  const old = [answer(NOW - 29 * DAY), answer(NOW - 29 * DAY)];
  const recent = [answer(NOW - 2 * DAY), answer(NOW - DAY)];
  const a = createArchive({ dir, now });
  await a.observe('claude-code', sourceOf({ old, recent }));
  await a.flush();
  a.close();
  time += 5 * DAY; // Claude Code has deleted the old file
  const more = answer(time - HOUR);
  const b = createArchive({ dir, now });
  await b.observe('claude-code', sourceOf({ recent: [...recent, more] }));
  assert.equal(await inputOf(b), 500);
  await b.flush();
  b.close();
  const c = createArchive({ dir, now });
  await c.observe('claude-code', sourceOf({}));
  assert.equal(await inputOf(c), 500);
  // Restored from a backup: known already.
  await c.observe('claude-code', sourceOf({ old, recent: [...recent, more] }));
  assert.equal(await inputOf(c), 500);
  c.close();
});

test('an answer still being written over a quarter hour and a restart counts once', async (t) => {
  const dir = tempDir(t);
  let time = Date.UTC(2026, 11, 26, 16, 14, 50);
  const now = () => time;
  const first = answer(time, { output: 1 });
  const a = createArchive({ dir, now });
  await a.observe('claude-code', sourceOf({ a: [first] }));
  time += 15000;
  await a.flush();
  a.close();
  time += HOUR;
  const b = createArchive({ dir, now });
  await b.observe('claude-code', sourceOf({ a: [{ ...first, ts: first.ts + 20000, output: 50 }] }));
  assert.deepEqual(Object.values(await dump(b)), [{ 'claude-opus-5-6': [1, 100, 50, 0, 0, 0, 0] }]);
  b.close();
});

test('property: random use, forks, deletion, truncation, restarts and lost caches give the same totals', async (t) => {
  for (let seed = 1; seed <= 25; seed += 1) {
    const rnd = random(seed);
    const dir = tempDir(t);
    const home = tempDir(t);
    const cache = tempDir(t);
    let time = Date.UTC(2026, 10, 20) + rnd.int(DAY);
    const now = () => time;
    const truth = new Map(); // id -> last state of the answer
    const files = new Map(); // name -> lines
    let source = claudeSource(home);
    let archive = createArchive({ dir, now });
    let names = 0;
    const store = (name) => writeLog(home, name, files.get(name));
    const look = async () => {
      await source.scan(now() - 32 * DAY);
      await archive.observe('claude-code', source);
    };
    const say = (name, id, output) => {
      const usage = { input_tokens: 10, output_tokens: output, cache_read_input_tokens: truth.get(id)?.cache ?? rnd.int(300000), cache_creation_input_tokens: 0 };
      const model = truth.get(id)?.model ?? rnd.pick(['claude-opus-5-6', 'claude-haiku-5-5', 'claude-brand-new-20261111']);
      truth.set(id, { ts: time, model, output, cache: usage.cache_read_input_tokens });
      files.get(name).push(claudeLine({ id, ts: time, model, usage }));
    };
    const safe = async () => { // what a running app does by itself within half an hour
      await look();
      time += SLOT + 11 * 60000;
      await archive.flush();
    };
    let ids = 0;
    for (let stepNo = 0; stepNo < 60; stepNo += 1) {
      time += rnd.int(rnd() < 0.2 ? 8 * HOUR : 12 * 60000);
      const op = rnd();
      if (!files.size || op < 0.15) files.set(`s${names += 1}`, []);
      const name = rnd.pick([...files.keys()]);
      if (op < 0.6) {
        for (let i = rnd.int(5); i >= 0; i -= 1) {
          const id = `m${seed}-${ids += 1}`;
          say(name, id, 1 + rnd.int(50));
          if (rnd() < 0.4) { // the second half arrives later, perhaps after a look at the first
            store(name);
            if (rnd() < 0.5) await look();
            time += rnd.int(4 * 60000);
            say(name, id, truth.get(id).output + rnd.int(500));
          }
          time += rnd.int(3 * 60000);
        }
        store(name);
      } else if (op < 0.7) {
        const copy = `s${names += 1}`; // resumed or forked: the old lines in a new file
        files.set(copy, [...files.get(name)]);
        store(copy);
      } else if (op < 0.82) {
        await safe();
        rmSync(path.join(home, 'projects', 'p', `${name}.jsonl`), { force: true });
        files.delete(name);
      } else if (op < 0.86) {
        await safe();
        files.set(name, files.get(name).slice(files.get(name).length >> 1));
        store(name);
      } else {
        // Quit, sometimes by a crash that leaves the last figures unwritten.
        const keep = rnd() < 0.5;
        if (keep) {
          await look();
          source.unsaved = true;
          source.savedAt = 0;
          await source.save(cache, now());
        }
        if (rnd() < 0.5) await archive.flush();
        archive.close();
        source = claudeSource(home);
        if (keep) await source.load(cache);
        archive = createArchive({ dir, now });
      }
      if (rnd() < 0.7) await look();
    }
    await look();
    const expected = {};
    for (const { ts, model, output, cache: read } of truth.values()) {
      const o = ((expected[Math.floor(ts / SLOT) * SLOT] ||= {})[model] ||= [0, 0, 0, 0, 0, 0, 0]);
      [1, 10, output, read, 0, 0, 0].forEach((v, i) => { o[i] += v; });
    }
    assert.deepEqual(await dump(archive), Object.fromEntries(Object.entries(expected).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).sort())])), `seed ${seed}`);
    archive.close();
  }
});

test('property: whatever part of the logs is left, in any order, the archive never goes down and never above the truth', async (t) => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const rnd = random(1000 + seed);
    const dir = tempDir(t);
    const files = Object.fromEntries(Array.from({ length: 6 }, (_, f) => [`f${f}`, Array.from({ length: 30 }, () => answer(NOW - HOUR - rnd.int(3 * DAY), { input: rnd.int(1000), prompt: rnd.int(600000) }))]));
    const truth = Object.values(files).flat().reduce((a, r) => a + r.input, 0);
    let last = 0;
    for (let i = 0; i < 6; i += 1) {
      const archive = createArchive({ dir, now: () => NOW });
      const some = Object.entries(files).filter(() => i === 3 || rnd() < 0.5).sort(() => rnd() - 0.5);
      await archive.observe('claude-code', sourceOf(Object.fromEntries(some)));
      const sum = await inputOf(archive);
      assert.ok(sum >= last && sum <= truth, `seed ${seed}: ${last} ${sum} ${truth}`);
      if (i >= 3) assert.equal(sum, truth); // all of them were there once
      last = sum;
      await archive.flush();
      archive.close();
    }
  }
});

test('new prices or another spelling do not make a second model out of one', async (t) => {
  const all = ['us.anthropic.claude-opus-4-5-20251101-v1:0', 'claude-opus-4-5@20251101', 'anthropic/claude-opus-4.5-20251101', 'claude-opus-4-5-20251101[1m]'];
  assert.deepEqual([...new Set(all.map(stableModel))], ['claude-opus-4-5-20251101']);
  assert.equal(stableModel('codestral-latest'), 'codestral-latest');
  // Looked up by the kept name, a model has the price of its first name.
  const prices = createPrices({ fetch: null, now: Date.now, log() {} });
  const table = JSON.parse(readFileSync(new URL('../../src/data/prices.json', import.meta.url), 'utf8'));
  for (const id of [...Object.keys(table.models), ...all]) assert.equal(prices.resolve(stableModel(id)).id, prices.resolve(id).id, id);
  // The price table plays no part in the archive: the same answer before and after a restart is one row.
  const dir = tempDir(t);
  const r = answer(NOW - DAY, { model: 'claude-new-20261111', prompt: 210000 });
  for (let i = 0; i < 2; i += 1) {
    const a = createArchive({ dir, now: () => NOW });
    await a.observe('claude-code', sourceOf({ a: [r] }));
    assert.deepEqual(Object.values(await dump(a)), [{ 'claude-new-20261111': [1, 100, 10, 0, 0, 0, 0] }]);
    await a.flush();
    a.close();
  }
  assert.equal(isAbove(3, 200000), true);
  assert.equal(isAbove(2, 200000), false);
  assert.equal(isAbove(0, Infinity), false);
});

test('a damaged file is replaced by its previous version, put aside, and filled up from the logs', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, '2026-12.json.gz');
  let time = NOW;
  const now = () => time;
  const [x, y] = [answer(NOW - DAY), answer(NOW - HOUR)];
  const a = createArchive({ dir, now });
  await a.observe('claude-code', sourceOf({ a: [x] }));
  await a.flush();
  await a.observe('claude-code', sourceOf({ a: [x, y] }));
  await a.flush();
  a.close();
  assert.ok(existsSync(`${file}.bak`));
  truncateSync(file, statSync(file).size - 9);
  writeFileSync(`${file}.123.tmp`, 'half a file');
  const said = [];
  const b = createArchive({ dir, now, log: (m) => said.push(m) });
  assert.equal(await inputOf(b), 100);
  assert.match(said.join(), /2026-12\.json\.gz cannot be used/);
  assert.ok(existsSync(`${file}.damaged`));
  assert.ok(!existsSync(`${file}.123.tmp`));
  await b.observe('claude-code', sourceOf({ a: [y] }));
  await b.flush();
  b.close();
  const c = createArchive({ dir, now });
  assert.equal(await inputOf(c), 200);
  c.close();
  // Crash between the two renames, or somebody deleted the file: the copy is enough.
  time += HOUR;
  unlinkSync(file);
  const d = createArchive({ dir, now });
  assert.ok(await inputOf(d) >= 100);
  d.close();
});

test('nonsense in the files is refused, a file of a newer version is left alone', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, '2026-12.json.gz');
  const bad = [
    'null', '[]', '{}', '{"v":1,"month":"2026-11","names":[],"tools":{},"bills":{}}',
    '{"v":1,"month":"2026-12","names":["m"],"tools":{"claude-code":{"rev":1,"rows":[[1,0,0,1,-5,0,0,0,0,0]]}},"bills":{}}',
    '{"v":1,"month":"2026-12","names":["m"],"tools":{"claude-code":{"rev":1,"rows":[[1,3,0,1,5,0,0,0,0,0]]}},"bills":{}}',
    '{"v":1,"month":"2026-12","names":["m"],"tools":{"claude-code":{"rows":7}},"bills":{}}',
  ];
  for (const text of bad) {
    writeFileSync(file, zlib.gzipSync(text));
    const a = createArchive({ dir, now: () => NOW });
    assert.deepEqual(await dump(a), {}, text);
    a.close();
  }
  const newer = zlib.gzipSync('{"v":2,"something":"else"}');
  writeFileSync(file, newer);
  const a = createArchive({ dir, now: () => NOW });
  await a.observe('claude-code', sourceOf({ a: [answer(NOW - DAY)] }));
  assert.equal(await inputOf(a), 100);
  await a.flush();
  a.close();
  assert.deepEqual(readFileSync(file), newer);
});

test('a history that cannot be read for a while is not overwritten', { skip: process.getuid?.() === 0 && 'root may read everything' }, async (t) => {
  const dir = tempDir(t);
  const a = createArchive({ dir, now: () => NOW });
  await a.observe('claude-code', sourceOf({ a: [answer(NOW - DAY)] }));
  await a.flush();
  a.close();
  const file = path.join(dir, '2026-12.json.gz');
  const before = readFileSync(file);
  chmodSync(file, 0);
  const b = createArchive({ dir, now: () => NOW });
  await b.observe('claude-code', sourceOf({ a: [answer(NOW - HOUR)] }));
  await b.flush();
  b.close();
  chmodSync(file, 0o600);
  assert.deepEqual(readFileSync(file), before);
});

test('a folder that cannot be written is reported, and what is known stays known', async (t) => {
  const dir = path.join(tempDir(t), 'file');
  writeFileSync(dir, 'in the way');
  const said = [];
  const a = createArchive({ dir, now: () => NOW, log: (m) => said.push(m) });
  await a.observe('claude-code', sourceOf({ a: [answer(NOW - DAY)] }));
  assert.equal(await a.flush(), false);
  assert.match(said.join(), /could not be saved/);
  assert.equal(await inputOf(a), 100);
  a.close();
});

test('deleting the history: gone from disk and memory, and the old logs do not bring it back', async (t) => {
  const dir = tempDir(t);
  let time = NOW;
  const now = () => time;
  const x = answer(NOW - DAY);
  const source = sourceOf({ a: [x] });
  const a = createArchive({ dir, now });
  await a.observe('claude-code', source);
  await a.observeRemote({ id: 'openai-api', kind: 'openai-api' }, { rows: [{ t: NOW - DAY, usd: 3, model: null }] });
  await a.flush();
  await a.observe('codex', sourceOf({ a: [answer(NOW - HOUR)] }));
  await a.flush();
  assert.equal((await a.clear()).ok, true);
  assert.deepEqual(readdirSync(dir), ['meta.json']);
  await a.observe('claude-code', source);
  assert.deepEqual(await dump(a), {});
  time += HOUR;
  await a.observe('claude-code', sourceOf({ a: [x, answer(time - 60000)] }));
  assert.equal(await inputOf(a), 100);
  time += HOUR;
  await a.flush();
  a.close();
  const b = createArchive({ dir, now });
  await b.observe('claude-code', sourceOf({ a: [x] }));
  await b.observeRemote({ id: 'openai-api', kind: 'openai-api' }, { rows: [{ t: NOW - DAY, usd: 3, model: null }, { t: time, usd: 1, model: null }] });
  assert.equal(await inputOf(b), 100);
  assert.deepEqual(Object.values(await billedOf(b, 'openai-api')), [1]);
  b.close();
});

test('billed days: the newest report counts, days it no longer lists stay, a day without costs is one', async (t) => {
  zone(t, 'Europe/Berlin');
  const dir = tempDir(t);
  const at = new Date(2026, 11, 26, 12).getTime();
  const day = (d) => new Date(2026, 11, d).getTime();
  const p = { id: 'openai-api', kind: 'openai-api' };
  const a = createArchive({ dir, now: () => at });
  await a.observeRemote(p, { rows: [{ t: day(1), usd: 5, model: 'gpt-5.5' }, { t: day(20), usd: 2, model: 'gpt-5.5' }, { t: day(24), usd: 9, model: null }] });
  await a.observeRemote(p, { rows: [{ t: day(19), usd: 1, model: 'gpt-5.5' }, { t: day(20), usd: 1.5, model: 'gpt-5.5' }, { t: day(20), usd: 0.25, model: 'gpt-5.5-mini' }] });
  const want = { '2026-12-01': 5, '2026-12-19': 1, '2026-12-20': 1.75 };
  assert.deepEqual(await billedOf(a, 'openai-api'), want);
  await a.flush();
  a.close();
  const b = createArchive({ dir, now: () => at });
  assert.deepEqual(await billedOf(b, 'openai-api'), want);
  b.close();
});

test('billed totals without days: a running total only ever adds the day it is about; feeds count per local day', async (t) => {
  zone(t, 'UTC');
  const a = createArchive({ now: () => NOW });
  const router = { id: 'openrouter', kind: 'openrouter' };
  await a.observeRemote(router, { rows: [], exact: { day: '2026-12-26', today: 1.5, month: 40 } });
  await a.observeRemote(router, { rows: [], exact: { day: '2026-12-26', today: 1.2, month: 40 } });
  assert.deepEqual(await billedOf(a, 'openrouter'), { '2026-12-26': 1.5 });
  const feed = { id: 'feed', kind: 'feed' };
  const about = { at: NOW, currency: 'EUR' };
  await a.observeRemote(feed, { spent: 4, currency: null, history: [], tokens: { total: 1000 } }, { ...about, period: 'today' });
  await a.observeRemote(feed, { spent: 90, currency: null, history: [], tokens: null }, { ...about, period: '30d' });
  assert.deepEqual(await billedOf(a, 'feed'), { '2026-12-26': 4 });
  await a.observeRemote(feed, { spent: 90, currency: null, tokens: null, history: [{ t: NOW - 2 * DAY, spent: 3 }, { t: NOW - DAY, spent: 6 }, { t: NOW, spent: 5 }] }, { ...about, period: '30d' });
  await a.observeRemote(feed, { spent: 90, currency: null, tokens: null, history: [{ t: NOW - 2 * DAY, spent: 1 }, { t: NOW - DAY, spent: 5 }, { t: NOW, spent: 5 }] }, { ...about, period: '30d' });
  assert.deepEqual(await billedOf(a, 'feed'), { '2026-12-24': 3, '2026-12-25': 5, '2026-12-26': 5 });
});

test('a past month is not written again, and a year stays small', async (t) => {
  const dir = tempDir(t);
  let time = NOW;
  const rnd = random(5);
  const year = Array.from({ length: 365 * 60 }, () => answer(NOW - HOUR - rnd.int(365) * DAY - rnd.int(9 * HOUR), {
    input: rnd.int(3000), output: rnd.int(3000), cacheRead: rnd.int(250000), write1h: rnd.int(20000), prompt: rnd.int(260000),
  }));
  const a = createArchive({ dir, now: () => time });
  await a.observe('claude-code', sourceOf({ year }));
  await a.flush();
  const size = (f) => statSync(path.join(dir, f)).size;
  const total = readdirSync(dir).reduce((x, f) => x + size(f), 0);
  assert.ok(total < 1.2e6, `${total} bytes`);
  const stamps = () => Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.gz')).map((f) => [f, statSync(path.join(dir, f)).mtimeMs]));
  const before = stamps();
  await new Promise((r) => { setTimeout(r, 20); });
  time += HOUR;
  await a.observe('claude-code', sourceOf({ year, more: [answer(NOW - 60000)] }));
  await a.flush();
  const after = stamps();
  assert.deepEqual(Object.keys(after).filter((f) => after[f] !== before[f]), ['2026-12.json.gz']);
  a.close();
});

test('intervals', () => {
  assert.deepEqual(cover(cover(cover([], 10, 20), 30, 40), 20, 25), [[10, 25], [30, 40]]);
  assert.deepEqual(cover([[10, 25], [30, 40]], 24, 31), [[10, 40]]);
  assert.deepEqual(cover([[10, 25]], 9, 9), [[10, 25]]);
});

test('figures counted in an older way give way to the logs, but only where these are complete', async (t) => {
  const dir = tempDir(t);
  const [x, y] = [answer(NOW - DAY), answer(NOW - DAY)];
  const gone = answer(NOW - 3 * DAY);
  const slot = (ts) => (Math.floor(ts / SLOT) * SLOT - Date.UTC(2026, 11, 1)) / SLOT;
  const row = (ts, n, input) => [slot(ts), 0, 0, n, input, 10 * n, 0, 0, 0, 0];
  writeFileSync(path.join(dir, '2026-12.json.gz'), zlib.gzipSync(JSON.stringify({
    v: 1, month: '2026-12', names: ['claude-opus-5-6'], bills: {},
    tools: { 'claude-code': { rev: 0, rows: [row(gone.ts, 2, 900), row(x.ts, 2, 900)] } },
  })));
  const a = createArchive({ dir, now: () => NOW });
  assert.equal(await inputOf(a), 1800);
  await a.observe('claude-code', sourceOf({ a: [x, y, gone] }));
  assert.equal(await inputOf(a), 200 + 900);
  await a.flush();
  a.close();
  const b = createArchive({ dir, now: () => NOW });
  await b.observe('claude-code', sourceOf({}));
  assert.equal(await inputOf(b), 200 + 900);
  b.close();
});
