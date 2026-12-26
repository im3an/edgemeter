// Rings that are dragged out of the rail and back in, with the real pointer.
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

const state = (page) => page.evaluate(() => {
  const { mode, card, meters: _m, place, interactive } = window.mock.inspect();
  return {
    mode, card, place, interactive,
    rings: [...document.querySelectorAll('.meter:not([inert])')].map((n) => n.getAttribute('aria-label').split(',')[0]),
    drawn: [...document.querySelectorAll('.meter')].filter((n) => n.style.visibility !== 'hidden' && n.style.opacity !== '0').length,
    floats: window.mock.layer.floats.list().map((f) => f.phase),
    seen: [...document.querySelectorAll('.float-layer .float')].filter((n) => n.style.visibility !== 'hidden').length,

  };
});
async function start(t, options = {}) {
  const page = await openPage(browser, server.url, { desktop: true, width: 900, frozen: true, ...options });
  t.after(() => page.context().close());
  await page.evaluate(() => { window.mock.sidebar.goto('rail'); });
  await page.pass(1200);
  const { place } = await state(page);
  page.calls = (name) => page.evaluate((n) => window.mock.calls.filter((c) => c[0] === n), name);
  const left = options.query?.includes('left');
  return { page, place, x: left ? 36 : 864, out: left ? 1 : -1 };
}
async function drag(page, from, to, steps = 24) {
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps);
    await page.pass(17);
  }
}

for (const query of ['', '&edge=left']) {
  test(`out and back in${query && ' at the left edge'}: resistance, off, the gap closes, room is made`, { skip }, async (t) => {
    const { page, place, x, out } = await start(t, { query });
    const home = [x, place.rings[1]];
    await page.mouse.move(...home);
    await page.mouse.down();
    await drag(page, home, [x + out * 90, home[1]]);
    const box = await page.locator('.meter:nth-child(2) .meter-ring').boundingBox();
    const followed = Math.abs(box.x + box.width / 2 - x);
    assert.ok(followed > 45 && followed < 80, `the ring holds on: ${followed.toFixed(0)} of 90 px`);
    assert.deepEqual((await state(page)).floats, []);
    await drag(page, [x + out * 90, home[1]], [x + out * 330, home[1]]);
    let now = await state(page);
    assert.equal(now.floats.length, 1);
    assert.equal(now.rings.length, 2);
    await page.mouse.up();
    await page.pass(900);
    now = await state(page);
    assert.equal(now.seen, 1);
    assert.equal(now.drawn, 2, 'the rail does not draw it any more');
    assert.ok(now.place.rings.length === 2 && now.place.bottom - now.place.top < place.bottom - place.top, 'the gap has closed');
    const at = await page.evaluate(() => { const { x, y } = window.mock.layer.floats.list()[0]; return [x, y]; });
    await page.mouse.move(...at);
    await page.mouse.down();
    await drag(page, at, [x + out * 74, home[1]], 30);
    assert.equal((await state(page)).place.slotY !== undefined, true, 'a place is kept free');
    await drag(page, [x + out * 74, home[1]], home);
    await page.mouse.up();
    await page.pass(800);
    now = await state(page);
    assert.deepEqual(now.floats, []);
    assert.equal(now.rings.length, 3);
    assert.equal(now.seen, 0);
    assert.deepEqual(now.place.rings, place.rings);
    assert.deepEqual(page.errors, []);
  });
}

test('let go too early: it goes back, and the click is not a click', { skip }, async (t) => {
  const { page, place, x } = await start(t);
  const home = [x, place.rings[0]];
  await page.mouse.move(...home);
  await page.mouse.down();
  await drag(page, home, [x - 70, home[1]]);
  await page.mouse.up();
  await page.pass(700);
  const now = await state(page);
  assert.deepEqual([now.rings.length, now.floats.length, now.drawn], [3, 0, 3]);
  assert.deepEqual(await page.calls('openTool'), []);
  const box = await page.locator('.meter:nth-child(1) .meter-ring').boundingBox();
  assert.ok(Math.abs(box.y + box.height / 2 - home[1]) < 1.5);
});

test('along the edge the whole rail moves, from a ring too', { skip }, async (t) => {
  const { page, place, x } = await start(t);
  const home = [x, place.rings[1]];
  await page.mouse.move(...home);
  await page.mouse.down();
  await drag(page, home, [x - 10, home[1] + 60], 12);
  assert.equal(await page.evaluate(() => document.querySelector('#here').classList.contains('dragging')), true);
  await page.mouse.up();
  await page.pass(400);
  assert.deepEqual((await state(page)).floats, []);
});

test('never missing and never doubled while it is handed over', { skip }, async (t) => {
  const { page, place, x } = await start(t);
  const home = [x, place.rings[1]];
  await page.mouse.move(...home);
  await page.mouse.down();
  const counts = [];
  for (let i = 1; i <= 40; i += 1) {
    await page.mouse.move(x - i * 9, home[1]);
    await page.pass(17);
    const { drawn, seen } = await state(page);
    counts.push(drawn + seen);
  }
  await page.mouse.up();
  assert.deepEqual([...new Set(counts)], [3], counts.join(' '));
});

for (const query of ['', '&place=notch']) {
  test(`a request that comes while a ring is being pulled waits until it is let go${query && ' (notch)'}`, { skip }, async (t) => {
    const { page } = await start(t, { query });
    const box = await page.locator(query ? '.meter .ring >> nth=1' : '.meter:nth-child(2) .meter-ring').boundingBox();
    const from = [box.x + box.width / 2, box.y + box.height / 2];
    const by = query ? [0, 40] : [-40, 0];
    await page.mouse.move(...from);
    await page.evaluate(() => { window.mock.request('command'); });
    await page.pass(200); // it is about to open
    await page.mouse.down();
    await drag(page, from, [from[0] + by[0], from[1] + by[1]], 6);
    await page.pass(1500, 40);
    assert.equal((await state(page)).mode, 'rail', 'nothing opens under a hand that holds a ring');
    await page.mouse.up();
    for (let i = 0; i < 200 && (await state(page)).mode !== 'request'; i += 1) { await page.pass(17); await new Promise((r) => { setTimeout(r, 5); }); }
    assert.equal((await state(page)).mode, 'request');
    assert.deepEqual(page.errors, []);
  });
}
