import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { LogSource } from '../../src/data/logs.js';
import { ECB_XML, claudeLine, engineOn, near, offline, response, sandbox, settingsWith } from './helpers.mjs';

const T = new Date(2026, 11, 20, 14, 30).getTime();
const HOUR = 3600000;
const P = '.claude/projects/-proj/';
const line = (id, ts = T, out = 1e6) => claudeLine({ id, ts, usage: { output_tokens: out } });

test('demo shows the same rings, whatever is configured', async (t) => {
  const { dir } = sandbox(t);
  for (const providers of [undefined, []]) {
    const c = engineOn(dir, { mode: 'demo', period: 'today', currency: 'EUR', providers }, { time: T, fetch: () => assert.fail('demo stays offline') });
    const s = await c.engine.refresh();
    const seen = s.items.map((i) => [i.title, `${Math.round(i.pct)}%`, i.spent.toFixed(2), i.left.toFixed(2), i.color]);
    assert.deepEqual(seen, [
      ['GPT-6.3 Astra', '21%', '0.58', '2.19', '#a78bfa'],
      ['Claude Sonnet 5.5', '73%', '2.44', '0.89', '#e8636f'],
      ['Decider v1.3', '52%', '2.60', '2.39', '#4ff0b7'],
    ]);
    assert.equal(s.items[2].icon, 'perplexity');
    assert.equal(s.currency, 'EUR');
    assert.ok(s.items.every((i) => i.status === 'ok' && i.tokens.total > 0));
    assert.equal(s.rates.length, 3);
    for (const [period, n] of [['7d', 7], ['30d', 30], ['month', 20]]) {
      c.settings = { ...c.settings, period };
      const x = await c.engine.refresh();
      assert.equal(x.items.length, 3);
      for (const i of x.items) {
        assert.equal(i.history.length, n);
        assert.ok(near(i.history.reduce((a, h) => a + h.spent, 0), i.spent, 0.006));
        assert.ok(i.pct > 20 && i.pct < 130, `${i.title} ${period} ${i.pct}`);
      }
    }
  }
});

test('demo is stable and valid at any hour', async (t) => {
  const { dir } = sandbox(t);
  const c = engineOn(dir, { mode: 'demo' }, {});
  for (let h = 0; h < 24; h += 1) {
    c.time = new Date(2026, 5, 1, h, 1).getTime();
    const s = await c.engine.refresh();
    assert.deepEqual(s.items.map((i) => Math.round(i.pct)), [21, 73, 52]);
    assert.ok(s.items.every((i) => i.history.every((x) => Number.isFinite(x.spent)) && near(i.history.reduce((a, x) => a + x.spent, 0), i.spent)));
    if (h < 4) assert.equal(s.items[0].forecast, null);
  }
});

test('manual mode uses the typed figures', async (t) => {
  const { dir } = sandbox(t);
  const s = settingsWith({ mode: 'manual', period: '30d', currency: 'EUR' });
  Object.assign(s.providers[0], { manual: { spent: 40, tokens: 1000 }, budget: 100 });
  Object.assign(s.providers[1], { manual: { spent: 120, tokens: 0 }, budget: 100 });
  Object.assign(s.providers[2], { manual: { spent: 0, tokens: 0 }, budget: null });
  const snap = await engineOn(dir, s, { time: T }).engine.refresh();
  assert.deepEqual(snap.items.map((i) => [i.spent, i.left, i.pct, i.status, i.tokensLeft]), [
    [40, 60, 40, 'ok', 1500], [120, -20, 120, 'over', null], [0, null, null, 'empty', null]]);
  assert.deepEqual([snap.totals.spent, snap.totals.budget, snap.totals.left, snap.totals.pct, snap.totals.tokens], [160, 200, 40, 80, 1000]);
});

test('budgets, warnings and currency', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('1')]); // $20
  const fetch = async (url) => (String(url).includes('ecb') ? response(ECB_XML) : offline());
  const c = engineOn(dir, settingsWith({ period: 'today', currency: 'EUR', provider: { budget: 600 } }, ['claude-code']), { time: T, fetch });
  const s = await c.engine.refresh();
  let [i] = s.items;
  assert.deepEqual(s.fx, { rate: 0.8, source: 'ecb', asOf: '2026-12-24' });
  assert.deepEqual([i.spent, i.budget, i.left, i.pct, i.status].map((x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x)), [16, 20, 4, 80, 'warn']);
  assert.match(i.message, /80%/);
  assert.equal(i.tokensLeft, 250000);
  assert.ok(near(i.forecast, (16 * 24) / 14.5));
  c.settings = settingsWith({ period: 'today', currency: 'EUR', warnAt: 90, provider: { budget: 480 } }, ['claude-code']);
  [i] = (await c.engine.refresh()).items;
  assert.equal(i.status, 'over');
  c.settings = settingsWith({ period: '7d', currency: 'EUR', provider: { budget: null } }, ['claude-code']);
  [i] = (await c.engine.refresh()).items;
  assert.deepEqual([i.budget, i.left, i.pct, i.status], [null, null, null, 'ok']);
  assert.equal(c.engine.last().totals.pct, null);
});

test('a failing provider does not disturb the others', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('1')]);
  write('.codex/sessions/rollout-x.jsonl', '\u0000\u0001 nonsense\n{"timestamp":5}\n[]\nnull\n{"timestamp":"2026-12-20T10:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":[1]}}}\n');
  write('.gemini/tmp', 'a file, not a folder');
  const s = await engineOn(dir, settingsWith({ period: 'today' }, ['codex', 'claude-code', 'gemini-cli', 'openai-api', 'feed']), { time: T, getSecret: () => { throw new Error('keychain'); } }).engine.refresh();
  assert.deepEqual(s.items.map((i) => i.status), ['empty', 'over', 'setup', 'setup', 'setup']);
  assert.ok(near(s.items[1].spent, 20));
});

test('unreadable folder', { skip: process.getuid?.() === 0 && 'root may read everything' }, async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('1')]);
  chmodSync(path.join(dir, P), 0);
  const s = await engineOn(dir, settingsWith({}, ['claude-code']), { time: T }).engine.refresh();
  chmodSync(path.join(dir, P), 0o755);
  assert.match(s.items[0].message, /could not be read/);
});

test('a settings change answers at once and an older run never overwrites it', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('1'), line('2', T - 48 * HOUR)]);
  let release;
  let slow = false;
  const fetch = () => (slow ? new Promise((_, reject) => { release = () => reject(new Error('x')); }) : offline());
  const base = settingsWith({ period: 'today' }, ['claude-code', 'openai-api']);
  const c = engineOn(dir, base, { time: T, fetch, getSecret: () => 'k' });
  await c.engine.refresh();
  const seen = [];
  c.engine.start((s) => seen.push(s));
  t.after(() => c.engine.stop());
  await new Promise((r) => { setTimeout(r, 30); });
  slow = true;
  c.time += 10 * 60000;
  const running = c.engine.refresh(); // hangs on the network
  await new Promise((r) => { setTimeout(r, 30); });
  c.settings = { ...base, period: '7d' };
  const t0 = performance.now();
  const s = await c.engine.refresh();
  assert.ok(performance.now() - t0 < 100);
  assert.equal(s.period, '7d');
  assert.ok(near(s.items[0].spent, 40));
  release();
  assert.equal((await running).period, '7d');
  await new Promise((r) => { setTimeout(r, 30); });
  assert.equal(c.engine.last().period, '7d');
  assert.equal(seen.at(-1).period, '7d');
  assert.equal(seen.findIndex((x) => x.period === '7d') > seen.findLastIndex((x) => x.period === 'today'), true);
});

test('refreshes do not overlap', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('1')]);
  let active = 0;
  let most = 0;
  const { scan } = LogSource.prototype;
  t.mock.method(LogSource.prototype, 'scan', async function counted(...a) {
    active += 1;
    most = Math.max(most, active);
    await new Promise((r) => { setTimeout(r, 5); });
    try { return await scan.apply(this, a); } finally { active -= 1; }
  });
  const c = engineOn(dir, settingsWith({}, ['claude-code']), { time: T });
  const all = await Promise.all([c.engine.refresh(), c.engine.refresh({ force: true }), c.engine.test('claude-code'), c.engine.refresh(), c.engine.refresh()]);
  assert.equal(most, 1);
  assert.equal(all[2].ok, true);
  assert.match(all[2].message, /\$20\.00/);
});

test('start publishes, only when something changed; stop ends it', async (t) => {
  const { dir, write, append } = sandbox(t);
  write(`${P}a.jsonl`, [line('1')]);
  const c = engineOn(dir, settingsWith({}, ['claude-code']), { time: T });
  const seen = [];
  c.engine.start((s) => { seen.push(s); throw new Error('listener'); });
  for (let i = 0; i < 100 && !seen.length; i += 1) await new Promise((r) => { setTimeout(r, 20); });
  assert.equal(seen.length, 1);
  await c.engine.refresh();
  assert.equal(seen.length, 1);
  append(`${P}a.jsonl`, [line('2')]);
  await c.engine.refresh();
  assert.equal(seen.length, 2);
  c.engine.stop();
  append(`${P}a.jsonl`, [line('3')]);
  await c.engine.refresh();
  assert.equal(seen.length, 2);
});

test('stopping and starting during a pass leaves one timer', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('1')]);
  const real = globalThis.setTimeout;
  const pending = new Set();
  t.mock.method(globalThis, 'clearTimeout', (id) => pending.delete(id));
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...a) => {
    if (ms !== 20000) return real(fn, ms, ...a);
    const id = { fn, unref() {} };
    pending.add(id);
    return id;
  });
  const c = engineOn(dir, settingsWith({}, ['claude-code']), { time: T });
  const cb = () => {};
  c.engine.start(cb);
  t.after(() => c.engine.stop());
  await new Promise((r) => { real(r, 40); });
  for (let i = 0; i < 3; i += 1) {
    assert.equal(pending.size, 1);
    const [id] = pending;
    pending.delete(id);
    id.fn(); // the machine goes to sleep while this pass runs, and wakes up again
    c.engine.stop();
    c.engine.start(cb);
    await new Promise((r) => { real(r, 40); });
  }
  assert.equal(pending.size, 1);
});

test('totals: spending of all providers, budget only of those measured by one', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('1')]); // $20
  const feed = write('feed.json', JSON.stringify({ spent: 1 }));
  const limits = (resets) => write('.edgemeter/claude-limits.json', JSON.stringify({ rate_limits: { five_hour: { used_percentage: 12, resets_at: resets / 1000 } } }));
  limits(T + HOUR);
  const s = settingsWith({ period: 'today' }, ['claude-code', 'feed']);
  const by = (kind) => s.providers.find((p) => p.kind === kind);
  Object.assign(by('feed'), { options: { source: feed }, budget: 120 }); // $4 a day
  const c = engineOn(dir, s, { time: T });
  const totals = async () => { const { spent, budget, left, pct } = (await c.engine.refresh()).totals; return [spent, budget, left, pct].map((x) => (x === null ? x : Math.round(x * 100) / 100)); };
  assert.deepEqual(await totals(), [21, 7.33, -13.67, 286.36]);
  by('claude-code').ringSource = 'plan';
  assert.deepEqual(await totals(), [21, 4, 3, 25]);
  const onPlan = c.engine.last().items.find((i) => i.kind === 'claude-code');
  assert.deepEqual([onPlan.pct, onPlan.budget, onPlan.left], [12, null, null]); // ring and card answer the same question
  by('feed').budget = null;
  assert.deepEqual(await totals(), [21, null, null, null]);
  by('claude-code').ringSource = 'budget';
  assert.deepEqual(await totals(), [21, 3.33, -16.67, 600]);
  by('claude-code').ringSource = 'plan';
  c.time += 2 * HOUR; // the limit window is over: still a plan, nothing to be over
  assert.deepEqual(await totals(), [21, null, null, null]);
});

test('the cache spares a restart from reading everything, and damage does no harm', async (t) => {
  const { dir, write, append } = sandbox(t);
  const cacheDir = path.join(dir, 'cache');
  write(`${P}a.jsonl`, [line('1'), line('2')]);
  const s = settingsWith({}, ['claude-code']);
  const first = engineOn(dir, s, { time: T, cacheDir });
  await first.engine.refresh();
  const index = path.join(cacheDir, 'usage-claude-code.jsonl');
  for (let i = 0; i < 50 && !existsSync(index); i += 1) await new Promise((r) => { setTimeout(r, 10); });
  assert.ok(!readFileSync(index, 'utf8').includes('"text"'));
  const extra = line('3');
  append(`${P}a.jsonl`, [extra]);
  const read = [];
  const { scan } = LogSource.prototype;
  t.mock.method(LogSource.prototype, 'scan', async function measured(...a) {
    const r = await scan.apply(this, a);
    read.push(this.stats.bytes);
    return r;
  });
  const spent = async () => (await engineOn(dir, s, { time: T, cacheDir }).engine.refresh()).items[0].spent;
  assert.ok(near(await spent(), 60));
  assert.deepEqual(read, [JSON.stringify(extra).length + 1]);
  for (const bad of ['', 'x', '{"version":1}\n', readFileSync(index, 'utf8').slice(0, -40)]) {
    writeFileSync(index, bad);
    assert.ok(near(await spent(), 60));
  }
});

test('test() explains what is wrong', async (t) => {
  const { dir } = sandbox(t);
  const c = engineOn(dir, settingsWith({}, []), { time: T });
  assert.equal((await c.engine.test('nope')).ok, false);
  assert.match((await c.engine.test('codex')).message, /No Codex logs/);
  assert.match((await c.engine.test('openrouter')).message, /key/);
});

test('garbage settings and clocks do not break a snapshot', async (t) => {
  const { dir } = sandbox(t);
  for (const bad of [null, 5, { providers: 'x', period: {} }]) {
    const s = await engineOn(dir, bad, { time: T }).engine.refresh();
    assert.equal(s.items.length, 3);
  }
  const many = settingsWith({ providers: Array.from({ length: 15 }, (_, i) => ({ kind: 'feed', id: `f${i}`, enabled: true })) });
  assert.equal((await engineOn(dir, many, { time: T }).engine.refresh()).items.length, 12);
});
