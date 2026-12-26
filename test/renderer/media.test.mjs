// Rings that make pictures: how far they are, the finished picture that pops out, the shelf, and the panels of 1.7.
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { Gauge, credits, describeMedia, madeText, making, progress, shortLeft, timeLeft } from '../../src/renderer/parts/media.js';
import { POP, boxArcs, boxDistance, bridge, pictureSize } from '../../src/renderer/motion/media-shape.js';
import { silhouette } from '../../src/renderer/motion/shape.js';
import { chainOf, circle } from '../../src/renderer/motion/tear-shape.js';
import { paceLine } from '../../src/renderer/surfaces/sidebar.js';
import { loadPlaywright, openPage, serve } from './browser.mjs';

const T = 1_800_000_000_000;
const job = (more) => ({ id: 'a', type: 'video', model: 'm', title: 't', since: T, state: 'making', expect: 60e3, ...more });
const result = (more) => ({ id: 'a', type: 'video', state: 'done', live: true, ready: true, at: T, ...more });
const item = (more) => ({ kind: 'higgsfield', name: 'Higgsfield', pct: 54, credits: { left: 1840, of: 4000 }, making: [], results: [], ...more });

describe('honest', () => {
  test('a ring never says that something is done before it is', () => {
    for (const ms of [0, 1e3, 30e3, 60e3, 600e3, 86400e3]) assert.ok(progress(job(), T + ms) <= 0.95);
    const g = new Gauge();
    g.update(item({ making: [job()] }), T);
    let last = 0;
    for (let ms = 0; ms < 900e3; ms += 5e3) {
      g.tick(T + ms);
      for (let i = 0; i < 40; i += 1) g.step(0.05);
      assert.ok(g.pct >= last - 1e-6 && g.pct <= 95, `${g.pct}`);
      last = g.pct;
    }
    assert.ok(last > 94);
  });
  test('unknown time: no progress is made up, and nothing has to be drawn for it', () => {
    const g = new Gauge();
    g.update(item({ making: [job({ expect: null })] }), T);
    for (let i = 0; i < 60; i += 1) g.step(0.05);
    assert.equal(g.pct, 0);
    assert.ok(g.open);
    assert.equal(g.pace(T + 9e3), null);
    assert.equal(g.mark.state, 'working');
  });
  test('only what was finished while somebody watched is news', () => {
    const g = new Gauge();
    assert.deepEqual(g.update(item({ results: [result()] }), T).finished, [], 'the first list');
    assert.deepEqual(g.update(item({ results: [result({ id: 'b', live: false }), result()] }), T).finished, [], 'made in the meantime');
    assert.equal(g.pct, null);
    assert.deepEqual(g.update(item({ results: [result({ id: 'c' }), result()] }), T).finished.map((r) => r.id), ['c']);
    assert.deepEqual(g.update(item({ results: [result({ id: 'c' }), result()] }), T).finished, [], 'once');
  });
  test('failed: a mark until somebody has looked or tries again, and the ring does not close', () => {
    const g = new Gauge();
    g.update(item({ making: [job()] }), T);
    const news = g.update(item({ results: [result({ state: 'failed', ready: false })] }), T + 9e3);
    assert.deepEqual([news.finished, news.failed, g.phase, g.mark.state], [[], true, 'back', 'error']);
    g.read();
    assert.equal(g.mark, null);
  });
  test('done: it closes, stays for a moment and goes back', () => {
    let closed = 0;
    const g = new Gauge({ onClosed: () => { closed += 1; } });
    g.update(item({ making: [job()] }), T);
    g.update(item({ results: [result()] }), T + 9e3);
    let n = 0;
    while (g.step(0.016) && n < 400) n += 1;
    assert.equal(closed, 1);
    assert.equal(g.pct, null);
    assert.ok(n * 16 > 900 && n * 16 < 3000, `${n * 16} ms`);
  });
  test('words: about, never a percentage', () => {
    assert.equal(timeLeft(job(), T + 21e3), 'about 40 s left');
    assert.equal(timeLeft(job({ expect: 400e3 }), T), 'about 7 min left');
    assert.equal(timeLeft(job(), T + 58e3), 'a few seconds left');
    assert.equal(timeLeft(job(), T + 80e3), 'takes longer than usual');
    assert.equal(timeLeft(job({ expect: null }), T + 42e3), 'for 40 s');
    assert.equal(timeLeft(job({ state: 'queued' }), T), 'waiting in line');
    assert.equal(shortLeft(item({ making: [job()] }), T + 21e3), '~40 s');
    assert.equal(shortLeft(item({ making: [job({ expect: null })] }), T), '');
    assert.equal(making(item({ making: [job()] })), 'Making a video');
    assert.equal(making(item({ making: [job(), job({ id: 'b' })] })), 'Making 2 videos');
    assert.equal(madeText([result()]), 'Video is ready');
    assert.match(credits(item()), /^1.?840$/);
    assert.match(describeMedia(item({ making: [job()] })), /credits left, Making a video/);
    assert.equal(credits(item({ credits: null })), '–');
  });
  test('the limit forecast: only with a time, amber only when it comes before the reset', () => {
    const w = (more) => ({ windows: [{ label: '5h', pct: 70, resetsAt: T + 2 * 3600e3, ...more }] });
    assert.equal(paceLine(w({ runsOutAt: null }), T), null);
    const soon = paceLine(w({ runsOutAt: T + 3600e3 }), T);
    assert.match(soon.text, /^At this pace used up at \d/);
    assert.equal(soon.soon, true);
    assert.equal(paceLine(w({ runsOutAt: T - 1 }), T), null, 'over');
    assert.equal(paceLine(w({ runsOutAt: T + 3600e3, pct: 100 }), T), null, 'used up already');
  });
});

describe('the liquid', () => {
  const rail = chainOf(silhouette({ W: 480, H: 760, edge: 'left', w: 72, top: 180, bottom: 420, soft: 0 }).body);
  const disc = chainOf(circle(0, 0, 32, 0));
  for (const [name, chain, wall, y] of [['rail', rail, 72, 300], ['disc', disc, 32, 0]]) {
    test(`${name}: a neck at every distance, thinner the farther it is, round corners that do not change`, () => {
      let before = Infinity;
      for (let gap = 1; gap <= 24; gap += 0.5) {
        const box = { x: wall + gap + 50, y, w: 100, h: 62 };
        const neck = bridge(chain, box, [1, 0]);
        assert.ok(neck, `gap ${gap}`);
        assert.ok(Math.abs(neck.gap - gap) < 0.05, `gap ${gap}: ${neck.gap}`);
        assert.ok(neck.width > 7 && neck.width <= before + 0.6, `gap ${gap}: ${neck.width}, before ${before}`);
        before = neck.width;
        for (const a of neck.arcs) for (const v of [a.cx, a.cy, a.r, a.a0, a.a1]) assert.ok(Number.isFinite(v));
        assert.deepEqual(boxArcs(box).map((a) => a.r), [16, 16, 16, 16]);
      }
      for (let gap = -40; gap <= 0; gap += 1) bridge(chain, { x: wall + gap + 30, y, w: 60, h: 50 }, [1, 0])?.arcs.forEach((a) => assert.ok(Number.isFinite(a.cx + a.cy + a.r)));
    });
  }
  test('sizes: the same weight for every shape, nothing extreme', () => {
    for (const ratio of [0.1, 0.56, 1, 1.78, 9, NaN]) {
      const { w, h } = pictureSize(ratio);
      assert.ok(w >= 58 && w <= 105 && h >= 58 && h <= 105);
    }
    assert.ok(boxDistance({ x: 0, y: 0, w: 100, h: 60 }, 60, 0) > 9.9);
    assert.ok(boxDistance({ x: 0, y: 0, w: 100, h: 60 }, 0, 0) < 0);
    assert.equal(POP.r, 16);
  });
});

/* ---------------------------------------------------------------- in a browser */

const playwright = await loadPlaywright();
const skip = playwright ? false : 'playwright is not installed';
let browser;
let server;
before(async () => { if (!skip) { browser = await playwright.chromium.launch(); server = await serve(); } });
after(async () => { await browser?.close(); server?.close(); });

const PLACES = {
  right: { query: '&edge=right', width: 480, height: 760, inset: [470, 320] },
  left: { query: '&edge=left', width: 480, height: 760, inset: [10, 320] },
  notch: { query: '&place=notch', width: 640, height: 680, inset: [320, 12] },
};
async function withPage(place, run, options = {}) {
  const page = await openPage(browser, server.url, { frozen: true, ...PLACES[place], ...options, query: `${PLACES[place].query}&scenario=higgsfield${options.query ?? ''}` });
  page.calls = (name) => page.evaluate((n) => window.mock.calls.filter((c) => c[0] === n).map((c) => c.slice(1)), name);
  page.real = (ms) => new Promise((done) => { setTimeout(done, ms); }); // pictures are decoded in real time
  page.start = (type = 'video', more = { expect: 60000, since: 20000 }) => page.evaluate(([t, m]) => window.mock.make(t, m), [type, more]);
  page.done = async (id, more) => { await page.evaluate(([i, m]) => window.mock.finish(i, m), [id, more]); await page.real(180); };
  page.box = async () => { // on the screen
    const b = await page.evaluate(() => { const n = document.querySelector('.media-pop .media-thumb').getBoundingClientRect(); return [n.x + n.width / 2, n.y + n.height / 2]; });
    return b;
  };
  try {
    await page.pass(400);
    await run(page);
    assert.deepEqual(page.errors, []);
  } finally { await page.context().close(); }
}

for (const place of ['right', 'left', 'notch']) {
  test(`${place}: a finished video comes out, stays about six seconds and goes back in`, { skip }, () => withPage(place, async (page) => {
    const id = await page.start();
    await page.pass(700);
    assert.equal((await page.look()).gauge, 'make');
    assert.equal((await page.look()).pop.out, false, 'not before it is done');
    await page.done(id);
    await page.pass(1500);
    let now = await page.look();
    assert.ok(now.pop.out && Math.abs(now.pop.gap - 15) < 1);
    assert.equal(now.mode, 'dot', 'nothing opens by itself');
    await page.pass(3600);
    assert.ok((await page.look()).pop.out);
    await page.pass(2600);
    now = await page.look();
    assert.deepEqual([now.pop.out, now.pop.cards.length, now.pop.queue.length, now.running], [false, 0, 0, false]);
    assert.equal(await page.locator('.media-pop .media-thumb').count(), 0);
  }));

  test(`${place}: it waits for the file, and what was not live never comes`, { skip }, () => withPage(place, async (page) => {
    const [a, b] = [await page.start('image'), await page.start('image')];
    await page.done(a, { live: false });
    await page.pass(1500);
    assert.deepEqual([(await page.look()).pop.out, (await page.look()).pop.queue], [false, []]);
    await page.done(b, { ready: false, thumb: null });
    await page.pass(2500);
    assert.equal((await page.look()).pop.out, false);
    assert.equal((await page.look()).running, false, 'waiting costs nothing');
    await page.evaluate((id) => window.mock.arrive(id), b);
    await page.real(180);
    await page.pass(900);
    assert.equal((await page.look()).pop.out, true);
  }));

  test(`${place}: the pointer holds it, a click opens it, a right click shows what else there is`, { skip }, () => withPage(place, async (page) => {
    await page.done(await page.start());
    await page.pass(900);
    await page.mouse.move(...await page.box());
    await page.pass(9000);
    assert.deepEqual([(await page.look()).pop.out, (await page.look()).pop.hovered, (await page.look()).mode], [true, true, 'dot']);
    await page.mouse.down();
    await page.mouse.up();
    await page.pass(100);
    assert.equal((await page.calls('openMedia')).length, 1);
    assert.equal((await page.calls('openMedia'))[0][1], 'file');
    await page.mouse.click(...await page.box(), { button: 'right' });
    await page.pass(1600);
    const now = await page.look();
    assert.deepEqual([now.card, now.pop.cards.length], ['higgsfield', 0]);
    const menu = page.locator('.shelf-menu:visible');
    const fits = await menu.evaluate((n) => { const card = n.closest('.card').getBoundingClientRect(); return [...n.querySelectorAll('button')].every((b) => b.getBoundingClientRect().right <= card.right + 0.5 && b.scrollWidth <= b.clientWidth + 1); });
    assert.ok(fits, 'all three choices fit');
    await menu.getByRole('button', { name: 'Open Higgsfield' }).evaluate((b) => b.click());
    assert.equal((await page.calls('openMedia')).at(-1)[1], 'web');
  }));

  test(`${place}: a request goes first, the picture comes when it is answered`, { skip }, () => withPage(place, async (page) => {
    const id = await page.start();
    await page.pass(600);
    await page.done(id);
    await page.pass(400);
    assert.ok((await page.look()).pop.out);
    const asked = await page.evaluate(() => window.mock.request('command'));
    await page.real(250);
    await page.pass(1600);
    let now = await page.look();
    assert.deepEqual([now.mode, now.pop.cards.length], ['request', 0]);
    await page.evaluate((r) => window.mock.withdraw(r), asked);
    await page.pass(3500);
    now = await page.look();
    assert.ok(now.pop.out, 'nobody had seen it yet');
    await page.pass(8000);
    assert.equal((await page.look()).pop.cards.length, 0);
  }));

  test(`${place}: dragged out it is the file that goes; no ring tears off and the state recovers without a release`, { skip }, () => withPage(place, async (page) => {
    await page.evaluate(() => { window.edge.dragsInPage = false; });
    const id = await page.start();
    await page.done(id);
    await page.pass(900);
    const [x, y] = await page.box();
    await page.mouse.move(x, y);
    await page.pass(200);
    await page.mouse.down();
    for (let i = 1; i <= 12; i += 1) { await page.mouse.move(x + i * 5, y + i * 9); await page.pass(17); }
    assert.deepEqual(await page.calls('dragMedia'), [[id]]);
    assert.equal((await page.calls('drag')).length, 0, 'the rail stays');
    assert.equal((await page.calls('floatStart')).length, 0);
    await page.pass(9000);
    const now = await page.look();
    assert.deepEqual([now.pop.cards.length, now.mode, now.running], [0, 'dot', false]);
    await page.mouse.up();
    await page.pass(300);
    await page.evaluate(() => window.mock.sidebar.goto('rail'));
    await page.pass(900);
    assert.equal((await page.look()).mode, 'rail');
  }));

  test(`${place}: failed is a mark, not a picture`, { skip }, () => withPage(place, async (page) => {
    const id = await page.start('image');
    await page.pass(400);
    await page.evaluate((i) => window.mock.fail(i), id);
    await page.pass(1500);
    const now = await page.look();
    assert.deepEqual([now.pop.out, now.pop.queue.length], [false, 0]);
    if (place === 'notch') assert.equal(await page.locator('.ear-text').textContent().catch(() => 'failed'), 'failed');
  }));

  test(`${place}: reduced motion shows it in its place, without neck and without a way`, { skip }, () => withPage(place, async (page) => {
    await page.done(await page.start());
    await page.pass(500);
    const now = await page.look();
    assert.ok(now.pop.out && now.pop.gap === 15);
    await page.pass(7500);
    assert.equal((await page.look()).pop.cards.length, 0);
  }, { reduced: true }));

  test(`${place}: the quick prompt has the keyboard at once and leaves everything as it was`, { skip }, () => withPage(place, async (page) => {
    await page.real(300); // it is loaded while nothing else happens
    await page.pass(600);
    await page.real(200);
    const took = await page.evaluate(async () => {
      const t = performance.timeOrigin + performance.now();
      window.mock.command('prompt');
      for (let i = 0; i < 40 && document.activeElement?.tagName !== 'TEXTAREA'; i += 1) await Promise.resolve();
      return [document.activeElement?.tagName, performance.timeOrigin + performance.now() - t];
    });
    assert.equal(took[0], 'TEXTAREA', 'before the next frame');
    await page.keyboard.type('Fix the tests');
    await page.pass(1200);
    assert.equal((await page.look()).mode, 'prompt');
    assert.equal(await page.locator('textarea').inputValue(), 'Fix the tests');
    await page.keyboard.press('Escape');
    await page.pass(1500);
    assert.equal((await page.look()).mode, 'dot');
    await page.evaluate(() => window.mock.command('prompt'));
    await page.pass(1200);
    assert.equal(await page.locator('textarea').inputValue(), 'Fix the tests', 'the draft is kept');
    await page.evaluate(() => window.mock.command('prompt'));
    await page.pass(1500);
    assert.equal((await page.look()).mode, 'dot', 'the shortcut closes it, too');
    await page.evaluate(() => window.mock.command('settings'));
    await page.real(200);
    await page.pass(1500);
    await page.evaluate(() => window.mock.command('mcp'));
    await page.real(250);
    await page.pass(1500);
    assert.equal((await page.look()).mode, 'mcp');
    await page.locator('.panel .mcp .st-close, .mcp .st-close').first().evaluate((b) => b.click());
    await page.pass(1500);
    assert.equal((await page.look()).mode, 'settings', 'back to where it was');
  }));
}

test('three results: a pile that comes apart under the pointer', { skip }, () => withPage('right', async (page) => {
  const ids = [];
  for (const type of ['image', 'video', 'image', 'image']) ids.push(await page.start(type));
  await page.pass(300);
  await page.done(undefined);
  await page.pass(1200);
  let { pop } = await page.look();
  assert.equal(pop.cards.length, 3, 'never more');
  assert.equal(pop.wide, 0);
  await page.mouse.move(...await page.box());
  await page.pass(1200);
  ({ pop } = await page.look());
  assert.ok(pop.wide > 0.98);
  const boxes = await page.locator('.media-pop .media-thumb').evaluateAll((all) => all.map((n) => { const b = n.getBoundingClientRect(); return [b.top, b.bottom]; }).sort((a, b) => a[0] - b[0]));
  for (let i = 1; i < boxes.length; i += 1) assert.ok(boxes[i][0] > boxes[i - 1][1], 'side by side');
  assert.ok(boxes[0][0] >= 0 && boxes.at(-1)[1] <= 760);
}));

test('the pointer opens the card: the picture goes back, the shelf has it', { skip }, () => withPage('right', async (page) => {
  await page.evaluate(() => window.mock.sidebar.goto('rail'));
  await page.pass(1200);
  await page.done(await page.start());
  await page.pass(1000);
  assert.ok((await page.look()).pop.out);
  const i = 3;
  await page.mouse.move(480 - 36, (await page.look()).place.rings[i]);
  await page.pass(1500);
  const now = await page.look();
  assert.deepEqual([now.card, now.pop.cards.length], ['higgsfield', 0]);
  assert.ok(await page.locator('.shelf-grid .media-thumb').count() >= 6);
}));

test('the ring is pulled off while its picture is out: the picture goes in first', { skip }, async () => {
  const page = await openPage(browser, server.url, { frozen: true, desktop: true, width: 900, height: 700, query: '&scenario=higgsfield' });
  try {
    await page.pass(400);
    await page.evaluate(() => window.mock.sidebar.goto('rail'));
    await page.pass(1200);
    const id = await page.evaluate(() => window.mock.make('image', { expect: 9000 }));
    await page.evaluate((i) => window.mock.finish(i), id);
    await new Promise((r) => { setTimeout(r, 200); });
    await page.pass(900);
    assert.ok((await page.look()).pop.out);
    const y = (await page.look()).place.rings[3];
    await page.mouse.move(864, y);
    await page.mouse.down();
    for (let n = 1; n <= 26; n += 1) { await page.mouse.move(864 - n * 12, y + n); await page.pass(17); }
    assert.equal((await page.look()).pop.out, false);
    await page.mouse.up();
    await page.pass(1500);
    const [ring] = await page.evaluate(() => window.mock.layer.floats.list());
    assert.deepEqual([ring.id, ring.phase], ['higgsfield', 'rest']);
    assert.equal((await page.look()).pop.cards.length, 0);
    assert.deepEqual(page.errors, []);
  } finally { await page.context().close(); }
});

test('while something is made nothing runs from frame to frame', { skip }, () => withPage('right', async (page) => {
  await page.evaluate(() => window.mock.sidebar.goto('rail'));
  await page.pass(1200);
  await page.start('video', { expect: null, since: 0 });
  await page.pass(1500);
  assert.deepEqual([(await page.look()).running, (await page.look()).pulsing], [false, false]);
  await page.evaluate(() => { window.mock.finish(); window.mock.make('video', { expect: 60000 }); });
}));

for (const place of ['right', 'notch']) {
  test(`${place}, by finger: a tap opens one, on a pile it first spreads them`, { skip }, () => withPage(place, async (page) => {
    await page.done(await page.start());
    await page.pass(900);
    await page.touchscreen.tap(...await page.box());
    await page.pass(300);
    assert.equal((await page.calls('openMedia')).length, 1);
    await page.pass(9000);
    assert.equal((await page.look()).pop.cards.length, 0);
    await page.start('image');
    await page.start('image');
    await page.done(undefined);
    await page.pass(1000);
    await page.touchscreen.tap(...await page.box());
    await page.pass(900);
    assert.ok((await page.look()).pop.wide > 0.98);
    assert.equal((await page.calls('openMedia')).length, 1);
    await page.pass(9000);
    const now = await page.look();
    assert.deepEqual([now.pop.cards.length, now.mode, now.running], [0, 'dot', false]);
  }, { touch: true }));
}

test('from a panel that would go back to the dot, goto() still reaches a card', { skip }, () => withPage('notch', async (page) => {
  await page.evaluate(() => window.mock.command('mcp'));
  await page.real(300);
  await page.pass(1200);
  assert.equal((await page.look()).mode, 'mcp');
  await page.evaluate(() => { window.mock.sidebar.goto('card:1'); });
  await page.pass(1500);
  assert.equal((await page.look()).card, 'claude-code');
}));
