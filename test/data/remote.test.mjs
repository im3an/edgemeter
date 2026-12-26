import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createFx, parseEcb } from '../../src/data/fx.js';
import { httpGet } from '../../src/data/util.js';
import { ECB_XML, engineOn, near, offline, response, sandbox, settingsWith } from './helpers.mjs';

process.env.TZ = 'UTC';
const T = Date.parse('2026-12-20T14:30:00Z');
const DAY = 86400000;
const KEY = 'sk-secret-123';
const iso = (t) => new Date(t).toISOString();

/** Engine for one API provider with a scripted server; everything else is offline. */
function apiEngine(dir, kind, handler, o = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const u = new URL(url);
    if (/githubusercontent|ecb/.test(u.host)) return offline();
    calls.push({ u, headers: init.headers });
    return handler(u, init, calls.length);
  };
  const c = engineOn(dir, settingsWith({ period: 'today', ...o.settings }, [kind]), { time: T, fetch, getSecret: async () => KEY, ...o });
  c.calls = calls;
  c.item = async (opts) => (await c.engine.refresh(opts)).items[0];
  c.period = (period) => { c.settings = { ...c.settings, period }; };
  return c;
}

test('Anthropic: hourly analytics, cents, pages', async (t) => {
  const { dir } = sandbox(t);
  const row = (ts, amount, model) => ({ starting_at: iso(ts), ending_at: iso(ts + 3600000), group: { model }, cost: { currency: 'USD', amount, list_amount: '999999', requests: 1 } });
  const c = apiEngine(dir, 'anthropic-api', (u) => {
    assert.equal(u.origin + u.pathname, 'https://api.anthropic.com/v1/organizations/analytics/cost');
    if (!u.searchParams.get('page')) return response({ data: [row(T - 5 * DAY, '10000.000000', 'claude-opus-5-6')], has_more: true, next_page: 'p2', data_refreshed_at: iso(T) });
    return response({ data: [row(T - 3600000, '123.500000', 'claude-opus-5-6'), row(T - 3600000, '50.000000', null)], has_more: false, next_page: null, data_refreshed_at: iso(T - 7200000) });
  });
  let i = await c.item();
  assert.ok(near(i.spent, 1.735));
  assert.equal(i.estimated, false);
  assert.equal(i.title, 'Claude Opus 5.6');
  assert.ok(near(i.history[13].spent, 1.735));
  assert.match(i.message, /Billed up to 12:30/);
  const { u, headers } = c.calls[0];
  assert.equal(headers['x-api-key'], KEY);
  assert.equal(headers['anthropic-beta'], 'analytics-usage-cost-2026-08-24');
  assert.equal(u.searchParams.get('starting_at'), '2026-11-21T00:00:00.000Z');
  assert.equal(u.searchParams.get('ending_at'), '2026-12-20T14:00:00.000Z');
  assert.ok(!c.calls.some((x) => x.u.href.includes(KEY)));
  c.period('7d');
  i = await c.item();
  assert.ok(near(i.spent, 101.735));
  assert.equal(c.calls.length, 2, 'a period change needs no new request');
});

test('Anthropic: falls back to the older daily report', async (t) => {
  const { dir } = sandbox(t);
  const c = apiEngine(dir, 'anthropic-api', (u) => {
    if (u.pathname.includes('analytics')) return response({ error: {} }, { status: 404 });
    assert.equal(u.searchParams.get('bucket_width'), '1d');
    const res = (amount) => ({ amount, currency: 'USD', model: 'claude-opus-5-6' });
    return response({ data: [{ starting_at: '2026-12-19T00:00:00Z', ending_at: '2026-12-20T00:00:00Z', results: [res('1000')] }, { starting_at: '2026-12-20T00:00:00Z', ending_at: '2026-12-21T00:00:00Z', results: [res('123.45'), res('0.55')] }], has_more: false, next_page: null });
  });
  const i = await c.item();
  assert.ok(near(i.spent, 1.24));
  assert.deepEqual(i.history, []);
  assert.match(i.message, /UTC/);
});

test('OpenAI: dollars, line items, string amounts', async (t) => {
  const { dir } = sandbox(t);
  const c = apiEngine(dir, 'openai-api', (u, init) => {
    assert.equal(u.origin + u.pathname, 'https://api.openai.com/v1/organization/costs');
    assert.equal(init.headers.authorization, `Bearer ${KEY}`);
    assert.equal(u.searchParams.get('start_time'), String(Date.parse('2026-11-21T00:00:00Z') / 1000));
    const r = (value, line_item) => ({ object: 'organization.costs.result', amount: { value, currency: 'usd' }, line_item });
    return response({ object: 'page', data: [{ object: 'bucket', start_time: Date.parse('2026-12-20T00:00:00Z') / 1000, end_time: 0, results: [r(1.5, 'gpt-5.5, input'), r('0.25', 'gpt-5.5, output'), r(1, 'web search')] }, { object: 'bucket', start_time: Date.parse('2026-12-21T00:00:00Z') / 1000, results: [] }], has_more: false, next_page: null });
  });
  const i = await c.item();
  assert.ok(near(i.spent, 2.75));
  assert.equal(i.title, 'GPT-5.5');
  assert.ok(near(i.breakdown[0].spent, 1.75));
});

test('OpenRouter: a normal key answers for today and the month only', async (t) => {
  const { dir } = sandbox(t);
  const c = apiEngine(dir, 'openrouter', (u) => {
    assert.equal(u.href, 'https://openrouter.ai/api/v1/key');
    return response({ data: { usage: 99, usage_daily: 1.25, usage_weekly: 5, usage_monthly: 20, limit: 50, limit_remaining: 40, limit_reset: 'monthly', is_management_key: false } });
  });
  let i = await c.item();
  assert.equal(i.spent, 1.25);
  assert.deepEqual(i.windows, [{ label: 'Key limit', pct: 20, resetsAt: Date.parse('2027-01-01T00:00:00Z'), runsOutAt: null, pace: null }]);
  c.period('month');
  assert.equal((await c.item()).spent, 20);
  c.period('30d');
  i = await c.item();
  assert.equal(i.status, 'setup');
  assert.equal(i.pct, null);
  assert.match(i.message, /management key/i);
});

test('OpenRouter: a management key covers all periods', async (t) => {
  const { dir } = sandbox(t);
  const c = apiEngine(dir, 'openrouter', (u) => {
    const p = u.pathname.split('/').pop();
    if (p === 'key') return response({ data: { usage_daily: 0, usage_monthly: 0, limit: null, limit_remaining: null, is_management_key: true } });
    if (p === 'keys') return response({ data: u.searchParams.get('offset') === '0' ? [{ usage_daily: 1, usage_monthly: 10 }, { usage_daily: 2, usage_monthly: 20 }] : [] });
    if (p === 'credits') return response({ data: { total_credits: 100, total_usage: 60.5 } });
    return response({ data: [{ date: '2026-12-19', model: 'openai/gpt-5.5', usage: 4, prompt_tokens: 100, cached_tokens: 40, completion_tokens: 10 }, { date: '2026-12-01', model: 'openai/gpt-5.5', usage: 8, prompt_tokens: 0, completion_tokens: 0 }] });
  });
  assert.equal((await c.item()).spent, 3);
  c.period('7d');
  const i = await c.item();
  assert.equal(i.spent, 7);
  assert.equal(i.tokens.total, 110);
  assert.match(i.message, /\$39\.50/);
  c.period('30d');
  assert.equal((await c.item()).spent, 15);
});

test('west of UTC the evening belongs to the next UTC day and still counts in the longer periods', async (t) => {
  t.after(() => { process.env.TZ = 'UTC'; });
  process.env.TZ = 'America/Los_Angeles';
  const { dir } = sandbox(t);
  const c = apiEngine(dir, 'openrouter', (u) => {
    const p = u.pathname.split('/').pop();
    if (p === 'key') return response({ data: { is_management_key: true } });
    if (p === 'keys') return response({ data: u.searchParams.get('offset') === '0' ? [{ usage_daily: 5, usage_monthly: 9 }] : [] });
    if (p === 'credits') return response({ data: {} });
    return response({ data: [{ date: '2026-12-19', model: 'openai/gpt-5.5', usage: 4 }] });
  });
  c.time = new Date(2026, 11, 19, 17).getTime(); // 2026-12-20 01:00 UTC
  assert.equal((await c.item()).spent, 5);
  for (const period of ['7d', '30d']) {
    c.period(period);
    const i = await c.item();
    assert.equal(i.spent, 9, period);
    assert.equal(i.history.at(-1).spent, 9);
  }
});

test('a slow API is asked once, and a late answer for an old key counts for nothing', async (t) => {
  const { dir } = sandbox(t);
  const waiting = [];
  let key = 'old';
  const s = settingsWith({ period: 'today' }, ['openrouter']);
  const c = engineOn(dir, s, {
    time: T, getSecret: () => key,
    fetch: (url, { headers }) => (String(url).includes('openrouter')
      ? new Promise((resolve) => { waiting.push({ key: headers.authorization, answer: (usd) => resolve(response({ data: { usage_daily: usd, usage_monthly: usd } })) }); })
      : offline()),
  });
  const turn = () => new Promise((r) => { setTimeout(r, 20); });
  const tests = [c.engine.test('openrouter'), c.engine.test('openrouter')];
  await turn();
  assert.equal(waiting.length, 1);
  key = 'new';
  tests.push(c.engine.test('openrouter'));
  await turn();
  assert.deepEqual(waiting.map((w) => w.key), ['Bearer old', 'Bearer new']);
  waiting[1].answer(2);
  await turn();
  waiting[0].answer(100);
  assert.match((await Promise.all(tests)).at(-1).message, /\$2\.00/);
  assert.equal((await c.engine.refresh()).items[0].spent, 2);
});

test('no key, wrong key, broken answers: plain messages, never the key', async (t) => {
  const { dir } = sandbox(t);
  let c = apiEngine(dir, 'openai-api', () => assert.fail('no request without a key'), { getSecret: () => null });
  assert.equal((await c.item()).status, 'setup');
  for (const [reply, want] of [
    [() => response({ error: { message: `bad key ${KEY}` } }, { status: 401 }), /rejected the key/],
    [() => response({ error: {} }, { status: 403 }), /not allowed/],
    [() => response('<html>'), /cannot be read/],
    [() => response({ data: 5 }), /cannot be read/],
    [() => response({ data: [], has_more: true, next_page: 'same' }), /incomplete/],
    [() => { throw new Error(`boom ${KEY}`); }, /Could not connect/],
    [() => response({ data: [{ start_time: T / 1000, results: [{ amount: { value: 'x', currency: 'usd' } }] }], has_more: false }), /amount/],
    [() => response({ data: [{ start_time: T / 1000, results: [{ amount: { value: 1, currency: 'eur' } }] }], has_more: false }), /EUR/],
  ]) {
    c = apiEngine(dir, 'openai-api', reply);
    const i = await c.item();
    assert.equal(i.status, 'error');
    assert.match(i.message, want);
    assert.equal(i.left, null);
    assert.ok(!JSON.stringify([i, c.logged]).includes(KEY));
  }
});

test('an outage keeps the last figures and says so; requests are at least five minutes apart', async (t) => {
  const { dir } = sandbox(t);
  let down = false;
  const c = apiEngine(dir, 'openai-api', () => {
    if (down) throw new Error('down');
    return response({ data: [{ start_time: Date.parse('2026-12-20T00:00:00Z') / 1000, results: [{ amount: { value: 3, currency: 'usd' } }] }], has_more: false });
  });
  assert.equal((await c.item()).spent, 3);
  c.time += 60000;
  await c.item();
  assert.equal(c.calls.length, 1);
  down = true;
  c.time += 300000;
  let i = await c.item();
  assert.equal(c.calls.length, 2);
  assert.equal(i.spent, 3);
  assert.match(i.message, /Could not connect.*(14|02):30/);
  down = false;
  c.time += 60000;
  i = await c.item({ force: true });
  assert.ok(!/connect/.test(i.message));
});

test('an API that never answers times out', async () => {
  await assert.rejects(httpGet(() => new Promise(() => {}), 'https://x', { timeout: 20 }), /in time/);
  await assert.rejects(httpGet(async () => response('x'.repeat(100)), 'https://x', { maxBytes: 10 }), /too large/);
});

test('ECB rates: parse, convert, cache, daily, fallback', async (t) => {
  const { dir } = sandbox(t);
  const r = parseEcb(ECB_XML);
  assert.equal(r.asOf, '2026-12-24');
  assert.ok(near(r.perUsd.EUR, 0.8) && near(r.perUsd.GBP, 0.7) && near(r.perUsd.JPY, 140) && r.perUsd.USD === 1);
  assert.equal(parseEcb('<html>'), null);
  let calls = 0;
  let time = T;
  let ok = true;
  const mk = () => createFx({ cacheDir: dir, now: () => time, log() {}, fetch: async () => { calls += 1; return ok ? response(ECB_XML) : response('no', { status: 503 }); } });
  const show = (fx, currency, fxOverride = null) => fx.display({ currency, fxOverride }, time);
  const fx = mk();
  assert.deepEqual(show(fx, 'EUR').source, 'fallback');
  await fx.refresh();
  await fx.refresh();
  assert.equal(calls, 1);
  assert.deepEqual(show(fx, 'EUR'), { currency: 'EUR', rate: 0.8, source: 'ecb', asOf: '2026-12-24' });
  assert.deepEqual([show(fx, 'EUR', 0.9).rate, show(fx, 'EUR', 0.9).source], [0.9, 'override']);
  assert.equal(show(fx, 'USD').rate, 1);
  assert.deepEqual([show(fx, 'XYZ').currency, show(fx, 'XYZ').rate], ['USD', 1]);
  ok = false;
  time += 2 * DAY;
  const again = mk();
  await again.refresh();
  assert.equal(calls, 2);
  assert.equal(show(again, 'EUR').source, 'ecb'); // old, but real, and dated
});

test('feed: file, currency, budget, history, period', async (t) => {
  const { dir, write } = sandbox(t);
  const file = write('feed.json', '');
  const base = settingsWith({ period: 'today', currency: 'EUR', fxOverride: 0.5 }, ['feed']);
  const feed = (o) => { Object.assign(base.providers.find((p) => p.kind === 'feed'), o); };
  feed({ options: { source: file }, budget: null });
  const c = engineOn(dir, base, { time: T });
  const load = async (doc) => {
    write('feed.json', typeof doc === 'string' ? doc : JSON.stringify(doc));
    return (await c.engine.refresh()).items[0];
  };
  let i = await load({ spent: 10, currency: 'USD', tokens: { input: 5, output: 5 }, budget: 40, title: ' My\ngateway ', history: [{ t: T - 3600000, spent: 4 }, { t: T / 1000, spent: 6 }] });
  assert.deepEqual([i.spent, i.budget, i.left, i.pct, i.title, i.tokens.total, i.status], [5, 20, 15, 25, 'My gateway', 10, 'ok']);
  assert.deepEqual([i.history[13].spent, i.history[14].spent], [2, 3]);
  i = await load({ spent: 10, tokens: 77 });
  assert.deepEqual([i.spent, i.budget, i.pct, i.tokens.total, i.title], [10, null, null, 77, 'Custom feed']);
  feed({ budget: 300 });
  await c.engine.refresh(); // answers from what is known, then reads again
  assert.equal((await load({ spent: 5, budget: 1 })).pct, 50);
  for (const [doc, want] of [
    ['{', /JSON/], [[], /object/], [{}, /spent/], [{ spent: '5' }, /spent/], [{ spent: -1 }, /spent/], [{ spent: 1, currency: 'QQQ' }, /QQQ/], [{ spent: 1, currency: 4 }, /currency/],
    [{ spent: 1, history: 3 }, /history/], [{ spent: 1, history: [{ spent: 1 }] }, /"t"/], [{ spent: 1, period: 'month' }, /this month/], [{ spent: 1, title: {} }, /title/], [`"${'x'.repeat(1.1e6)}"`, /1 MB/],
  ]) {
    i = await load(doc);
    assert.equal(i.status, 'error', String(want));
    assert.match(i.message, want);
  }
  for (const source of ['', 'http://example.com/x', 'file:///etc/passwd', 'relative.json', 'ftp://x/y']) {
    feed({ options: { source } });
    assert.equal((await c.engine.refresh()).items[0].status, 'setup', source);
  }
  feed({ options: { source: path.join(dir, 'none.json') } });
  assert.match((await c.engine.refresh()).items[0].message, /does not exist/);
});

test('feed over http on localhost, with the period in the address', async (t) => {
  const { dir } = sandbox(t);
  const server = http.createServer((req, res) => res.end(JSON.stringify({ spent: req.url === '/u?p=7d' ? 7 : 1 }))).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((r) => { server.once('listening', r); });
  const s = settingsWith({ period: 'today' }, ['feed']);
  s.providers.find((p) => p.kind === 'feed').options.source = `http://127.0.0.1:${server.address().port}/u?p={period}`;
  const local = (url, init) => (new URL(url).hostname === '127.0.0.1' ? globalThis.fetch(url, init) : offline());
  const c = engineOn(dir, s, { time: T, fetch: local });
  assert.equal((await c.engine.refresh()).items[0].spent, 1);
  c.settings = { ...s, period: '7d' };
  assert.equal((await c.engine.refresh()).items[0].spent, 7);
  c.settings = { ...s };
  const downgraded = engineOn(dir, { ...s, providers: s.providers.map((p) => ({ ...p, options: p.kind === 'feed' ? { source: 'https://a.example/x' } : {} })) }, { time: T, fetch: async () => response({ spent: 1 }, { url: 'http://a.example/x' }) });
  assert.match((await downgraded.engine.refresh()).items[0].message, /without encryption/);
});
