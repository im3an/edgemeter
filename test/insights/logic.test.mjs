import test from 'node:test';
import assert from 'node:assert/strict';
import {
  changeText, dayFromWeek, factorText, moneyText, monthCells, pastDays, planValue, priceText, ramp, scale, shareText, spentOf, spokenTokens, tokensText, valueBars, yearCells,
} from '../../src/renderer/panels/insights.js';
import { STOCK, THEMES } from '../../src/shared/themes.js';
import { NOW, makeSettings, makeSource } from './fixtures.js';

const nb = (s) => s.replace(/[\u00a0\u202f]/g, ' ');

test('tokens and money in readable units, in the locale’s own digits', () => {
  assert.deepEqual([0, 812, 44.6e6, 999.7e3, 1234567890, 4.2e12].map((v) => tokensText(v, 'en-US')), ['0', '812', '44.6M', '1M', '1.2B', '4.2T']);
  assert.equal(tokensText(44.6e6, 'de-DE'), '44,6M');
  assert.equal(tokensText(null, 'en'), '–');
  assert.equal(spokenTokens(44.6e6, 'en-US'), '44.6 million');
  assert.deepEqual([0, 0.004, 2.5, 99.999, 612.4, 12480, 1.23e6, 4e12].map((v) => moneyText(v, 'EUR', 'en-US')), ['€0', '<€0.01', '€2.50', '€100', '€612', '€12,480', '€1.2M', '€4T']);
  assert.equal(nb(moneyText(12480, 'EUR', 'de-DE')), '12.480 €');
  assert.equal(moneyText(0.3, 'JPY', 'en-US'), '<¥1');
  assert.equal(moneyText(64422.3, 'JPY', 'en-US'), '¥64,422');
  assert.equal(moneyText(null, 'EUR', 'en'), '–');
  assert.deepEqual([priceText(23, 'EUR', 'en-US'), priceText(17.99, 'EUR', 'en-US')], ['€23', '€17.99']);
  assert.deepEqual([6.12, 403.4, 1240, 0.354, 0.001, 0, 1].map((f) => factorText(f, 'en-US')), ['6.1×', '403×', '1,240×', '0.35×', '<0.01×', '0×', '1×']);
  assert.deepEqual([0.004, 0.47, 0.999, 1].map((v) => shareText(v, 'en-US')), ['<1%', '47%', '99%', '100%']);
});

test('the change is said in words, and only when it is known', () => {
  assert.equal(changeText(100, null, 'week', 'en'), '');
  assert.equal(changeText(118, 100, 'week', 'en'), '18% more than the 7 days before');
  assert.equal(changeText(50, 100, 'month', 'en'), '50% less than the 30 days before');
  assert.equal(changeText(1000, 100, 'week', 'en'), '10× the 7 days before');
  assert.equal(changeText(100, 100.2, 'week', 'en'), 'About the same as the 7 days before');
  assert.equal(changeText(5, 0, 'week', 'en'), 'Nothing used in the 7 days before');
  assert.equal(changeText(5, 8.2e6, 'day', 'en'), '8.2M all day yesterday', 'today is not over, so no percentage');
});

test('the colour scale survives an outlier, keeps the order and keeps equal days equal', () => {
  const days = Array.from({ length: 30 }, (_, i) => i + 1);
  const wild = scale([...days, 5000]);
  assert.ok(new Set(days.map(wild)).size >= 4);
  assert.equal(wild(5000), 5);
  assert.equal(wild(0), 0);
  for (let i = 1; i < 30; i += 1) assert.ok(wild(i + 1) >= wild(i));
  const same = scale([10, 10.1, 9.9, 10, 10, 9.95]);
  assert.deepEqual([...new Set([9.9, 10, 10.1].map(same))], [5]);
  assert.deepEqual([1, 25, 100].map(scale([1, 25, 100])), [1, 3, 5]);
  assert.equal(scale([])(3) > 0, true);
});

const lum = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
test('five visible steps on black for every colour somebody may pick, with readable day numbers', () => {
  for (const c of ['#e8636f', '#a78bfa', '#4ff0b7', '#6cb6ff', '#f0a35e', '#ffd166', '#f48fc4', '#c4c4cc', '#f2f2f5', '#0000ff', '#200000', 'nonsense', ...STOCK, ...Object.values(THEMES).flatMap((t) => [t.accent, ...t.colors])]) {
    const steps = ramp(c);
    assert.ok(contrast(steps[0], '#000000') >= 2, `${c}: first step`);
    for (let i = 1; i < 5; i += 1) assert.ok(lum(steps[i]) > lum(steps[i - 1]) * 1.2, `${c}: step ${i}`);
    steps.forEach((s, i) => assert.ok(contrast(s, i < 2 ? '#ffffff' : '#000000') >= 4.5, `${c}: number on step ${i + 1} (${s})`));
  }
});

test('calendar places: Monday first, clock changes and leap days included', () => {
  const days = [];
  for (let d = new Date(2024, 1, 26, 12); d < new Date(2024, 3, 2); d.setDate(d.getDate() + 1)) days.push({ date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` });
  const cells = yearCells(days);
  assert.deepEqual(cells[0], { col: 0, row: 0 });
  assert.deepEqual(cells[days.findIndex((d) => d.date === '2024-02-29')], { col: 0, row: 3 });
  assert.deepEqual(cells[days.findIndex((d) => d.date === '2024-04-01')], { col: 5, row: 0 });
  assert.deepEqual(monthCells(days)[6], { col: 6, row: 0 });
  assert.equal(new Set(cells.map((c) => `${c.col},${c.row}`)).size, days.length);
  assert.equal(pastDays([{ date: '2026-12-26' }, { date: '2026-12-27' }], NOW).length, 1);
  assert.deepEqual(yearCells([]), []);
});

test('plan value: the price follows the span, and the drawing keeps the relation', () => {
  const settings = makeSettings('one');
  const month = makeSource('one')({ range: 'month', providerId: null });
  const v = planValue(month.plans, { settings, days: month.days });
  assert.equal(Math.round(v.price), 99, 'of today only what has passed');
  assert.ok(Math.abs(v.factor - month.plans[0].factor) < 1e-9);
  const short = makeSource('week')({ range: 'month', providerId: 'claude-code' });
  assert.equal(planValue(short.plans, { settings, days: short.days }).price.toFixed(2), '15.60');
  const bare = short.plans.map(({ days, proratedPrice, ...p }) => p);
  assert.equal(planValue(bare, { settings, days: short.days }).price.toFixed(2), '15.60', 'the plain numbers are enough');
  const first = makeSource('first')({ range: 'week', providerId: null });
  assert.equal(planValue(first.plans, { settings, days: first.days }).factor, null, 'no verdict from one evening');
  assert.equal(planValue([{ id: 'x', name: 'X', price: 20, apiEquivalent: null, factor: null }], { settings, days: month.days }).factor, null);
  assert.equal(planValue([], { settings, days: [] }).list.length, 0);
  assert.deepEqual(valueBars(5), { api: 300, plan: 58, unit: 60, tiles: true });
  assert.deepEqual(valueBars(0.25), { api: 75, plan: 300, unit: 300, tiles: false });
  assert.deepEqual([valueBars(100000).api, valueBars(100000).plan, valueBars(100000).tiles], [300, 3, false]);
  assert.equal(valueBars(0).api, 0);
});

test('today is taken from the week', () => {
  const d = dayFromWeek(makeSource('rich')({ range: 'week', providerId: null }), NOW);
  assert.equal(d.days.length, 1);
  assert.equal(d.totals.tokens, d.hoursToday.reduce((t, x) => t + x.tokens, 0));
  assert.ok(Math.abs(d.plans[0].apiEquivalent / d.plans[0].factor - 100 / 30) < 1e-6);
  assert.ok(d.previous.tokens > 0);
  assert.equal(dayFromWeek(makeSource('first')({ range: 'week', providerId: null }), NOW).previous, null);
  assert.equal(dayFromWeek({ days: [] }, NOW).totals.tokens, 0);
});

test('a sum without any known price is unknown, not zero', () => {
  assert.equal(spentOf(makeSource('noprice')({ range: 'week', providerId: null })), null);
  assert.ok(spentOf(makeSource('unpriced')({ range: 'week', providerId: null })) > 0);
  assert.equal(spentOf({ models: [], totals: { spent: 0 } }), 0);
});

test('the real data source speaks the same language (demo mode)', async () => {
  const { createInsights } = await import('../../src/data/insights.js');
  const { getInsights } = createInsights({ archive: {}, prices: {}, fx: { display: () => ({ rate: 0.9, currency: 'EUR' }), perUsd: () => 1 }, getSettings: () => ({ mode: 'demo', providers: [], rates: {} }), now: () => NOW });
  const week = await getInsights({ range: 'week', providerId: null });
  const mine = makeSource('rich')({ range: 'week', providerId: null });
  const missing = (a, b) => Object.keys(a).filter((k) => !(k in b));
  assert.deepEqual([missing(mine, week), missing(mine.days[0], week.days[0]), missing(mine.models[0], week.models[0]), missing(mine.facts, week.facts), missing(mine.totals, week.totals)], [[], [], [], [], []]);
  assert.equal(week.days.at(-1).date, '2026-12-26');
  const day = dayFromWeek(week, NOW);
  assert.equal(day.totals.tokens, day.hoursToday.reduce((t, x) => t + x.tokens, 0));
});
