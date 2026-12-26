import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { friendlyBudget } from '../../src/data/welcome.js';
import { claudeLine, engineOn, near, offline, sandbox, settingsWith } from './helpers.mjs';

const T = new Date(2026, 11, 20, 14, 30).getTime();
const HOUR = 3600000;
const DAY = 24 * HOUR;
const P = '.claude/projects/-proj/';
const line = (id, ts, out = 1e6, model) => claudeLine({ id, ts, usage: { output_tokens: out }, ...(model ? { model } : {}) });
const until = async (what, fn, ms = 4000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await fn()) return;
    await new Promise((r) => { setTimeout(r, 20); });
  }
  assert.fail(`timed out: ${what}`);
};
const by = (w) => Object.fromEntries(w.tools.map((x) => [x.kind, x]));

test('a budget is suggested as a round number above the spending', () => {
  for (const [spent, budget] of [[612, 650], [23, 25], [1840, 2000], [650, 650], [650.01, 700], [5, 5], [5.01, 5.5], [0.02, 5], [99.9, 100], [100, 100], [101, 150], [0.1 + 0.2, 5], [123456, 150000]]) {
    assert.equal(friendlyBudget(spent), budget, String(spent));
  }
  for (const none of [0, -1, null, NaN, undefined, Infinity]) assert.equal(friendlyBudget(none), null);
});

test('30 days of every local tool, whatever period, mode or switches are set', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('a', T - HOUR), line('b', T - 20 * DAY), line('c', T - 29 * DAY), line('old', T - 31 * DAY)]); // $20 each
  mkdirSync(path.join(dir, '.codex/sessions'), { recursive: true });
  for (const changes of [{ period: 'today' }, { period: '7d', mode: 'manual' }, { mode: 'demo' }]) {
    for (const kinds of [['claude-code'], ['feed']]) {
      const c = engineOn(dir, settingsWith(changes, kinds), { time: T });
      const w = await c.engine.welcome();
      assert.equal(w.currency, 'USD');
      assert.deepEqual(w.tools.map((x) => x.kind), ['codex', 'claude-code', 'gemini-cli']);
      const { codex, 'claude-code': claude, 'gemini-cli': gemini } = by(w);
      assert.ok(near(claude.spent30, 60), String(claude.spent30));
      assert.deepEqual([claude.id, claude.found, claude.tokens30, claude.suggested, claude.hasLimits], ['claude-code', true, 3e6, 60, false]);
      assert.deepEqual([codex.found, codex.spent30, codex.tokens30, codex.suggested], [true, 0, 0, null]);
      assert.deepEqual([gemini.found, gemini.suggested], [false, null]);
      assert.deepEqual(Object.keys(claude).sort(), ['color', 'found', 'hasLimits', 'icon', 'id', 'kind', 'name', 'spent30', 'suggested', 'tokens30']);
    }
  }
});

test('usage without any known price has no amount and no suggestion', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('a', T, 5, 'secret-model')]);
  const c = engineOn(dir, settingsWith(), { time: T });
  let x = by(await c.engine.welcome())['claude-code'];
  assert.deepEqual([x.found, x.spent30, x.tokens30, x.suggested], [true, null, 5, null]);
  write(`${P}b.jsonl`, [line('b', T)]);
  c.time += 2 * 60000; // the panel is opened again later: read again
  x = by(await c.engine.welcome())['claude-code'];
  assert.ok(near(x.spent30, 20));
});

test('asked at once after the start, it waits for the first reading but not for the network, and reads nothing twice', async (t) => {
  const { dir, write } = sandbox(t);
  const hanging = [];
  write(`${P}a.jsonl`, Array.from({ length: 20000 }, (_, i) => line(`m${i}`, T - (i % 29) * DAY, 1000)));
  const c = engineOn(dir, settingsWith(), { time: T, fetch: () => new Promise((_resolve, reject) => { hanging.push(reject); }) });
  const got = [];
  c.engine.start((s) => got.push(s));
  let turns = 0;
  const spin = setInterval(() => { turns += 1; }, 1);
  const began = Date.now();
  const [w, again] = await Promise.all([c.engine.welcome(), c.engine.welcome()]);
  clearInterval(spin);
  assert.ok(Date.now() - began < 3500, 'did not wait for the network');
  assert.ok(turns > 3, `other work went on (${turns})`);
  assert.equal(by(w)['claude-code'].tokens30, 2e7);
  assert.deepEqual(w, again);
  await until('snapshot', () => got.length);
  assert.equal(got.at(-1).items.find((i) => i.kind === 'claude-code').tokens.output, 690 * 1000);
  c.engine.stop();
  for (const give of hanging) give(new Error('offline')); // else its timeout keeps the process alive
});

test('refreshing and welcoming at the same time keep the sums right', async (t) => {
  const { dir, write, append } = sandbox(t);
  write(`${P}a.jsonl`, [line('0', T)]);
  const c = engineOn(dir, settingsWith(), { time: T });
  for (let i = 1; i < 15; i += 1) {
    append(`${P}a.jsonl`, [line(String(i), T)]);
    c.time += 61000;
    await Promise.all([c.engine.refresh(), c.engine.welcome(), c.engine.test('claude-code'), c.engine.refresh({ force: true })]);
  }
  await c.engine.refresh();
  assert.equal(by(await c.engine.welcome())['claude-code'].tokens30, 15e6);
  assert.equal(c.engine.last().items.find((x) => x.kind === 'claude-code').tokens.output, 15e6);
});

test('without budgets nothing is over, and totals have no share', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('a', T, 1e8)]);
  const c = engineOn(dir, settingsWith({ provider: { budget: null } }, ['claude-code']), { time: T });
  const s = await c.engine.refresh();
  assert.deepEqual([s.items[0].status, s.items[0].message, s.items[0].pct, s.items[0].budget, s.items[0].left, s.items[0].tokensLeft], ['ok', '', null, null, null, null]);
  assert.deepEqual([s.totals.budget, s.totals.left, s.totals.pct], [null, null, null]);
  assert.equal(s.totals.spent, 2000);
});

test('with a subscription the amount is an equivalent: no budget, never over it; the plan limit still counts', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('a', T, 1e8)]); // $2000
  const plan = { name: 'Max', price: 100 };
  const c = engineOn(dir, settingsWith({ provider: { budget: 10, plan } }, ['claude-code']), { time: T });
  let { items: [i], totals } = await c.engine.refresh();
  assert.deepEqual([i.status, i.pct, i.budget, i.left, i.forecast, i.spent, i.plan], ['ok', null, null, null, null, 2000, plan]);
  assert.deepEqual([totals.budget, totals.left, totals.pct], [null, null, null]);
  write('.edgemeter/claude-limits.json', JSON.stringify({ rate_limits: { five_hour: { used_percentage: 100, resets_at: (T + HOUR) / 1000 } } }));
  ({ items: [i] } = await c.engine.refresh());
  assert.deepEqual([i.status, i.pct, i.message], ['over', 100, 'All of the 5h limit is used.']);
});

test('plan limits show up at once when the status line reports them, also in a new folder', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('a', T)]);
  const c = engineOn(dir, settingsWith({ provider: { ringSource: 'plan', budget: null } }, ['claude-code']), { time: T });
  const got = [];
  c.engine.start((s) => got.push(s.items[0].pct));
  t.after(() => c.engine.stop());
  await until('first snapshot', () => got.length);
  assert.equal(got.at(-1), null);
  const limits = (pct) => write('.edgemeter/claude-limits.json', JSON.stringify({ rate_limits: { five_hour: { used_percentage: pct, resets_at: (T + HOUR) / 1000 } } }));
  mkdirSync(path.join(dir, '.edgemeter'));
  await c.engine.limitsChanged(); // just connected
  assert.equal(by(await c.engine.welcome())['claude-code'].hasLimits, false);
  limits(12);
  await until('12 %', () => got.at(-1) === 12);
  assert.equal(by(await c.engine.welcome())['claude-code'].hasLimits, true);
  limits(34);
  await until('34 %', () => got.at(-1) === 34);
  rmSync(path.join(dir, '.edgemeter/claude-limits.json'));
  await c.engine.limitsChanged(); // disconnected
  assert.equal(got.at(-1), null);
});

test('a stored key that cannot be read is named as the reason', async (t) => {
  const { dir } = sandbox(t);
  const why = Object.assign(new Error('The saved key cannot be read.'), { code: 'secret' });
  const c = engineOn(dir, settingsWith({}, ['openai-api']), { time: T, fetch: offline, getSecret: () => { throw why; } });
  const [i] = (await c.engine.refresh()).items;
  assert.deepEqual([i.status, i.message], ['setup', 'The saved key cannot be read.']);
});

test('history: insights and recap through the engine, kept when the logs are gone, and deleted on request', async (t) => {
  const { dir, write } = sandbox(t);
  const historyDir = path.join(dir, 'data', 'history');
  const log = write(`${P}a.jsonl`, [line('a', T, 1e6)]); // $20
  const settings = settingsWith({}, ['claude-code']);
  let c = engineOn(dir, settings, { time: T, historyDir });
  const week = await c.engine.insights({ range: 'week', providerId: null }); // asked before anything was read
  assert.equal(Math.round(week.totals.spent * 100), 2000);
  const recap = await c.engine.recap('day', { at: T });
  assert.match(recap.text, /20\.00/);
  c.time += HOUR; // the quarter of an hour is over: it is written
  await c.engine.refresh();
  c.engine.stop();
  await until('history file', () => existsSync(historyDir) && readdirSync(historyDir).some((f) => f.endsWith('.json.gz')));

  rmSync(log);
  c = engineOn(dir, settings, { time: T + 2 * HOUR, historyDir });
  assert.equal((await c.engine.refresh()).items[0].spent, 0);
  assert.equal(Math.round((await c.engine.insights({ range: 'week' })).totals.spent * 100), 2000);
  assert.equal((await c.engine.clearHistory()).ok, true);
  assert.equal((await c.engine.insights({ range: 'week' })).totals.spent, 0);
  assert.equal(readdirSync(historyDir).some((f) => f.endsWith('.json.gz')), false);
  c.engine.stop();
});

test('an overridden model also tells its standard price', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [line('a', T, 1000)]);
  const c = engineOn(dir, settingsWith({ rates: { 'made-up': { input: 1, output: 2 } } }, ['claude-code']), { time: T });
  let { rates } = await c.engine.refresh();
  const used = rates.find((r) => !r.overridden);
  assert.equal('standard' in used, false);
  assert.equal(rates.find((r) => r.overridden).standard, null);
  c.settings.rates = { [used.model]: { input: 99 } };
  ({ rates } = await c.engine.refresh());
  const changed = rates.find((r) => r.model === used.model);
  assert.equal(changed.input, 99);
  const { input, output, cacheRead, cacheWrite } = used;
  assert.deepEqual(changed.standard, { input, output, cacheRead, cacheWrite });
});
