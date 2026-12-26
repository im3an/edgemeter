import assert from 'node:assert/strict';
import { test } from 'node:test';
import { near } from '../data/helpers.mjs';
import { DAY, HOUR, SLOT, answer, createArchive, insightsOn, plan, random, sourceOf, zone } from './helpers.mjs';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const cc = 'claude-code';

test('days, hours, totals, models: local time, Monday first, today partial, nothing known before the first use', async (t) => {
  zone(t, 'Europe/Berlin');
  const now = at(2026, 12, 26, 16, 20); // a Saturday
  const c = insightsOn({ time: now });
  await c.archive.observe(cc, sourceOf({
    a: [answer(at(2026, 12, 23, 0, 5), { input: 1e6, output: 0 }), answer(at(2026, 12, 23, 23, 50), { input: 0, output: 1e6 }),
      answer(at(2026, 12, 26, 9), { model: 'claude-haiku-5-5', input: 0, output: 0, cacheRead: 5e6 })],
  }));
  await c.archive.observe('codex', sourceOf({ a: [answer(at(2026, 12, 25, 12), { model: 'gpt-5.5', input: 1e6, output: 0 })] }));
  const r = await c.get('week');
  assert.deepEqual(r.days.map((d) => [d.date, d.known, d.spent, d.tokens]), [
    ['2026-12-20', false, 0, 0], ['2026-12-21', false, 0, 0], ['2026-12-22', false, 0, 0],
    ['2026-12-23', true, 24, 2e6], ['2026-12-24', true, 0, 0], ['2026-12-25', true, 5, 1e6], ['2026-12-26', true, 0.5, 5e6],
  ]);
  assert.deepEqual(r.days[5].by, { codex: { spent: 5, tokens: 1e6 } });
  assert.deepEqual([r.from, r.to, r.since, r.currency], [at(2026, 12, 20), now, at(2026, 12, 23), 'USD']);
  assert.deepEqual(r.hours[2][0], { spent: 4, tokens: 1e6 });
  assert.deepEqual(r.hours[2][23], { spent: 20, tokens: 1e6 });
  assert.deepEqual(r.hours[5][9], { spent: 0.5, tokens: 5e6 });
  assert.deepEqual(r.totals, { spent: 29.5, tokens: 8e6, input: 2e6, output: 1e6, cacheRead: 5e6, cacheWrite: 0 });
  assert.deepEqual(r.models.map((m) => [m.title, m.providerId, m.spent, m.share]), [
    ['Claude Haiku 5.5', cc, 0.5, 0.625], ['Claude Opus 5.6', cc, 24, 0.25], ['GPT-5.5', 'codex', 5, 0.125],
  ]);
  assert.equal(r.previous, null);
  assert.deepEqual(r.facts, { activeDays: 3, streak: 2, longestStreak: 2, busiestDay: { date: '2026-12-26', tokens: 5e6 }, busiestHour: 9, cacheSaved: 4.5 });
  const only = await c.get('week', 'codex');
  assert.deepEqual([only.totals.spent, only.since, only.days[4].known], [5, at(2026, 12, 25, 12), false]);
  assert.equal((await c.get('year')).days.length, 365);
  await assert.rejects(c.get('decade'));
});

test('an empty history: nothing known, nothing claimed', async () => {
  const c = insightsOn({ time: at(2026, 12, 26, 12), settings: plan(cc, 100) });
  const r = await c.get('month');
  assert.deepEqual([r.since, r.previous, r.totals.tokens, r.models.length], [null, null, 0, 0]);
  assert.ok(r.days.every((d) => !d.known));
  assert.deepEqual([r.plans[0].apiEquivalent, r.plans[0].factor], [null, null]);
  assert.deepEqual(r.facts, { activeDays: 0, streak: 0, longestStreak: 0, busiestDay: null, busiestHour: null, cacheSaved: null });
  const recap = await c.insights.getRecap('week');
  assert.deepEqual(recap.lines, []);
  assert.match(recap.text, /No history for this time\./);
});

test('days with 23 and 25 hours, and time zones off the full hour', async (t) => {
  zone(t, 'Europe/Berlin');
  let c = insightsOn({ time: at(2026, 10, 27, 12) });
  // The night of 25 October: 2:30 happens twice.
  const first = Date.UTC(2026, 9, 25, 0, 30);
  await c.archive.observe(cc, sourceOf({ a: [answer(first), answer(first + HOUR), answer(at(2026, 10, 24, 23, 59)), answer(at(2026, 10, 25, 23, 59)), answer(at(2026, 10, 26, 0, 0))] }));
  let r = await c.get('week');
  assert.deepEqual(r.days.map((d) => d.tokens), [0, 0, 0, 110, 330, 110, 0]);
  assert.equal(r.hours[6][2].tokens, 220);
  assert.equal(r.hours[6][23].tokens, 110);

  c = insightsOn({ time: at(2027, 3, 29, 12) });
  await c.archive.observe(cc, sourceOf({ a: [answer(at(2027, 3, 28, 3, 0)), answer(at(2027, 3, 28, 23, 59)), answer(at(2027, 3, 29, 0, 0))] }));
  r = await c.get('week');
  assert.deepEqual(r.days.slice(-2).map((d) => [d.date, d.tokens]), [['2027-03-28', 220], ['2027-03-29', 110]]);
  assert.equal(r.hours[6][3].tokens, 110);

  // The same history on a journey to Kathmandu (UTC+5:45).
  process.env.TZ = 'Asia/Kathmandu';
  c = insightsOn({ time: at(2026, 12, 26, 12) });
  await c.archive.observe(cc, sourceOf({ a: [answer(at(2026, 12, 25, 23, 59)), answer(at(2026, 12, 26, 0, 0), { input: 500 })] }));
  assert.deepEqual((await c.get('week')).days.slice(-2).map((d) => d.tokens), [110, 510]);
  process.env.TZ = 'UTC';
  assert.deepEqual((await c.get('week')).days.slice(-2).map((d) => d.tokens), [620, 0]);
});

test('the time before: just as many days and hours, or null', async (t) => {
  zone(t, 'Europe/Berlin');
  const now = at(2026, 12, 26, 16, 20);
  const c = insightsOn({ time: now });
  const x = (ts, input) => answer(ts, { input, output: 0 });
  const some = [x(at(2026, 12, 12, 8), 1), x(at(2026, 12, 13, 0), 10), x(at(2026, 12, 19, 16, 10), 100), x(at(2026, 12, 19, 16, 35), 1000), x(at(2026, 12, 26, 9), 7)];
  await c.archive.observe(cc, sourceOf({ a: some }));
  let r = await c.get('week');
  assert.deepEqual([r.previous.tokens, r.totals.tokens], [110, 7]);
  assert.equal((await c.get('month')).previous, null);
  // The first use lies within the week before.
  const d = insightsOn({ time: now });
  await d.archive.observe(cc, sourceOf({ a: some.slice(2) }));
  assert.equal((await d.get('week')).previous, null);
  // A tool that came later but whose logs were looked at counts as unused before, not as unknown.
  await c.archive.observe('codex', sourceOf({ a: [x(at(2026, 12, 24, 9), 3)] }));
  r = await c.get('week');
  assert.equal(r.previous.tokens, 110);
});

test('after months away the gap is unknown, not empty', async (t) => {
  zone(t, 'Europe/Berlin');
  const c = insightsOn({ time: at(2026, 9, 10, 12) });
  await c.archive.observe(cc, sourceOf({ a: [answer(at(2026, 9, 1, 12)), answer(at(2026, 9, 10, 11))] }));
  c.time = at(2026, 12, 26, 12);
  await c.archive.observe(cc, sourceOf({ a: [answer(at(2026, 12, 20, 11))] }));
  const known = new Map((await c.get('year')).days.map((d) => [d.date, d.known]));
  const of = (...labels) => labels.map((l) => known.get(l));
  assert.deepEqual(of('2026-08-31', '2026-09-01', '2026-09-05', '2026-09-10', '2026-09-11', '2026-11-20'), [false, true, true, true, false, false]);
  assert.deepEqual(of('2026-11-27', '2026-12-20', '2026-12-26'), [true, true, true]);
  const month = await c.get('month');
  assert.equal(month.previous, null);
  assert.equal(month.facts.longestStreak, 1);
});

test('money follows the present prices, the rates of the user, long prompts and the currency', async () => {
  const now = at(2026, 12, 26, 12);
  const c = insightsOn({ time: now });
  const x = (more) => answer(now - DAY, { input: 1e6, output: 0, ...more });
  await c.archive.observe(cc, sourceOf({ a: [
    x({ model: 'claude-haiku-5-5', prompt: 100000 }), x({ model: 'claude-haiku-5-5', prompt: 100001 }), x({ model: 'claude-fable-5-2', fast: true }), x({ us: true, searches: 3 }), x({ model: 'claude-mystery-9' }),
  ] }));
  let r = await c.get('week');
  const by = () => Object.fromEntries(r.models.map((m) => [m.model, m.spent]));
  assert.ok(near(by()['claude-haiku-5-5'], 6) && near(by()['claude-fable-5-2'], 20) && near(by()['claude-opus-5-6'], 4.43));
  assert.equal(by()['claude-mystery-9'], null);
  assert.equal(r.models.find((m) => m.model === 'claude-mystery-9').priced, false);
  assert.deepEqual(r.unpriced, { models: ['Claude Mystery 9'], tokens: 1e6 });
  assert.ok(near(r.totals.spent, 30.43) && r.totals.tokens === 5e6);
  c.settings = { ...c.settings, currency: 'EUR', fxOverride: 0.5, rates: { 'claude-mystery-9': { input: 2, output: 2 } } };
  r = await c.get('week');
  assert.ok(near(r.totals.spent, 16.215));
  assert.deepEqual([r.currency, r.unpriced.tokens], ['EUR', 0]);
});

test('what the cache saved: reads at the input price less their own, less the surcharge on writes', async () => {
  const now = at(2026, 12, 26, 12);
  const c = insightsOn({ time: now });
  // Opus: input 4, read 0.4, write 5 (5 min) and 8 (1 h).
  await c.archive.observe(cc, sourceOf({ a: [answer(now - HOUR, { cacheRead: 10e6, write5m: 1e6, write1h: 1e6, prompt: 1 })] }));
  assert.ok(near((await c.get()).facts.cacheSaved, 36 - 1 - 4));
  const d = insightsOn({ time: now });
  await d.archive.observe(cc, sourceOf({ a: [answer(now - HOUR, { write1h: 1e6 })] }));
  assert.ok(near((await d.get()).facts.cacheSaved, -4));
  assert.ok(!(await d.insights.getRecap('week')).text.includes('Saved'));
});

test('a plan is compared with its price for the days the history covers', async (t) => {
  zone(t, 'Europe/Berlin');
  const now = at(2026, 12, 26, 12);
  const c = insightsOn({ time: now, settings: plan(cc, 100) });
  const all = new Map([17, 25, 26].map((d) => [d, answer(at(2026, 12, d, 9), { input: 5e6, output: 0 })]));
  const use = (days) => sourceOf({ a: days.map((d) => all.get(d)) });
  await c.archive.observe(cc, use([25, 26]));
  let [p] = (await c.get('month')).plans;
  assert.deepEqual([p.id, p.name, p.planName, p.price, p.apiEquivalent, p.factor, p.days], [cc, 'Claude Code', 'Max', 100, 40, null, 1.5]);
  await c.archive.observe(cc, use([17, 25, 26]));
  for (const range of ['month', 'year']) {
    [p] = (await c.get(range)).plans;
    assert.equal(p.days, 9.5);
    assert.ok(near(p.factor, 60 / ((100 * 9.5) / 30)), range);
  }
  [p] = (await c.get('week')).plans;
  assert.ok(near(p.factor, 40 / ((100 * 6.5) / 30)));
  // Nothing priced: no figure at all.
  const d = insightsOn({ time: now, settings: plan(cc, 100) });
  await d.archive.observe(cc, sourceOf({ a: [answer(at(2026, 12, 1, 9), { model: 'claude-mystery-9' })] }));
  [p] = (await d.get('month')).plans;
  assert.deepEqual([p.apiEquivalent, p.factor, p.unpriced], [null, null, true]);
  // Known and unused is worth nothing, and says so.
  d.settings = c.settings;
  await d.archive.observe(cc, sourceOf({ a: [answer(at(2026, 12, 1, 9))] }));
  assert.equal((await d.get('week')).plans[0].factor, 0);
});

test('billed providers: whole days, no hours; future UTC days count today; the first day before is shared out', async (t) => {
  zone(t, 'America/New_York');
  const now = at(2026, 12, 26, 12);
  const c = insightsOn({ time: now, settings: { providers: [{ id: 'openai-api', kind: 'openai-api', enabled: true, plan: { name: 'x', price: 5 } }] } });
  const rows = Array.from({ length: 28 }, (_, i) => ({ t: at(2026, 11, 30 + i), usd: 2, model: 'gpt-5.5' })); // to 27 December
  await c.archive.observeRemote({ id: 'openai-api', kind: 'openai-api' }, { rows });
  const r = await c.get('week');
  assert.deepEqual(r.days.map((d) => d.spent), [2, 2, 2, 2, 2, 2, 4]);
  assert.equal(r.previous.spent, 13);
  assert.ok(r.hours.flat().every((x) => x.spent === 0));
  assert.deepEqual([r.plans, r.facts.busiestDay, r.facts.busiestHour, r.facts.activeDays], [[], null, null, 7]);
  const text = (await c.insights.getRecap('day')).text;
  assert.match(text, /^AI usage today \(Dec 26\)\nSpent: \$4\.00$/);
});

test('providers that are off are left out, two entries for one tool count once', async () => {
  const now = at(2026, 12, 26, 12);
  const c = insightsOn({ time: now, settings: { providers: [
    { id: cc, kind: cc, enabled: true }, { id: 'again', kind: cc, enabled: true }, { id: 'codex', kind: 'codex', enabled: false },
  ] } });
  for (const kind of [cc, 'codex']) await c.archive.observe(kind, sourceOf({ a: [answer(now - HOUR)] }));
  assert.equal((await c.get()).totals.tokens, 110);
  assert.equal((await c.get('week', 'again')).totals.tokens, 110);
  assert.equal((await c.get('week', 'codex')).totals.tokens, 110);
  assert.equal((await c.get('week', 'nobody')).since, null);
});

test('streaks: today does not break one, and a short view does not cut one', async (t) => {
  zone(t, 'Europe/Berlin');
  const c = insightsOn({ time: at(2026, 12, 26, 8) });
  const days = [...Array(12)].map((_, i) => at(2026, 12, 25 - i, 9)).concat([...Array(15)].map((_, i) => at(2026, 11, 20 - i, 9)));
  await c.archive.observe(cc, sourceOf({ a: days.map((d) => answer(d)) }));
  const { facts } = await c.get('week');
  assert.deepEqual([facts.streak, facts.longestStreak, facts.activeDays], [12, 15, 6]);
  c.time = at(2026, 12, 27, 8);
  assert.equal((await c.get('week')).facts.streak, 0);
});

test('property: every view of the same history has the same sums, in every zone', async (t) => {
  for (let seed = 1; seed <= 12; seed += 1) {
    const rnd = random(seed);
    zone(t, rnd.pick(['Europe/Berlin', 'America/Los_Angeles', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'Pacific/Auckland', 'UTC']));
    const now = at(2026, 1 + rnd.int(12), 1 + rnd.int(28), rnd.int(24), rnd.int(60));
    const list = Array.from({ length: 800 }, () => answer(now - rnd.int(90 * DAY), { model: rnd.pick(['claude-opus-5-6', 'claude-haiku-5-5', 'claude-mystery-9']), input: rnd.int(5000), cacheRead: rnd.int(1e5), prompt: rnd.int(300000) }));
    const c = insightsOn({ time: now });
    await c.archive.observe(cc, sourceOf({ a: list }));
    for (const [range, n] of [['week', 7], ['month', 30], ['year', 365]]) {
      const r = await c.get(range);
      const total = (rows, f) => rows.reduce((a, x) => a + (x[f] ?? 0), 0);
      const from = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate() - n + 1).getTime();
      const truth = list.filter((x) => x.ts >= from).reduce((a, x) => a + x.input + x.output + x.cacheRead, 0);
      assert.equal(r.days.length, n);
      assert.equal(new Set(r.days.map((d) => d.date)).size, n);
      assert.equal(r.totals.tokens, truth, `seed ${seed} ${range}`);
      for (const rows of [r.days, r.hours.flat(), r.models]) {
        assert.equal(total(rows, 'tokens'), truth);
        assert.ok(near(total(rows, 'spent'), r.totals.spent, 1e-6));
      }
      assert.ok(near(total(r.models, 'share'), 1));
      const { input, output, cacheRead, cacheWrite } = r.totals;
      assert.equal(input + output + cacheRead + cacheWrite, truth);
    }
    c.archive.close();
  }
});

test('recap of a flat plan, in German numbers', async (t) => {
  zone(t, 'Europe/Berlin');
  const c = insightsOn({ time: at(2026, 12, 26, 12), settings: { ...plan(cc, 100), currency: 'EUR', fxOverride: 1 }, locale: 'de-DE' });
  const use = [];
  for (let d = 5; d <= 26; d += 1) use.push(answer(at(2026, 12, d, 9), { input: 1e6, output: 0, cacheRead: d === 24 ? 5e6 : 3e6 }));
  await c.archive.observe(cc, sourceOf({ a: use }));
  const r = await c.insights.getRecap('week');
  const text = r.text.replaceAll('\u00a0', ' ');
  assert.equal(text, [
    'AI usage in the last 7 days (20.–26. Dez.)',
    'At API prices: 37,20 € (1,7× the price of your Max plan for the same time)',
    'Tokens: 30M (77 % read from the cache)',
    'Compared with the 7 days before: 7 % more tokens',
    'Most used model: Claude Opus 5.6',
    'Active days: 7 of 7 (22 days in a row)',
    'Busiest day: Do., 24. Dez. (6M tokens)',
    'Saved by the cache, at API prices: 82,80 € (compared with the full input price)',
  ].join('\n'));
  assert.ok(!/spent/i.test(text));
  const day = (await c.insights.getRecap('day')).lines;
  assert.equal(day[0].note, 'covered by your Max plan');
  assert.equal(day[2].label, 'Compared with yesterday at this time');
  assert.equal(day[2].value, 'about the same');
});

test('recap when little or nothing was used, and in the singular', async (t) => {
  zone(t, 'Europe/Berlin');
  const c = insightsOn({ time: at(2026, 12, 26, 12) });
  await c.archive.observe(cc, sourceOf({ a: [answer(at(2026, 12, 25, 9), { input: 1, output: 0 })] }));
  assert.equal((await c.insights.getRecap('day')).text, 'AI usage today (Dec 26)\nNothing used so far.');
  assert.equal((await c.insights.getRecap('week')).text, [
    'AI usage in the last 7 days (Dec 20 – 26)',
    'Spent: less than $0.01 (estimated from the tokens)',
    'Tokens: 1',
    'Most used model: Claude Opus 5.6',
    'Active day: 1 of 2',
    'History since: Dec 25 (not all of the 7 days)',
  ].join('\n').replace('20 – 26', '20\u2009–\u200926'));
  assert.match((await c.insights.getRecap('week', { at: at(2026, 12, 16) })).text, /No history for this time/);
});

test('recap of a finished day, week and month', async (t) => {
  zone(t, 'Europe/Berlin');
  const now = at(2026, 12, 28, 8, 30); // Monday
  const c = insightsOn({ time: now, locale: 'en-GB' });
  const use = [];
  for (let i = 0; i < 80; i += 1) use.push(answer(new Date(2026, 11, 28 - i, 7).getTime(), { input: 1000, output: 0 }));
  use.push(answer(at(2026, 12, 27, 23, 59), { input: 2500, output: 0 }));
  await c.archive.observe(cc, sourceOf({ a: use }, { prunedFor: 0 }));
  const recap = (kind, when) => c.insights.getRecap(kind, { at: when });
  const day = await recap('day', at(2026, 12, 27, 12));
  assert.deepEqual([day.title, day.from, day.to], ['AI usage yesterday', at(2026, 12, 27), at(2026, 12, 28)]);
  assert.deepEqual(day.lines.find((l) => l.label === 'Compared with the day before').value, '3.5× the tokens');
  const week = await recap('week', at(2026, 12, 27, 12));
  assert.deepEqual([week.title, week.from, week.to], ['AI usage last week', at(2026, 12, 21), at(2026, 12, 28)]);
  assert.match(week.text, /^AI usage last week \(21\s?–\s?27 Dec\)\n/);
  assert.equal(week.lines.find((l) => l.label === 'Tokens').value, '9.5K');
  const month = await recap('month', at(2026, 11, 3));
  assert.deepEqual([month.title, month.from, month.to], ['AI usage in November 2026', at(2026, 11, 1), at(2026, 12, 1)]);
  assert.equal((await recap('day', at(2026, 12, 20, 5))).title, 'AI usage on 20 Dec');
  assert.equal((await recap('week', now)).title, 'AI usage this week');
  await assert.rejects(c.insights.getRecap('decade'));
});

test('recap names models without a price instead of hiding them', async () => {
  const now = at(2026, 12, 26, 12);
  const c = insightsOn({ time: now });
  await c.archive.observe(cc, sourceOf({ a: ['a', 'b', 'c'].map((m) => answer(now - HOUR, { model: `claude-${m}` })) }));
  const { lines } = await c.insights.getRecap('day');
  assert.equal(lines[0].label, 'Tokens');
  assert.deepEqual(lines.at(-1), { label: 'No price known', value: 'Claude A, Claude B and 1 more', note: '330 tokens, not in the money above' });
});

test('demo mode shows made-up figures that agree with the sidebar, and none of the real ones', async () => {
  const now = at(2026, 12, 26, 16);
  const c = insightsOn({ time: now, settings: { mode: 'demo', fxOverride: null } });
  await c.archive.observe(cc, sourceOf({ a: [answer(now - HOUR, { input: 9e9 })] }));
  const r = await c.get('year');
  assert.deepEqual(r.models.map((m) => m.title).sort(), ['Claude Sonnet 5.5', 'Decider v1.3', 'GPT-6.3 Astra']);
  assert.ok(near(r.days.at(-1).spent, 0.58 + 2.44 + 2.6, 0.01), String(r.days.at(-1).spent));
  assert.ok(r.previous === null && r.days.every((d) => d.known) && r.facts.activeDays > 300);
  assert.ok((await c.get('month')).previous.spent > 0);
  for (const [range, days] of [['week', 6], ['month', 29], ['year', 364]]) {
    const { plans, models } = await c.get(range);
    assert.deepEqual(plans.map((p) => [p.id, p.planName, p.price]), [['demo-sonnet', 'Pro', 20]]);
    assert.ok(plans[0].days > days && plans[0].factor > 1 && plans[0].factor < 10, `${range}: ${plans[0].factor}`);
    assert.ok(near(plans[0].factor, plans[0].apiEquivalent / plans[0].proratedPrice));
    assert.ok(models.every((m) => m.priced === true));
  }
  assert.equal((await c.get('week', 'demo-astra')).plans.length, 0);
  assert.equal((await c.get('week', 'demo-sonnet')).plans.length, 1);
  assert.deepEqual((await c.get('week', cc)).totals, (await c.get('week', 'demo-sonnet')).totals);
  assert.match((await c.insights.getRecap('week')).text, /Claude Code at API prices: .*the price of your Pro plan/);
});

test('a year is quick', async () => {
  const now = at(2026, 12, 26, 16);
  const c = insightsOn({ time: now });
  const list = [];
  for (let d = 0; d < 730; d += 1) for (let q = 0; q < 30; q += 1) for (const model of ['claude-opus-5-6', 'claude-haiku-5-5']) list.push(answer(now - d * DAY - q * SLOT, { model, prompt: (q % 3) * 90000 }));
  await c.archive.observe(cc, sourceOf({ a: list }));
  const times = [];
  for (let i = 0; i < 9; i += 1) {
    const t = performance.now();
    await c.get('year');
    times.push(performance.now() - t);
  }
  const best = Math.min(...times);
  assert.ok(best < 50, `${times.map(Math.round)} ms`);
});
