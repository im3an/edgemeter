// Projects in the sidebar and in the island: chips in the cards, the panels `project` and `board`, and the way back.
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { chipsKey, projectsBySession } from '../../src/renderer/parts/project-chip.js';
import { createMock } from '../../src/renderer/mock/mock-bridge.js';
import { loadPlaywright, openPage, serve } from './browser.mjs';

const pw = await loadPlaywright();
const skip = pw ? false : 'Playwright is not installed';
let browser;
let server;
before(async () => { if (pw) { browser = await pw.chromium.launch(); server = await serve(); } });
after(async () => { await browser?.close(); server?.close(); });

const PLACES = { right: 'mock=1', left: 'mock=1&edge=left', notch: 'mock=1&place=notch' };
async function withPage(query, run, options) {
  const page = await openPage(browser, server.url, { query, width: 640, ...options });
  try {
    page.mode = () => page.evaluate(() => window.mock.inspect().state);
    page.at = (state) => page.waitForFunction((s) => { const i = window.mock.inspect(); return i.state === s && !i.running; }, state, { timeout: 6000 });
    page.tap = (q) => page.evaluate((x) => document.querySelector(x).click(), q);
    await run(page);
    assert.deepEqual(page.errors, []);
  } finally { await page.context().close(); }
}

test('the mock: six projects, two of one name; the request leads to its project; off means nothing', async () => {
  const { edge, mock } = createMock({ projects: 'demo' });
  const id = mock.request('command');
  const { enabled, projects } = await edge.getProjects();
  assert.equal(enabled, true);
  assert.deepEqual(projects.map((p) => [p.name, p.activity, p.requestId, p.status]).sort(), [
    ['edgemeter', 'waiting', id, 'ok'], ['infra', null, null, 'ok'], ['notes', null, null, 'over'], ['shop-api', 'working', null, 'ok'], ['shop-api', null, null, null], ['website', 'done', null, null]].sort());
  const targets = await edge.getPromptTargets();
  assert.deepEqual(targets.projects.map((p) => p.id).sort(), projects.map((p) => p.id).sort(), 'the same ids');
  const one = await edge.getProject('project-0');
  assert.equal(one.days.length, 30);
  assert.ok(Math.abs(one.days.reduce((sum, d) => sum + d.spent, 0) - one.month.spent) < 1e-6);
  mock.withdraw(id);
  mock.projects('many');
  assert.equal((await edge.getProjects()).projects.length, 40);
  mock.projects('off');
  assert.deepEqual(await edge.getProjects(), { enabled: false, since: null, projects: [] });
  assert.equal(await edge.getProject('project-0'), null);
});

test('which project a session belongs to; nothing while switched off', () => {
  const list = { enabled: true, projects: [{ id: 'p', name: 'a', color: '#ffffff', icon: null, month: { spent: 1 }, sessions: [{ id: 's' }, { id: 't' }] }] };
  const map = projectsBySession(list);
  assert.deepEqual([...map.keys()], ['s', 't']);
  assert.equal(chipsKey(map), chipsKey(projectsBySession({ enabled: true, projects: [{ ...list.projects[0], month: { spent: 9 } }] })), 'money does not draw cards again');
  assert.equal(projectsBySession({ ...list, enabled: false }).size, 0);
  assert.equal(projectsBySession(null).size, 0);
});

for (const [place, query] of Object.entries(PLACES)) {
  test(`${place}: chip, project, board and step by step back`, { skip }, () => withPage(`${query}&projects=demo`, async (page) => {
    await page.evaluate(() => window.mock.sidebar.goto('card:1'));
    await page.at('card:1');
    assert.deepEqual(await page.locator('.card.on .chip:visible').allInnerTexts(), ['edgemeter', 'website']);
    assert.equal(await page.locator('.card.on .chip .project-mark').count(), 2);
    const inside = await page.evaluate(() => [...document.querySelectorAll('.card.on .session')].every((r) => r.scrollWidth <= r.clientWidth + 6));
    assert.ok(inside, 'a line does not run out of the card');
    await page.tap('.card.on .chip:not([hidden])');
    await page.at('project');
    assert.match(await page.locator('.panel.project').innerText(), /edgemeter[\s\S]*Continue where you left off/);
    await page.tap('.project .pj-all');
    await page.at('board');
    await page.evaluate(() => [...document.querySelectorAll('.board .bd-main')].find((b) => /^website/.test(b.getAttribute('aria-label'))).click());
    await page.at('project');
    await page.tap('.project .pj-prompt');
    await page.at('prompt');
    await page.waitForFunction(() => /website/.test(document.querySelector('.panel.prompt').innerText));
    await page.keyboard.press('Escape');
    await page.at('project');
    await page.keyboard.press('Escape');
    await page.at('board');
    await page.keyboard.press('Escape');
    await page.at('project');
    await page.keyboard.press('Escape');
    await page.at('card:1');
    assert.equal(await page.evaluate(() => window.mock.inspect().pinned), false);
    // Going round in circles does not make the way back longer; the cross leads out at once.
    await page.tap('.card.on .chip:not([hidden])');
    await page.at('project');
    for (let i = 0; i < 2; i += 1) {
      await page.tap('.project .pj-all');
      await page.at('board');
      await page.tap('.board .bd-row .bd-main');
      await page.at('project');
    }
    await page.tap('.project .st-close[aria-label=Close]');
    await page.at('card:1');
    assert.equal(await page.evaluate(() => window.mock.calls.filter(([n]) => n === 'openSession' || n === 'openTool').length), 0, 'a chip opens no tool');
  }));

  test(`${place}: a request from the board, and the board again after the answer`, { skip }, () => withPage(`${query}&projects=demo`, async (page) => {
    await page.evaluate(() => window.mock.command('board'));
    await page.at('board');
    await page.evaluate(() => window.mock.request('command'));
    await page.waitForSelector('.board .bd-answer:visible');
    assert.equal(await page.mode(), 'board', 'it does not push itself in front');
    await page.tap('.board .asks .bd-answer');
    await page.at('request');
    await page.waitForTimeout(900);
    await page.getByRole('button', { name: /^Deny/ }).click();
    await page.at('board');
    await page.waitForFunction(() => !document.querySelector('.board .asks'));
    await page.evaluate(() => window.mock.command('board'));
    await page.at('dot');
  }));

  test(`${place}: the cross under the pointer: the card waits until somebody has come over, then closes as always`, { skip }, () => withPage(`${query}&projects=demo`, async (page) => {
    await page.evaluate(() => window.mock.sidebar.goto('card:1'));
    await page.at('card:1');
    await page.locator('.card.on .chip:visible').first().click();
    await page.at('project');
    await page.locator('.project .st-close[aria-label=Close]').click();
    await page.waitForTimeout(1300);
    assert.equal(await page.mode(), 'card:1', 'the outline went away from under the pointer');
    if (place === 'notch') await page.mouse.move(320, 740, { steps: 4 }); // the smaller card is still under it there
    await page.at('dot'); // nobody came
    // This time somebody comes over: it stays open as long as they are there.
    await page.evaluate(() => window.mock.sidebar.goto('card:1'));
    await page.at('card:1');
    await page.locator('.card.on .chip:visible').first().click();
    await page.at('project');
    await page.locator('.project .st-close[aria-label=Close]').click();
    await page.waitForTimeout(900);
    const box = await page.locator('.card.on .sessions').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 4, { steps: 6 });
    await page.waitForTimeout(3000);
    assert.equal(await page.mode(), 'card:1');
    await page.mouse.move(320, 740, { steps: 4 });
    await page.at('dot');
  }));

  test(`${place}: commands, another project in the same place, changing one's mind halfway`, { skip }, () => withPage(`${query}&projects=many`, async (page) => {
    await page.evaluate(() => window.mock.command('project:project-3'));
    await page.at('project');
    assert.match(await page.locator('.panel.project').innerText(), /notes/);
    await page.evaluate(() => window.mock.command('project:project-1'));
    await page.waitForFunction(() => /shop-api/.test(document.querySelector('.panel.project').innerText));
    await page.tap('.project .pj-back');
    await page.waitForFunction(() => /notes/.test(document.querySelector('.panel.project').innerText));
    await page.evaluate(() => window.mock.command('prompt:project-2'));
    await page.at('prompt');
    await page.waitForFunction(() => /website/.test(document.querySelector('.panel.prompt').innerText));
    // Everything at once: the last wish counts, and nothing stays behind.
    await page.evaluate(async () => {
      const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
      for (const [name, ms] of [['board', 90], ['project:project-0', 40], ['settings', 120], ['board', 200], ['project:project-5', 10], ['project:project-2', 0]]) { window.mock.command(name); await wait(ms); }
    });
    await page.at('project');
    await page.waitForFunction(() => /website/.test(document.querySelector('.panel.project').innerText));
    const open = await page.evaluate(() => [...document.querySelectorAll('.panel')].filter((p) => getComputedStyle(p).visibility === 'visible').map((p) => p.className));
    assert.ok(open.length <= 1, open.join());
    await page.evaluate(() => window.mock.command('collapse'));
    await page.at('dot');
  }));

  test(`${place}: switched off there are no chips, and the board offers to switch them on`, { skip }, () => withPage(query, async (page) => {
    await page.evaluate(() => { window.mock.sessions(1, 'working', 'waiting'); return window.mock.sidebar.goto('card:1'); });
    await page.at('card:1');
    assert.equal(await page.locator('.card.on .session').count(), 2);
    assert.equal(await page.locator('.card.on .chip:visible').count(), 0);
    assert.match(await page.locator('.card.on .sessions').innerText(), /edgemeter/);
    await page.evaluate(() => window.mock.sidebar.goto('board'));
    await page.at('board');
    await page.getByRole('button', { name: 'Switch on projects' }).click();
    await page.waitForSelector('.board .bd-row');
    await page.evaluate(() => window.mock.sidebar.goto('card:1'));
    await page.waitForSelector('.card.on .chip:visible');
    await page.evaluate(() => window.mock.set({ settings: { projects: false } }));
    await page.waitForFunction(() => !document.querySelector('.card.on .chip:not([hidden])'));
  }));
}

test('the island is wider for the board, and narrow again for a project', { skip }, () => withPage('mock=1&place=notch&projects=demo', async (page) => {
  await page.evaluate(() => window.mock.sidebar.goto('board'));
  await page.at('board');
  const width = () => page.evaluate(() => Math.round(2 * window.mock.inspect().shape.g.half));
  const wide = await width();
  assert.ok(wide > 480, String(wide));
  assert.equal(await page.locator('.panel.board').evaluate((n) => n.offsetWidth), 480);
  await page.tap('.board .bd-main');
  await page.at('project');
  assert.equal(await width(), 352);
  assert.equal(await page.locator('.panel.project').evaluate((n) => n.offsetWidth), 340);
}));
