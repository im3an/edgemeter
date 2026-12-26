import test from 'node:test';
import assert from 'node:assert/strict';
import { engineOn, near, sandbox, settingsWith } from './helpers.mjs';

const T = new Date(2026, 11, 20, 14, 30).getTime();
const only = () => settingsWith({ period: 'today' }, ['gemini-cli']);
const C = '.gemini/tmp/proj/chats/';
const msg = (id, tokens, model = 'gemini-3.8-flash') => ({ id, timestamp: new Date(T).toISOString(), type: 'gemini', content: '', model, tokens });
const tok = (input, cached, output, thoughts = 0, tool = 0) => ({ input, output, cached, thoughts, tool, total: input + output + thoughts + tool });

test('jsonl recordings: repeated messages, $set, rewinds, subagents, legacy json', async (t) => {
  const { dir, write } = sandbox(t);
  const head = { sessionId: 's', projectHash: 'p', startTime: new Date(T).toISOString() };
  write(`${C}session-2026-12-20T14-00-aaaa.jsonl`, [
    head, { id: 'u', type: 'user', timestamp: new Date(T).toISOString(), content: 'hi' },
    msg('1', null), msg('1', tok(1000, 400, 50, 30, 20)), msg('1', tok(1000, 400, 50, 30, 20)),
    { $rewindTo: '1' }, { $set: { messages: [msg('1', tok(1000, 400, 50, 30, 20)), msg('2', tok(100, 0, 0))] } },
  ]);
  write(`${C}parent/sub.jsonl`, [head, msg('3', tok(10, 0, 0))]);
  write(`${C}session-old.json`, JSON.stringify({ ...head, messages: [msg('2', tok(100, 0, 0)), msg('4', tok(5, 0, 0))] }, null, 2));
  write('.gemini/tmp/proj/logs.json', JSON.stringify([msg('9', tok(1e6, 0, 0))]));
  const i = (await engineOn(dir, only(), { time: T }).engine.refresh()).items[0];
  assert.deepEqual(i.tokens, { input: 600 + 20 + 100 + 10 + 5, output: 80, cacheRead: 400, cacheWrite: 0, total: 1215 });
  assert.ok(near(i.spent, (735 * 1 + 80 * 4 + 400 * 0.1) / 1e6));
});

test('a json file caught while being rewritten keeps the last state', async (t) => {
  const { dir, write } = sandbox(t);
  const doc = (n) => JSON.stringify({ sessionId: 's', messages: Array.from({ length: n }, (_, k) => msg(`m${k}`, tok(100, 0, 0))) });
  write(`${C}session-a.json`, doc(2));
  const c = engineOn(dir, only(), { time: T });
  const input = async () => (await c.engine.refresh()).items[0].tokens.input;
  assert.equal(await input(), 200);
  write(`${C}session-a.json`, doc(3).slice(0, 150));
  assert.equal(await input(), 200);
  write(`${C}session-a.json`, doc(3));
  assert.equal(await input(), 300);
});

test('prompts above 200k tokens', async (t) => {
  const { dir, write } = sandbox(t);
  write(`${C}session-a.jsonl`, [msg('1', tok(300000, 100000, 1000), 'gemini-2.5-pro')]);
  const i = (await engineOn(dir, only(), { time: T }).engine.refresh()).items[0];
  assert.ok(near(i.spent, 0.2 * 2.5 + 0.1 * 0.25 + 0.001 * 15));
});
