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
after(async () => {
  await browser?.close();
  server?.close();
});

async function withPage(options, run) {
  const page = await openPage(browser, server.url, { frozen: true, ...options });
  page.calls = (name) => page.evaluate((n) => window.mock.calls.filter((c) => c[0] === n).map((c) => c.slice(1)), name);
  try {
    await run(page);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}
const EDGE = 480;
async function openRail(page) {
  await page.mouse.move(EDGE - 4, (await page.look()).springs.dotY);
  await page.pass(120);
  await page.mouse.move(EDGE - 8, (await page.look()).springs.dotY + 1);
  await page.pass(1000);
}
async function overRing(page, i) {
  await page.mouse.move(EDGE - 36, (await page.look()).place.rings[i]);
  await page.pass(900);
}
const gearAt = (page) => page.evaluate(() => { const { cx, cy } = window.mock.inspect().shape.gear; return [480 - cx, cy]; });
async function openPanel(page) {
  await openRail(page);
  await page.mouse.move(...await gearAt(page));
  await page.pass(100);
  await page.mouse.down();
  await page.mouse.up();
  await page.pass(1500);
}

test('hover opens, leaving closes after the grace delay, idle does nothing', { skip }, () => withPage({}, async (page) => {
  assert.equal((await page.look()).mode, 'dot');
  await openRail(page);
  assert.equal((await page.look()).mode, 'rail');
  await overRing(page, 0);
  assert.equal((await page.look()).card, 'codex');
  await page.mouse.move(60, 60);
  await page.pass(330);
  assert.equal((await page.look()).mode, 'rail');
  await page.pass(1500);
  const end = await page.look();
  assert.equal(end.mode, 'dot');
  assert.equal(end.running, false);
  const d = () => page.evaluate(() => document.querySelector('.ink .body').getAttribute('d'));
  const rest = await d();
  await page.evaluate(() => {
    window.frames = 0;
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = (f) => { window.frames += 1; return raf(f); };
  });
  await page.pass(2000);
  assert.equal(await page.evaluate(() => window.frames), 0);
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  assert.equal(await d(), rest);
}));

test('coming back within the grace delay keeps it open', { skip }, () => withPage({}, async (page) => {
  await openRail(page);
  await overRing(page, 1);
  await page.mouse.move(60, 60);
  await page.pass(250);
  await page.mouse.move(EDGE - 150, (await page.look()).place.rings[1]);
  await page.pass(1200);
  const now = await page.look();
  assert.deepEqual([now.mode, now.card], ['rail', 'claude-code']);
}));

test('a pointer that only brushes the edge opens nothing', { skip }, () => withPage({}, async (page) => {
  await page.mouse.move(EDGE - 3, 319);
  await page.pass(20);
  await page.mouse.move(300, 319);
  await page.pass(300);
  assert.equal((await page.look()).mode, 'dot');
}));

test('the rail opening under a resting pointer counts as pointing at the ring', { skip }, () => withPage({}, async (page) => {
  await page.mouse.move(EDGE - 4, 319);
  await page.pass(55);
  await page.mouse.move(EDGE - 42, 325); // still outside the drop, inside the rail to come
  await page.pass(900);
  assert.equal((await page.look()).state, 'card:1');
}));

test('a diagonal move from ring to card does not switch rings; card to gear does not close', { skip }, () => withPage({}, async (page) => {
  await openRail(page);
  await overRing(page, 0);
  const { rings } = (await page.look()).place;
  // Through the zone of the second ring, on the way to the lower left of the first card.
  for (let i = 0; i <= 10; i += 1) {
    await page.mouse.move(EDGE - 36 - i * 13, rings[0] + i * 5.2);
    await page.pass(12, 12);
  }
  await page.pass(300);
  assert.equal((await page.look()).card, 'codex');
  const gear = await gearAt(page);
  const from = [EDGE - 200, rings[0] + 40];
  for (let i = 0; i <= 25; i += 1) {
    await page.mouse.move(from[0] + ((gear[0] - from[0]) * i) / 25, from[1] + ((gear[1] - from[1]) * i) / 25);
    await page.pass(16.7);
  }
  await page.pass(1000);
  assert.equal((await page.look()).mode, 'rail');
}));

test('pin keeps it open; clicking the pinned ring lets go', { skip }, () => withPage({}, async (page) => {
  await page.evaluate(() => window.mock.set({ settings: { click: 'pin' } }));
  await openRail(page);
  await overRing(page, 2);
  await page.mouse.down();
  await page.mouse.up();
  await page.pass(300);
  assert.equal((await page.look()).pinned, true);
  assert.equal(await page.locator('.card.on .pin').getAttribute('aria-pressed'), 'true');
  await page.mouse.move(40, 40);
  await page.pass(2500);
  assert.deepEqual([(await page.look()).mode, (await page.look()).card], ['rail', 'gemini-cli']);
  await overRing(page, 2);
  await page.mouse.down();
  await page.mouse.up();
  assert.equal((await page.look()).pinned, false);
  const pin = await page.locator('.card.on .pin').boundingBox();
  await page.mouse.click(pin.x + 13, pin.y + 13);
  assert.equal((await page.look()).pinned, true);
}));

test('a click on a ring opens its tool; the pin button pins; a right click keeps the rail until the menu is gone', { skip }, () => withPage({}, async (page) => {
  await openRail(page);
  await overRing(page, 1);
  await page.mouse.down();
  await page.mouse.up();
  await page.pass(500);
  assert.deepEqual(await page.calls('openTool'), [['claude-code']]);
  assert.equal((await page.look()).pinned, false);
  assert.equal(await page.locator('.notice.on').count(), 1, 'the mock cannot open anything and says so');
  await page.evaluate(() => { window.edge.showMenu = (x) => window.mock.calls.push(['showMenu', x]); });
  await page.mouse.click(EDGE - 36, (await page.look()).place.rings[1], { button: 'right' });
  assert.deepEqual(await page.calls('showMenu'), [[{ providerId: 'claude-code', pinned: false }]]);
  await page.mouse.move(30, 700);
  await page.pass(3000, 40);
  assert.equal((await page.look()).mode, 'rail');
  await page.evaluate(() => window.mock.command('menu:closed'));
  await page.pass(2500, 40);
  assert.equal((await page.look()).mode, 'dot');
  await page.evaluate(() => window.mock.command('pin:codex'));
  await page.pass(1500, 40);
  const l = await page.look();
  assert.deepEqual([l.mode, l.card, l.pinned], ['rail', 'codex', true]);
}));

test('a flat plan: its limits as bars, and money only at API prices', { skip }, () => withPage({ query: '&scenario=plan' }, async (page) => {
  await openRail(page);
  await overRing(page, 1);
  const card = page.locator('.card.on');
  assert.deepEqual(await card.locator('.limit b').allInnerTexts(), ['62%', '31%', '44%']);
  const text = await card.innerText();
  assert.match(text, /18\.40 at API prices/);
  assert.doesNotMatch(text, /Spent|Left|Over/);
  assert.match(await page.locator('.meter').nth(1).getAttribute('aria-label'), /at API prices/);
  await card.locator('.more').click();
  await page.pass(1500);
  assert.equal((await page.look()).mode, 'insights');
  await page.mouse.move(30, 700);
  await page.pass(3000, 40);
  assert.equal((await page.look()).mode, 'dot');
}));

test('code sessions: a mark on the ring while it is in sight, a line each in the card, errors go once read', { skip }, () => withPage({}, async (page) => {
  const running = () => page.evaluate(() => document.getAnimations().filter((a) => a.effect.getTiming().iterations === Infinity).length);
  await page.evaluate(() => window.mock.sessions(1, 'working'));
  await page.pass(300);
  assert.equal(await running(), 0, 'nothing turns behind the dot');
  assert.equal((await page.look()).running, false);
  await openRail(page);
  await page.mouse.move(EDGE - 36, (await page.look()).place.rings[0]);
  await page.pass(900);
  assert.ok(await running() > 0);
  assert.match(await page.locator('.meter').nth(1).getAttribute('aria-label'), /Working/);
  await page.evaluate(() => window.mock.sessions(1, 'error', 'working', 'waiting', 'done'));
  await overRing(page, 1);
  const rows = page.locator('.card.on .session');
  assert.deepEqual(await rows.evaluateAll((all) => all.map((r) => r.dataset.state)), ['waiting', 'error', 'done']);
  const { g } = await page.look();
  const last = await rows.last().boundingBox();
  assert.ok(last.y + last.height <= g.cardBottom, 'the last line is inside the card');
  await page.pass(1500, 40);
  assert.equal((await page.calls('seenSession')).length >= 1, true);
  assert.doesNotMatch(await page.locator('.card.on .sessions').innerText(), /Stopped/);
  // The open card grows and shrinks with its sessions.
  const height = async () => { const { g } = await page.look(); return Math.round(g.cardBottom - g.cardTop); };
  for (const [states, lines] of [[[], 0], [['working'], 1], [['working', 'done', 'waiting', 'working'], 3], [[], 0]]) {
    await page.evaluate((list) => window.mock.sessions(1, ...list), states);
    await page.pass(1500);
    assert.equal(await height(), 118 + (lines ? lines * 18 + 7 : 0), `${lines} lines`);
  }
  await page.evaluate(() => window.mock.sessions(1, 'working'));
  await page.mouse.move(30, 700);
  await page.pass(3000, 40);
  assert.equal((await page.look()).mode, 'dot');
  assert.equal(await running(), 0);
}));

test('the "!" keeps clear of the end of the arc', { skip }, () => withPage({ query: '&scenario=warn' }, async (page) => {
  await openRail(page);
  await page.pass(1500);
  const seen = await page.evaluate(async () => {
    const out = [];
    for (const pct of [85, 55, 62, 74, 80, 95, 160, 190]) {
      const { snapshot } = await window.edge.getState();
      snapshot.items = snapshot.items.map((i) => ({ ...i, pct, status: pct > 100 ? 'over' : 'warn' }));
      window.mock.sidebar.setSnapshot(snapshot);
      out.push([pct, document.querySelector('.meter').hasAttribute('data-flip')]);
    }
    return out;
  });
  assert.deepEqual(seen, [[85, false], [55, true], [62, true], [74, true], [80, false], [95, false], [160, true], [190, false]]);
}));

test('clicks reach the window only over the silhouette, reported only on change', { skip }, () => withPage({}, async (page) => {
  await openRail(page);
  await overRing(page, 1);
  await page.mouse.move(EDGE - 200, 100);
  await page.mouse.move(EDGE - 210, 100);
  assert.equal((await page.look()).interactive, false);
  await page.mouse.move(EDGE - 200, (await page.look()).place.rings[1]);
  assert.equal((await page.look()).interactive, true);
  await page.mouse.move(20, 700);
  await page.pass(2000);
  const calls = (await page.calls('setInteractive')).flat();
  calls.forEach((v, i) => assert.equal(v, i % 2 === 0, JSON.stringify(calls)));
  assert.equal(calls.at(-1), false);
}));

test('settings: gear opens, leaving closes, unsaved edits hold it open', { skip }, () => withPage({}, async (page) => {
  await openPanel(page);
  const now = await page.look();
  assert.equal(now.mode, 'settings');
  assert.equal(now.springs.w, 340);
  await page.mouse.move(20, 20);
  await page.pass(2000);
  assert.equal((await page.look()).mode, 'dot');
  assert.deepEqual((await page.calls('setKeyboard')).flat(), [true, false]);

  await openPanel(page);
  await page.getByText('Tokens', { exact: true }).first().click({ force: true });
  await page.pass(200);
  await page.mouse.move(20, 20);
  await page.pass(2000);
  assert.equal((await page.look()).mode, 'settings');
}));

test('the form is as tall as the outline in every frame, so its footer is never cut off', { skip }, () => withPage({ height: 1100 }, async (page) => {
  await openPanel(page);
  await page.evaluate(() => [...document.querySelectorAll('.panel button')].find((b) => b.textContent.includes('Behaviour')).click());
  const before = (await page.look()).springs.bottom;
  let grew = false;
  for (let i = 0; i < 40; i += 1) {
    await page.pass(16.7);
    const [outline, form, save] = await page.evaluate(() => {
      const { g } = window.mock.inspect().shape;
      const button = [...document.querySelectorAll('.panel button')].find((b) => /save/i.test(b.textContent));
      return [g.bottom, document.querySelector('.panel').getBoundingClientRect().bottom, button.getBoundingClientRect().bottom];
    });
    assert.ok(Math.abs(outline - form) < 1, `frame ${i}: outline ${outline}, form ${form}`);
    assert.ok(save <= outline - 8, `frame ${i}: save button ends at ${save}, outline at ${outline}`);
    grew ||= Math.abs(outline - before) > 5;
  }
  assert.ok(grew);
}));

test('dragging the rail moves it, a drag is not a click', { skip }, () => withPage({}, async (page) => {
  await openRail(page);
  const { rings } = (await page.look()).place;
  const y = (rings[0] + rings[1]) / 2 + 12;
  await page.mouse.move(EDGE - 36, y);
  await page.pass(500);
  await page.mouse.down();
  await page.mouse.move(EDGE - 36, y + 2);
  assert.equal((await page.calls('drag')).length, 0);
  for (let i = 1; i <= 8; i += 1) {
    await page.mouse.move(EDGE - 36, y + i * 10);
    await page.pass(16);
  }
  await page.mouse.up();
  await page.pass(800);
  const calls = await page.calls('drag');
  assert.equal(calls[0][0], 'start');
  assert.equal(calls.at(-1)[0], 'end');
  assert.ok(calls.slice(1, -1).every((c) => c[0] === 'move'));
  const now = await page.look();
  assert.equal(now.pinned, false);
  assert.ok(Math.abs(now.place.rings[0] - rings[0] - 80) < 1.5, `${now.place.rings[0] - rings[0]}`);
}));

test('hotkey: opens with focus, arrows move, Enter pins, Esc goes back step by step', { skip }, () => withPage({}, async (page) => {
  await page.evaluate(() => window.mock.set({ settings: { click: 'pin' } }));
  const focus = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'));
  await page.evaluate(() => window.mock.command('toggle'));
  await page.pass(1200);
  assert.deepEqual([(await page.look()).mode, (await page.look()).card], ['rail', 'codex']);
  assert.match(await focus(), /GPT-6\.3 Astra, 21% used, €0\.58 spent, €2\.19 left/);
  await page.keyboard.press('ArrowDown');
  await page.pass(600);
  assert.equal((await page.look()).card, 'claude-code');
  await page.keyboard.press('Enter');
  assert.equal((await page.look()).pinned, true);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await focus(), 'Unpin');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End');
  assert.equal(await focus(), 'Settings');
  await page.keyboard.press('Enter');
  await page.pass(1500);
  assert.equal((await page.look()).mode, 'settings');
  assert.ok(await page.evaluate(() => document.querySelector('.panel').contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await page.pass(800);
  assert.equal((await page.look()).mode, 'rail');
  assert.equal(await focus(), 'Settings');
  await page.keyboard.press('Escape');
  await page.pass(500);
  assert.deepEqual([(await page.look()).mode, (await page.look()).card], ['rail', null]);
  await page.keyboard.press('Escape');
  await page.pass(1000);
  assert.equal((await page.look()).mode, 'dot');
  assert.deepEqual((await page.calls('setKeyboard')).flat(), [true, false]);
}));

test('first launch: "open" shows the rail without taking the keyboard, and it leaves by itself', { skip }, () => withPage({}, async (page) => {
  await page.evaluate(() => window.mock.command('open'));
  await page.pass(1200);
  let now = await page.look();
  assert.deepEqual([now.mode, now.card, now.keyboard], ['rail', null, false]);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  assert.equal((await page.calls('setKeyboard')).length, 0);
  // A pointer passing elsewhere in the window does not count as leaving.
  await page.mouse.move(60, 60);
  await page.pass(1500);
  assert.equal((await page.look()).mode, 'rail');
  await page.pass(8500);
  now = await page.look();
  assert.deepEqual([now.mode, now.running], ['dot', false]);
}));

test('settings opened from the menu bar wait for the pointer before leaving counts', { skip }, () => withPage({}, async (page) => {
  await page.evaluate(() => window.mock.command('settings'));
  await page.pass(1200);
  await page.mouse.move(20, 20);
  await page.pass(1500);
  assert.equal((await page.look()).mode, 'settings');
  await page.mouse.move(300, 300);
  await page.pass(100);
  await page.mouse.move(20, 20);
  await page.pass(1500);
  assert.equal((await page.look()).mode, 'dot');
}));

test('always-visible rail never shrinks to the dot', { skip }, () => withPage({ query: '&collapse=0' }, async (page) => {
  assert.equal((await page.look()).mode, 'rail');
  await overRing(page, 1);
  await page.mouse.move(20, 20);
  await page.pass(2000);
  const now = await page.look();
  assert.deepEqual([now.mode, now.card, now.running], ['rail', null, false]);
}));

test('names from outside are text, never markup', { skip }, () => withPage({}, async (page) => {
  const evil = '<img src=x onerror="window.pwned=1">';
  await page.evaluate((text) => {
    const item = (id, status) => ({
      id, kind: 'feed', name: text, title: text, icon: text, color: 'red;background:url(x)', status, message: text, pct: 20,
      spent: status === 'ok' ? 1 : 0, budget: 5, left: 4, tokens: { total: status === 'ok' ? 10 : 0 }, history: [],
      windows: [{ label: text, pct: 10, resetsAt: null }],
    });
    window.mock.set({ snapshot: { generatedAt: Date.now(), currency: 'EUR', items: [item('a', 'ok'), item('b', 'error')] } });
  }, evil);
  await openRail(page);
  await overRing(page, 0);
  assert.equal(await page.locator('.card.on .card-title').textContent(), evil);
  await overRing(page, 1);
  assert.equal(await page.locator('.card.on .note').textContent(), evil);
  assert.equal(await page.locator('#stage img').count(), 0);
  assert.equal(await page.evaluate(() => window.pwned), undefined);
}));

test('reduced motion: no in-between shapes', { skip }, () => withPage({ reduced: true }, async (page) => {
  await page.evaluate(() => {
    window.shapes = new Set();
    const body = document.querySelector('.ink .body');
    new MutationObserver(() => window.shapes.add(body.getAttribute('d'))).observe(body, { attributes: true, attributeFilter: ['d'] });
  });
  await openRail(page);
  await overRing(page, 0);
  await overRing(page, 2);
  await page.mouse.move(20, 20);
  await page.pass(1500);
  assert.equal((await page.look()).mode, 'dot');
  const shapes = await page.evaluate(() => window.shapes.size);
  assert.ok(shapes <= 6, `${shapes} different outlines`);
}));

const goto = async (page, state, ms = 1800) => {
  await page.evaluate((x) => { window.mock.sidebar.goto(x); }, state);
  await page.pass(ms);
};
const act = (page, name, ...args) => page.evaluate(([n, a]) => { window.mock[n](...a); }, [name, args]);

test('the bump leans towards a pointer nearby, and rests again', { skip }, () => withPage({}, async (page) => {
  await page.mouse.move(200, 319);
  await page.pass(400);
  assert.equal((await page.look()).springs.w, 15);
  await page.mouse.move(EDGE - 32, 330);
  await page.pass(1000);
  let now = await page.look();
  assert.ok(now.springs.w > 17 && now.springs.w < 22, `${now.springs.w}`);
  assert.deepEqual([now.mode, now.running, now.interactive], ['dot', false, false]);
  await page.mouse.move(200, 330);
  await page.pass(1200);
  now = await page.look();
  assert.ok(Math.abs(now.springs.w - 15) < 0.01);
  assert.equal(now.running, false);
}));

test('peek: a crossed limit shows itself, once, and flows back', { skip }, () => withPage({}, async (page) => {
  const focused = () => page.evaluate(() => document.activeElement === document.body);
  const said = () => page.locator('.edge-stage > [role=status]').textContent();
  await act(page, 'cross', 1);
  await page.pass(700);
  let now = await page.look();
  assert.deepEqual([now.state, now.peeking], ['peek', 'claude-code']);
  assert.match(await page.locator('.peek-text').textContent(), /^Claude Code 81%€0\.63 left today$/);
  assert.match(await said(), /Claude Code 81%\. €0\.63 left today/);
  assert.equal(await focused(), true);
  assert.equal((await page.calls('setKeyboard')).length, 0);
  assert.equal(now.interactive, false);
  await page.pass(4600);
  now = await page.look();
  assert.deepEqual([now.state, now.running], ['dot', false]);
  assert.equal(await said(), '');
  // The same news again is no news.
  await page.evaluate(() => { window.edge.refresh(); });
  await page.pass(500);
  assert.equal((await page.look()).state, 'dot');
}));

test('peek: two at once queue up; a third snapshot does not repeat them', { skip }, () => withPage({}, async (page) => {
  await page.evaluate(() => { window.mock.set({ scenario: 'over' }); window.edge.refresh(); });
  const seen = [];
  for (let i = 0; i < 40; i += 1) {
    await page.pass(500, 50);
    const { peeking } = await page.look();
    if (peeking && seen.at(-1) !== peeking) seen.push(peeking);
  }
  assert.deepEqual(seen, ['codex', 'claude-code', 'gemini-cli']);
  assert.equal((await page.look()).state, 'dot');
}));

test('peek stays quiet: notifications off, rail open, changed settings, first snapshot', { skip }, () => withPage({}, async (page) => {
  await page.evaluate(() => { window.mock.set({ settings: { notifications: false } }); window.mock.cross(1); });
  await page.pass(300);
  assert.equal((await page.look()).state, 'dot');
  await page.evaluate(() => window.mock.set({ scenario: 'demo', settings: { notifications: true } }));
  // A lower warning level is the user's doing, not news.
  await page.evaluate(() => {
    window.mock.set({ settings: { warnAt: 55 } });
    window.mock.cross(1);
  });
  await page.pass(300);
  await openRail(page);
  await act(page, 'cross', 0);
  await page.pass(300);
  assert.equal((await page.look()).mode, 'rail');
}));
test('peek: a session that begins to wait says so, longer than a crossed limit, and only once', { skip }, () => withPage({}, async (page) => {
  await act(page, 'sessions', 1, 'working');
  await page.pass(400);
  assert.equal((await page.look()).state, 'dot');
  await act(page, 'sessions', 1, 'waiting');
  await page.pass(700);
  const now = await page.look();
  assert.deepEqual([now.state, now.peeking], ['peek', 'claude-code']);
  assert.match(await page.locator('.peek-text').textContent(), /^Claude Code.*Needs you · edgemeter$/);
  await page.pass(5000);
  assert.equal((await page.look()).state, 'peek');
  await page.pass(4600);
  assert.equal((await page.look()).state, 'dot');
  await page.evaluate(() => { window.edge.refresh(); });
  await page.pass(500);
  assert.equal((await page.look()).state, 'dot');
}));

test('peek: nothing about a waiting session with notifications or session states off', { skip }, () => withPage({}, async (page) => {
  for (const off of [{ notifications: false }, { codeStates: false }]) {
    await page.evaluate((x) => { window.mock.sessions(1); window.mock.set({ settings: { notifications: true, codeStates: true, ...x } }); }, off);
    await page.pass(300);
    await act(page, 'sessions', 1, 'waiting');
    await page.pass(500);
    assert.equal((await page.look()).state, 'dot');
  }
}));

test('peek does not greet at launch', { skip }, () => withPage({ query: '&scenario=loading' }, async (page) => {
  await act(page, 'set', { scenario: 'over' });
  await page.pass(600);
  assert.equal((await page.look()).state, 'dot');
}));

test('peek: the pointer on the pill flows on into its card, and the outer edge never falls back', { skip }, () => withPage({}, async (page) => {
  await act(page, 'cross', 1);
  await page.pass(1200);
  await page.mouse.move(EDGE - 90, 319);
  assert.equal((await page.look()).interactive, true);
  const reach = [];
  for (let i = 0; i < 50; i += 1) {
    await page.pass(1000 / 60);
    const { g } = await page.look();
    reach.push(g.w + g.ext);
  }
  assert.equal((await page.look()).state, 'card:1');
  reach.forEach((x, i) => assert.ok(x > reach[0] - 6, `frame ${i}: ${x.toFixed(1)} of ${reach[0].toFixed(1)}`));
}));

test('goto reaches every state from every state and holds it', { skip }, () => withPage({}, async (page) => {
  const states = ['dot', 'peek', 'rail', 'card:0', 'pinned:2', 'settings', 'costs'];
  await page.evaluate(() => { window.names = []; window.mock.sidebar.onState((n) => window.names.push(n)); });
  for (const from of states) {
    for (const to of states) {
      await goto(page, from, 1500);
      await goto(page, to, 1500);
      assert.equal((await page.look()).state, to, `${from} -> ${to}`);
    }
  }
  assert.equal(await page.evaluate(() => window.names.at(-1)), 'costs');
  await page.mouse.move(20, 20);
  await page.pass(3000);
  assert.equal((await page.look()).state, 'costs');
  assert.equal((await page.look()).running, false);
  // Quickly one after the other: the last one wins.
  await page.evaluate(() => { for (const x of ['settings', 'peek', 'dot', 'pinned:1', 'costs', 'card:2']) window.mock.sidebar.goto(x); });
  await page.pass(2500);
  assert.equal((await page.look()).state, 'card:2');
  // A real pointer takes over.
  await overRing(page, 0);
  assert.equal((await page.look()).state, 'card:0');
  await page.mouse.move(20, 20);
  await page.pass(2000);
  assert.equal((await page.look()).state, 'dot');
}));

test('slow motion slows springs, timers and CSS alike', { skip }, () => withPage({}, async (page) => {
  await page.evaluate(() => window.mock.sidebar.setTimeScale(0.1));
  await goto(page, 'rail', 1000);
  assert.ok((await page.look()).springs.w < 60);
  await page.evaluate(() => { window.mock.sidebar.setTimeScale(1); });
  await page.pass(1500);
  await page.evaluate(() => { window.mock.sidebar.setTimeScale(0.25); window.mock.sidebar.goto('card:1'); });
  await page.pass(60);
  const rates = await page.evaluate(() => document.querySelector('#stage').getAnimations({ subtree: true }).map((a) => a.playbackRate));
  assert.ok(rates.length > 0);
  assert.ok(rates.every((x) => x === 0.25), rates.join());
}));

test('live numbers: spending rolls and ripples, a new period runs back', { skip }, () => withPage({}, async (page) => {
  await goto(page, 'card:1');
  const label = () => page.locator('.meter').nth(1).locator('.meter-label').textContent();
  const waves = () => page.evaluate(() => document.querySelectorAll('.meter')[1].querySelector('.wave').getAnimations().length);
  assert.equal(await label(), '73%');
  await act(page, 'spend', 1, 0.3);
  assert.equal(await page.locator('.card.on .figure b').first().textContent(), '€2.44', 'starts from the old amount');
  assert.equal(await waves(), 1);
  await page.pass(150);
  const between = parseInt(await label(), 10);
  assert.ok(between > 73 && between < 82, `${between}`);
  await page.pass(2000);
  assert.equal(await label(), '82%');
  assert.equal(await page.locator('.card.on .figure b').first().textContent(), '€2.74');
  assert.equal(await waves(), 0);
  await act(page, 'reset', 1);
  await page.pass(2500);
  assert.equal(await label(), '0%');
  assert.equal(await page.locator('.card.on .figure b').first().textContent(), '€0.00');
  assert.equal((await page.look()).running, false);
}));

test('loading: the arc turns only while the rail is visible', { skip }, () => withPage({ query: '&scenario=loading' }, async (page) => {
  const turning = () => page.evaluate(() => document.getAnimations().filter((a) => a.animationName === 'edge-turn').length);
  assert.equal(await turning(), 0);
  await goto(page, 'rail');
  assert.equal(await turning(), 3);
  assert.equal((await page.look()).running, false, 'springs are at rest meanwhile');
  await goto(page, 'dot');
  assert.equal(await turning(), 0);
  await goto(page, 'rail');
  await act(page, 'set', { scenario: 'demo' });
  await page.pass(1500);
  assert.equal(await turning(), 0);
  assert.equal(await page.locator('.meter-label').nth(1).textContent(), '73%');
}));

test('no provider: one ring with a plus, which opens the settings', { skip }, () => withPage({ query: '&scenario=none' }, async (page) => {
  await openRail(page);
  assert.equal(await page.locator('.meter').count(), 1);
  assert.equal(await page.locator('.meter').getAttribute('aria-label'), 'Add a provider in settings');
  await overRing(page, 0);
  await page.mouse.down();
  await page.mouse.up();
  await page.pass(1200);
  assert.equal((await page.look()).mode, 'settings');
}));

test('embedded in a page: offset, scaled, and it leaves the page alone', { skip }, () => withPage({ embed: true, width: 900, height: 800 }, async (page) => {
  // Page coordinates of a point given as distance from the stage's right edge and height in the stage.
  const at = (u, v) => [100 + (600 - u) * 0.75, 60 + v * 0.75];
  const styles = () => page.evaluate(() => ['body', 'h1', '#other'].map((q) => { const c = getComputedStyle(document.querySelector(q)); return [c.fontSize, c.margin, c.overflow, c.userSelect, c.color].join(); }));
  assert.match((await styles())[0], /^20px,0px,visible,auto/);
  await page.mouse.move(...at(5, 300));
  await page.pass(1200);
  assert.equal((await page.look()).mode, 'rail');
  const { rings } = (await page.look()).place;
  await page.mouse.move(...at(36, rings[2]));
  await page.pass(800);
  assert.equal((await page.look()).state, 'card:2');
  await page.mouse.move(...at(180, rings[2]));
  assert.equal((await page.look()).interactive, true);
  await page.mouse.move(...at(320, rings[2]));
  assert.equal((await page.look()).interactive, false);
  await page.pass(2000);
  assert.equal((await page.look()).mode, 'dot');
  // Typing elsewhere in the page is none of our business.
  await goto(page, 'card:0');
  await page.focus('#other');
  await page.keyboard.press('Escape');
  await page.pass(300);
  assert.equal((await page.look()).state, 'card:0');
  // A stage that changes size keeps its shape inside.
  await page.evaluate(() => { document.getElementById('box').style.height = '420px'; });
  await page.pass(200);
  assert.ok((await page.look()).g.bottom < 420);
  await page.evaluate(() => window.mock.sidebar.destroy());
  await page.mouse.move(...at(5, 200));
  await page.pass(500);
  assert.deepEqual(await page.evaluate(() => { const n = document.getElementById('here'); return [n.childNodes.length, n.className, document.getAnimations().length]; }), [0, '', 0]);
}));

test('fingers: tap the dot, a ring, the ring again, outside', { skip }, () => withPage({ touch: true }, async (page) => {
  const tap = async (x, y, ms = 900) => { await page.touchscreen.tap(x, y); await page.pass(ms); };
  await tap(EDGE - 14, 325, 1700);
  let now = await page.look();
  assert.deepEqual([now.state, now.running], ['rail', false]);
  await page.pass(3000);
  assert.equal((await page.look()).state, 'rail', 'no hover, so no leaving either');
  const { rings } = now.place;
  await tap(EDGE - 36, rings[0]);
  assert.equal((await page.look()).state, 'card:0');
  await tap(EDGE - 36, rings[1]);
  assert.equal((await page.look()).state, 'card:1');
  await tap(EDGE - 36, rings[1]);
  assert.equal((await page.look()).state, 'pinned:1');
  await tap(EDGE - 36, rings[1]);
  assert.equal((await page.look()).state, 'card:1');
  await tap(60, 60);
  assert.equal((await page.look()).state, 'dot');
  await tap(EDGE - 8, 319);
  await tap(...await gearAt(page), 1300);
  now = await page.look();
  assert.equal(now.state, 'settings');
  await tap(60, 740, 1300);
  assert.equal((await page.look()).mode === 'settings', false);
}));

test('createMock touches nothing global', async () => {
  const { createMock } = await import('../../src/renderer/mock/mock-bridge.js');
  const { edge, mock } = createMock({ scenario: 'demo', settings: { edge: 'left' }, anchorY: 200 });
  const seen = [];
  edge.onSnapshot((x) => seen.push(x));
  assert.equal((await edge.getState()).settings.edge, 'left');
  assert.equal((await edge.getState()).anchorY, 200);
  mock.cross(0);
  assert.equal(seen.at(-1).items[0].status, 'warn');
  mock.cross(0);
  assert.equal(seen.at(-1).items[0].status, 'over');
  mock.spend(1, 0.2);
  assert.ok(Math.abs(seen.at(-1).items[1].spent - 2.64) < 1e-9);
  assert.ok(Math.abs(seen.at(-1).items[1].left - 0.69) < 1e-9);
  mock.reset(1);
  assert.deepEqual([seen.at(-1).items[1].pct, seen.at(-1).items[1].tokens.total, seen.at(-1).items[1].status], [0, 0, 'empty']);
  for (const scenario of mock.scenarios) {
    mock.set({ scenario });
    for (const act of ['spend', 'cross', 'reset']) mock[act](0);
  }
  assert.ok(['demo', 'loading', 'empty', 'setup', 'error', 'warn', 'over', 'nobudget', 'one', 'six', 'none'].every((x) => mock.scenarios.includes(x)));
});

for (const scenario of ['demo', 'warn', 'over', 'error', 'nobudget', 'loading', 'empty', 'setup', 'one', 'six', 'none']) {
  for (const edge of ['right', 'left']) {
    test(`everything stays inside the black: ${scenario}, ${edge}`, { skip }, () => withPage({ query: `&scenario=${scenario}&edge=${edge}`, height: 600 }, async (page) => {
      const x = (u) => (edge === 'left' ? u : EDGE - u);
      await page.mouse.move(x(3), (await page.look()).springs.dotY);
      await page.pass(1500);
      const { rings } = (await page.look()).place;
      for (const y of rings) {
        await page.mouse.move(x(36), y);
        await page.pass(700);
        const outside = await page.evaluate((side) => {
          const { g } = window.mock.inspect().shape;
          const u = (px) => (side === 'left' ? px : 480 - px);
          const bad = [];
          for (const node of document.querySelectorAll('.card.on *, .meter *')) {
            const b = node.getBoundingClientRect();
            if (!b.width || !b.height || node.closest('svg')) continue;
            const far = Math.max(u(b.left), u(b.right));
            const near = Math.min(u(b.left), u(b.right));
            const ok = node.closest('.card')
              ? far <= g.w + g.ext - 4 && near >= g.w - 2 && b.top >= g.cardTop + 4 && b.bottom <= g.cardBottom - 3
              : far <= g.w && near >= 0 && b.top >= g.top + 4 && b.bottom <= g.bottom - 4;
            if (!ok) bad.push(`${node.className || node.tagName} ${[b.left, b.top, b.right, b.bottom].map(Math.round)}`);
          }
          return bad;
        }, edge);
        assert.deepEqual(outside, []);
      }
    }));
  }
}
