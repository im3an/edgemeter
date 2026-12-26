// The panels that open by themselves: a tool asks for permission, and the first start.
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

async function withPage(options, run) {
  const page = await openPage(browser, server.url, { frozen: true, ...options });
  page.calls = (name) => page.evaluate((n) => window.mock.calls.filter((c) => c[0] === n).map((c) => c.slice(1)), name);
  page.mode = async () => (await page.look()).mode;
  page.clickAt = async (selector) => {
    const box = await page.locator(selector).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.pass(50);
    await page.mouse.down();
    await page.mouse.up();
    await page.pass(50);
  };
  page.interactive = async () => (await page.calls('setInteractive')).at(-1)?.[0] ?? false;
  try {
    await run(page);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}
const ask = (page, kind = 'command') => page.evaluate((k) => window.mock.request(k), kind);

test('a request opens from the dot, holds without the pointer, and goes back when answered', { skip }, () => withPage({}, async (page) => {
  const id = await ask(page);
  await page.pass(2600);
  assert.equal(await page.mode(), 'request');
  assert.deepEqual(await page.calls('setKeyboard'), [], 'it must not take the keyboard');
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  assert.equal(await page.interactive(), false, 'the pointer is somewhere else');
  await page.pass(4000, 50);
  assert.equal(await page.mode(), 'request');
  await page.clickAt('.panel.request button[data-answer=allow]');
  assert.deepEqual(await page.calls('answerRequest'), [[id, 'allow']]);
  await page.mouse.move(30, 700);
  await page.pass(4000, 40);
  const end = await page.look();
  assert.equal(end.mode, 'dot');
  assert.equal(end.running, false);
  assert.equal(await page.interactive(), false);
}));

test('a click in the first moment answers nothing', { skip }, () => withPage({}, async (page) => {
  await ask(page);
  const seen = () => page.evaluate(() => Number(document.querySelector('.panel.request')?.style.opacity ?? 0));
  for (let i = 0; i < 200 && await seen() < 0.9; i += 1) await page.pass(16);
  await page.clickAt('.panel.request button[data-answer=allow]');
  assert.deepEqual(await page.calls('answerRequest'), []);
}));

test('over an open card the ring calls first, and the pinned card comes back afterwards', { skip }, () => withPage({}, async (page) => {
  await page.evaluate(() => { window.mock.sidebar.goto('pinned:0'); });
  await page.pass(1500);
  await ask(page);
  await page.pass(200);
  assert.equal(await page.mode(), 'rail');
  assert.equal(await page.locator('.meter[aria-label*="Needs your permission"]').count(), 1);
  await page.pass(1800);
  assert.equal(await page.mode(), 'request');
  await page.evaluate(() => window.mock.withdraw());
  await page.pass(4000, 40);
  const back = await page.look();
  assert.deepEqual([back.mode, back.card, back.pinned], ['rail', 'codex', true]);
}));

test('behind the settings a request only marks the gear, then opens when they close', { skip }, () => withPage({}, async (page) => {
  await page.evaluate(() => window.mock.command('settings'));
  await page.pass(1500);
  await ask(page);
  await page.pass(1500);
  assert.equal(await page.mode(), 'settings');
  const gear = () => page.evaluate(() => { const g = document.querySelector('.gear'); return [g.dataset.mark ?? null, g.getAttribute('aria-label')]; });
  assert.deepEqual(await gear(), ['request', 'Settings, a permission request is waiting']);
  await page.keyboard.press('Escape');
  await page.pass(1500);
  assert.equal(await page.mode(), 'request');
  assert.deepEqual(await gear(), [null, 'Settings']);
}));

test('several requests come one at a time, with the buttons in one place', { skip }, () => withPage({}, async (page) => {
  const ids = [await ask(page), await ask(page, 'codex')];
  await page.pass(2600);
  ids.push(await ask(page, 'edit'));
  await page.pass(1000);
  const { place } = await page.look();
  const where = () => page.evaluate(() => ['deny', 'allow'].map((a) => { const r = document.querySelector(`.panel.request button[data-answer=${a}]`).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }));
  const buttons = await where();
  for (const [i, id] of ids.entries()) {
    assert.equal((await page.look()).place.panelBottom, place.panelBottom);
    assert.deepEqual(await where(), buttons, 'Deny and Allow are where they were');
    await page.clickAt('.panel.request button[data-answer=deny]');
    assert.deepEqual((await page.calls('answerRequest'))[i], [id, 'deny']);
    await page.mouse.move(30, 700);
    // Codex does not confirm an answer: its "Sent" stays for six seconds.
    if (i < 2) { await page.pass(i === 1 ? 8000 : 2500, i === 1 ? 40 : undefined); assert.equal(await page.mode(), 'request'); }
  }
  await page.pass(4000, 40);
  assert.equal(await page.mode(), 'dot');
}));

test('a request that comes while another one says goodbye is still shown', { skip }, () => withPage({}, async (page) => {
  await ask(page);
  await page.pass(2600);
  await page.evaluate(() => { window.mock.withdraw(); window.mock.sidebar.goto('rail'); });
  await page.pass(300);
  await ask(page, 'codex');
  await page.pass(5000, 40);
  assert.equal(await page.mode(), 'request');
  assert.match(await page.locator('.panel.request').innerText(), /git push/);
}));

test('the shortcut brings the keyboard to a request, and no answer is chosen by it', { skip }, () => withPage({}, async (page) => {
  await ask(page);
  await page.pass(2600);
  await page.evaluate(() => window.mock.command('toggle'));
  await page.pass(200);
  assert.deepEqual(await page.calls('setKeyboard'), [[true]]);
  await page.keyboard.press('Enter');
  await page.pass(300);
  assert.deepEqual(await page.calls('answerRequest'), []);
  await page.keyboard.press('Escape');
  await page.pass(300);
  assert.deepEqual(await page.calls('setKeyboard'), [[true], [false]]);
  assert.equal(await page.mode(), 'request');
}));

test('no pill slides out while a request waits', { skip }, () => withPage({}, async (page) => {
  await ask(page);
  await page.pass(2600);
  await page.evaluate(() => window.mock.cross(1));
  await page.pass(1000);
  assert.equal(await page.mode(), 'request');
}));

const FIRST = { query: '&scenario=first' };
test('first start: dot, then the panel, which stays; Start shows the rings and leaves', { skip }, () => withPage(FIRST, async (page) => {
  await page.evaluate(() => window.mock.command('welcome'));
  await page.pass(3500);
  assert.equal(await page.mode(), 'welcome');
  assert.deepEqual(await page.calls('setKeyboard'), []);
  await page.mouse.move(400, 380);
  await page.pass(200);
  await page.mouse.move(30, 700);
  await page.pass(4000, 40);
  assert.equal(await page.mode(), 'welcome', 'it waits until it is answered');
  await page.evaluate(() => [...document.querySelectorAll('.panel.welcome footer button')].at(-1).click());
  await page.pass(1400);
  assert.equal(await page.mode(), 'rail');
  assert.equal(await page.locator('.gear[data-mark]').count(), 0);
  await page.pass(4000, 40);
  assert.equal(await page.mode(), 'dot');
  assert.equal(await page.interactive(), false);
}));

test('Not now: a small mark on the gear, which opens the questions again', { skip }, () => withPage(FIRST, async (page) => {
  await page.evaluate(() => window.mock.command('welcome'));
  await page.pass(3500);
  await page.clickAt('.panel.welcome footer button >> nth=0');
  await page.pass(1100);
  assert.equal(await page.mode(), 'rail', 'the shrinking panel passes the resting pointer; that is no visit');
  assert.equal(await page.locator('.gear[data-mark=welcome]').count(), 1);
  await page.pass(4000, 40);
  assert.equal(await page.mode(), 'dot');
  await page.evaluate(() => window.mock.cross(1));
  await page.pass(1200);
  assert.equal(await page.mode(), 'dot', 'no alerts before the questions are answered');
  await page.evaluate(() => { window.mock.sidebar.goto('rail'); });
  await page.pass(1500);
  await page.clickAt('.gear');
  await page.pass(1500);
  assert.equal(await page.mode(), 'welcome');
}));

test('opened with the mouse, Esc leaves no focus ring on the gear', { skip }, () => withPage({}, async (page) => {
  const focused = () => page.evaluate(() => { const a = document.activeElement; return a?.classList.contains('gear') ? (a.matches(':focus-visible') ? 'ring' : 'focus') : 'none'; });
  await page.evaluate(() => { window.mock.sidebar.goto('rail'); });
  await page.pass(1200);
  await page.clickAt('.gear');
  await page.pass(900);
  assert.equal(await page.mode(), 'settings');
  await page.keyboard.press('Escape');
  await page.pass(600);
  assert.notEqual(await focused(), 'ring');
}));

test('nothing the browser has to redraw live moves: no filter, clip or mask on what changes with the outline', { skip }, () => withPage({}, async (page) => {
  for (const state of ['rail', 'card:1', 'settings', 'insights', 'dot']) {
    await page.evaluate((to) => { window.mock.sidebar.goto(to); }, state);
    await page.pass(130);
    const found = await page.evaluate(() => [...document.querySelectorAll('.edge-stage, .edge-stage .ink, .edge-stage .ink *, .edge-stage .content, .edge-stage .content > *, .edge-stage .deck, .edge-stage .meter, .edge-stage .panel > *')].filter((n) => {
      const c = getComputedStyle(n);
      return c.visibility !== 'hidden' && n.offsetHeight !== 1 && [c.filter, c.backdropFilter, c.clipPath, c.maskImage].some((v) => v && v !== 'none');
    }).map((n) => n.getAttribute('class') ?? n.tagName));
    assert.deepEqual(found, [], `on the way to ${state}`);
    await page.pass(1200, 40);
  }
}));

for (const place of ['edge', 'notch']) {
  test(`request:<id> opens exactly that question (${place}); the oldest one is never on show first`, { skip }, async () => {
    const page = await openPage(browser, server.url, { frozen: true, width: 640, query: `&place=${place}` });
    try {
      await page.pass(500);
      await page.evaluate(() => { window.mock.sidebar.goto('rail'); });
      await page.pass(1000);
      // Two tools wait, and the click comes before the rail has called by itself.
      const [first, second] = await page.evaluate(() => {
        const ids = [window.mock.request('command'), window.mock.request('codex')];
        window.mock.command(`request:${ids[1]}`);
        return ids;
      });
      // The panel's file loads in real time: on a busy machine it is not there in the first frames.
      for (let i = 0, open = 0; i < 1500 && open < 70; i += 1) {
        await page.pass(17);
        const seen = await page.evaluate(() => { const p = document.querySelector('.panel.request'); return p && +getComputedStyle(p).opacity > 0 && getComputedStyle(p).visibility === 'visible' ? p.innerText : ''; });
        assert.doesNotMatch(seen, /npm install/, `frame ${i}`);
        if (seen) open += 1;
        else await new Promise((r) => { setTimeout(r, 5); });
      }
      assert.match(await page.locator('.panel.request').innerText(), /git push origin main/);
      await page.pass(1200, 40);
      // While it is open, the other one can be asked for. Its buttons wait again.
      await page.evaluate((id) => window.mock.command(`request:${id}`), first);
      await page.pass(100);
      await page.evaluate(() => document.querySelector('.panel.request button[data-answer=allow]:not([disabled])')?.click());
      assert.deepEqual(await page.evaluate(() => window.mock.calls.filter((c) => c[0] === 'answerRequest')), []);
      await page.pass(1500, 40);
      assert.match(await page.locator('.panel.request').innerText(), /npm install/);
      // One that is gone: like "open".
      await page.evaluate(() => { window.mock.withdraw(); });
      await page.pass(6000, 40);
      await page.evaluate((id) => window.mock.command(`request:${id}`), second);
      await page.pass(600);
      assert.equal(await page.evaluate(() => window.mock.inspect().mode), 'rail');
      assert.deepEqual(page.errors, []);
    } finally { await page.context().close(); }
  });
}

for (const place of ['edge', 'notch']) {
  const allow = '.panel.request button[data-answer=allow]';
  const answers = (page) => page.evaluate(() => window.mock.calls.filter((c) => c[0] === 'answerRequest').map((c) => c.slice(1)));
  const press = (page) => page.evaluate((s) => document.querySelector(s)?.click(), allow);
  const closeSettings = (page) => page.evaluate(() => document.querySelector('.panel.settings button[aria-label^="Close"]').click());
  /** Frame by frame until the buttons are in view. */
  const inView = async (page) => {
    for (let i = 0; i < 1500; i += 1) {
      await page.pass(17);
      if (await page.evaluate((s) => { const b = document.querySelector(s); return Boolean(b && b.offsetWidth && b.checkVisibility({ opacityProperty: true, visibilityProperty: true })); }, allow)) return;
      await new Promise((r) => { setTimeout(r, 3); });
    }
    assert.fail('the request never came into view');
  };

  test(`a late answer to one request does not swallow the next, which came while settings were open (${place})`, { skip }, () => withPage({ width: 640, query: `&place=${place}` }, async (page) => {
    await page.pass(500);
    await page.evaluate(() => {
      const real = window.edge.answerRequest;
      window.edge.answerRequest = async (...a) => { await new Promise((r) => { setTimeout(r, 2500); }); return real(...a); };
    });
    await ask(page);
    await inView(page);
    await page.pass(1500, 40);
    await press(page);
    await page.pass(200);
    await page.evaluate(() => window.mock.command('settings'));
    await page.pass(900);
    assert.equal(await page.mode(), 'settings');
    const second = await ask(page, 'codex');
    await page.pass(3500, 40); // the first answer arrives in the meantime
    assert.equal(await page.mode(), 'settings');
    await closeSettings(page);
    await inView(page);
    await page.pass(1500, 40);
    assert.equal(await page.mode(), 'request');
    assert.match(await page.locator('.panel.request').innerText(), /git push origin main/);
    await press(page);
    await page.pass(100);
    assert.equal(await page.evaluate(() => document.querySelector('.panel.request .chosen') !== null), true, 'it can be answered');
    await page.pass(3000, 40);
    assert.deepEqual((await answers(page)).at(-1), [second, 'allow']);
  }));

  test(`a request that came while settings were open is shown when they are closed, and its buttons wait (${place})`, { skip }, () => withPage({ width: 640, query: `&place=${place}` }, async (page) => {
    await page.pass(500);
    await page.evaluate(() => { window.mock.command('settings'); });
    await page.pass(1200);
    const id = await ask(page);
    await page.pass(3000, 40);
    assert.equal(await page.mode(), 'settings', 'it does not push settings aside');
    await closeSettings(page);
    await inView(page);
    for (let t = 0; t < 540; t += 30) { await press(page); await page.pass(30); }
    assert.deepEqual(await answers(page), [], 'a press within the first 600 ms does nothing');
    await page.pass(400);
    await press(page);
    await page.pass(100);
    assert.deepEqual(await answers(page), [[id, 'allow']]);
  }));
}

for (const [name, query] of [['right edge', ''], ['left edge', '&edge=left'], ['notch', '&place=notch']]) {
  test(`floating rings are told where a question will be, once, and when it is over (${name})`, { skip }, () => withPage({ width: 640, query }, async (page) => {
    await page.pass(500);
    await page.evaluate(() => { window.told = []; window.edge.floatAvoid = (box) => { window.told.push({ box }); }; });
    const told = () => page.evaluate(() => window.told);
    const matches = async () => { // the box is the black shape as it is drawn at rest
      const { box } = (await told()).at(-1);
      const drawn = await page.evaluate(() => {
        const all = [...document.querySelectorAll('.ink .body, .edge-stage .gear')].map((n) => n.getBoundingClientRect()).filter((r) => r.width);
        const s = document.getElementById('stage').getBoundingClientRect(); // the box is in the stage's own pixels
        return { x: Math.max(0, Math.min(...all.map((r) => r.left - s.left))), y: Math.max(0, Math.min(...all.map((r) => r.top - s.top))), right: Math.min(s.width, Math.max(...all.map((r) => r.right - s.left))), bottom: Math.min(s.height, Math.max(...all.map((r) => r.bottom - s.top))) };
      });
      const off = [drawn.x - box.x, drawn.y - box.y, box.x + box.width - drawn.right, box.y + box.height - drawn.bottom];
      for (const d of off) assert.ok(d > -1 && d < 6, `${JSON.stringify(box)} against ${JSON.stringify(drawn)}`);
    };
    await page.evaluate(() => { window.mock.sidebar.goto('settings'); });
    await page.pass(1200);
    assert.deepEqual(await told(), [], 'other panels do not concern them');
    await page.evaluate(() => { window.mock.sidebar.goto('dot'); });
    await page.pass(1200);
    await ask(page);
    for (let i = 0; i < 900 && !(await told()).length; i += 1) { await page.pass(17); await new Promise((r) => { setTimeout(r, 3); }); }
    await page.pass(2500);
    assert.equal((await told()).length, 1, 'the final box at once, and not on every frame');
    await matches();
    await page.setViewportSize({ width: 640, height: 560 });
    await page.pass(1200);
    await matches();
    await page.evaluate(() => { window.mock.command('settings'); });
    await page.pass(1200);
    assert.equal((await told()).at(-1).box, null, 'another panel is in front now');
    await page.evaluate(() => document.querySelector('.panel.settings button[aria-label^="Close"]').click());
    await page.pass(1500);
    assert.ok((await told()).at(-1).box, 'it is back');
    const before = (await told()).length;
    await page.evaluate((to) => window.mock.set({ settings: { place: to } }), name === 'notch' ? 'edge' : 'notch');
    for (let i = 0; i < 300 && (await told()).length === before; i += 1) { await page.pass(17); await new Promise((r) => { setTimeout(r, 5); }); }
    assert.equal((await told())[before].box, null, 'the swap takes it back');
    await page.pass(1500);
    await page.evaluate(() => window.mock.sidebar.destroy());
    assert.equal((await told()).at(-1).box, null);
  }));
}

for (const place of ['edge', 'notch']) {
  test(`an open request takes on a new colour theme, and nothing else about it changes (${place})`, { skip }, () => withPage({ width: 640, query: `&place=${place}` }, async (page) => {
    await page.pass(500);
    await ask(page);
    const ready = () => page.evaluate(() => { const b = document.querySelector('.panel.request button[data-answer=allow]'); return Boolean(b && b.checkVisibility({ opacityProperty: true, visibilityProperty: true })); });
    for (let i = 0; i < 1500 && !(await ready()); i += 1) { await page.pass(17); await new Promise((r) => { setTimeout(r, 3); }); }
    await page.pass(1500, 40);
    const look = () => page.evaluate(() => {
      const root = document.querySelector('.panel.request');
      const svg = root.querySelector('svg');
      const folder = [...root.querySelectorAll('*')].find((n) => !n.children.length && n.textContent.trim() === 'edgemeter');
      const box = (n) => { const r = n.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
      return { colors: [getComputedStyle(svg).color, getComputedStyle(folder).color], text: root.innerText, buttons: [...root.querySelectorAll('button[data-answer]')].map(box) };
    });
    const before = await look();
    await page.evaluate(() => window.mock.set({ settings: { theme: { name: 'mono', accent: null, code: true } } }));
    await page.pass(400);
    const after = await look();
    const spread = (c) => { const v = c.match(/[\d.]+/g).slice(0, 3).map(Number); return Math.max(...v) - Math.min(...v); };
    assert.ok(before.colors.every((c) => spread(c) > 0.1), before.colors.join());
    assert.ok(after.colors.every((c) => spread(c) < before.colors.reduce((a, x) => Math.min(a, spread(x)), 999) / 3), `${before.colors} -> ${after.colors}`);
    assert.deepEqual([after.text, after.buttons], [before.text, before.buttons]);
    await page.evaluate(() => document.querySelector('.panel.request button[data-answer=allow]').click()); // the wait does not start again
    await page.pass(100);
    assert.equal((await page.calls('answerRequest')).length, 1);
  }));
}
