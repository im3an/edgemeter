import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { engineOn, near, sandbox, settingsWith } from './helpers.mjs';

const T = new Date(2026, 11, 20, 14, 30).getTime();
const HOUR = 3600000;
const DIR = '.codex/sessions/2026/12/20/';
const only = (o = {}) => settingsWith({ period: 'today', ...o }, ['codex']);
const usage = (input, cached = 0, output = 0, write = 0) => ({
  input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: write, output_tokens: output, reasoning_output_tokens: Math.floor(output / 2), total_tokens: input + output,
});
const at = (ts, type, payload) => ({ timestamp: new Date(ts).toISOString(), type, payload });
const meta = (ts, id, extra) => at(ts, 'session_meta', { id, session_id: id, ...extra });
const turn = (ts, model = 'gpt-5.5') => at(ts, 'turn_context', { model, cwd: '/x' });
const count = (ts, total, last, rate_limits = null) => at(ts, 'event_msg', { type: 'token_count', info: total && { total_token_usage: total, last_token_usage: last, model_context_window: 400000 }, rate_limits });
const record = (ts, thread, response, u, model) => at(ts, 'token_usage_record', { thread_id: thread, turn_id: 't', session_id: thread, root_turn_id: 't', response_id: response, ...(model ? { model } : {}), usage: u, turn_token_usage: u, thread_token_usage: u });
const run = async (dir, settings = only(), o = {}) => (await engineOn(dir, settings, { time: T, ...o }).engine.refresh()).items[0];

test('running totals: differences, repeats, cached input, model changes', async (t) => {
  const { dir, write } = sandbox(t);
  const t0 = T - HOUR;
  write(`${DIR}rollout-a.jsonl`, [
    meta(t0, 'a'), turn(t0 + 1000), count(t0 + 1500, null, null),
    count(t0 + 5000, usage(100000, 0, 10000), usage(100000, 0, 10000)),
    count(t0 + 5100, usage(100000, 0, 10000), usage(100000, 0, 10000)),
    count(t0 + 9000, usage(250000, 100000, 20000), usage(150000, 100000, 10000)),
    turn(t0 + 10000, 'gpt-5.5-mini'),
    count(t0 + 15000, usage(350000, 100000, 30000), usage(100000, 0, 10000)),
  ]);
  const i = await run(dir);
  assert.deepEqual(i.tokens, { input: 250000, output: 30000, cacheRead: 100000, cacheWrite: 0, total: 380000 });
  const big = (0.15 * 5 + 0.1 * 0.5 + 0.02 * 30);
  const mini = 0.1 * 1 + 0.01 * 4;
  assert.ok(near(i.spent, big + mini));
  assert.equal(i.title, 'GPT-5.5');
  assert.equal(i.breakdown.length, 2);
});

test('counter resets and totals carried over from an earlier file', async (t) => {
  const { dir, write } = sandbox(t);
  const t0 = T - HOUR;
  write(`${DIR}rollout-a.jsonl`, [
    meta(t0, 'a'), turn(t0),
    count(t0 + 5000, usage(900000, 0, 90000), usage(1000, 0, 100)), // resumed: only the last answer is ours
    count(t0 + 6000, { ...usage(0), total_tokens: 400000 }, { ...usage(0), total_tokens: 1 }), // context overflow resets the total
    count(t0 + 9000, usage(2000, 0, 200), usage(2000, 0, 200)),
    count(t0 + 12000, usage(500, 0, 50), usage(500, 0, 50)),
  ]);
  const i = await run(dir);
  assert.equal(i.tokens.input, 3500);
  assert.equal(i.tokens.output, 350);
});

test('long-context tier per request', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${DIR}rollout-a.jsonl`, [meta(T, 'a'), turn(T), count(T, usage(300000, 200000, 1000), usage(300000, 200000, 1000)), count(T, usage(400000, 200000, 1000), usage(100000, 0, 0))]);
  assert.ok(near((await run(dir)).spent, 0.1 * 10 + 0.2 * 1 + 0.001 * 45 + 0.1 * 5));
});

test('usage records replace running totals and are unique by response', async (t) => {
  const { dir, write } = sandbox(t);
  const u = usage(100000, 60000, 1000, 20000);
  write(`${DIR}rollout-a.jsonl`, [
    meta(T - HOUR, 'a'), turn(T - HOUR), record(T - HOUR + 5000, 'a', 'r1', u, 'gpt-5.5'), count(T - HOUR + 5001, u, u),
    record(T - HOUR + 9000, 'a', 'r2', u), count(T - HOUR + 9001, usage(200000, 120000, 2000, 40000), u),
    at(T - HOUR + 9500, 'event_msg', { type: 'raw_response_completed', response_id: 'g1', guardian: { parent_turn_id: 't', model: 'gpt-5.5-mini' }, token_usage: usage(1000) }),
  ]);
  // a fork with the parent's records copied into it
  write(`${DIR}rollout-b.jsonl`, [
    meta(T - 1000, 'b', { forked_from_id: 'a' }), meta(T - 1000, 'a'), record(T - 999, 'a', 'r1', u), record(T - 999, 'a', 'r2', u), turn(T - 998), record(T, 'b', 'r3', u),
  ]);
  const i = await run(dir);
  assert.deepEqual(i.tokens, { input: 61000, output: 3000, cacheRead: 180000, cacheWrite: 60000, total: 304000 });
});

test('older forks: copied totals are the starting point, not usage', async (t) => {
  const { dir, write } = sandbox(t);
  const history = (t0, step) => [
    turn(t0 + step), count(t0 + 2 * step, usage(1000, 0, 100), usage(1000, 0, 100)), count(t0 + 3 * step, usage(3000, 0, 300), usage(2000, 0, 200)),
  ];
  write(`${DIR}rollout-a.jsonl`, [meta(T - HOUR, 'a'), ...history(T - HOUR, 5000)]);
  for (const [name, extra] of [['b', { forked_from_id: 'a' }], ['c', {}]]) {
    write(`${DIR}rollout-${name}.jsonl`, [meta(T - 60000, name, extra), meta(T - 60000, 'a'), ...history(T - 60000, 2), turn(T - 59990), count(T - 50000, usage(3500, 0, 350), usage(500, 0, 50))]);
  }
  const i = await run(dir);
  assert.equal(i.tokens.input, 4000);
  assert.equal(i.tokens.output, 400);
});

test('appending, archiving and compressing keep the count', async (t) => {
  const { dir, write, append } = sandbox(t);
  const lines = [meta(T - HOUR, 'a'), turn(T - HOUR), count(T - HOUR + 5000, usage(1000), usage(1000))];
  const file = write(`${DIR}rollout-a.jsonl`, lines);
  const c = engineOn(dir, only(), { time: T });
  const input = async () => (await c.engine.refresh()).items[0].tokens.input;
  assert.equal(await input(), 1000);
  lines.push(count(T - HOUR + 9000, usage(1500), usage(500)));
  append(`${DIR}rollout-a.jsonl`, [lines.at(-1)]);
  assert.equal(await input(), 1500);
  mkdirSync(path.join(dir, '.codex/archived_sessions'));
  const moved = path.join(dir, '.codex/archived_sessions/rollout-a.jsonl');
  renameSync(file, moved);
  assert.equal(await input(), 1500);
  if (zlib.zstdCompressSync) {
    write('.codex/archived_sessions/rollout-a.jsonl.zst', zlib.zstdCompressSync(Buffer.from(lines.map((l) => `${JSON.stringify(l)}\n`).join(''))));
    assert.equal(await input(), 1500);
    rmSync(moved);
    assert.equal(await input(), 1500);
    assert.equal((await run(dir)).tokens.input, 1500);
  }
});

test('plan limits: newest report, passed windows dropped', async (t) => {
  const { dir, write } = sandbox(t);
  const sec = (ms) => Math.round(ms / 1000);
  const limits = (p, s, extra) => ({ limit_id: 'codex', primary: p, secondary: s, ...extra });
  write(`${DIR}rollout-a.jsonl`, [meta(T - 5 * HOUR, 'a'), count(T - 5 * HOUR, null, null, limits({ used_percent: 90, window_minutes: 300, resets_at: sec(T + HOUR) }, null))]);
  write(`${DIR}rollout-b.jsonl`, [
    meta(T - HOUR, 'b'),
    count(T - HOUR, null, null, limits({ used_percent: 12.5, window_minutes: 300, resets_at: sec(T + HOUR) }, { used_percent: 40, window_minutes: 10080, resets_in_seconds: 7200 })),
    count(T - HOUR, null, null, limits({ used_percent: 99, window_minutes: 60, resets_at: sec(T - 60000) }, { used_percent: 7, window_minutes: 1440, resets_at: sec(T + HOUR) }, { limit_id: 'spark', limit_name: 'Spark' })),
  ]);
  let i = await run(dir, only({ provider: { ringSource: 'plan' } }));
  assert.deepEqual(i.windows, [
    { label: '5h', pct: 12.5, resetsAt: sec(T + HOUR) * 1000 }, { label: 'Week', pct: 40, resetsAt: T + HOUR }, { label: 'Spark 1d', pct: 7, resetsAt: sec(T + HOUR) * 1000 },
  ].map((w) => ({ ...w, runsOutAt: null, pace: null })));
  assert.equal(i.pct, 40);
  assert.equal(i.status, 'ok');
  i = await run(dir, only({ provider: { ringSource: 'budget' } }));
  assert.equal(i.pct, 0);
  assert.equal(i.status, 'empty');
});

test('CODEX_HOME; no Codex at all', async (t) => {
  const { dir, write } = sandbox(t);
  write('elsewhere/sessions/rollout-a.jsonl', [meta(T, 'a'), turn(T), count(T, usage(7), usage(7))]);
  assert.equal((await run(dir, only(), { env: { CODEX_HOME: path.join(dir, 'elsewhere') } })).tokens.input, 7);
  const i = await run(dir);
  assert.equal(i.status, 'setup');
  assert.equal(i.pct, null);
});
