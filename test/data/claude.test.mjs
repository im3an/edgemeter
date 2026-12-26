import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, truncateSync, utimesSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { claudeLine, engineOn, near, sandbox, settingsWith } from './helpers.mjs';

const T = new Date(2026, 11, 20, 14, 30).getTime();
const P = '.claude/projects/-proj/';
const HOUR = 3600000;
const only = (o = {}) => settingsWith({ period: 'today', ...o }, ['claude-code']);
const item = (s) => s.items[0];

test('streamed copies of a message count once, with the final usage', async (t) => {
  const { dir, write } = sandbox(t);
  const mk = (out, extra) => claudeLine({ id: 'm1', req: 'r1', ts: T - HOUR, usage: { input_tokens: 1e6, output_tokens: out, ...extra } });
  write(`${P}a.jsonl`, [{ type: 'user', message: { usage: 1 } }, mk(3), mk(50), mk(1e6), claudeLine({ id: 'm1', req: 'r2', ts: T - HOUR, usage: { output_tokens: 1e6 } })]);
  const s = await engineOn(dir, only(), { time: T }).engine.refresh();
  assert.ok(near(item(s).spent, 4 + 20 + 20));
  assert.equal(item(s).tokens.total, 3e6);
  assert.equal(item(s).title, 'Claude Opus 5.6');
  assert.equal(item(s).estimated, true);
});

test('forked sessions and subagents: copies in other files count once', async (t) => {
  const { dir, write } = sandbox(t);
  const a = claudeLine({ id: 'm1', ts: T - HOUR, usage: { output_tokens: 1e6 } });
  const partial = claudeLine({ id: 'm1', ts: T - HOUR, usage: { output_tokens: 10 } });
  write(`${P}a.jsonl`, [a]);
  write(`${P}b.jsonl`, [partial, claudeLine({ id: 'm2', ts: T - HOUR, usage: { output_tokens: 1e6 } })]);
  write(`${P}a/subagents/agent-1.jsonl`, [claudeLine({ id: 'm3', ts: T - HOUR, usage: { output_tokens: 1e6 } })]);
  write('.config/claude/projects/x/c.jsonl', [a]);
  const s = await engineOn(dir, only(), { time: T }).engine.refresh();
  assert.ok(near(item(s).spent, 60));
});

test('cache writes of 5 minutes and 1 hour, fast mode, US inference, searches, advisor, synthetic', async (t) => {
  const { dir, write } = sandbox(t);
  const one = async (usage, model) => {
    write(`${P}a.jsonl`, [claudeLine({ id: 'x', model, ts: T - HOUR, usage })]);
    return item(await engineOn(dir, only(), { time: T }).engine.refresh());
  };
  const split = await one({ cache_creation_input_tokens: 3e6, cache_creation: { ephemeral_5m_input_tokens: 1e6, ephemeral_1h_input_tokens: 2e6 } });
  assert.ok(near(split.spent, 5 + 16));
  assert.equal(split.tokens.cacheWrite, 3e6);
  assert.ok(near((await one({ cache_creation_input_tokens: 1e6 })).spent, 5));
  assert.ok(near((await one({ output_tokens: 1e6, speed: 'fast', inference_geo: 'us' }, 'claude-fable-5-2')).spent, 110));
  assert.ok(near((await one({ output_tokens: 1, server_tool_use: { web_search_requests: 5 } })).spent, 0.05 + 20e-6));
  const advised = await one({
    output_tokens: 1e6,
    iterations: [{ type: 'message', output_tokens: 1e6 }, { type: 'advisor_message', model: 'claude-fable-5-2', output_tokens: 1e6 }, { type: 'compaction', input_tokens: 1e6 }],
  });
  assert.ok(near(advised.spent, 20 + 50 + 4));
  assert.equal(advised.breakdown.length, 2);
  assert.equal(advised.title, 'Claude Fable 5.2');
  assert.equal((await one({ output_tokens: 1e6 }, '<synthetic>')).status, 'empty');
});

test('a long-context tier looks at each prompt, not at the sum', async (t) => {
  const { dir, write } = sandbox(t);
  const big = { input_tokens: 60000, cache_read_input_tokens: 60000 };
  write(`${P}a.jsonl`, [claudeLine({ id: 'x', model: 'claude-haiku-5-5', ts: T, usage: big })]);
  assert.ok(near(item(await engineOn(dir, only(), { time: T }).engine.refresh()).spent, 0.06 * 5 + 0.06 * 0.5));
  const loop = { ...big, iterations: [{ type: 'message', input_tokens: 60000 }, { type: 'message', cache_read_input_tokens: 60000 }] };
  write(`${P}a.jsonl`, [claudeLine({ id: 'x', model: 'claude-haiku-5-5', ts: T, usage: loop })]);
  assert.ok(near(item(await engineOn(dir, only(), { time: T }).engine.refresh()).spent, 0.06 * 1 + 0.06 * 0.1));
});

test('appended lines are read incrementally, half-written ones when they are complete', async (t) => {
  const { dir, write, append } = sandbox(t);
  const line = (id) => `${JSON.stringify(claudeLine({ id, ts: T, usage: { output_tokens: 1e6 } }))}\n`;
  write(`${P}a.jsonl`, `${line('1')}{"type":"assistant","message":{"usage":broken\n${line('2')}`);
  const c = engineOn(dir, only(), { time: T });
  assert.ok(near(item(await c.engine.refresh()).spent, 40));
  const next = `${line('3').slice(0, -1)}`;
  append(`${P}a.jsonl`, next.slice(0, 100));
  assert.ok(near(item(await c.engine.refresh()).spent, 40));
  append(`${P}a.jsonl`, next.slice(100));
  assert.ok(near(item(await c.engine.refresh()).spent, 40));
  append(`${P}a.jsonl`, `\n${line('4')}`);
  assert.ok(near(item(await c.engine.refresh()).spent, 80));
});

test('truncated, rewritten and deleted files', async (t) => {
  const { dir, write } = sandbox(t);
  const mk = (ids) => ids.map((id) => claudeLine({ id, ts: T, usage: { output_tokens: 1e6 } }));
  const file = write(`${P}a.jsonl`, mk(['1', '2', '3']));
  const c = engineOn(dir, only(), { time: T });
  assert.ok(near(item(await c.engine.refresh()).spent, 60));
  truncateSync(file, 0);
  write(`${P}a.jsonl`, mk(['4']));
  assert.ok(near(item(await c.engine.refresh()).spent, 20));
  write(`${P}a.jsonl`, mk(['5', '6', '7', '8'])); // longer than before, but not an append
  assert.ok(near(item(await c.engine.refresh()).spent, 80));
  rmSync(file); // what was used stays used
  assert.ok(near(item(await c.engine.refresh()).spent, 80));
  c.time += 60 * 24 * HOUR;
  assert.equal(item(await c.engine.refresh()).status, 'empty');
});

test('periods: only what belongs to them; old files are not even opened', async (t) => {
  const { dir, write } = sandbox(t);
  const day = 24 * HOUR;
  const at = (ts, id) => claudeLine({ id, ts, usage: { output_tokens: 1e6 } });
  const midnight = new Date(2026, 11, 20).getTime();
  write(`${P}a.jsonl`, [at(midnight, 'a'), at(midnight - 1, 'b'), at(midnight - 6 * day, 'c'), at(midnight - 6 * day - 1, 'd'), at(midnight - 29 * day, 'e'), at(midnight - 29 * day - 1, 'f')]);
  const old = write(`${P}old.jsonl`, [at(midnight, 'z')]);
  utimesSync(old, new Date(T - 60 * day), new Date(T - 60 * day));
  const c = engineOn(dir, only(), { time: T });
  const got = {};
  for (const period of ['today', '7d', '30d', 'month']) {
    c.settings = only({ period });
    const i = item(await c.engine.refresh());
    got[period] = Math.round(i.spent / 20);
    assert.ok(near(i.history.reduce((x, h) => x + h.spent, 0), i.spent));
    assert.equal(i.history.length, { today: 24, '7d': 7, '30d': 30, month: 20 }[period]);
  }
  assert.deepEqual(got, { today: 1, '7d': 3, '30d': 5, month: 4 });
});

test('unknown models are shown, not priced', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [claudeLine({ ts: T, model: 'claude-opus-9', usage: { output_tokens: 1000 } })]);
  const c = engineOn(dir, only(), { time: T });
  let i = item(await c.engine.refresh());
  assert.equal(i.pct, null);
  assert.equal(i.left, null);
  assert.equal(i.tokens.total, 1000);
  assert.equal(i.breakdown[0].priced, false);
  assert.match(i.message, /claude-opus-9/);
  assert.deepEqual(c.engine.last().rates[0], { model: 'claude-opus-9', title: 'Claude Opus 9', input: null, output: null, cacheRead: null, cacheWrite: null, overridden: false, known: false });
  c.settings = only({ rates: { 'claude-opus-9': { input: 1, output: 1000 } } });
  i = item(await c.engine.refresh());
  assert.ok(near(i.spent, 1));
  assert.equal(i.message, '');
  assert.equal(c.engine.last().rates[0].overridden, true);
});

test('missing tool, empty folder, custom config folder, folders linked twice', async (t) => {
  const { dir, write } = sandbox(t);
  let i = item(await engineOn(dir, only(), { time: T }).engine.refresh());
  assert.equal(i.status, 'setup');
  assert.match(i.message, /Claude Code/);
  mkdirSync(path.join(dir, '.claude/projects'), { recursive: true });
  i = item(await engineOn(dir, only(), { time: T }).engine.refresh());
  assert.equal(i.status, 'empty');
  assert.equal(i.pct, 0);
  write('work/projects/p/a.jsonl', [claudeLine({ ts: T, req: null, usage: { output_tokens: 1e6 } })]);
  mkdirSync(path.join(dir, '.config'));
  symlinkSync(path.join(dir, 'work'), path.join(dir, '.config/claude'));
  i = item(await engineOn(dir, only(), { time: T, env: { CLAUDE_CONFIG_DIR: path.join(dir, 'work') } }).engine.refresh());
  assert.ok(near(i.spent, 20));
});

test('plan limits from a saved statusLine input', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${P}a.jsonl`, [claudeLine({ ts: T, usage: { output_tokens: 100000 } })]);
  const sec = (ms) => Math.round(ms / 1000);
  const limits = { rate_limits: { five_hour: { used_percentage: 85.5, resets_at: sec(T + HOUR) }, seven_day: { used_percentage: 99, resets_at: sec(T - HOUR) } } };
  write('.edgemeter/claude-limits.json', JSON.stringify(limits));
  const c = engineOn(dir, only({ provider: { ringSource: 'plan' } }), { time: T });
  let i = item(await c.engine.refresh());
  assert.deepEqual(i.windows, [{ label: '5h', pct: 85.5, resetsAt: sec(T + HOUR) * 1000, runsOutAt: null, pace: null }]);
  assert.equal(i.pct, 85.5);
  assert.equal(i.status, 'warn');
  assert.match(i.message, /86% of the 5h limit/);
  writeFileSync(path.join(dir, '.edgemeter/claude-limits.json'), '{"rate_li'); // caught while being written
  assert.equal(item(await c.engine.refresh()).windows.length, 1);
  c.time += 2 * HOUR; // the window is over; a plan has no budget to fall back to
  i = item(await c.engine.refresh());
  assert.equal(i.windows.length, 0);
  assert.deepEqual([i.pct, i.budget, i.left, i.flat, i.plan, i.status], [null, null, null, true, null, 'ok']);
});
