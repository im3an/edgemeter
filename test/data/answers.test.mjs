// What the coding tools can ask EdgeMeter (src/mcp/server-answers.js): the data for it, and the sentences made of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { utimesSync } from 'node:fs';
import path from 'node:path';
import { answerText } from '../../src/mcp/server-answers.js';
import { claudeLine, engineOn, sandbox, settingsWith } from './helpers.mjs';

const T = new Date(2026, 11, 20, 14, 30).getTime();
const DAY = 86400_000;

test('usage by model for any period, whatever is on show', async (t) => {
  const { dir, write } = sandbox(t);
  write('.claude/projects/-p/a.jsonl', [
    claudeLine({ ts: T, usage: { output_tokens: 1e6 } }), claudeLine({ ts: T - 3 * DAY, usage: { output_tokens: 1e6 } }),
    claudeLine({ ts: T - 3 * DAY, model: 'claude-haiku-5-5', usage: { input_tokens: 1e6 } }), claudeLine({ ts: T, model: 'claude-unknown-9', usage: { input_tokens: 5 } }),
  ]);
  const c = engineOn(dir, settingsWith({ period: 'today', currency: 'USD' }, ['claude-code', 'higgsfield']), { time: T, getCredits: () => null });
  assert.deepEqual(c.engine.answer('budget'), { snapshot: null });
  await c.engine.refresh();
  const shown = JSON.stringify(c.engine.last());
  const of = (period) => {
    const a = c.engine.answer('usage', { period });
    assert.deepEqual(a.tools.map((x) => x.kind), ['claude-code']);
    return Object.fromEntries(a.tools[0].models.map((m) => [m.model, [m.tokens, m.priced ? m.spent : null]]));
  };
  assert.deepEqual(of('today'), { 'claude-opus-5-6': [1e6, 20], 'claude-unknown-9': [5, null] });
  assert.deepEqual(of('7d'), { 'claude-opus-5-6': [2e6, 40], 'claude-haiku-5-5': [1e6, 5], 'claude-unknown-9': [5, null] });
  assert.equal(JSON.stringify(c.engine.last()), shown, 'the snapshot stays as it is');
  assert.match(answerText('usage', { period: '7d' }, c.engine.answer('usage', { period: '7d' }), T), /2M tokens[\s\S]*price not known/);
  c.settings = { ...c.settings, mode: 'demo' };
  await c.engine.refresh();
  assert.match(answerText('usage', { period: '7d' }, c.engine.answer('usage', { period: '7d' }), T), /demo data/);
  assert.equal(c.engine.answer('something else'), null);
});

test('prices with the rates of the user, and when a limit was measured', async (t) => {
  const { dir, write } = sandbox(t);
  write('.claude/projects/-p/a.jsonl', [claudeLine({ ts: T, usage: { output_tokens: 1 } })]);
  const file = write('.edgemeter/claude-limits.json', JSON.stringify({ rate_limits: { five_hour: { used_percentage: 20, resets_at: (T + 3600_000) / 1000 } } }));
  utimesSync(file, T / 1000 - 600, T / 1000 - 600);
  const c = engineOn(dir, settingsWith({ rates: { 'claude-haiku-5-5': { input: 0.5 } } }, ['claude-code']), { time: T, cacheDir: path.join(dir, 'cache') });
  await c.engine.refresh();
  const a = c.engine.answer('cheaper_models', { model: 'claude-opus-5-6' });
  assert.deepEqual([a.id, a.asOf], ['claude-opus-5-6', '2026-12-01']);
  const by = (id) => a.prices.find((p) => p.id === id);
  assert.deepEqual(by('claude-haiku-5-5'), { id: 'claude-haiku-5-5', input: 0.5, output: 5, above: { k: 100, input: 0.5, output: 25 }, own: true });
  assert.deepEqual(by('claude-sonnet-4-5'), { id: 'claude-sonnet-4-5', input: 3, output: 15, above: null, own: false });
  assert.equal(c.engine.answer('cheaper_models', { model: 'nobody-knows' }).id, null);
  assert.match(answerText('cheaper_models', { model: 'claude-haiku-5-5' }, c.engine.answer('cheaper_models', { model: 'claude-haiku-5-5' }), T), /claude-haiku-5-5: .*rate set by the user/);

  const [w] = c.engine.answer('budget').snapshot.items[0].windows;
  assert.equal(w.at, T - 600_000);
  assert.ok(!('at' in c.engine.last().items[0].windows[0]));
  assert.match(answerText('budget', {}, c.engine.answer('budget'), T), /Claude Code/);
});
