// Pulling out, floating, throwing and docking in a real browser, with a clock that only runs when told to.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { line, loadPlaywright, openPage, serve } from './browser.mjs';

const pw = loadPlaywright();
const skip = pw ? false : 'playwright is not installed';
let browser;
let server;
before(async () => { if (!pw) return; server = await serve(); browser = await pw.chromium.launch(); });
after(async () => { await browser?.close(); server?.close(); });

const OUT = { right: [-1, 0], left: [1, 0], top: [0, 1] };
const off = ([x, y], side, out, along = 0) => { const [ox, oy] = OUT[side]; return [x + ox * out + (ox ? 0 : along), y + oy * out + (ox ? along : 0)]; };
const names = (page) => page.evaluate(() => window.test.body.events.map((e) => e.name));
const idle = (page) => page.evaluate(() => !window.test.layer.inspect().running && !window.test.body.ticker.running);
async function pull(page, id, side, out = 280, along = 10, frames = 30) {
  const m = await page.middle(id);
  await page.mouse.move(...m);
  await page.mouse.down();
  await page.drag(line(m, off(m, side, out, along), frames));
  return { from: m, to: off(m, side, out, along) };
}
async function open(options, fn) {
  const page = await openPage(browser, server.url, options);
  try { await fn(page); assert.deepEqual(page.errors, []); } finally { await page.context().close(); }
}

for (const side of ['right', 'left', 'top']) {
  test(`${side}: out, held, let go, back in`, { skip }, () => open({ query: `side=${side}` }, async (page) => {
    const { from, to } = await pull(page, 'codex', side);
    await page.pass(500);
    let [ring] = await page.list();
    assert.equal(ring.phase, 'held');
    assert.ok(Math.hypot(ring.x - to[0], ring.y - to[1]) < 1, 'it sits under the pointer');
    // Held still for long, then on: it must still follow.
    await page.pass(1500);
    const on = off(to, side, 40, 30);
    await page.drag(line(to, on, 6));
    await page.pass(300);
    [ring] = await page.list();
    assert.ok(Math.hypot(ring.x - on[0], ring.y - on[1]) < 1, 'it follows after a pause');
    await page.mouse.up();
    await page.pass(900);
    [ring] = await page.list();
    assert.equal(ring.phase, 'rest');
    assert.ok(Number.isInteger(ring.x) && Number.isInteger(ring.y));
    assert.ok(await idle(page), 'nothing runs at rest');
    await page.mouse.move(ring.x, ring.y);
    await page.mouse.down();
    await page.drag(line([ring.x, ring.y], from, 30));
    await page.mouse.up();
    await page.pass(1500);
    assert.deepEqual(await page.list(), []);
    const seen = await names(page);
    for (const n of ['pull', 'snap', 'break', 'touch', 'swallow', 'settled']) assert.equal(seen.filter((x) => x === n).length, 1, `${n} once: ${seen}`);
    assert.ok(await idle(page));
  }));

  test(`${side}: there is exactly one picture of the ring in every frame`, { skip }, () => open({ query: `side=${side}` }, async (page) => {
    const count = () => page.evaluate(() => [document.querySelector('.stage [data-id="codex"]'), document.querySelector('.float')].filter((n) => n && getComputedStyle(n).visibility !== 'hidden' && !n.hidden).length);
    const m = await page.middle('codex');
    await page.mouse.move(...m);
    await page.mouse.down();
    const each = async () => assert.equal(await count(), 1);
    await page.drag(line(m, off(m, side, 260), 12), each);
    await page.drag(line(off(m, side, 260), off(m, side, 20), 16), each);
    await page.mouse.up();
    for (let i = 0; i < 40; i += 1) { await page.pass(16.7); await each(); }
    assert.deepEqual(await page.list(), []);
  }));
}

test('a short press is a click, a short pull goes back, along the wall is not ours', { skip }, () => open({}, async (page) => {
  const m = await page.middle('codex');
  await page.mouse.move(...m); await page.mouse.down(); await page.drag(line(m, [m[0] - 5, m[1]], 3)); await page.mouse.up();
  await page.mouse.move(...m); await page.mouse.down(); await page.drag(line(m, [m[0] - 90, m[1]], 12)); await page.mouse.up(); await page.pass(1200);
  await page.mouse.move(...m); await page.mouse.down(); await page.drag(line(m, [m[0] - 3, m[1] + 40], 8)); await page.mouse.up();
  assert.deepEqual(await names(page), ['end:click', 'pull', 'end:back', 'swallow', 'settled', 'along']);
  assert.deepEqual(await page.list(), []);
  assert.ok(await idle(page));
}));

test('thrown it glides, slows down and stays inside', { skip }, () => open({}, async (page) => {
  await pull(page, 'codex', 'right', 300, -150, 14);
  await page.mouse.up();
  const [a] = await page.list();
  await page.pass(2500);
  const [b] = await page.list();
  assert.equal(b.phase, 'rest');
  assert.ok(b.x < a.x - 60, `${a.x} -> ${b.x}`);
  assert.ok(b.x >= 40 && b.y >= 64);
}));

test('without a pointer: out, moved with the arrows, back with Escape', { skip }, () => open({}, async (page) => {
  await page.evaluate(() => window.test.edge.floatOut('codex'));
  await page.pass(1500);
  const [a] = await page.list();
  assert.equal(a.phase, 'rest');
  await page.locator('.float .face').focus();
  assert.match(await page.locator('.float .face').getAttribute('aria-label'), /Codex.*Floating/s);
  await page.keyboard.press('ArrowLeft');
  assert.equal((await page.list())[0].x, a.x - 16);
  await page.keyboard.press('Escape');
  await page.pass(200);
  if ((await page.list()).length) { await page.keyboard.press('Escape'); }
  await page.pass(2500);
  assert.deepEqual(await page.list(), []);
  assert.ok(await idle(page));
}));

test('double click and the menu put it back', { skip }, () => open({ query: 'side=top' }, async (page) => {
  for (const way of ['double', 'menu']) {
    await page.evaluate(() => window.test.edge.floatOut('claude'));
    await page.pass(1500);
    const [r] = await page.list();
    if (way === 'double') await page.mouse.dblclick(r.x, r.y);
    else { await page.mouse.click(r.x, r.y, { button: 'right' }); await page.locator('.float-menu button').click(); }
    await page.pass(2500);
    assert.deepEqual(await page.list(), [], way);
  }
}));

test('the card opens on the side with room and lists sessions', { skip }, () => open({ query: 'sessions=1' }, async (page) => {
  await page.evaluate(() => { window.test.layer.floats.put('claude', { x: 840, y: 300, displayId: 1 }); });
  await page.pass(100);
  await page.mouse.move(840, 300);
  await page.waitForTimeout(100);
  await page.pass(900);
  assert.equal(await page.locator('.float .card.left').count(), 1);
  assert.equal(await page.locator('.float .sessions li').count(), 2);
  await page.mouse.move(300, 500);
  await page.pass(1200);
  assert.equal(await page.locator('.float.open').count(), 0);
}));

test('reduced motion: no liquid, no throw, everything still works', { skip }, () => open({ reduced: true }, async (page) => {
  const { from } = await pull(page, 'codex', 'right', 300, 0, 10);
  const [a] = await page.list();
  await page.mouse.up();
  await page.pass(300);
  const [b] = await page.list();
  assert.equal(b.phase, 'rest');
  assert.ok(Math.abs(a.x - b.x) <= 1);
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await page.drag(line([b.x, b.y], from, 10));
  await page.mouse.up();
  await page.pass(300);
  assert.deepEqual(await page.list(), []);
}));

test('a finger can do it, too', { skip }, () => open({ touch: true, width: 390, height: 700 }, async (page) => {
  const m = await page.middle('codex');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y]) => ({ x, y })) });
  await touch('touchStart', [m]);
  for (const p of line(m, [m[0] - 230, m[1] + 40], 20)) { await touch('touchMove', [p]); await page.pass(16.7); }
  await touch('touchEnd', []);
  await page.pass(1500);
  assert.equal((await page.list())[0].phase, 'rest');
}));

test('a small ring of a rail of twelve comes out at full size', { skip }, () => open({ query: 'count=12' }, async (page) => {
  await pull(page, 'tool-7', 'right');
  await page.mouse.up();
  await page.pass(1500);
  assert.equal((await page.list()).length, 1);
}));

for (const [side, scenario] of [['right', 'demo'], ['left', 'twelve'], ['top', 'demo'], ['top', 'twelve']]) {
  test(`the real ${side === 'top' ? 'island' : 'sidebar'} (${side}, ${scenario}): out and back in`, { skip }, () => open({ real: true, height: 700, query: `side=${side}&scenario=${scenario}` }, async (page) => {
    await page.pass(1500);
    const m = await page.locator('#stage .meter').nth(1).evaluate((n) => { const b = (n.querySelector('svg') ?? n).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; });
    const all = await page.locator('#stage .meter').count();
    await page.mouse.move(...m);
    await page.mouse.down();
    await page.drag(line(m, off(m, side, 250), 30));
    await page.pass(2000);
    assert.equal(await page.locator('#stage .meter').count(), all - 1, 'the others close the gap');
    const on = off(m, side, 290, 40);
    await page.drag(line(off(m, side, 250), on, 5));
    await page.pass(400);
    const [ring] = await page.list();
    assert.ok(Math.hypot(ring.x - on[0], ring.y - on[1]) < 1.5, 'still under the pointer');
    await page.drag(line(on, off(m, side, 20), 24));
    await page.mouse.up();
    await page.pass(2500);
    assert.deepEqual(await page.list(), []);
    assert.equal(await page.locator('#stage .meter').count(), all);
  }));
}

/** What of the rings lies over the visible panel of the request: the discs and open cards against its content. */
const covered = (page) => page.evaluate(() => {
  const box = (n) => { const b = n.getBoundingClientRect(); return { x0: b.left, y0: b.top, x1: b.right, y1: b.bottom }; };
  const panel = document.querySelector('.request');
  if (!panel) return ['no request'];
  const p = box(panel);
  return [...document.querySelectorAll('.float')].filter((n) => getComputedStyle(n).visibility !== 'hidden' && Number(getComputedStyle(n).opacity) > 0.02).flatMap((n) => {
    const r = box(n.querySelector('.ink path'));
    return r.x0 < p.x1 && r.x1 > p.x0 && r.y0 < p.y1 && r.y1 > p.y0 ? [n.querySelector('.face').ariaLabel] : [];
  });
});
for (const side of ['right', 'left', 'top']) {
  for (const reduced of [false, true]) {
    test(`a permission request (${side}${reduced ? ', reduced motion' : ''}): rings make room before Allow is ready, and come back`, { skip }, () => open({ real: true, width: 1100, height: 760, reduced, query: `side=${side}&scenario=twelve` }, async (page) => {
      await page.pass(600);
      const at = side === 'top' ? [[430, 120], [560, 200], [660, 90]] : side === 'left' ? [[150, 300], [260, 400], [330, 480]] : [[950, 300], [840, 400], [770, 480]];
      const before = await page.evaluate((at) => {
        const { floats } = window.test.layer;
        const ids = [...document.querySelectorAll('.meter')].map((n) => n.dataset.id).filter(Boolean);
        at.forEach(([x, y], i) => floats.put(ids[i] ?? `none-${i}`, { x, y, displayId: 1 }));
        return floats.list().map((r) => [r.id, r.x, r.y]);
      }, at);
      const id = await page.evaluate(() => window.test.mock.request('command'));
      let ready = false;
      for (let t = 0; t < 4000 && !ready; t += 33) {
        await page.pass(33);
        await page.waitForTimeout(1);
        ready = await page.evaluate(() => document.querySelector('.rq-foot')?.dataset.phase === 'ready');
        if (ready) assert.deepEqual(await covered(page), [], 'as soon as it can be allowed');
      }
      assert.ok(ready, 'it asks');
      await page.pass(800);
      assert.deepEqual(await covered(page), []);
      const moved = (await page.list()).filter((r, i) => r.x !== before[i][1] || r.y !== before[i][2]).length;
      assert.ok(moved > 0, 'they were in the way');
      assert.deepEqual(await page.evaluate(() => window.test.layer.floats.saved().map((r) => [r.id, r.x, r.y])), before);
      await page.evaluate((id) => window.test.mock.withdraw(id), id);
      await page.pass(3000);
      assert.deepEqual((await page.list()).map((r) => [r.id, r.x, r.y]), before);
    }));
  }
}

test('a permission request: an open card makes room as a whole, and none opens over the question', { skip }, () => open({ width: 1100, height: 620 }, async (page) => {
  await page.evaluate(() => window.test.layer.floats.put('codex', { x: 640, y: 300, displayId: 1 }));
  await page.locator('.float .face').click();
  await page.pass(900);
  const ink = () => page.locator('.float .ink path').evaluate((n) => { const b = n.getBoundingClientRect(); return [b.left, b.right]; });
  assert.ok((await ink())[1] > 900, 'the card is open to the right');
  const o = await page.locator('.stage').evaluate((n) => { const b = n.getBoundingClientRect(); return [b.left, b.top, b.width]; });
  await page.evaluate(([left, top]) => window.test.edge.floatAvoid({ x: 760 - left, y: 150 - top, width: 340, height: 330 }), o);
  await page.pass(1200);
  assert.ok((await ink())[1] <= 749, 'disc and card are beside it');
  // Closed, right above the question: no room for a card.
  await page.evaluate(() => { const { floats } = window.test.layer; floats.put('claude', { x: 900, y: 100, displayId: 1 }); });
  const claude = page.locator('.float', { has: page.locator('[aria-label^="Claude"]') });
  await claude.locator('.face').click();
  await page.pass(900);
  assert.equal(await claude.evaluate((n) => n.classList.contains('open')), false);
  await page.evaluate(() => window.test.edge.floatAvoid(null));
  await page.pass(900);
  await claude.locator('.face').click();
  await page.pass(900);
  assert.equal(await claude.evaluate((n) => n.classList.contains('open')), true);
}));
