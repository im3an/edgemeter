// The notch mode in a real page: what opens it, what holds it, what it leaves alone.
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { loadPlaywright, openPage, serve } from './browser.mjs';

const playwright = await loadPlaywright();
const it = (name, fn) => test(name, { skip: playwright ? false : 'Playwright is not installed' }, fn);
let browser;
let server;
before(async () => {
  if (!playwright) return;
  browser = await playwright.chromium.launch();
  server = await serve();
});
after(async () => {
  await browser?.close();
  server?.close();
});

const CX = 756;
const open = (options) => openPage(browser, server.url, options);
async function done(page) {
  assert.deepEqual(page.errors, []);
  await page.context().close();
}
const mode = async (page) => (await page.look()).state;
/** The middle of ring i on the page. */
const ringAt = (page, i) => page.evaluate((k) => {
  const { place } = window.mock.inspect();
  const box = document.getElementById('stage').getBoundingClientRect();
  return [box.left + place.rings[k], box.top + place.ringsY[k]];
}, i);
const last = async (page, name) => (await page.calls(name)).at(-1);

it('a pointer that stops on the notch opens it, one that rushes through does not', async () => {
  const page = await open();
  assert.equal(await mode(page), 'dot');
  for (let x = 500; x <= 1000; x += 40) { await page.mouse.move(x, 14); await page.pass(16); }
  await page.pass(300);
  assert.equal(await mode(page), 'dot', 'on the way to a menu');
  await page.mouse.move(CX + 110, 14);
  await page.pass(50);
  assert.equal(await mode(page), 'dot', 'not at once');
  await page.pass(120);
  assert.equal(await mode(page), 'rail');
  await page.pass(700);
  await page.mouse.move(CX, 320);
  await page.pass(300);
  assert.notEqual(await mode(page), 'dot', 'grace');
  await page.pass(250);
  assert.equal(await mode(page), 'dot');
  await done(page);
});

it('clicks belong to it only over the black, at rest and open', async () => {
  const page = await open();
  const over = async (x, y) => { await page.mouse.move(x, y); return (await page.look()).interactive; };
  assert.equal(await over(CX + 112, 12), true, 'ear');
  assert.equal(await over(CX + 150, 12), false, 'menu bar beside it');
  assert.equal(await over(CX, 45), false, 'below');
  await page.goState('rail');
  const { place } = await page.look();
  assert.equal(await over(CX + place.half - 6, 50), true);
  assert.equal(await over(CX + place.half + 20, 12), false, 'menu bar beside the tray');
  assert.equal(await over(CX, place.trayBottom + 12), false);
  assert.equal((await last(page, 'setInteractive'))[0], false);
  await done(page);
});

it('at rest nothing runs, whatever state it rests in', async () => {
  const page = await open();
  for (const state of ['dot', 'peek', 'rail', 'card:1', 'pinned:2', 'settings', 'insights', 'dot']) {
    await page.goState(state, 2600);
    const { running, phase } = await page.look();
    assert.deepEqual([state, running, phase], [state, false, 'rest']);
    const moving = await page.evaluate(() => document.getElementById('stage').getAnimations({ subtree: true }).filter((a) => a.playState === 'running' || a.effect.getComputedTiming().iterations === Infinity).length);
    assert.equal(moving, 0, state);
  }
  await done(page);
});

it('in every frame the black covers the notch and nothing readable is behind it', async () => {
  const page = await open();
  await page.evaluate(() => {
    window.check = () => {
      const { g } = window.mock.inspect().shape;
      const bad = [];
      if (g.neckHalf < 92.4 || g.bottom < 31.9) bad.push(`uncovered ${g.neckHalf} ${g.bottom}`);
      const [l, r, b] = [756 - 92, 756 + 92, 31];
      for (const node of document.querySelectorAll('.ear .ring, .ear-name, .ear-text, .tick, .head.left span, .meter .ring, .label b, .gear svg, .card.on .card-title, .peek b, .panel button, .panel h1')) {
        let seen = 1;
        for (let n = node; n && n.id !== 'stage'; n = n.parentElement) { const c = getComputedStyle(n); seen *= c.visibility === 'hidden' ? 0 : Number(c.opacity); }
        if (seen < 0.06 || !(node.textContent || node.children.length)) continue;
        const cut = document.querySelector('.cut').getBoundingClientRect();
        const inHold = Boolean(node.closest('.hold'));
        const a = node.getBoundingClientRect();
        const top = inHold ? Math.max(a.top, 32) : a.top;
        const bottom = inHold ? Math.min(a.bottom, cut.bottom) : a.bottom;
        if (a.width && bottom > top && a.right > l && a.left < r && top < b) bad.push(`${node.className?.baseVal ?? node.className} ${node.textContent} ${Math.round(a.left)}..${Math.round(a.right)} ${seen.toFixed(2)}`);
      }
      return bad;
    };
  });
  for (const state of ['rail', 'card:0', 'dot', 'peek', 'dot', 'settings', 'dot', 'pinned:2', 'insights', 'dot']) {
    await page.evaluate((s) => { window.mock.sidebar.goto(s); }, state);
    for (let i = 0; i < 26; i += 1) {
      await page.pass(33.3, 33.3);
      assert.deepEqual(await page.evaluate(() => window.check()), [], `${state}, frame ${i}`);
    }
  }
  await page.evaluate(() => window.mock.sessions(1, 'waiting'));
  for (let i = 0; i < 20; i += 1) { await page.pass(33.3, 33.3); assert.deepEqual(await page.evaluate(() => window.check()), [], `waiting, frame ${i}`); }
  await done(page);
});

it('keyboard: the shortcut opens it, arrows walk, down pins, Esc goes back step by step', async () => {
  const page = await open();
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
  await page.evaluate(() => window.mock.command('toggle'));
  await page.pass(700);
  assert.equal(await mode(page), 'card:0');
  assert.deepEqual(await last(page, 'setKeyboard'), [true]);
  assert.match(await focused(), /GPT/);
  await page.keyboard.press('ArrowRight');
  await page.pass(300);
  assert.equal(await mode(page), 'card:1');
  await page.keyboard.press('End');
  assert.equal(await focused(), 'Settings');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown');
  assert.match(await focused(), /^Pin/);
  await page.keyboard.press('Escape');
  await page.pass(200);
  assert.equal(await mode(page), 'rail');
  await page.keyboard.press('Escape');
  await page.pass(700);
  assert.equal(await mode(page), 'dot');
  assert.deepEqual(await last(page, 'setKeyboard'), [false]);
  await done(page);
});

it('a click opens the tool, or pins; what fails is said; the menu holds the tray', async () => {
  let page = await open();
  await page.goState('rail');
  let [x, y] = await ringAt(page, 1);
  await page.mouse.move(x, y);
  await page.pass(400);
  assert.equal(await mode(page), 'card:1');
  await page.mouse.click(x, y);
  assert.deepEqual(await last(page, 'openTool'), ['claude-code']);
  assert.equal(await mode(page), 'card:1');
  await page.evaluate(() => { window.answers = { openTool: { ok: false, message: 'Claude Code was not found.' } }; });
  const { place } = await page.look();
  await page.mouse.click(x, y);
  await page.pass(500);
  assert.equal(await page.locator('.notice.on').textContent(), 'Claude Code was not found.');
  assert.ok((await page.look()).g.bottom > place.openBottom + 15, 'it makes room');
  await page.evaluate(() => { window.mock.request(); });
  await page.pass(1500);
  assert.equal(await mode(page), 'request');
  assert.equal(await page.locator('.notice.on').count(), 0, 'it does not shine through a panel');
  await page.evaluate(() => { window.mock.withdraw?.(); });
  await page.pass(2500);
  await page.goState('card:1');
  await page.mouse.move(x, y);
  await page.mouse.click(x, y, { button: 'right' });
  assert.deepEqual(await last(page, 'showMenu'), [{ providerId: 'claude-code', pinned: false }]);
  await page.mouse.move(CX, 500);
  await page.pass(1500);
  assert.notEqual(await mode(page), 'dot', 'the menu is open');
  await page.evaluate(() => window.mock.command('menu:closed'));
  await page.pass(900);
  assert.equal(await mode(page), 'dot');
  await done(page);

  page = await open({ query: 'click=pin' });
  await page.goState('rail');
  [x, y] = await ringAt(page, 2);
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
  await page.pass(300);
  assert.equal(await mode(page), 'pinned:2');
  await page.mouse.move(CX, 500);
  await page.pass(1500);
  assert.equal(await mode(page), 'pinned:2');
  assert.deepEqual(await page.calls('openTool'), []);
  await done(page);
});

it('fingers, on a screen as narrow as a phone', async () => {
  const page = await open({ width: 360, height: 490, touch: true });
  await page.touchscreen.tap(180 - 110, 16);
  await page.pass(800);
  assert.equal(await mode(page), 'rail');
  const [x, y] = await ringAt(page, 1);
  await page.touchscreen.tap(x, y);
  await page.pass(400);
  assert.equal(await mode(page), 'card:1');
  await page.touchscreen.tap(x, y);
  await page.pass(400);
  assert.equal(await mode(page), 'pinned:1');
  await page.touchscreen.tap(x, y);
  await page.pass(200);
  await page.touchscreen.tap(180, 450);
  await page.pass(800);
  assert.equal(await mode(page), 'dot');
  assert.deepEqual(await page.calls('openTool'), []);
  await done(page);
});

it('two fingers on the trackpad: down opens, up closes, sideways steps', async () => {
  const page = await open();
  // As a trackpad reports it: three times the pixels in wheelDelta. A wheel with notches (page.mouse.wheel) steps instead.
  const swipe = async (x, y, dx, dy) => {
    for (let i = 0; i < 9; i += 1) {
      await page.evaluate((e) => document.elementFromPoint(e.clientX, e.clientY).dispatchEvent(new WheelEvent('wheel', { ...e, bubbles: true, cancelable: true })),
        { clientX: x, clientY: y, deltaX: dx, deltaY: dy, wheelDeltaX: -3 * dx, wheelDeltaY: -3 * dy });
      await page.pass(16);
    }
    await page.pass(600);
  };
  await swipe(CX + 112, 10, 0, -14); // natural scrolling: fingers down
  assert.notEqual(await mode(page), 'dot');
  await page.goState('card:0');
  await swipe(CX, 100, 14, 0);
  const at = await mode(page);
  assert.match(at, /^card:[12]$/);
  await page.mouse.move(CX, 100);
  const real = (ms) => new Promise((later) => { setTimeout(later, ms); }); // events carry the real time, not that of the page
  await real(400);
  await page.mouse.wheel(0, 100);
  await real(200);
  await page.pass(300);
  assert.equal(await mode(page), 'card:2', 'a notch of a mouse wheel');
  await real(400);
  await swipe(CX, 100, 0, 14);
  assert.equal(await mode(page), 'dot');
  await done(page);
});

it('a permission request opens by itself, takes no keys, and leaves when it is answered', async () => {
  const page = await open();
  await page.evaluate(() => { window.mock.request(); });
  await page.pass(1500);
  assert.equal(await mode(page), 'request');
  assert.deepEqual(await page.calls('setKeyboard'), []);
  assert.equal((await page.look()).ears, 'ask');
  const panel = await page.locator('.panel:not([inert])').boundingBox();
  const { g } = await page.look();
  assert.ok(panel.y >= 32 && panel.y + panel.height <= g.bottom + 1);
  await page.mouse.move(CX, 500);
  await page.pass(1500);
  assert.equal(await mode(page), 'request', 'it stays');
  await page.evaluate(() => window.mock.command('toggle'));
  assert.deepEqual(await last(page, 'setKeyboard'), [true]);
  await page.evaluate(() => { window.mock.withdraw?.(); });
  await page.pass(4000);
  assert.equal(await mode(page), 'dot');
  await done(page);
});

it('panels fit in and come back to the tray', async () => {
  for (const size of [{}, { width: 360, height: 490 }]) {
    const page = await open(size);
    for (const name of ['settings', 'costs', 'insights', 'welcome']) {
      await page.goState(name, 2600);
      assert.equal(await mode(page), name);
      const { g, place } = await page.look();
      assert.ok(g.bottom <= (size.height ?? 680) - 14 && Math.abs(g.bottom - place.panelBottom) < 0.5, name);
      const box = await page.locator('.panel:not([inert])').boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= (size.width ?? 1512) && box.width === 340, name);
      const wide = await page.evaluate(() => [...document.querySelectorAll('.panel:not([inert]) *')].filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX === 'auto').length);
      assert.equal(wide, 0, name);
    }
    await page.goState('settings');
    await page.keyboard.press('Escape');
    await page.pass(900);
    assert.match(await mode(page), /^(rail|dot)$/);
    await done(page);
  }
});

it('twelve tools: every ring lies in the black, on a wide screen and on a narrow one', async () => {
  for (const [width, rows] of [[1512, 1], [360, 2]]) {
    const page = await open({ width, height: 490, query: 'scenario=twelve' });
    await page.goState('card:11', 2200);
    const { place, g, state } = await page.look();
    assert.equal(state, 'card:11');
    assert.equal(place.rows, rows);
    assert.equal(place.rings.length, 12);
    for (const x of place.rings) assert.ok(Math.abs(x - g.cx) + place.ring / 2 < g.half - 8);
    const texts = await page.evaluate(() => [...document.querySelectorAll('.meter')].filter((m) => m.getBoundingClientRect().right > innerWidth).length);
    assert.equal(texts, 0);
    await page.evaluate(() => { document.querySelector('.meter').click(); });
    await done(page);
  }
});

it('reduced motion: there at once, without a morph', async () => {
  const page = await open({ reduced: true });
  await page.evaluate(() => { window.mock.sidebar.goto('rail'); });
  await page.pass(17);
  const { g, place } = await page.look();
  assert.ok(Math.abs(g.bottom - place.trayBottom) < 0.1 && Math.abs(g.half - place.half) < 0.1);
  await done(page);
});

it('colour themes: tried out in the settings they show at once, and go again', async () => {
  const page = await open();
  await page.goState('settings', 1800);
  const colors = () => page.evaluate(() => [document.getElementById('stage').style.getPropertyValue('--accent'), document.querySelector('.ear.left').style.getPropertyValue('--color')]);
  const before = await colors();
  await page.locator('.panel:not([inert]) :is(button, label)', { hasText: 'Neon' }).first().click();
  await page.pass(100);
  const tried = await colors();
  assert.notDeepEqual(tried, before);
  await page.evaluate(() => window.mock.command('collapse'));
  await page.pass(900);
  assert.deepEqual(await colors(), before);
  await done(page);
});

it('coding sessions: waiting widens the ears, done shows a check and goes, working stays small', async () => {
  const page = await open();
  const small = (await page.look()).rest.half;
  await page.evaluate(() => window.mock.sessions(0, 'working'));
  await page.pass(600);
  let now = await page.look();
  assert.deepEqual([now.subject, now.rest.half, now.running], ['codex', small, false]);
  await page.evaluate(() => window.mock.sessions(0, 'waiting'));
  await page.pass(900);
  now = await page.look();
  assert.equal(now.ears, 'waiting');
  assert.ok(now.rest.half > small + 15);
  assert.deepEqual(await page.evaluate(() => [document.querySelector('.ear-name').textContent, document.querySelector('.ear-text').textContent]), ['Codex', 'needs you']);
  assert.match(await page.locator('.sr').first().textContent(), /Codex needs you/);
  await page.evaluate(() => window.mock.sessions(0, 'done'));
  await page.pass(900);
  assert.equal((await page.look()).ears, 'done');
  await page.pass(4200, 1000 / 20);
  now = await page.look();
  assert.deepEqual([now.ears, now.rest.half], ['number', small]);
  await done(page);
});

it('a ring can be pulled out and put back; pulled a little, it springs back', async () => {
  const page = await open();
  await page.goState('rail');
  let [x, y] = await ringAt(page, 1);
  const drag = async (from, to) => { for (let i = 1; i <= 14; i += 1) { await page.mouse.move(x + i, from + ((to - from) * i) / 14); await page.pass(16); } };
  await page.mouse.move(x, y);
  await page.mouse.down();
  await drag(y, y + 45);
  assert.equal((await page.calls('floatStart')).length, 0);
  assert.ok((await page.look()).interactive);
  await page.mouse.up();
  await page.pass(200);
  assert.deepEqual([await page.calls('floatStart'), await page.calls('openTool')], [[], []], 'neither pulled out nor clicked');
  await page.goState('rail');
  [x, y] = await ringAt(page, 1);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await drag(y, y + 230);
  assert.equal((await page.calls('floatStart')).length, 1);
  assert.equal((await page.look()).place.rings.length, 2, 'the others close the gap');
  await page.pass(1300);
  await drag(y + 230, y + 60);
  assert.ok((await page.look()).guest, 'it is expected back');
  await page.mouse.up();
  await page.pass(300);
  assert.equal((await page.calls('floatDock')).length, 1);
  assert.equal((await page.look()).place.rings.length, 3);
  await page.pass(3000, 1000 / 30);
  assert.equal(await page.locator('.meter').count(), 3);
  assert.equal((await page.look()).running, false);
  await done(page);
});

it('a finger can pull a ring out, carry it and put it back', async () => {
  const page = await open({ width: 390, height: 490, touch: true });
  const input = await page.context().newCDPSession(page);
  // Real touches: only they are captured by the element they start on, which then loses the capture to the stage.
  const touch = (type, x, y) => input.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await page.goState('rail');
  const [x, y] = await ringAt(page, 1);
  const drag = async (from, to) => { for (let i = 1; i <= 16; i += 1) { await touch('touchMove', x + i / 2, from + ((to - from) * i) / 16); await page.pass(16); } };
  await touch('touchStart', x, y);
  await page.pass(16);
  await drag(y, y + 40);
  assert.ok(await page.evaluate(() => document.getElementById('stage').classList.contains('pulling')), 'still in the hand');
  await drag(y + 40, y + 260);
  assert.equal((await page.calls('floatStart')).length, 1);
  assert.equal((await page.calls('floatEnd')).length, 0);
  await drag(y + 260, y + 60);
  await touch('touchEnd');
  await page.pass(400);
  assert.deepEqual([(await page.calls('floatEnd')).length, (await page.calls('floatDock')).length], [1, 1]);
  await page.pass(2500, 1000 / 30);
  assert.equal(await page.locator('.meter').count(), 3);
  await done(page);
});

it('without the newer calls of the bridge a drag does nothing', async () => {
  const page = await open({ query: 'bare=1' });
  await page.goState('rail');
  const [x, y] = await ringAt(page, 1);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 90, { steps: 6 });
  await page.pass(100);
  await page.mouse.up();
  await page.pass(200);
  assert.equal((await page.look()).place.rings.length, 3);
  await done(page);
});

it('news: crossing a line peeks once and sinks back', async () => {
  const page = await open();
  await page.evaluate(() => { window.mock.cross(); });
  await page.pass(700);
  assert.equal(await mode(page), 'peek');
  assert.notEqual(await page.locator('.sr').first().textContent(), '');
  await page.pass(5200, 1000 / 20);
  assert.equal(await mode(page), 'dot');
  await done(page);
});

it('a display without a notch gets a small tab; the size of a notch may change while it runs', async () => {
  const page = await open({ query: 'real=0' });
  const { g } = await page.look();
  assert.ok(g.half * 2 <= 80 && g.bottom <= 24);
  await page.evaluate(async () => { const { settings } = await window.mock.state?.() ?? {}; window.mock.sidebar.setSettings(settings ?? null, 0, { real: true, width: 200, height: 38 }); });
  await page.pass(100);
  const next = (await page.look()).g;
  assert.ok(next.half >= 140 && Math.abs(next.bottom - 38) < 0.1);
  await done(page);
});

it('destroy leaves an empty stage and gives back pointer and keys', async () => {
  const page = await open();
  await page.goState('settings');
  await page.evaluate(() => window.mock.sidebar.destroy());
  await page.pass(500);
  assert.deepEqual(await page.evaluate(() => { const s = document.getElementById('stage'); return [s.childElementCount, s.className, s.getAttribute('style') || null]; }), [0, '', null]);
  await page.mouse.move(CX, 10);
  await page.pass(300);
  await done(page);
});
