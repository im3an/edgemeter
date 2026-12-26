import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { agoText, overviewOf, projectsOf, rowsOf } from '../../src/renderer/panels/mcp.js';
import { THEMES } from '../../src/shared/themes.js';
import { launch } from '../settings/browser.mjs';
import { overviews } from './fixtures.js';

const kit = await launch();
const names = (group) => group.rows.map((r) => r.server.name);

test('whatever comes in: only tools that were found, only servers with an id and a name', () => {
  for (const bad of [null, 3, {}, { tools: 1 }, { tools: [null, { tool: 'x', found: true }, { tool: '__proto__', found: true }, { tool: 'codex' }] }]) assert.deepEqual(overviewOf(bad), { tools: [] });
  const { tools: [t] } = overviewOf({ tools: [{ tool: 'codex', found: true, servers: [null, { id: 'a' }, { id: 'a', name: 'a', state: 'constructor', switchable: 'yes', message: 4, seenAt: 'x' }], projects: 5 }] });
  assert.deepEqual(t, { tool: 'codex', message: '', projects: [], servers: [{ id: 'a', name: 'a', web: false, target: '', scope: '', state: 'unknown', message: '', seenAt: null, switchable: false, why: '' }] });
});

test('all projects: trouble first and once, then the general ones', () => {
  const [claude, codex] = rowsOf(overviewOf(overviews.two()), '');
  assert.deepEqual(names(claude), ['database', 'calendar', 'orders', 'browser', 'design']);
  assert.deepEqual(claude.rows[0].places, ['edgemeter']);
  assert.equal(claude.why, 'Claude Code switches servers for each project.');
  assert.deepEqual(names(codex), ['docs', 'tickets']);
  const [same] = rowsOf(overviewOf(overviews.same()), '');
  assert.equal(same.rows.length, 1);
  assert.equal(same.rows[0].places.length, 5);
  assert.equal(rowsOf(overviewOf(overviews.one()), '')[0].elsewhere, true);
});

test('one project: of every tool its own servers and those of all projects; equal names stay apart', () => {
  const o = overviewOf(overviews.two());
  assert.deepEqual(projectsOf(o).map((p) => [p.name, p.ids]), [['edgemeter', { 'claude-code': 'p1', codex: 'q1' }], ['shop-api', { 'claude-code': 'p2' }]]);
  const [claude, codex] = rowsOf(o, 'edgemeter');
  assert.deepEqual(names(claude), ['database', 'calendar', 'browser', 'design']);
  assert.deepEqual(claude.rows.map((r) => r.project), ['p1', 'p1', 'p1', 'p1']);
  assert.deepEqual(codex.rows.map((r) => [r.server.name, r.project]), [['team', 'q1'], ['docs', null], ['tickets', null]]);
  assert.deepEqual(projectsOf(overviewOf(overviews.same())).map((p) => p.name), ['app-0', 'app-1', 'app-2', 'app-3', 'app-1 (2)']);
});

test('times in words', () => {
  const now = 1e12;
  assert.deepEqual([0, 5, 90, 47 * 60, 72 * 60, -5].map((m) => agoText(now - m * 60e3, now)), ['just now', '5 min ago', '1 h ago', '47 h ago', '3 days ago', 'just now']);
});

describe('MCP panel', { skip: kit ? false : 'Playwright is not installed' }, () => {
  let p;
  const open = async (query = '', options) => { await p?.context().close(); p = await kit.page(query, { area: 'mcp-panel', reducedMotion: 'reduce', ...options }); p.setDefaultTimeout(3000); return p; };
  const calls = () => p.evaluate(() => t.calls);
  const row = (name) => p.locator('.mc-server', { has: p.locator(`bdi:text-is("${name}")`) });
  const ask = (name) => p.locator('.mc-ask .mc-row', { hasText: name });
  const list = () => p.locator('.mc-name bdi').allInnerTexts();
  const idle = () => p.waitForFunction(() => !document.querySelector('.st-switch[aria-disabled=true]'));
  after(async () => { await p?.context().close(); await kit?.close(); });

  test('nothing happens by itself; Check now says first what it does', async () => {
    await open();
    await p.waitForTimeout(200);
    assert.deepEqual(await calls(), []);
    const button = p.getByRole('button', { name: 'Check now, Codex' });
    assert.match(await p.locator(`#${await button.getAttribute('aria-describedby')}`).innerText(), /^Codex starts nothing\./);
    assert.match(await p.locator('#mc-check-claude-code').innerText(), /starts your own servers once/);
    assert.match(await p.locator('.mc-end').innerText(), /^Not listed: your connectors from claude\.ai, and servers set by your company\.$/);
    await p.evaluate(() => { t.delay = 400; });
    await button.click();
    assert.match(await p.locator('.mc-check').innerText(), /This can take a minute/);
    await button.click({ force: true });
    await p.waitForSelector('text=Checked: 1 of 2 answers.');
    assert.deepEqual(await calls(), [['checkMcp', 'codex']]);
    assert.match(await row('tickets').innerText(), /Does not work/);
    assert.equal(await p.evaluate(() => document.activeElement.dataset.key), 'check codex');
  });

  test('a switch: ids only, in the project that was chosen; the row stays where it is, and the focus too', async () => {
    await open();
    await p.getByRole('combobox', { name: 'Project' }).selectOption('edgemeter');
    const before = await list();
    const toggle = row('design').getByRole('switch');
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await p.evaluate(() => { t.delay = 700; }); // the second click below has to come while the first is still at work
    await toggle.focus();
    await p.keyboard.press('Space');
    assert.match(await row('design').innerText(), /Switching on…/);
    await toggle.click({ force: true });
    await idle();
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    assert.match(await row('design').innerText(), /already running stay as they are/);
    assert.deepEqual(await calls(), [['setMcp', { project: 'p1', server: 'm2', enabled: true }]]);
    assert.deepEqual(await list(), before);
    assert.equal(await p.evaluate(() => document.activeElement.dataset.key), 'm2');
    await row('docs').getByRole('switch').click();
    await idle();
    assert.deepEqual((await calls())[1], ['setMcp', { project: null, server: 'c1', enabled: false }]);
    assert.equal(await row('team').getByRole('switch').count(), 0);
    assert.match(await row('team').innerText(), /which others may share/);
  });

  test('a change that fails says why and changes nothing', async () => {
    for (const [result, says] of [["{ ok: false, message: 'The file cannot be read.' }", /The file cannot be read\./], ["'throw'", /gone/], ['{}', /That did not work\./]]) {
      await open('project=edgemeter');
      await p.evaluate(`t.result = ${result}`);
      await row('browser').getByRole('switch').click();
      await p.waitForSelector('.mc-said.error');
      assert.match(await row('browser').innerText(), says);
      assert.equal(await row('browser').getByRole('switch').getAttribute('aria-checked'), 'true');
      await ask('Codex').getByRole('switch').click();
      await idle();
      assert.equal(await ask('Codex').getByRole('switch').getAttribute('aria-checked'), 'false');
      assert.match(await ask('Codex').innerText(), says);
      assert.deepEqual(p.errors, []);
    }
  });

  test('"Let Claude ask EdgeMeter": per tool, with undo; changed outside; not on this Mac', async () => {
    await open();
    assert.match(await p.locator('.mc-ask').innerText(), /Let Claude ask EdgeMeter[\s\S]*limits, budgets and usage by model, nothing else/);
    assert.match(await ask('Claude Code').innerText(), /Last asked 5 min ago/);
    assert.equal(await ask('Gemini').count(), 0);
    await ask('Codex').getByRole('switch').click();
    await idle();
    assert.match(await ask('Codex').innerText(), /On\. Not asked yet\./);
    await ask('Codex').getByRole('switch').click();
    await idle();
    assert.deepEqual(await calls(), [['connectMcp', 'codex'], ['disconnectMcp', 'codex']]);
    await p.evaluate(() => t.panel.update({ mcpServer: { ...t.status, codex: { state: 'on', message: '', lastAsked: Date.now() } } }));
    assert.match(await ask('Codex').innerText(), /just now/);
    await p.evaluate(() => { t.panel.update(null); t.panel.update({}); });
    await open('ask=broken');
    assert.match(await ask('Claude Code').innerText(), /The entry in Claude Code was changed\./);
    await p.getByRole('button', { name: 'Connect again' }).click();
    await idle();
    assert.deepEqual(await calls(), [['connectMcp', 'claude-code']]);
    assert.equal(await p.getByRole('button', { name: 'Connect again' }).count(), 0);
  });

  test('empty, no tool, reading, an error and trying again, an old bridge', async () => {
    await open('case=empty');
    assert.match(await p.locator('.mc-body').innerText(), /No MCP servers yet/);
    await open('case=none&ask=missing');
    assert.match(await p.locator('.mc-ask').innerText(), /was not found on this Mac/);
    assert.equal(await p.locator('.mc-body').isVisible(), false);
    await open('hold=1');
    assert.match(await p.locator('.mc-body').innerText(), /Looking…/);
    await p.evaluate(() => t.go());
    await p.waitForSelector('.mc-server');
    await open('fail=1');
    assert.match(await p.locator('.mc-body').innerText(), /could not be read\. Too many open files/);
    await p.evaluate(() => { t.fail = false; });
    await p.getByRole('button', { name: 'Try again' }).click();
    await p.waitForSelector('.mc-server');
    await open('case=broken');
    assert.match(await p.locator('.mc-body').innerText(), /has a mistake in it/);
    await open('bare=1');
    assert.equal(await p.locator('.mc-ask').isVisible(), false);
    assert.equal(await p.locator('.mc-body').isVisible(), false);
    assert.deepEqual(p.errors, []);
  });

  test('40 servers: trouble on top, everything can be reached; the height is told', async () => {
    await open('case=many&project=edgemeter');
    const shown = await list();
    assert.equal(shown.length, 40);
    assert.equal(shown[0], 'server-33');
    assert.ok(await p.locator('.st-scroll').evaluate((e) => e.scrollHeight > e.clientHeight));
    assert.equal(await p.evaluate(() => t.heights.at(-1) === t.panel.height()), true);
    const ms = await p.evaluate(async () => { const from = performance.now(); await t.panel.open(); return performance.now() - from; });
    assert.ok(ms < 400, `${ms} ms`);
  });

  test('names from outside are text, with their hidden characters; nothing sticks out; each control has a name; ids once', async () => {
    for (const q of ['case=odd', 'case=two', 'case=same', 'case=broken&ask=broken']) {
      await open(q);
      if (q === 'case=odd') await p.getByRole('combobox', { name: 'Project' }).selectOption({ index: 1 });
      const found = await p.evaluate(() => ({
        wide: [...document.querySelectorAll('.st-content *')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > document.getElementById('hull').getBoundingClientRect().right).length,
        nameless: [...document.querySelectorAll('button, select')].filter((e) => !(e.getAttribute('aria-label') || document.getElementById(e.getAttribute('aria-labelledby'))?.textContent || e.textContent.trim())).length,
        twice: [...document.querySelectorAll('[id]')].map((e) => e.id).filter((x, i, a) => a.indexOf(x) !== i),
      }));
      assert.deepEqual(found, { wide: 0, nameless: 0, twice: [] }, q);
      if (q === 'case=odd') assert.deepEqual((await list()).slice(1, 3), ['inv⟨200B⟩isible⟨202E⟩txt', '<img src=x onerror=alert(1)>']);
      assert.deepEqual(p.errors, []);
    }
  });

  test('every text has a contrast of 4.5:1 in every theme; Esc and the cross close', async () => {
    for (const theme of Object.keys(THEMES)) {
      await open(`theme=${theme}&project=edgemeter&ask=broken`);
      const poor = await p.evaluate(async () => {
        const { contrast } = await import('/src/shared/themes.js');
        const hex = (rgb) => `#${rgb.match(/[\d.]+/g).slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
        const ground = (e) => { for (let x = e; x; x = x.parentElement) { const b = getComputedStyle(x).backgroundColor; if (!/, 0\)$/.test(b)) return b; } return 'rgb(0, 0, 0)'; };
        return [...document.querySelectorAll('#root *')].filter((e) => e.checkVisibility() && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())).map((e) => [e.className || e.tagName, contrast(hex(getComputedStyle(e).color), hex(ground(e)))]).filter(([, c]) => c < 4.5);
      });
      assert.deepEqual(poor, [], theme);
    }
    await p.getByRole('switch').first().focus();
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Close' }).click();
    assert.equal(await p.evaluate(() => t.closed), 2);
  });
});
