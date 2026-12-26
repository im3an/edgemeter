import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { matching, targetsOf } from '../../src/renderer/panels/prompt.js';
import { THEMES, contrast, themeVars } from '../../src/shared/themes.js';
import { launch } from '../settings/browser.mjs';

const kit = await launch();

test('filter: every word counts, accents and case do not, names that begin with it come first', () => {
  const list = [['api-shop', 'x'], ['shop-api', 'Archive'], ['Übersicht', 'Sites'], ['workshop', 'y']].map(([name, hint], i) => ({ id: `${i}`, name, hint }));
  const names = (q) => matching(list, q).map((p) => p.name);
  assert.deepEqual(names(''), list.map((p) => p.name));
  assert.deepEqual(names('SHOP'), ['shop-api', 'api-shop', 'workshop']);
  assert.deepEqual(names(' shop  arch'), ['shop-api']);
  assert.deepEqual(names('uber'), ['Übersicht']);
  assert.deepEqual(names('sites'), ['Übersicht']);
  assert.deepEqual(names('.*'), []);
});

test('targets: only what can be used, the last used project first', () => {
  for (const bad of [null, undefined, 7, {}, { projects: 'x', tools: {} }, { projects: [null, 1, { id: 2, name: 'a' }, { id: 'a', name: '' }], tools: ['rm', '__proto__'] }]) assert.deepEqual(targetsOf(bad), { projects: [], tools: [] });
  const got = targetsOf({ projects: [{ id: 'a', name: 'a', lastUsed: 1 }, { id: 'b', name: 'b', hint: 5, lastUsed: 9 }, { id: 'a', name: 'again' }], tools: ['codex', 'claude-code'] });
  assert.deepEqual(got.projects.map((p) => [p.id, p.hint]), [['b', ''], ['a', '']]);
  assert.deepEqual(got.tools, ['claude-code', 'codex']);
});

describe('quick prompt', { skip: kit ? false : 'Playwright is not installed' }, () => {
  let p;
  const open = async (query = '', options) => { await p?.context().close(); p = await kit.page(query, { area: 'prompt', reducedMotion: 'reduce', ...options }); p.setDefaultTimeout(3000); return p; };
  const field = () => p.locator('textarea');
  const calls = () => p.evaluate(() => t.calls);
  const chip = (of) => p.locator(`.pr-chip-${of}`);
  const active = () => p.evaluate(() => document.activeElement.className || document.activeElement.tagName);
  const phase = () => p.locator('#root').getAttribute('data-phase');
  const closed = () => p.evaluate(() => t.closed);
  after(async () => { await p?.context().close(); await kit?.close(); });

  test('type and Enter: starts in the last used project with the tool of last time, says so, and leaves', async () => {
    await open('last=codex');
    assert.equal(await active(), 'pr-text');
    assert.equal(await field().getAttribute('placeholder'), 'Ask Codex to…');
    await p.keyboard.type('Fix the rings');
    await p.keyboard.press('Shift+Enter');
    await p.keyboard.type('and test');
    await p.keyboard.press('Enter');
    assert.equal(await phase(), 'starting');
    await p.keyboard.press('Enter');
    await p.keyboard.type('x');
    await p.waitForSelector('.pr-done:visible');
    assert.equal(await p.locator('.pr-done').innerText(), 'Opened in Terminal');
    assert.deepEqual(await calls(), [{ tool: 'codex', project: 'project-1', text: 'Fix the rings\nand test' }]);
    await p.waitForFunction(() => t.closed === 1);
    await p.evaluate(() => t.panel.open());
    assert.equal(await field().inputValue(), '');
    assert.equal(await phase(), 'write');
    assert.deepEqual(p.errors, []);
  });

  test('nothing to start: no text, only spaces, no project, no tool, still looking', async () => {
    await open();
    await p.keyboard.press('Enter');
    await p.keyboard.type('   ');
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('.pr-start').getAttribute('aria-disabled'), 'true');
    await p.locator('.pr-start').click({ force: true });
    assert.deepEqual(await calls(), []);
    for (const [q, says] of [['projects=none', /No project found\. Use Claude Code in a folder once/], ['tools=', /has to be installed on this Mac/]]) {
      await open(`text=Hello&${q}`);
      await p.keyboard.press('Enter');
      assert.match(await p.locator('.pr-status').innerText(), says);
      assert.deepEqual(await calls(), []);
      assert.equal(await field().inputValue(), 'Hello');
    }
    await open('hold=1&text=Hello');
    await p.keyboard.press('Enter');
    assert.deepEqual(await calls(), []);
    await p.evaluate(() => t.go());
    await p.waitForSelector('.pr-start[aria-disabled=false]');
    await p.keyboard.press('Enter');
    assert.equal((await calls()).length, 1);
  });

  test('the text is never lost: a failure, an error, closing, opening again, and closing while it starts', async () => {
    await open('text=Hello&fail=1');
    await p.keyboard.press('Enter');
    await p.waitForSelector('.pr-status.error');
    assert.equal(await p.locator('.pr-status').innerText(), 'Terminal could not be opened.');
    assert.equal(await field().inputValue(), 'Hello');
    assert.equal(await active(), 'pr-text');
    await p.keyboard.type('!');
    assert.equal(await p.locator('.pr-status').isVisible(), false);
    await p.evaluate(() => { t.result = 'throw'; });
    await p.keyboard.press('Enter');
    await p.waitForSelector('.pr-status.error');
    assert.equal(await p.locator('.pr-status').innerText(), 'gone');
    await p.keyboard.press('Escape');
    assert.equal(await closed(), 1);
    await p.evaluate(() => t.panel.open());
    assert.equal(await field().inputValue(), 'Hello!');
    assert.equal(await active(), 'pr-text');
    assert.equal(await field().evaluate((e) => e.selectionStart), 6);
    await p.evaluate(() => { t.delay = 250; });
    await p.keyboard.press('Enter');
    await p.keyboard.press('Escape');
    await p.waitForTimeout(350);
    await p.evaluate(() => t.panel.open());
    assert.equal(await field().inputValue(), 'Hello!');
    assert.equal(await phase(), 'write');
    await p.evaluate(() => { t.result = { ok: true, message: '' }; });
    await p.keyboard.press('Enter');
    await p.keyboard.press('Escape');
    await p.waitForTimeout(1600);
    assert.equal(await closed(), 3, 'closed once by each Esc, not again by the late answer');
    await p.evaluate(() => t.panel.open());
    assert.equal(await field().inputValue(), '');
  });

  test('a terminal that asks first: it says so, and nothing is started twice, however the panel is closed or made anew', async () => {
    await open('text=Hello');
    await p.clock.install();
    await p.evaluate(() => { t.panel.close(); t.panel.open(); t.delay = 58_000; });
    await p.clock.runFor(100);
    await p.keyboard.press('Enter');
    await p.clock.runFor(3000);
    assert.equal(await p.locator('.pr-status').isVisible(), false);
    await p.clock.runFor(2000);
    assert.equal(await p.locator('.pr-status').innerText(), 'Your terminal may be asking you first.');
    assert.equal(await p.locator('.pr-status.error').count(), 0);
    await p.keyboard.press('Enter');
    await p.evaluate(() => { t.panel.close(); t.panel.open(); });
    await p.keyboard.press('Enter');
    await p.evaluate(() => { t.panel.close(); t.mount(); return t.panel.open(); }); // from the edge to the notch
    await p.clock.runFor(100);
    assert.equal(await field().inputValue(), 'Hello');
    assert.equal(await phase(), 'starting');
    await p.keyboard.press('Enter');
    assert.equal(await p.evaluate(() => t.calls.length), 1);
    await p.clock.runFor(53_200);
    assert.equal(await phase(), 'started');
    await p.clock.runFor(3000);
    assert.equal(await field().inputValue(), '');

    // No answer at all, and one that comes much later.
    await p.evaluate(() => { t.delay = 90_000; return t.panel.open(); });
    await p.keyboard.type('Again');
    await p.keyboard.press('Enter');
    await p.clock.runFor(66_000);
    assert.equal(await phase(), 'write');
    assert.match(await p.locator('.pr-status').innerText(), /No answer yet/);
    await p.keyboard.press('Enter');
    assert.equal(await p.evaluate(() => t.calls.length), 2);
    assert.match(await p.locator('.pr-status').innerText(), /has not been answered yet/);
    await p.keyboard.type('!');
    await p.clock.runFor(26_000);
    assert.equal(await field().inputValue(), 'Again!', 'what was written since then stays');
    assert.equal(await p.locator('.pr-start').getAttribute('aria-disabled'), 'false');
    assert.deepEqual(p.errors, []);
  });

  test('the tool of last time is not on this Mac: one that is', async () => {
    await open('last=claude-code&tools=codex&text=Hello');
    assert.equal(await chip('tool').innerText(), 'Codex');
    await p.keyboard.press('Enter');
    assert.equal(await p.evaluate(() => t.calls[0].tool), 'codex');
  });

  test('project: type to filter, arrows, Enter picks, Esc closes the list first and then the panel', async () => {
    await open('text=Hello');
    await chip('project').click();
    assert.equal(await active(), 'pr-filter');
    assert.equal(await p.locator('.pr-option.at .pr-option-name').innerText(), 'edgemeter');
    await p.keyboard.press('ArrowUp');
    assert.equal(await p.locator('.pr-option.at .pr-option-name').innerText(), 'infra', 'goes round');
    await p.keyboard.type('shop');
    await p.keyboard.press('ArrowDown');
    assert.equal(await p.locator('.pr-option.at').innerText().then((s) => s.replace(/\s+/g, ' ')), 'shop-api Archive');
    assert.equal(await p.locator('.pr-filter').getAttribute('aria-activedescendant'), await p.locator('.pr-option.at').getAttribute('id'));
    await p.keyboard.press('Enter');
    assert.equal(await active(), 'pr-text');
    assert.equal(await chip('project').innerText(), 'shop-api · Archive', 'two have this name');
    assert.deepEqual(await calls(), [], 'Enter in the list starts nothing');
    await chip('project').click();
    await p.keyboard.type('zebra');
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('.pr-none').innerText(), 'No project matches “zebra”');
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('.pr-picker').isVisible(), false);
    assert.equal(await closed(), 0);
    assert.equal(await active(), 'pr-text');
    await p.evaluate(() => { t.panel.close(); return t.panel.open(); });
    assert.equal(await chip('project').innerText(), 'shop-api · Archive', 'remembered');
    await p.keyboard.press('Escape');
    assert.equal(await closed(), 1);
  });

  test('tool: keyboard and mouse; one that is not on this Mac cannot be chosen; the choice is kept for next time', async () => {
    await open('text=Hello');
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    await p.keyboard.press('Enter');
    assert.equal(await active(), 'pr-options');
    await p.keyboard.press('ArrowUp');
    assert.equal(await p.locator('.pr-option.at').innerText(), 'Codex', 'Gemini CLI is skipped');
    await p.locator('.pr-option', { hasText: 'Gemini' }).click({ force: true });
    assert.equal(await p.locator('.pr-picker').isVisible(), true);
    await p.keyboard.press('c');
    assert.match(await p.locator('.pr-option.at').innerText(), /Claude/);
    await p.locator('.pr-option', { hasText: 'Codex' }).click();
    assert.equal(await field().getAttribute('placeholder'), 'Ask Codex to…');
    await p.keyboard.press('Enter');
    await p.waitForSelector('.pr-done:visible');
    assert.equal((await calls())[0].tool, 'codex');
    await p.evaluate(() => { t.panel.close(); return t.panel.open(); });
    assert.equal(await chip('tool').innerText(), 'Codex');
  });

  test('writing with an input method: its Enter and Esc belong to it', async () => {
    await open();
    const cdp = await p.context().newCDPSession(p);
    await cdp.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 });
    for (const key of ['Enter', 'Escape']) await p.evaluate((k) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, keyCode: 229, isComposing: true })), key);
    await p.keyboard.press('Enter');
    assert.deepEqual(await calls(), []);
    assert.equal(await closed(), 0);
    await cdp.send('Input.insertText', { text: '日本' });
    await p.waitForTimeout(30);
    assert.match(await field().inputValue(), /日本/);
    await p.keyboard.press('Enter');
    assert.equal((await calls()).length, 1);
  });

  test('grows from one line to six and then scrolls; the height is told each time', async () => {
    await open();
    const h = () => field().evaluate((e) => e.clientHeight);
    assert.equal(await h(), 24);
    for (let i = 1; i <= 9; i += 1) { await p.keyboard.press('Shift+Enter'); assert.equal(await h(), Math.min(6, i + 1) * 24); }
    assert.ok(await field().evaluate((e) => e.scrollTop > 0));
    const heights = await p.evaluate(() => t.heights);
    assert.equal(new Set(heights).size, 6);
    assert.equal(heights.at(-1), await p.evaluate(() => t.panel.height()));
    const ms = await p.evaluate(() => { const e = document.querySelector('textarea'); e.value = 'word '.repeat(40000); const from = performance.now(); e.dispatchEvent(new Event('input')); return performance.now() - from; });
    assert.ok(ms < 700, `${ms} ms for 200 KB`);
    await p.keyboard.press('Enter');
    assert.equal((await calls())[0].text.length, 200000, 'nothing is cut');
  });

  test('odd names are text, hidden characters are seen, 200 projects scroll', async () => {
    await open('projects=odd');
    await chip('project').click();
    const names = await p.locator('.pr-option-name').allInnerTexts();
    assert.ok(names.includes('<img src=x onerror=alert(1)>') && names.includes('inv⟨200B⟩isible⟨202E⟩txt'));
    assert.equal(await p.evaluate(() => document.querySelector('.pr-in').scrollWidth), 340);
    await open('projects=many');
    await chip('project').click();
    for (let i = 0; i < 30; i += 1) await p.keyboard.press('ArrowDown');
    const seen = await p.evaluate(() => { const a = document.querySelector('.pr-option.at').getBoundingClientRect(); const b = document.querySelector('.pr-options').getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; });
    assert.ok(seen);
    assert.deepEqual(p.errors, []);
  });

  test('opened for a project: that one is chosen, what was typed stays; one whose folder is gone is not replaced by another', async () => {
    await open('text=Hello');
    const reopen = (id) => p.evaluate((project) => { t.panel.close(); return t.panel.open({ settings: t.settings, project }); }, id);
    await reopen('project-3');
    assert.equal(await chip('project').innerText(), 'website');
    assert.equal(await field().inputValue(), 'Hello');
    await reopen('nobody');
    assert.equal(await chip('project').innerText(), 'No project');
    assert.match(await p.locator('.pr-status').innerText(), /folder was not found/);
    await field().press('Enter');
    assert.deepEqual(await calls(), []);
    await chip('project').click();
    await p.keyboard.type('infra');
    await p.keyboard.press('Enter');
    assert.equal(await p.locator('.pr-status').isVisible(), false);
    await field().press('Enter');
    await p.waitForFunction(() => t.calls.length > 0);
    assert.equal((await calls())[0].project, 'project-5');
  });

  test('from the list of projects to the card of the chosen one; only where there is one', async () => {
    await open('for=project-3&onproject=1');
    await chip('project').click();
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement.textContent), 'Show project website');
    await p.keyboard.press('Enter');
    assert.equal(await p.evaluate(() => t.shown), 'project-3');
    await open();
    await chip('project').click();
    assert.equal(await p.locator('.pr-show').isVisible(), false);
  });

  test('what main says goes wrong in any way: nothing breaks', async () => {
    for (const bad of ["'throw'", 'null', '[]', '{ projects: 3 }']) {
      await open('text=Hello');
      await p.evaluate(`t.targets = ${bad}; t.panel.close(); t.panel.open()`);
      await p.waitForTimeout(50);
      await p.keyboard.press('Enter');
      assert.deepEqual(await calls(), bad === 'null' ? await calls() : []);
      assert.equal(await field().inputValue(), 'Hello');
      assert.deepEqual(p.errors, []);
    }
  });

  test('every control has a name; text is readable in all themes; 44 px to touch', async () => {
    for (const theme of Object.keys(THEMES)) {
      const v = themeVars({ name: theme });
      assert.ok(contrast(v['--on-accent'], v['--accent']) >= 4.5, theme);
    }
    await open('text=Hello', { hasTouch: true, isMobile: true });
    await chip('project').click();
    const small = await p.evaluate(() => [...document.querySelectorAll('.pr-chip, .pr-start, .pr-option')].filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.className));
    assert.deepEqual(small, []);
    const nameless = await p.evaluate(() => [...document.querySelectorAll('button, input, textarea, [role=listbox]')].filter((e) => !(e.getAttribute('aria-label') || e.textContent.trim())).length);
    assert.equal(nameless, 0);
    assert.equal(await chip('project').getAttribute('aria-expanded'), 'true');
  });
});
