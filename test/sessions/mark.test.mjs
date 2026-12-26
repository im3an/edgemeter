import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadPlaywright, serve } from './browser.mjs';

const playwright = loadPlaywright();
test('the marks on a ring', { skip: playwright ? false : 'Playwright is not installed' }, async (t) => {
  const server = await serve();
  const browser = await playwright.chromium.launch();
  t.after(async () => {
    await browser.close();
    server.close();
  });
  const open = async (query = '?one', reduced = false) => {
    const context = await browser.newContext({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url) && errors.push(m.text()));
    await page.goto(server.url + query);
    await page.waitForSelector('html[data-ready]');
    page.set = (state, count = 1, more = {}) => page.evaluate(([s, c, m]) => window.mark.set(s && { id: 'a', since: 1, state: s, ...m }, c), [state, count, more]);
    page.running = () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
    page.shown = (selector) => page.evaluate((q) => {
      const e = document.querySelector(q);
      return Boolean(e) && e.getBoundingClientRect().width > 0;
    }, selector);
    page.errors = errors;
    return page;
  };

  await t.test('nothing to say: nothing is built, nothing runs', async () => {
    const page = await open();
    assert.equal(await page.locator('.activity').count(), 0);
    await page.set('working');
    assert.equal(await page.running(), 1);
    await page.set(null);
    assert.equal(await page.running(), 0);
    assert.equal(await page.shown('.activity'), false);
    assert.deepEqual(page.errors, []);
  });

  await t.test('only transform and opacity move', async () => {
    const page = await open();
    const used = new Set();
    for (const state of ['working', 'waiting', 'done', 'error']) {
      await page.set(state);
      for (const p of await page.evaluate(() => document.getAnimations().flatMap((a) => a.effect.getKeyframes().flatMap((k) => Object.keys(k))))) used.add(p);
    }
    for (const k of ['offset', 'computedOffset', 'easing', 'composite']) used.delete(k);
    assert.deepEqual([...used].sort(), ['opacity', 'transform']);
    const code = readFileSync(path.join(import.meta.dirname, '../../src/renderer/parts/activity-mark.js'), 'utf8');
    assert.ok(!/requestAnimationFrame|setInterval|filter:|blur/.test(code));
  });

  await t.test('out of sight nothing runs, and it goes on afterwards', async () => {
    const page = await open();
    await page.set('working');
    await page.waitForTimeout(400);
    await page.evaluate(() => window.mark.show(false));
    assert.equal(await page.running(), 0);
    await page.set('working', 2);
    assert.equal(await page.running(), 0);
    await page.evaluate(() => window.mark.show(true));
    assert.equal(await page.running(), 1);
    await page.evaluate(() => window.mark.stop());
    assert.equal(await page.running(), 0);
    assert.equal(await page.locator('.activity').count(), 0);
  });

  await t.test('waiting: the glow comes twice, then the dot is still', async () => {
    const page = await open();
    await page.set('waiting');
    assert.ok(await page.running() >= 1);
    await page.waitForTimeout(2500);
    assert.equal(await page.running(), 0);
    assert.ok(await page.shown('.plate'));
    await page.set('waiting', 2);
    assert.equal(await page.textContent('.activity text'), '2');
    assert.equal(await page.running(), 0, 'one more is no reason to glow again');
  });

  await t.test('done: four seconds that could be seen, then gone, told once, and not again for the same session', async () => {
    const page = await open();
    await page.set('working');
    await page.set('done');
    await page.waitForTimeout(900);
    await page.evaluate(() => window.mark.show(false));
    await page.waitForTimeout(4200);
    assert.deepEqual(await page.evaluate(() => window.seen.length), 0, 'nobody could see it');
    await page.evaluate(() => window.mark.show(true));
    assert.ok(await page.shown('.plate'));
    await page.waitForTimeout(4000);
    assert.deepEqual(await page.evaluate(() => window.seen.map((a) => a.id)), ['a']);
    assert.equal(await page.shown('.activity'), false);
    assert.equal(await page.running(), 0);
    await page.set('done');
    assert.equal(await page.shown('.activity'), false);
    await page.set('done', 1, { since: 2 });
    assert.ok(await page.shown('.plate'));
  });

  await t.test('told apart without colour: another shape for every state, with and without motion', async () => {
    for (const reduced of [false, true]) {
      const page = await open('?one', reduced);
      const looks = new Set();
      for (const state of ['working', 'waiting', 'done', 'error']) {
        await page.set(state);
        await page.waitForTimeout(350);
        looks.add(await page.evaluate(() => JSON.stringify([...document.querySelectorAll('.activity :is(path, circle, rect, text)')]
          .filter((e) => !e.closest('defs') && e.getBoundingClientRect().width > 0).map((e) => e.getAttribute('d') ?? `${e.tagName}${e.getAttribute('rx')}`))));
        if (reduced) assert.equal(await page.running(), 0, state);
      }
      assert.equal(looks.size, 4);
    }
  });

  await t.test('on the island: bolder, without a number, and drawn twenty times a second', async () => {
    const page = await open('?one&size=20');
    await page.set('working', 3);
    assert.match(await page.evaluate(() => document.getAnimations()[0].effect.getTiming().easing), /steps/);
    assert.equal(await page.shown('.plate'), false);
    await page.set('error', 3);
    assert.ok(await page.shown('.plate'));
    assert.equal(await page.shown('.activity text'), false);
  });

  await t.test('words', async () => {
    const page = await open();
    assert.deepEqual(await page.evaluate(async () => {
      const { activityText, activityAge } = await import('/renderer/parts/activity-mark.js');
      return [activityText({ state: 'waiting', detail: 'permission' }), activityText({ state: 'error', detail: 'what' }), activityText(null),
        activityAge(1000, 2000), activityAge(0, 5 * 60000), activityAge(0, 3 * 3600e3), activityAge(5000, 0), activityAge(0, 3 * 86400e3)];
    }), ['Needs your permission', 'Stopped by an error', '', 'now', '5 min', '3 h', 'now', '3 d']);
  });
});
