import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from '../settings/browser.mjs';
import { FIXTURES, NOW } from './fixtures.js';
import { createInsights } from '../../src/data/insights.js';
import { demoParts } from '../../src/data/demo.js';

/** Demo mode as the app has it: real demo data and snapshot, and settings that know nothing of the demo's tools. */
const demoSettings = { mode: 'demo', currency: 'EUR', rates: {}, providers: [['codex', 'Codex'], ['claude-code', 'Claude Code'], ['gemini-cli', 'Gemini CLI']].map(([id, name]) => ({ id, kind: id, name, icon: 'generic', color: '#ffffff', enabled: true, plan: null })) };
async function demoData() {
  const { getInsights } = createInsights({ archive: {}, prices: {}, fx: { display: () => ({ rate: 0.9, currency: 'EUR' }), perUsd: () => 1 }, getSettings: () => demoSettings, now: () => NOW });
  const items = demoParts({ period: 'today', now: NOW, rate: 0.9 }).items.map(({ provider }) => provider);
  const data = {};
  for (const range of ['week', 'month', 'year']) for (const providerId of [null, 'claude-code', ...items.map((i) => i.id)]) data[`${range}|${providerId}`] = await getInsights({ range, providerId });
  return { settings: demoSettings, snapshot: { mode: 'demo', items }, data };
}

const kit = await launch();

describe('insights panel', { skip: kit ? false : 'Playwright is not installed' }, () => {
  let p;
  const open = async (query = '', options = {}) => { await p?.context().close(); p = await kit.page(query, { area: 'insights', reducedMotion: 'reduce', ...options }); p.setDefaultTimeout(3000); return p; };
  const text = (sel = '.in-body') => p.locator(sel).first().innerText().then((s) => s.replace(/[\u00a0\u202f\u2009]/g, ' '));
  const loaded = () => p.waitForFunction(() => document.querySelector('#root').getAttribute('aria-busy') === 'false');
  const tab = async (name) => { await p.getByRole('tab', { name }).click(); await loaded(); };
  const pick = async (name, wait = true) => { await p.getByRole('radio', { name, exact: true }).click(); if (wait) await loaded(); };
  const asked = () => p.evaluate(() => t.calls.filter((c) => c[0] === 'getInsights').map((c) => c[1]));
  after(async () => { await p?.context().close(); await kit?.close(); });

  test('every case in every view: no errors, no odd words, nothing wider than the panel', async () => {
    for (const fixture of Object.keys(FIXTURES)) {
      await open(`fixture=${fixture}&locale=${fixture === 'yen' ? 'ja-JP' : fixture === 'huge' ? 'de-DE' : 'en-US'}`);
      for (const view of ['Recap', 'Heatmap', 'Models']) {
        await tab(view);
        for (const range of { Recap: ['Day', 'Week', 'Month'], Heatmap: ['Month', 'Year'], Models: ['Week', 'Month', 'Year'] }[view]) {
          await pick(range);
          const where = `${fixture} ${view} ${range}`;
          assert.doesNotMatch(await text(), /NaN|undefined|null|Infinity|\[object|Invalid/, where);
          const wide = await p.evaluate(() => [...document.querySelectorAll('.in-body *')].filter((e) => !e.closest('.in-cal, .in-sr') && e.getBoundingClientRect().width && (e.getBoundingClientRect().right > document.querySelector('.in-content').getBoundingClientRect().right - 14 || e.getBoundingClientRect().left < document.querySelector('.in-content').getBoundingClientRect().left + 14)).map((e) => `${e.tagName}.${e.getAttribute('class')} ${e.textContent.slice(0, 40)}`));
          assert.deepEqual(wide, [], where);
          assert.ok(await p.evaluate(() => t.panel.height() <= 560 && t.panel.height() > 100), where);
        }
      }
      assert.deepEqual(p.errors, [], fixture);
    }
  });

  test('a flat plan is never called spent, and says what it is worth', async () => {
    await open('fixture=one&range=month');
    const body = await text();
    assert.doesNotMatch(body, /spent|left|over/i);
    assert.match(body, /€381 at API prices/);
    assert.match(body, /3\.9×\s*your €100 plan/);
    assert.match(body, /You pay €100 a month/);
    assert.match(await p.locator('.in-bars').getAttribute('aria-label'), /^€381 at API prices, 3\.9 times your €100 plan$/);
    await pick('Week');
    assert.match(await text(), /what you pay\s+You pay €22\.27 for the week \(€100 a month\)/);
    await open('fixture=below&range=month&provider=claude-code');
    assert.match(await text(), /0\.23×/);
    await open('fixture=week&range=month&provider=claude-code');
    assert.match(await text(), /On record: 5 of these 30 days, since Dec 22/);
    assert.match(await text(), /You pay €15\.60 for the 5 days on record/);
  });

  test('too little history: no verdict on the plan yet', async () => {
    await open('fixture=first&provider=claude-code');
    assert.match(await text(), /What your €100 plan is worth shows after three days of history/);
    assert.match(await text('.in-hero'), /at API prices/);
  });

  test('an API account is billed, not estimated, also when it reports no tokens', async () => {
    await open();
    await p.evaluate(async () => {
      t.settings.providers.push({ id: 'openrouter', kind: 'openrouter', name: 'OpenRouter', icon: 'openrouter', color: '#c4c4cc', enabled: true, plan: null });
      const real = t.source;
      t.source = (o) => { const d = real(o); for (const x of d.days) Object.assign(x, { tokens: 0, spent: 2, by: { openrouter: { tokens: 0, spent: 2 } } }); return { ...d, plans: [], totals: { spent: 14, tokens: 0 }, models: [{ model: '', title: 'OpenRouter', providerId: 'openrouter', spent: 14, tokens: 0, share: 1, priced: true }] }; };
      await t.panel.open({ view: 'recap' });
    });
    assert.match(await text('.in-hero'), /€14\.00 billed/);
    await tab('Heatmap');
    assert.match(await text('.in-read'), /0 tokens · €2\.00/);
    await pick('Money');
    await tab('Models');
    assert.match(await text(), /€14\.00 billed/);
  });

  test('without a price it asks, once, quietly; not somebody with a budget', async () => {
    await open('fixture=noplan&provider=codex');
    await p.getByRole('button', { name: 'Add what you pay' }).click();
    assert.deepEqual(await p.evaluate(() => t.asked), ['codex']);
    await open('fixture=pay');
    assert.equal(await p.getByRole('button', { name: 'Add what you pay' }).count(), 0);
    await open('fixture=noplan&noask=1');
    assert.equal(await p.getByRole('button', { name: 'Add what you pay' }).count(), 0);
  });

  test('copies the recap of the app; its own words for one tool', async () => {
    await open('fixture=rich&range=day');
    await p.getByRole('button', { name: 'Copy recap' }).click();
    await p.getByRole('button', { name: 'Copied' }).waitFor();
    assert.deepEqual(await p.evaluate(() => t.copied), ['recap of the day']);
    await open('fixture=one&bare=1&range=month');
    await p.getByRole('button', { name: 'Copy recap' }).click();
    await p.getByRole('button', { name: 'Copied' }).waitFor();
    const [copied] = await p.evaluate(() => t.copied);
    assert.match(copied, /347M tokens, €381 at API prices\n3\.9× my €100 plan\nBusiest day: Tue, Dec 15 \(26\.7M\)/);
  });

  test('the year is drawn with few nodes and starts at today', async () => {
    await open('view=heatmap');
    assert.ok(await p.locator('.in-map.year svg *').count() < 30);
    const strip = await p.locator('.in-cal').evaluate((e) => [e.scrollWidth - e.clientWidth - e.scrollLeft, e.scrollWidth]);
    assert.ok(strip[0] <= 1 && strip[1] > 600);
    assert.match(await text('.in-read'), /Today, December 26/);
  });

  test('pointer: the line above follows, and falls back to the chosen day', async () => {
    await open('view=heatmap&range=month');
    const box = await p.locator('.in-map.day .in-cells').boundingBox();
    const day = (col, row) => [box.x + 2 + (col + 0.5) * (304 / 7) - 2, box.y + 2 + 18 + row * 30 + 13];
    const h = await p.evaluate(() => t.panel.height());
    await p.mouse.move(...day(1, 4));
    assert.match(await text('.in-read'), /Tuesday, December 22/);
    await p.mouse.click(...day(2, 3));
    await p.mouse.move(...day(3, 3));
    assert.match(await text('.in-read'), /Thursday, December 17/);
    await p.mouse.move(5, 5);
    assert.match(await text('.in-read'), /Wednesday, December 16/);
    const hours = await p.locator('.in-map.hour .in-cells').boundingBox();
    await p.mouse.move(hours.x + 2 + 14.5 * (276 / 24), hours.y + 2 + 13 * 1 + 5);
    assert.match(await text('.in-read'), /Tuesday, 2 – 3 PM/);
    assert.equal(await p.evaluate(() => t.panel.height()), h);
  });

  test('touch: a tap picks a day', async () => {
    await open('view=heatmap&range=month', { hasTouch: true, isMobile: true });
    const box = await p.locator('.in-map.day .in-cells').boundingBox();
    await p.touchscreen.tap(box.x + 20, box.y + 20 + 60 + 12);
    assert.match(await text('.in-read'), /Monday, December 7/);
  });

  test('keyboard and VoiceOver in the heatmap', async () => {
    await open('view=heatmap');
    const days = p.getByRole('slider', { name: 'Days of the year' });
    await p.getByRole('radio', { name: 'Tokens' }).focus();
    await p.keyboard.press('Tab');
    assert.ok(await days.evaluate((e) => e === document.activeElement));
    assert.match(await days.getAttribute('aria-valuetext'), /^Saturday, December 26: 2\.6 million tokens, €2\.65 at API prices$/);
    await p.keyboard.press('ArrowLeft');
    assert.match(await days.getAttribute('aria-valuetext'), /^Saturday, December 19/);
    await p.keyboard.press('ArrowUp');
    assert.match(await text('.in-read'), /Friday, December 18/);
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('ArrowRight');
    assert.match(await text('.in-read'), /December 25/, 'stops at the end');
    await p.keyboard.press('Home');
    assert.match(await text('.in-read'), /December 27/);
    assert.equal(await p.locator('.in-cal').evaluate((e) => Math.max(0, e.scrollLeft)), 0);
    await p.keyboard.press('Tab');
    await p.keyboard.press('ArrowDown');
    assert.match(await p.getByRole('slider', { name: 'Weekdays and hours' }).getAttribute('aria-valuetext'), /^Tuesday, /);
    assert.match(await p.locator('.in-body > .in-sr').textContent(), /days on record\. Busiest day: .* Busiest hour: /);
    await p.getByRole('button', { name: 'Show as table' }).click();
    assert.equal(await p.getByRole('table').count(), 3);
    await p.getByRole('button', { name: 'Show as heatmap' }).click();
    assert.equal(await p.getByRole('slider').count(), 2);
    assert.ok(await p.getByRole('button', { name: 'Show as table' }).evaluate((e) => e === document.activeElement));
  });

  test('tabs with the arrow keys; Escape and the cross close', async () => {
    await open();
    await p.evaluate(() => t.panel.focus());
    await p.keyboard.press('ArrowRight');
    assert.equal(await p.getByRole('tab', { name: 'Heatmap' }).getAttribute('aria-selected'), 'true');
    assert.ok(await p.getByRole('tab', { name: 'Heatmap' }).evaluate((e) => e === document.activeElement));
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => t.closed), 1);
    await p.evaluate(() => t.panel.open({ view: 'models', providerId: 'codex' }));
    await p.getByRole('button', { name: 'Close insights' }).click();
    assert.equal(await p.evaluate(() => t.closed), 2);
    assert.deepEqual((await asked()).at(-1), { range: 'month', providerId: 'codex' });
  });

  test('filter: one tool, asked for once per choice, kept across tabs; none for a single tool', async () => {
    await open();
    await pick('Codex');
    await tab('Models');
    assert.deepEqual((await asked()).slice(1), [{ range: 'week', providerId: 'codex' }, { range: 'month', providerId: 'codex' }]);
    await p.locator('.in-models li').first().waitFor();
    assert.doesNotMatch(await text(), /Claude/);
    await open('fixture=one');
    assert.equal(await p.getByRole('radiogroup', { name: 'Tool' }).isVisible(), false);
  });

  test('models: the unpriced are flagged and stand last when ordered by money', async () => {
    await open('fixture=many&view=models');
    assert.equal(await p.locator('.in-models li').count(), 8);
    await pick('Money');
    await p.getByRole('button', { name: /^Show \d+ more$/ }).click();
    const last = p.locator('.in-models li').last();
    assert.match(await last.innerText(), /price not known/);
    assert.match(await text(), /no known price and are missing from the money/);
  });

  test('a slow answer never replaces a newer one; a failure can be tried again and never hides older figures', async () => {
    await open('delay=5');
    await p.evaluate(() => { const real = t.source; t.source = (o) => real(o); t.delay = 200; });
    await pick('Month', false);
    await p.evaluate(() => { t.delay = 5; });
    await pick('Day');
    await p.waitForTimeout(350);
    assert.match(await text('.in-hero'), /Today/);
    await open('fail=1');
    assert.match(await text(), /The history file is damaged\./);
    await p.evaluate(() => { t.fail = false; });
    await p.getByRole('button', { name: 'Try again' }).click();
    await p.locator('.in-hero').waitFor();
    await open('old=1');
    assert.match(await text(), /can’t read the history/);
  });

  test('a new snapshot refreshes in place: focus, chosen day and scroll stay', async () => {
    await open('view=heatmap');
    await p.getByRole('radio', { name: 'Tokens' }).focus();
    await p.keyboard.press('Tab');
    for (let i = 0; i < 30; i += 1) await p.keyboard.press('ArrowLeft');
    const before = [await text('.in-read'), await p.locator('.in-cal').evaluate((e) => e.scrollLeft)];
    await p.evaluate(() => { const real = t.source; t.source = (o) => { const d = real(o); d.days.at(-1).tokens += 1e6; d.totals.tokens += 1e6; return d; }; t.now += 20000; t.panel.update({ mode: 'live' }); });
    await p.waitForFunction(() => t.calls.filter((c) => c[0] === 'getInsights').length === 2);
    await p.waitForTimeout(60);
    assert.deepEqual([await text('.in-read'), await p.locator('.in-cal').evaluate((e) => e.scrollLeft)], before);
    assert.ok(await p.getByRole('slider', { name: 'Days of the year' }).evaluate((e) => e === document.activeElement));
    await p.keyboard.press('End');
    assert.match(await text('.in-read'), /3\.6M tokens/);
  });

  test('loading keeps quiet, closing cancels, sizes are announced', async () => {
    await open('nowait=1&delay=150');
    assert.match(await text(), /Reading your history/);
    await p.locator('.in-hero').waitFor();
    assert.ok(await p.evaluate(() => t.heights.length >= 1 && t.heights.at(-1) === t.panel.height()));
    await p.evaluate(() => { t.panel.open({ view: 'models' }); t.panel.close(); });
    await p.waitForTimeout(250);
    assert.equal(await p.locator('.in-models').count(), 0);
  });

  test('themes: tools and accent change at once, without asking for data', async () => {
    await open('fixture=rich&view=models');
    const bar = () => p.locator('.in-share path').nth(1).getAttribute('fill');
    assert.equal(await bar(), '#e8636f');
    await p.evaluate(() => { t.settings.theme = { name: 'neon', accent: null, code: true }; t.panel.update({ mode: 'live' }); });
    assert.equal(await bar(), '#ff4f8b');
    assert.equal((await asked()).length, 1);
  });

  test('demo mode: only the demo’s own tools, once each, by name; its plan shows', async () => {
    await open();
    const demo = await demoData();
    await p.evaluate(async (d) => {
      t.live = [t.settings, t.source];
      t.settings = d.settings;
      t.source = ({ range, providerId }) => d.data[`${range}|${providerId}`];
      t.panel.update(d.snapshot);
      await t.panel.open({ view: 'recap', range: 'month' });
    }, demo);
    const tools = () => p.getByRole('radiogroup', { name: 'Tool' }).getByRole('radio').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.textContent));
    assert.deepEqual(await tools(), ['All', 'Codex', 'Claude Code', 'Decider']);
    assert.match(await text('.in-value'), /Claude Code Pro\s+€[\d.]+ at API prices\s+[\d.]+×\s*your €20 plan\s+You pay €20 a month/);
    assert.match(await text('.in-hero'), /sample numbers/);
    assert.equal(await p.locator('.in-bars path').first().getAttribute('fill'), '#e8636f');
    await tab('Models');
    assert.equal(await p.locator('.in-models .in-sr').first().textContent().then((n) => ['Codex', 'Claude Code', 'Decider'].includes(n)), true);
    // Opened from a ring of the settings, before any snapshot came: the counterpart is picked, and the others can still be reached.
    await open('nowait=1&delay=20');
    await p.evaluate(async (d) => {
      t.panel.close();
      t.settings = d.settings;
      t.edge.getState = async () => ({ snapshot: d.snapshot });
      t.source = ({ range, providerId }) => d.data[`${range}|${providerId}`];
      await t.panel.open({ view: 'recap', providerId: 'claude-code' });
    }, demo);
    assert.deepEqual(await tools(), ['All', 'Codex', 'Claude Code', 'Decider']);
    assert.equal(await p.getByRole('radio', { name: 'Claude Code' }).getAttribute('aria-checked'), 'true');
    assert.match(await text('.in-value'), /Pro/);
    // Back to the real figures: no trace of the demo.
    await p.evaluate(() => { const s = t.settings; t.settings = { ...s, mode: 'live' }; t.source = () => ({ range: 'week', since: null, days: [], hours: [], totals: {}, models: [], plans: [], facts: {} }); t.panel.update({ mode: 'live', items: [] }); });
    await loaded();
    assert.deepEqual(await tools(), ['All', 'Codex', 'Claude Code', 'Gemini CLI']);
    assert.match(await text(), /No history yet/);
  });

  test('ten tools: every filter can be reached, nothing is cut', async () => {
    await open();
    await p.evaluate(async () => {
      for (let i = 0; i < 7; i += 1) t.settings.providers.push({ id: `x${i}`, kind: 'codex', name: `Tool ${i}`, icon: 'generic', color: '#6cb6ff', enabled: true, plan: null });
      await t.panel.open({ view: 'recap' });
    });
    const boxes = await p.locator('.in-filters button').evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); const r = document.querySelector('#root').getBoundingClientRect(); return b.left >= r.left && b.right <= r.right && b.width >= 26; }));
    assert.equal(boxes.length, 14);
    assert.ok(boxes.every(Boolean));
  });

  test('names from logs are text, never markup', async () => {
    await open('view=models');
    await p.evaluate(async () => { const real = t.source; t.source = (o) => { const d = real(o); d.models[0].title = '<img src=x onerror=alert(1)>'; return d; }; await t.panel.open({ view: 'models' }); });
    assert.equal(await p.locator('.in-body img').count(), 0);
    assert.match(await text(), /<img src=x/);
  });

  test('no filters, and motion only in opacity and transform', async () => {
    const { readFile } = await import('node:fs/promises');
    const css = (await readFile(new URL('../../src/renderer/panels/insights.css', import.meta.url), 'utf8')).replace(/\/\*[^]*?\*\//g, '');
    assert.ok(!/filter\s*:|mask|@keyframes/.test(css));
    for (const line of css.matchAll(/transition:([^;]+);/g)) assert.match(line[1], /^( (color|background|opacity) [\d.]+s,?)+$/);
  });
});
