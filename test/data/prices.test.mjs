import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { compactFromLiteLLM, costOf, createPrices, saneUpdate } from '../../src/data/prices.js';
import { modelTitle } from '../../src/data/titles.js';
import { PRICES, near, offline, response, sandbox } from './helpers.mjs';

const make = (o = {}) => createPrices({ fetch: offline, now: Date.now, log() {}, bundled: PRICES, ...o });
const bucket = (o) => ({ input: 0, output: 0, cacheRead: 0, write5m: 0, write1h: 0, searches: 0, above: false, fast: false, us: false, ...o });

test('the same model under its many names', () => {
  const p = make();
  const id = (m) => { const r = p.resolve(m); return r.price && r.id; };
  for (const m of ['claude-opus-5-6', 'claude-opus-5-6[1m]', 'Claude-Opus-5-6', 'anthropic/claude-opus-5.6', 'claude-opus-5-6-20261101',
    'claude-opus-5-6@20261101', 'us.anthropic.claude-opus-5-6-20261101-v1:0', 'claude-opus-5-6-latest', 'openrouter/anthropic/claude-opus-5.6:thinking',
    'global.anthropic.claude-opus-5-6-v1']) assert.equal(id(m), 'claude-opus-5-6', m);
  assert.equal(id('claude-sonnet-4-5-20250929'), 'claude-sonnet-4-5');
  assert.equal(id('openai/gpt-5.5-2026-04-23'), 'gpt-5.5');
  assert.equal(id('gpt-dated'), 'gpt-dated-2026-05-01');
  assert.equal(id('models/gemini-3.8-flash'), 'gemini-3.8-flash');
});

test('a different model is never priced as a relative', () => {
  const p = make();
  for (const m of ['claude-opus-5-7', 'claude-opus-5', 'claude-opus', 'gpt-5.5-pro', 'gpt-5', 'gpt-5.5-codex', 'gemini-3.8-flash-lite', 'gemini-3.8',
    'claude-opus-5-6-turbo', 'gpt-dated-2025-01-01x', 'gpt-5.5:free', 'unknown', '', '__proto__', 'constructor']) {
    assert.equal(p.resolve(m).price, null, m);
    assert.equal(p.effective(p.resolve(m).id), null, m);
  }
});

test('cost arithmetic: caches, tiers, factors, searches', () => {
  const p = make();
  const opus = p.effective('claude-opus-5-6');
  assert.ok(near(costOf(bucket({ input: 1e6, output: 1e6, cacheRead: 1e6, write5m: 1e6, write1h: 1e6, searches: 3 }), opus), 4 + 20 + 0.4 + 5 + 8 + 0.03));
  assert.ok(near(costOf(bucket({ input: 1e6, us: true }), opus), 4.4));
  assert.ok(near(costOf(bucket({ output: 1e6, fast: true, us: true }), p.effective('claude-fable-5-2')), 110));
  const haiku = p.effective('claude-haiku-5-5');
  assert.ok(near(costOf(bucket({ input: 1e6, output: 1e6, cacheRead: 1e6, write5m: 1e6, write1h: 1e6, above: true }), haiku), 5 + 25 + 0.5 + 6.25 + 10));
  // No separate cache prices: cached tokens cost what input costs.
  assert.ok(near(costOf(bucket({ cacheRead: 1e6, write5m: 1e6 }), p.effective('gpt-dated-2026-01-01')), 14));
});

test('user rates win, field by field, whatever spelling was used', () => {
  const p = make();
  const r = p.effective('claude-opus-5-6', { 'claude-opus-5-6[1m]': { input: 1 } });
  assert.equal(r.input, 1);
  assert.equal(r.output, 20);
  assert.ok(r.overridden.has('input') && r.known);
  assert.ok(near(costOf(bucket({ input: 1e6, fast: true, us: true }), r), 1));
  assert.equal(p.effective('claude-haiku-5-5', { 'claude-haiku-5-5': { input: 0 } }).above.input, 0);
  assert.equal(p.effective('claude-opus-5-6', { 'claude-opus-5-6': { cacheWrite: 10 } }).cacheWrite1h, 16);
  const own = p.effective('my-model', { 'my-model': { input: 2, output: 6 } });
  assert.deepEqual([own.input, own.output, own.cacheRead, own.cacheWrite, own.known], [2, 6, 2, 2, false]);
  assert.equal(p.effective('my-model', { 'my-model': { input: 2 } }), null);
});

test('compacting the LiteLLM table', () => {
  const t = compactFromLiteLLM({
    sample_spec: { mode: 'x' },
    'claude-x-1': {
      litellm_provider: 'anthropic', mode: 'chat', input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5,
      input_cost_per_token_above_200k_tokens: 6e-6, output_cost_per_token_above_200k_tokens: 2.25e-5, provider_specific_entry: { us: 1.1, fast: 6 },
    },
    'xai/grok-9': { litellm_provider: 'xai', mode: 'chat', input_cost_per_token: 2e-6, output_cost_per_token: 6e-6, cache_read_input_token_cost: 2e-7 },
    'azure/gpt-9': { litellm_provider: 'azure', mode: 'chat', input_cost_per_token: 2e-6, output_cost_per_token: 6e-6 },
    'gpt-9-image': { litellm_provider: 'openai', mode: 'image_generation', input_cost_per_token: 2e-6, output_cost_per_token: 6e-6 },
    broken: { litellm_provider: 'openai', mode: 'chat', input_cost_per_token: '2', output_cost_per_token: 6e-6 },
  }, '2026-12-26');
  assert.deepEqual(t.models, {
    'claude-x-1': { i: 3, o: 15, w: 3.75, h: 6, u: 1.1, f: 6, t: { k: 200, i: 6, o: 22.5 } },
    'grok-9': { i: 2, o: 6, r: 0.2 },
  });
});

test('the bundled table is complete and sane', () => {
  const t = JSON.parse(readFileSync(new URL('../../src/data/prices.json', import.meta.url)));
  assert.ok(saneUpdate(t, t));
  const p = createPrices({ fetch: offline, now: Date.now, log() {} });
  for (const m of ['claude-opus-5-6', 'claude-sonnet-5-5', 'gpt-6.3-astra', 'gemini-3.8-flash']) assert.ok(p.resolve(m).price, m);
});

test('daily refresh: used, cached, checked, survives bad data', async (t) => {
  const { dir } = sandbox(t);
  const raw = {};
  for (const [id, e] of Object.entries(PRICES.models)) {
    raw[id] = {
      litellm_provider: id.startsWith('claude') ? 'anthropic' : id.startsWith('gpt') ? 'openai' : 'gemini', mode: 'chat',
      input_cost_per_token: (id === 'gpt-5.5' ? 6 : e.i) / 1e6, output_cost_per_token: e.o / 1e6,
    };
  }
  let time = Date.parse('2026-12-26T10:00:00Z');
  let calls = 0;
  let body = raw;
  const fetch = async () => { calls += 1; return response(body); };
  const make2 = () => make({ cacheDir: dir, fetch, now: () => time });
  const p = make2();
  await p.refresh();
  await p.refresh();
  assert.equal(calls, 1);
  assert.equal(p.effective('gpt-5.5').input, 6);
  assert.equal(p.asOf(), '2026-12-26');
  const q = make2(); // a restart uses the cache
  await q.refresh();
  assert.equal(calls, 1);
  assert.equal(q.effective('gpt-5.5').input, 6);
  time += 25 * 3600000;
  for (const bad of ['<html>', {}, Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, { ...v, input_cost_per_token: v.input_cost_per_token * 100 }]))]) {
    body = bad;
    await q.refresh();
    assert.equal(q.effective('gpt-5.5').input, 6);
    time += 2 * 3600000;
  }
  assert.equal(calls, 4);
  assert.ok(readFileSync(path.join(dir, 'prices.json')).length > 100);
});

test('titles', () => {
  const cases = {
    'claude-opus-5-6': 'Claude Opus 5.6', 'claude-sonnet-4-5-20250929': 'Claude Sonnet 4.5', 'claude-3-5-sonnet-20241022': 'Claude Sonnet 3.5',
    'claude-opus-5': 'Claude Opus 5', 'claude-opus-5-6[1m]': 'Claude Opus 5.6', 'gpt-6.3-astra': 'GPT-6.3 Astra', 'gpt-5-codex': 'GPT-5 Codex', 'gpt-4o-mini': 'GPT-4o Mini',
    'o4-mini': 'o4-mini', 'gemini-2.5-pro': 'Gemini 2.5 Pro', 'anthropic/claude-opus-5.6': 'Claude Opus 5.6', 'glm-5.4': 'GLM 5.4', '': 'Unknown model',
  };
  for (const [id, title] of Object.entries(cases)) assert.equal(modelTitle(id), title);
});
