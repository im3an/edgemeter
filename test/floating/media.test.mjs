// The floating ring that makes pictures: how far it is, the picture that comes out beside it, its card.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { loadPlaywright, openPage, serve } from './browser.mjs';

const pw = loadPlaywright();
const skip = pw ? false : 'playwright is not installed';
let browser;
let server;
before(async () => { if (!pw) return; server = await serve(); browser = await pw.chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

async function open(at, fn, options = {}) {
  const page = await openPage(browser, server.url, { real: true, query: 'side=right&scenario=higgsfield', ...options });
  page.view = () => page.evaluate(() => { const i = window.test.layer.inspect(); return { ...i.views.higgsfield, running: i.running, ring: i.list[0] }; });
  page.finish = async (type = 'image', more) => {
    await page.evaluate(([t, m]) => { const id = window.test.mock.make(t, { expect: 9000 }); window.test.mock.finish(id, m); }, [type, more]);
    await new Promise((r) => { setTimeout(r, 180); });
  };
  page.calls = (name) => page.evaluate((n) => window.test.mock.calls.filter((c) => c[0] === n).map((c) => c.slice(1)), name);
  try {
    await page.evaluate(([x, y]) => window.test.layer.floats.put('higgsfield', { x, y, displayId: 1 }), at);
    await page.pass(900);
    await fn(page);
    assert.deepEqual(page.errors, []);
  } finally { await page.context().close(); }
}

test('the ring fills while something is made, and nothing runs in between', { skip }, () => open([300, 300], async (page) => {
  await page.evaluate(() => window.test.mock.make('video', { expect: 60e3, since: 20e3 }));
  await page.pass(900);
  const now = await page.view();
  assert.deepEqual([now.gauge, now.pulsing, now.pop.out], ['make', true, false]);
  await page.evaluate(() => { window.test.mock.finish(undefined, { live: false }); window.test.mock.make('video', { expect: null }); });
  await page.pass(2500);
  assert.deepEqual([(await page.view()).pulsing, (await page.view()).running], [false, false]);
}));

for (const [name, at, side] of [['room on the right', [200, 300], 1], ['room on the left', [600, 300], -1]]) {
  test(`${name}: the picture comes out there, stays and goes back`, { skip }, () => open(at, async (page) => {
    await page.finish();
    await page.pass(1500);
    let now = await page.view();
    assert.ok(now.pop.out && Math.sign(now.pop.box.x) === side && Math.abs(now.pop.gap - 15) < 1);
    assert.ok(Math.abs(now.pop.box.x) + now.pop.box.w / 2 <= 276 && now.pop.box.h / 2 <= 96, 'inside the window it has in the app');
    await page.pass(6500);
    now = await page.view();
    assert.deepEqual([now.pop.cards, now.running, now.open], [[], false, false]);
  }));
}

test('several: under the pointer they come apart and stay within reach', { skip }, () => open([200, 300], async (page) => {
  await page.finish('video');
  await page.finish('video');
  await page.finish('image');
  await page.pass(900);
  const { box } = (await page.view()).pop;
  await page.mouse.move(200 + box.x, 300);
  await page.pass(1500);
  const now = await page.view();
  assert.ok(now.pop.wide > 0.98 && !now.open);
  const far = await page.locator('.float .media-pop .media-thumb').evaluateAll((all) => Math.max(...all.map((n) => n.getBoundingClientRect().right)));
  assert.ok(far + 4 <= 200 + 281, `${far}`);
  await page.mouse.move(700, 580);
  await page.pass(4000);
  assert.deepEqual((await page.view()).pop.cards, []);
}));

test('taken in the hand: the picture goes in and the ring follows; pointed at: first in, then the card', { skip }, () => open([200, 300], async (page) => {
  await page.finish();
  await page.pass(900);
  await page.mouse.move(200, 300);
  await page.mouse.down();
  for (let i = 1; i <= 20; i += 1) { await page.mouse.move(200 + i * 8, 300 + i * 4); await page.pass(17); }
  let now = await page.view();
  assert.deepEqual([now.ring.phase, now.pop.out], ['held', false]);
  assert.ok(Math.abs(now.ring.x - 360) <= 9, 'it keeps the place at which it was taken');
  await page.mouse.up();
  await page.mouse.move(700, 580);
  await page.pass(9000);
  assert.deepEqual((await page.view()).pop.cards, []);
  const { x, y } = (await page.view()).ring;
  await page.finish();
  await page.pass(2500);
  assert.ok((await page.view()).pop.out);
  await page.mouse.move(x, y);
  await page.pass(1600);
  now = await page.view();
  assert.deepEqual([now.open, now.pop.cards], [true, []]);
  const thumbs = page.locator('.float .media-strip .media-thumb');
  assert.equal(await thumbs.count(), 4);
  const inside = await page.evaluate(() => { const ink = document.querySelector('.float .ink path').getBoundingClientRect(); return [...document.querySelectorAll('.float .media-strip .media-thumb')].every((n) => { const b = n.getBoundingClientRect(); return b.left >= ink.left + 8 && b.right <= ink.right - 8 && b.bottom <= ink.bottom - 8; }); });
  assert.ok(inside, 'the row lies on black');
  const b = await thumbs.first().boundingBox();
  await page.mouse.move(b.x + 20, b.y + 20);
  await page.pass(1500);
  assert.ok((await page.view()).open, 'on a picture the card stays');
  await page.evaluate(() => { window.test.edge.dragsInPage = false; });
  await page.mouse.down();
  for (let i = 1; i <= 10; i += 1) { await page.mouse.move(b.x + 20 + i * 9, b.y + 20 + i * 12); await page.pass(17); }
  assert.equal((await page.calls('dragMedia')).length, 1);
  assert.equal((await page.view()).ring.phase, 'rest', 'the ring stays where it is');
  await page.pass(2500);
  assert.equal((await page.view()).open, false, 'without a release');
  await page.mouse.up();
}));

test('reduced motion: there and gone, no neck', { skip }, () => open([200, 300], async (page) => {
  await page.finish();
  await page.pass(400);
  const now = await page.view();
  assert.ok(now.pop.out && now.pop.gap === 15);
  await page.pass(7500);
  assert.deepEqual((await page.view()).pop.cards, []);
}, { reduced: true }));
