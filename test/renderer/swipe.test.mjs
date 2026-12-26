// Trackpad and touch on the real sidebar: what a swipe, a step and a pinch do, and what they must leave alone.
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { loadPlaywright, openPage, serve } from './browser.mjs';

const playwright = await loadPlaywright();
const skip = playwright ? false : 'playwright is not installed';
let browser;
let server;
before(async () => {
  if (skip) return;
  browser = await playwright.chromium.launch();
  server = await serve();
});
after(async () => { await browser?.close(); server?.close(); });

async function start(t, options) {
  const page = await openPage(browser, server.url, { frozen: true, ...options });
  t.after(async () => { assert.deepEqual(page.errors, []); await page.context().close(); });
  page.calls = (name) => page.evaluate((n) => window.mock.calls.filter((c) => c[0] === n), name);
  await page.pass(600);
  return page;
}
/** One physical swipe: fingers move by (dx, dy) in all. With natural scrolling the content follows, so delta = -fingers. */
async function swipe(page, dx, dy, { ctrlKey = false, events = 10, lift = true } = {}) {
  for (let i = 0; i < events; i += 1) {
    await page.evaluate(([x, y, ctrl, [cx, cy]]) => {
      const target = document.elementFromPoint(cx, cy) ?? document.body;
      target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: x, deltaY: y, ctrlKey: ctrl, clientX: cx, clientY: cy }));
    }, [-dx / events, -dy / events, ctrlKey, page.at]);
    await page.pass(17);
  }
  if (lift) await page.pass(260);
}
const hover = async (page, x, y) => { page.at = [x, y]; await page.mouse.move(x, y); };

for (const side of ['right', 'left']) {
  test(`${side}: away from the edge opens, towards it closes, and it stays closed under the pointer`, { skip }, async (t) => {
    const page = await start(t, { query: `&edge=${side}` });
    const away = side === 'right' ? -1 : 1;
    const { place } = await page.look();
    const x = (u) => (side === 'right' ? 480 - u : u);
    await hover(page, x(4), place.dotY);
    await swipe(page, away * 120, 0);
    await page.pass(700);
    assert.equal((await page.look()).mode, 'rail');
    await swipe(page, -away * 120, 0);
    await page.pass(900);
    assert.equal((await page.look()).mode, 'dot');
    await page.pass(1500, 40);
    assert.equal((await page.look()).mode, 'dot', 'the pointer is still there, but it was closed on purpose');
  });
}

test('up and down steps through the rings, and the pointer does not take the choice back', { skip }, async (t) => {
  const page = await start(t);
  await page.evaluate(() => { window.mock.sidebar.goto('rail'); });
  await page.pass(900);
  const { place } = await page.look();
  await hover(page, 480 - 36, place.rings[0]);
  await page.pass(500);
  assert.equal((await page.look()).card, 'codex');
  await swipe(page, 0, -60);
  await page.pass(500);
  const second = (await page.look()).card;
  assert.notEqual(second, 'codex');
  await page.pass(600);
  assert.equal((await page.look()).card, second);
  await page.mouse.move(480 - 34, place.rings[2]);
  await page.pass(700);
  assert.notEqual((await page.look()).card, second, 'a pointer that moves chooses again');
});

test('stepping moves the card away from under a resting pointer: it stays open, takes the next swipe, and closes when the pointer goes', { skip }, async (t) => {
  const page = await start(t);
  const interactive = async () => (await page.calls('setInteractive')).at(-1)[1];
  const open = async () => {
    await page.evaluate(() => { window.mock.sidebar.goto('card:0'); });
    await page.pass(1200);
    const { g } = await page.look();
    await hover(page, 480 - 160, g.cardTop + 12);
    await page.pass(300);
    await swipe(page, 0, -60);
    await swipe(page, 0, -60);
    await page.pass(1500, 40);
    const now = await page.look();
    assert.ok(now.g.cardTop > page.at[1] + 20, 'the card is somewhere else now');
    assert.deepEqual([now.mode, now.card === null], ['rail', false]);
    assert.equal(await interactive(), true, 'the window still gets the wheel');
    return now.card;
  };
  const third = await open();
  await swipe(page, 0, 60);
  await page.pass(1200, 40);
  assert.notEqual((await page.look()).card, third);
  await swipe(page, -120, 0);
  assert.equal((await page.calls('saveSettings')).at(-1)[1].period, '7d');
  await swipe(page, 120, 0);
  await page.pass(900);
  assert.equal((await page.look()).mode, 'dot');
  await page.mouse.move(60, 700);
  await open();
  await page.mouse.move(60, 60, { steps: 3 });
  await page.pass(1500);
  assert.equal((await page.look()).mode, 'dot');
  assert.equal(await interactive(), false);
  await open();
  await page.mouse.down();
  await page.mouse.up();
  assert.equal(await interactive(), false, 'a click beside it is let through from then on');
  await page.pass(1500);
  assert.equal((await page.look()).mode, 'dot');
});

test('on the card: away is the next period, a pinch opens the insights and goes back', { skip }, async (t) => {
  const page = await start(t);
  await page.evaluate(() => { window.mock.sidebar.goto('card:1'); });
  await page.pass(1200);
  const { g } = await page.look();
  await hover(page, 480 - 160, (g.cardTop + g.cardBottom) / 2);
  await page.pass(200);
  await swipe(page, -120, 0);
  assert.equal((await page.calls('saveSettings')).at(-1)[1].period, '7d');
  assert.equal(await page.locator('.card.on .card-say').textContent(), 'Last 7 days');
  await swipe(page, 0, 60, { ctrlKey: true });
  await page.pass(1500);
  assert.equal((await page.look()).mode, 'insights');
  await swipe(page, 0, -60, { ctrlKey: true });
  await page.pass(1200);
  assert.equal((await page.look()).mode, 'rail');
});

test('too short: it leans that way and comes back to rest', { skip }, async (t) => {
  const page = await start(t);
  const { place, g } = await page.look();
  await hover(page, 480 - 30, place.dotY);
  await page.pass(100);
  await hover(page, 480 - 5, place.dotY);
  await swipe(page, -40, 0, { lift: false, events: 6 });
  const now = await page.look();
  assert.ok(now.mode === 'dot' && now.springs.tug > 0.1, `tug ${now.springs.tug}`);
  assert.ok(g.w < now.g.w);
  await page.mouse.move(100, 100);
  await page.pass(1500);
  assert.equal((await page.look()).springs.tug, 0);
  assert.equal((await page.look()).running, false);
});

test('a pinch never closes a question, and switched off nothing happens', { skip }, async (t) => {
  const page = await start(t);
  await page.evaluate(() => { window.mock.request('command'); });
  await page.pass(2500, 40);
  assert.equal((await page.look()).mode, 'request');
  await hover(page, 480 - 170, (await page.look()).place.panelTop + 60);
  await swipe(page, 0, -80, { ctrlKey: true });
  await page.pass(600);
  assert.equal((await page.look()).mode, 'request');
  assert.deepEqual(await page.calls('answerRequest'), []);
  const other = await start(t);
  await other.evaluate(() => { window.mock.set({ settings: { gestures: false } }); });
  const { place } = await other.look();
  other.at = [476, place.dotY];
  await swipe(other, -200, 0);
  assert.equal((await other.look()).mode, 'dot');
});
