import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeLine, engineOn, sandbox, settingsWith } from './helpers.mjs';

const T = new Date(2026, 11, 20, 14, 30).getTime();
const ON = {
  status: { state: 'on', message: '', host: 'higgsfield.ai' },
  view: { credits: { left: 600, of: 3000, plan: 'ultra', asOf: T }, making: [{ id: 'm1' }], results: [{ id: 'r1' }] },
};

test('a ring with credits changes no other number, and nobody else asks about it', async (t) => {
  const { dir, write } = sandbox(t);
  write('.claude/projects/-p/a.jsonl', [claudeLine({ ts: T, usage: { output_tokens: 1e6 } })]);
  let part = ON;
  const options = { time: T, getCredits: () => part, getSecret: () => assert.fail('it has no key') };
  const plain = engineOn(dir, settingsWith({ period: 'today' }, ['claude-code']), { ...options, historyDir: `${dir}/history-a` });
  const c = engineOn(dir, settingsWith({ period: 'today' }, ['claude-code', 'higgsfield']), { ...options, historyDir: `${dir}/history-b` });
  const before = await plain.engine.refresh();
  let s = await c.engine.refresh();
  assert.deepEqual(s.totals, before.totals);
  assert.deepEqual(s.rates, before.rates);
  let i = s.items.find((x) => x.kind === 'higgsfield');
  assert.deepEqual([i.spent, i.estimated, i.budget, i.left, i.pct, i.status, i.tokens.total], [null, false, null, null, 80, 'warn', 0]);
  assert.deepEqual([i.credits, i.making, i.results], [ON.view.credits, ON.view.making, ON.view.results]);
  assert.match(i.message, /80% of the credits/);

  // History, heatmaps and recaps
  const query = { range: 'week', providerId: null };
  assert.deepEqual(await c.engine.insights(query), await plain.engine.insights(query));
  assert.deepEqual(await c.engine.recap('day'), await plain.engine.recap('day'));
  await c.engine.insights({ range: 'week', providerId: 'higgsfield' });
  assert.ok(!(await c.engine.welcome()).tools.some((x) => x.kind === 'higgsfield'));

  // Its states, and a change that comes from outside
  const seen = [];
  c.engine.start((x) => seen.push(x));
  t.after(() => c.engine.stop());
  await new Promise((r) => { setTimeout(r, 50); });
  const cases = [
    [null, 'setup', /Sign in/], [{ status: { state: 'connecting' } }, 'setup', /browser/],
    [{ status: { state: 'broken', message: 'Sign in again.' }, view: ON.view }, 'error', /again/], [{ status: { state: 'on' }, view: {} }, 'empty', /Asking/],
    [{ status: { state: 'on' }, view: { credits: { left: 0, of: null } } }, 'over', /All credits/], [{ status: { state: 'on' }, view: { credits: { left: 7, of: null } } }, 'ok', /^$/],
  ];
  for (const [next, status, message] of cases) {
    part = next;
    c.engine.changed();
    s = seen.at(-1);
    i = s.items.find((x) => x.kind === 'higgsfield');
    assert.equal(i.status, status);
    assert.match(i.message, message);
    assert.equal(i.pct, null);
    assert.deepEqual(s.totals, before.totals);
  }
  const count = seen.length;
  c.engine.changed();
  assert.equal(seen.length, count, 'no news, no snapshot');
  assert.match((await c.engine.test('higgsfield')).message, /^Works: 7 credits left/);
  part = null;
  assert.equal((await c.engine.test('higgsfield')).ok, false);
});

test('manual mode and a rail of nothing but credits', async (t) => {
  const { dir } = sandbox(t);
  const c = engineOn(dir, settingsWith({ mode: 'manual' }, ['higgsfield']), { time: T, getCredits: () => ON });
  let s = await c.engine.refresh();
  assert.equal(s.items[0].credits.left, 600);
  c.settings = settingsWith({}, ['higgsfield']);
  s = await c.engine.refresh();
  assert.deepEqual([s.items.length, s.totals.spent, s.totals.budget, s.totals.pct, s.totals.tokens], [1, 0, null, null, 0]);
});
