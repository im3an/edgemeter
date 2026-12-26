import { STOCK, THEMES, contrast, themeVars } from '../../src/shared/themes.js';
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './browser.mjs';
import { MAX_RAIL, defaultSettings } from '../../src/shared/defaults.js';

const kit = await launch();
const SECRET = 'sk-ant-admin01-DO-NOT-LEAK';

describe('settings panel', { skip: kit ? false : 'Playwright is not installed' }, () => {
  let p;
  const open = async (query, options) => { await p?.context().close(); p = await kit.page(query, { reducedMotion: 'reduce', ...options }); p.setDefaultTimeout(3000); return p; };
  const calls = (name) => p.evaluate((n) => t.calls.filter((c) => c[0] === n).map((c) => c[1]), name);
  const dirty = () => p.evaluate(() => t.panel.isDirty());
  const pill = () => p.locator('.st-footer > .st-pill');
  const section = (name) => p.locator('.st-disclosure', { hasText: name }).click();
  const costs = () => p.getByRole('tab', { name: 'Token costs' }).click();
  const provider = async (id) => { await section('Providers'); await p.locator(`[data-id="${id}"] .st-provider-main`).click(); };
  const saved = async () => { await pill().click({ force: true }); await p.waitForFunction(() => /Saved|Try/.test(document.querySelector('.st-footer > .st-pill').textContent)); };
  const order = () => p.locator('.st-provider').evaluateAll((els) => els.map((e) => e.dataset.id));

  before(() => {});
  after(async () => { await p?.context().close(); await kit?.close(); });

  test('starts clean; a change makes it dirty; changing back makes it clean again', async () => {
    await open();
    assert.equal(await dirty(), false);
    assert.equal(await pill().getAttribute('aria-disabled'), 'true');
    await p.getByRole('radio', { name: 'Tokens' }).click();
    assert.equal(await dirty(), true);
    assert.equal(await pill().getAttribute('aria-disabled'), 'false');
    await p.getByRole('radio', { name: 'Percent' }).click();
    assert.equal(await dirty(), false);
    assert.deepEqual(await p.evaluate(() => t.dirty), [true, false]);
    await pill().click({ force: true });
    assert.equal((await calls('saveSettings')).length, 0);
    assert.deepEqual(p.errors, []);
  });

  test('saves the whole object once and confirms', async () => {
    await open();
    await p.getByRole('radio', { name: '7 days', exact: true }).click();
    await pill().dblclick();
    await p.waitForFunction(() => document.querySelector('.st-footer > .st-pill').textContent === 'Saved');
    const [[sent], ...rest] = await calls('saveSettings');
    assert.equal(rest.length, 0);
    assert.equal(sent.period, '7d');
    assert.equal(sent.providers.length, 8);
    assert.equal(await dirty(), false);
  });

  test('a new version: offered at the top, shows how far it is, and never throws unsaved changes away', async () => {
    await open();
    const row = p.locator('.st-update');
    assert.equal(await row.isVisible(), false);
    const tell = (update) => p.evaluate((u) => t.external(t.state.settings, { update: u }), { version: '2.0.0', page: 'https://github.com/im3an/edgemeter/releases/tag/v2.0.0', self: true, percent: 0, message: '', ...update });
    await tell({ state: 'available' });
    const button = row.locator('.st-pill');
    assert.match(await row.textContent(), /EdgeMeter 2\.0\.0 is ready/);
    await p.getByRole('radio', { name: 'Tokens' }).click();
    await button.click();
    assert.match(await row.textContent(), /Save or undo your changes first/);
    assert.equal((await calls('installUpdate')).length, 0);
    await p.getByRole('radio', { name: 'Percent' }).click();
    await button.click();
    assert.equal((await calls('installUpdate')).length, 1);
    await tell({ state: 'loading', percent: 42 });
    assert.deepEqual([await button.textContent(), await button.isDisabled()], ['42%', true]);
    await tell({ state: 'failed', message: 'The update did not work. Your version stays as it is.' });
    assert.match(await row.textContent(), /stays as it is.*Try again/);
    await tell({ state: 'available', self: false });
    assert.equal(await button.textContent(), 'Download');
    await tell({ state: 'none' });
    assert.equal(await row.isVisible(), false);
    assert.deepEqual(p.errors, []);
  });

  test('a failed save keeps the edits and says why', async () => {
    await open();
    await p.evaluate(() => { t.failSave = true; });
    await p.getByRole('radio', { name: 'Demo' }).click();
    await saved();
    assert.equal(await p.locator('.st-message').textContent(), 'Not saved. The disk is full.');
    assert.equal(await dirty(), true);
    await p.evaluate(() => { t.failSave = false; });
    await saved();
    assert.equal(await dirty(), false);
    assert.equal(await p.locator('.st-message').isVisible(), false);
  });

  test('edits made while a save is running are not lost', async () => {
    await open();
    await p.evaluate(() => { t.delay = 150; });
    await p.getByRole('radio', { name: 'Demo' }).click();
    await pill().click({ force: true });
    await p.getByRole('radio', { name: 'Month' }).click();
    await p.waitForTimeout(250);
    assert.equal(await dirty(), true);
    assert.equal(await p.getByRole('radio', { name: 'Month' }).getAttribute('aria-checked'), 'true');
    assert.equal(await p.getByRole('radio', { name: 'Demo' }).getAttribute('aria-checked'), 'true');
  });

  test('closing with unsaved edits asks; Escape goes back, Discard drops, Save saves', async () => {
    await open();
    await p.getByRole('radio', { name: 'Tokens' }).click();
    await p.getByRole('button', { name: 'Close settings' }).click();
    const ask = p.getByRole('alertdialog');
    assert.ok(await ask.isVisible());
    await p.keyboard.press('Escape');
    assert.equal(await ask.isVisible(), false);
    assert.equal(await p.evaluate(() => t.closed), 0);
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Discard' }).click();
    assert.equal(await p.evaluate(() => t.closed), 1);
    assert.equal(await dirty(), false);
    await p.evaluate(() => t.panel.open(t.state));
    assert.equal(await p.getByRole('radio', { name: 'Percent' }).getAttribute('aria-checked'), 'true');
    await p.getByRole('radio', { name: 'Tokens' }).click();
    await p.getByRole('button', { name: 'Close settings' }).click();
    await ask.getByRole('button', { name: 'Save' }).click();
    await p.waitForFunction(() => t.closed === 2);
    assert.equal((await calls('saveSettings'))[0][0].ringLabel, 'tokens');
  });

  test('a clean panel closes at once', async () => {
    await open();
    await p.getByRole('button', { name: 'Close settings' }).click();
    assert.equal(await p.evaluate(() => t.closed), 1);
  });

  test('budget: German input, live hint, reformatting, blank means none', async () => {
    await open('locale=de-DE');
    await provider('codex');
    const budget = p.locator('[data-id=codex]').getByLabel('Budget per 30 days');
    await budget.fill('2,5');
    assert.match(await p.locator('[data-id=codex]').innerText(), /0,08\s€ a day/);
    await budget.blur();
    assert.equal(await budget.inputValue(), '2,50');
    await budget.fill('zwei');
    await saved().catch(() => {});
    assert.equal((await calls('saveSettings')).length, 0);
    assert.equal(await budget.getAttribute('aria-invalid'), 'true');
    assert.ok(await budget.evaluate((el) => el === document.activeElement));
    await budget.fill('');
    await saved();
    assert.equal((await calls('saveSettings'))[0][0].providers[0].budget, null);
  }, { timeout: 60000 });

  test('an invalid field on another tab is brought back into view on save', async () => {
    await open();
    await provider('codex');
    const budget = p.locator('[data-id=codex]').getByLabel('Budget per 30 days');
    await budget.fill('-5');
    assert.equal(await dirty(), true);
    await section('Providers');
    await costs();
    await pill().click({ force: true });
    assert.ok(await budget.isVisible());
    assert.ok(await budget.evaluate((el) => el === document.activeElement));
  });

  test('snapshots and outside changes never disturb an edit', async () => {
    await open('fixture=big');
    await costs();
    await section('Edit rates');
    const input = p.locator('.st-rate input').nth(5);
    await input.click();
    await input.pressSequentially('12,');
    await p.evaluate(() => { document.querySelector('.st-scroll').scrollTop = 180; });
    const look = () => p.evaluate(() => ({
      value: document.activeElement.value, at: document.activeElement.selectionStart, label: document.activeElement.getAttribute('aria-label'),
      scroll: document.querySelector('.st-scroll').scrollTop, open: document.querySelectorAll('.st-disclosure[aria-expanded=true]').length,
    }));
    const beforeUpdate = await look();
    await p.evaluate(() => {
      window.keep = document.activeElement;
      const s = structuredClone(t.state.snapshot);
      s.items[0].spent = 1.99;
      s.rates.reverse();
      s.rates[0].input = 77;
      t.panel.update(s);
      t.external({ ...structuredClone(t.state.settings), offsetY: 0.9, period: 'month' });
    });
    assert.deepEqual(await look(), beforeUpdate);
    assert.ok(await p.evaluate(() => window.keep === document.activeElement));
    assert.match(await p.locator('.st-costs').innerText(), /€1\.99/);
    await saved();
    const [[sent]] = await calls('saveSettings');
    assert.equal(sent.offsetY, 0.9, 'a drag while editing is not undone');
    assert.equal(sent.period, 'month');
    assert.equal(Object.values(sent.rates)[0].output, 12);
  });

  test('a new model that shows up does not move the row being edited', async () => {
    await open();
    await costs();
    await section('Edit rates');
    await p.locator('.st-rate input').first().fill('3');
    await p.evaluate(() => {
      window.keep = document.activeElement;
      const s = structuredClone(t.state.snapshot);
      s.rates.push({ model: 'new-1', title: 'New 1', input: null, output: null, cacheRead: null, cacheWrite: null, known: false, overridden: false });
      t.panel.update(s);
    });
    assert.ok(await p.evaluate(() => window.keep === document.activeElement && window.keep.value === '3'));
    assert.match(await p.locator('.st-rate').first().innerText(), /New 1/);
  });

  test('rates: unpriced models first, override and reset', async () => {
    await open('fixture=big');
    await costs();
    await section('Edit rates');
    const first = p.locator('.st-rate').first();
    assert.match(await first.innerText(), /Mystery-1\s*No price/);
    await first.locator('input').first().fill('0.5');
    await first.locator('input').nth(1).fill('2');
    await saved();
    assert.deepEqual((await calls('saveSettings'))[0][0].rates, { 'acme/mystery-1': { input: 0.5, output: 2 } });
    await first.getByRole('button', { name: /Reset/ }).click();
    await saved();
    assert.deepEqual((await calls('saveSettings'))[1][0].rates, {});
  });

  test('API key: goes to setSecret only, never into settings or the page', async () => {
    await open('fixture=big');
    await provider('anthropic-api');
    const row = p.locator('[data-id=anthropic-api]');
    await row.getByLabel('API key').fill(SECRET);
    assert.equal(await dirty(), true, 'a typed key counts as unsaved');
    await p.getByRole('radio', { name: 'Tokens' }).click();
    await saved();
    assert.deepEqual(await calls('setSecret'), [['anthropic-api', SECRET]]);
    const names = await p.evaluate(() => t.calls.map((c) => c[0]));
    assert.ok(names.indexOf('setSecret') < names.indexOf('saveSettings'), 'the key is there before the refresh');
    assert.ok(!JSON.stringify(await calls('saveSettings')).includes(SECRET));
    assert.ok(await row.getByText('Key saved').isVisible());
    const leaks = await p.evaluate((s) => document.documentElement.outerHTML.includes(s) || [...document.querySelectorAll('input')].some((i) => i.value.includes(s)), SECRET);
    assert.equal(leaks, false);
    await row.getByRole('button', { name: 'Remove', exact: true }).click();
    assert.equal((await calls('setSecret')).length, 1, 'one click only asks');
    await row.getByRole('button', { name: 'Really remove?' }).click();
    await row.getByLabel('API key').waitFor();
    assert.deepEqual((await calls('setSecret'))[1], ['anthropic-api', null]);
    assert.equal(await dirty(), false);
  });

  test('API key: a refused key blocks the save and stays typed; discarding clears it', async () => {
    await open('fixture=big');
    await provider('anthropic-api');
    await p.evaluate(() => { t.secretResult = { ok: false, message: 'The keychain is locked.' }; });
    const input = p.locator('[data-id=anthropic-api]').getByLabel('API key');
    await input.fill(SECRET);
    await saved();
    assert.equal(await p.locator('.st-message').textContent(), 'Not saved. The keychain is locked.');
    assert.equal((await calls('saveSettings')).length, 0);
    assert.equal(await input.inputValue(), SECRET);
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Discard' }).click();
    assert.equal(await input.evaluate((el) => el.value), '');
    assert.equal(await dirty(), false);
  });

  test('test button: reports the result, and refuses to test unsaved sources', async () => {
    await open('fixture=big');
    await provider('feed-2');
    const row = p.locator('[data-id=feed-2]');
    await row.getByRole('button', { name: 'Test' }).click();
    await row.getByText('Connected. 14 days of costs found.').waitFor();
    await row.getByLabel('Address or file').fill('https://other.example/x.json');
    await row.getByRole('button', { name: 'Test' }).click();
    assert.ok(await row.getByText('Save your changes first').isVisible());
    assert.equal((await calls('testProvider')).length, 1);
  });

  test('reorder with the keyboard keeps focus on the handle', async () => {
    await open();
    await section('Providers');
    await p.locator('[data-id=codex] .st-grip').focus();
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('ArrowDown');
    assert.deepEqual((await order()).slice(0, 3), ['claude-code', 'gemini-cli', 'codex']);
    assert.ok(await p.locator('[data-id=codex] .st-grip').evaluate((el) => el === document.activeElement));
    await p.keyboard.press('ArrowUp');
    await saved();
    assert.deepEqual((await calls('saveSettings'))[0][0].providers.slice(0, 3).map((x) => x.id), ['claude-code', 'codex', 'gemini-cli']);
  });

  test('reorder by dragging; Escape puts it back', async () => {
    await open();
    await section('Providers');
    await p.waitForTimeout(100);
    const grab = async () => {
      const g = await p.locator('[data-id=codex] .st-grip').boundingBox();
      await p.mouse.move(g.x + 8, g.y + 18);
      await p.mouse.down();
      await p.mouse.move(g.x + 8, g.y + 18 + 90, { steps: 5 });
    };
    await grab();
    await p.keyboard.press('Escape');
    await p.mouse.up();
    assert.equal((await order())[0], 'codex');
    assert.equal(await p.evaluate(() => t.closed), 0);
    await grab();
    await p.mouse.up();
    assert.deepEqual((await order()).slice(0, 3), ['claude-code', 'gemini-cli', 'codex']);
    assert.equal(await dirty(), true);
  });

  test('feeds: add, check, remove', async () => {
    await open();
    await section('Providers');
    await p.getByRole('button', { name: 'Add a feed' }).click();
    const row = p.locator('[data-id=feed-2]');
    assert.ok(await row.getByLabel('Address or file').evaluate((el) => el === document.activeElement));
    await pill().click({ force: true });
    assert.equal((await calls('saveSettings')).length, 0, 'an empty address is refused');
    await row.getByLabel('Address or file').fill('/Users/me/usage.json');
    await row.getByLabel('Name').fill('<img src=x onerror=alert(1)>');
    await saved();
    const added = (await calls('saveSettings'))[0][0].providers.at(-1);
    assert.equal(added.options.source, '/Users/me/usage.json');
    assert.equal(await p.locator('.st-providers img').count(), 0);
    await row.getByRole('button', { name: 'Remove this feed' }).click();
    assert.equal(await row.count(), 0);
    await saved();
    assert.equal((await calls('saveSettings'))[1][0].providers.length, 8);
    assert.deepEqual(p.errors, []);
  });

  test('shortcut recorder', async () => {
    await open();
    await section('Behaviour');
    const rec = p.locator('.st-recorder:visible').first();
    await rec.click();
    await p.keyboard.press('KeyK');
    assert.match(await p.locator('.st-row', { hasText: /^Shortcut(?! for)/ }).innerText(), /Add ⌘, ⌥ or ⌃/);
    await p.keyboard.press('Control+Shift+KeyK');
    assert.equal(await rec.textContent(), '⌃⇧K');
    await rec.click();
    await p.keyboard.press('Escape');
    assert.equal(await rec.textContent(), '⌃⇧K');
    assert.equal(await p.evaluate(() => t.closed), 0, 'Escape only leaves the recorder');
    await p.evaluate(() => { t.hotkeyOk = false; });
    await saved();
    assert.equal((await calls('saveSettings'))[0][0].hotkey, 'Control+Shift+K');
    assert.match(await p.locator('.st-row', { hasText: /^Shortcut(?! for)/ }).innerText(), /Another app already uses/);
    await rec.click();
    await p.keyboard.press('Backspace');
    assert.equal(await rec.textContent(), 'Off');
  });

  test('tabs and segments work with arrow keys', async () => {
    await open();
    await p.getByRole('tab', { name: 'Sidebar' }).focus();
    await p.keyboard.press('ArrowRight');
    assert.ok(await p.getByRole('tab', { name: 'Token costs' }).evaluate((el) => el === document.activeElement && el.ariaSelected === 'true'));
    await p.keyboard.press('ArrowRight');
    const first = p.getByRole('radio', { name: 'Percent' });
    await first.focus();
    await p.keyboard.press('ArrowLeft');
    assert.equal(await p.getByRole('radio', { name: 'Tokens' }).getAttribute('aria-checked'), 'true');
    assert.equal(await p.locator('[role=radiogroup]').first().locator('[tabindex="0"]').count(), 1);
  });

  test('height: announced once per change, at its final value, while things still move', async () => {
    await open('', { reducedMotion: 'no-preference' });
    const start = await p.evaluate(() => t.panel.height());
    await section('Behaviour');
    const [first] = await p.evaluate(() => t.heights);
    assert.ok(first > start + 200);
    await p.waitForTimeout(500);
    assert.deepEqual(await p.evaluate(() => t.heights), [first]);
    assert.equal(await p.evaluate(() => t.panel.height()), first);
    await section('Behaviour');
    await p.waitForTimeout(500);
    assert.deepEqual(await p.evaluate(() => t.heights), [first, start]);
  });

  test('payment and plan: opens the welcome panel, after asking about unsaved edits', async () => {
    await open();
    await section('Providers');
    const link = () => p.getByRole('button', { name: 'Payment and plan' });
    await link().click();
    assert.deepEqual(await p.evaluate(() => [t.welcome, t.closed]), [1, 0]);
    await open();
    await p.getByRole('radio', { name: 'Tokens' }).click();
    await section('Providers');
    await link().click();
    assert.equal(await p.evaluate(() => t.welcome), 0);
    await p.getByRole('alertdialog').getByRole('button', { name: 'Save' }).click();
    await p.waitForFunction(() => t.welcome === 1);
    assert.equal((await calls('saveSettings'))[0][0].ringLabel, 'tokens');
  });

  test('Claude plan limits: connect, disconnect, broken, refused', async () => {
    await open();
    await provider('claude-code');
    const box = () => p.locator('.st-limits');
    await box().getByText('Not connected').waitFor();
    assert.equal((await calls('getWelcome')).length, 0, 'getState said it already');
    await box().getByRole('button', { name: 'Connect' }).dblclick();
    await box().getByText('Connected', { exact: true }).waitFor();
    assert.equal((await calls('connect')).length, 1);
    await box().getByRole('button', { name: 'Disconnect' }).click();
    await box().getByText('Not connected').waitFor();
    assert.equal(await dirty(), false, 'this is not part of the settings');
    await open('limits=broken');
    await p.evaluate(() => { t.connectResult = { ok: false, message: 'The file is damaged.', state: 'broken' }; });
    await provider('claude-code');
    await box().getByRole('button', { name: 'Connect again' }).click();
    await box().getByText('The file is damaged.').waitFor();
  });

  test('a stored key that cannot be read: says so and takes a new one', async () => {
    await open('fixture=problems');
    await section('Providers');
    const row = p.locator('[data-id=openai-api]');
    assert.ok(await row.getByRole('img', { name: 'Needs attention' }).isVisible());
    await row.locator('.st-provider-main').click();
    assert.match(await row.innerText(), /The saved key can’t be read[\s\S]*macOS could not unlock this key/);
    await row.getByLabel('API key').fill(SECRET);
    await row.getByRole('button', { name: 'Save key' }).click();
    await row.getByText('Key saved').waitFor();
    assert.equal(await row.getByLabel('API key').isVisible(), false);
    assert.equal(await row.getByRole('img', { name: 'Needs attention' }).isVisible(), false);
  });

  test('open at login: explains the approval macOS wants, also right after saving', async () => {
    const note = () => p.getByText('Allow EdgeMeter in System Settings > General > Login Items.').isVisible();
    await open('fixture=problems');
    await section('Behaviour');
    assert.ok(await note());
    await p.getByRole('switch', { name: 'Open at login' }).click();
    assert.equal(await note(), false);
    await open();
    await section('Behaviour');
    assert.equal(await note(), false);
    await p.evaluate(() => { t.login = { wanted: true, active: false, needsApproval: true }; });
    await p.getByRole('switch', { name: 'Open at login' }).click();
    await saved();
    assert.ok(await note());
  });

  test('shortcut recorder holds the present shortcut back, and always lets go', async () => {
    await open();
    await section('Behaviour');
    const rec = p.locator('.st-recorder:visible').first();
    const flow = async (leave) => {
      await p.evaluate(() => { t.calls.length = 0; });
      await rec.click();
      assert.deepEqual(await calls('suspend'), [[true]]);
      await leave();
      assert.deepEqual(await calls('suspend'), [[true], [false]]);
    };
    await flow(() => p.keyboard.press('Escape'));
    await flow(() => p.keyboard.press('Tab'));
    await flow(() => rec.click());
    await flow(() => p.keyboard.press('Alt+Meta+KeyE'));
    assert.equal(await rec.textContent(), '⌥⌘E');
    assert.equal(await dirty(), false, 'the same shortcut again is no change');
    await flow(() => p.evaluate(() => t.panel.close()));
  });

  test('rates: a reset shows the standard price as soon as a snapshot has it, and never an old own price', async () => {
    await open('fixture=problems');
    await costs();
    await section('Edit rates');
    const input = p.getByLabel('Claude Opus 5.6, Input');
    const hint = () => input.getAttribute('placeholder');
    assert.equal(await input.inputValue(), '4');
    await p.getByRole('button', { name: 'Reset Claude Opus 5.6' }).click();
    assert.equal(await hint(), 'Auto');
    await saved();
    assert.equal(await hint(), 'Auto', 'not the 4 of before');
    await p.evaluate(() => {
      const s = structuredClone(t.state.snapshot);
      Object.assign(s.rates[1], { input: 5, overridden: false });
      t.panel.update(s);
    });
    assert.equal(await hint(), '5');
    await input.fill('3');
    await saved();
    await p.evaluate(() => { // opened again with the own price in force: the standard price is still known
      const s = structuredClone(t.state);
      Object.assign(s.settings, { rates: { 'claude-opus-5-6': { input: 3 } } });
      Object.assign(s.snapshot.rates[1], { input: 3, overridden: true });
      t.panel.close();
      t.panel.open(s);
    });
    await costs();
    await section('Edit rates');
    await p.getByRole('button', { name: 'Reset Claude Opus 5.6' }).click();
    assert.equal(await hint(), '5');
  });

  test('cost table: long names stay recognisable beside five-digit amounts', async () => {
    await open('fixture=long&locale=de-DE');
    await costs();
    const names = await p.locator('.st-table .st-model-name').evaluateAll((els) => els.map((e) => ({ w: e.clientWidth, lines: Math.round(e.clientHeight / 16) })));
    for (const n of names) assert.ok(n.w >= 64 && n.lines >= 2 && n.lines <= 3, JSON.stringify(n));
  });

  test('permissions: a switch per tool, at once and only on a click', async () => {
    await open();
    assert.match(await p.locator('.st-disclosure', { hasText: 'Permissions' }).innerText(), /1 on/);
    await section('Permissions');
    const sw = (name) => p.getByRole('switch', { name });
    const note = (name) => p.locator('.st-row', { has: sw(name) }).locator('.st-hint').innerText();
    assert.match(await note('Claude Code'), /Adds a hook to Claude Code’s settings file/);
    assert.match(await note('Codex'), /trust the hook/);
    assert.equal(await sw('Gemini CLI').getAttribute('aria-disabled'), 'true');
    await sw('Gemini CLI').click({ force: true });
    assert.equal((await calls('connectPermissions')).length, 0);
    await sw('Claude Code').dblclick();
    await p.waitForFunction(() => /2 on/.test(document.querySelector('#root').innerText));
    assert.deepEqual(await calls('connectPermissions'), [['claude-code']]);
    assert.match(await note('Claude Code'), /Requests appear at the edge/);
    await sw('Codex').click();
    await p.waitForFunction(() => t.calls.some((c) => c[0] === 'disconnectPermissions'));
    assert.equal(await dirty(), false);
    await open();
    await p.evaluate(() => { t.permissionResult = { ok: false, message: 'The settings file is damaged.' }; });
    await section('Permissions');
    await sw('Claude Code').click();
    await p.getByText('The settings file is damaged.').waitFor();
    assert.equal(await sw('Claude Code').getAttribute('aria-checked'), 'false');
  });

  test('permissions: a status that changes by itself shows while the panel is open', async () => {
    await open();
    await section('Permissions');
    const row = (name) => p.locator('.st-row', { has: p.getByRole('switch', { name }) });
    const tell = (permissions) => p.evaluate((x) => t.external(t.state.settings, { permissions: x }), permissions);
    const all = await p.evaluate(() => t.state.permissions);
    assert.match(await row('Codex').locator('.st-hint').innerText(), /trust the hook/);
    await tell({ ...all, codex: { state: 'on', message: '', note: '' } });
    assert.match(await row('Codex').locator('.st-hint').innerText(), /Requests appear at the edge/);
    await tell({});
    assert.equal(await p.getByRole('switch', { name: 'Codex' }).getAttribute('aria-checked'), 'true', 'nothing read yet is not a change');
    await p.evaluate(() => { t.permissionResult = { ok: false, message: 'The settings file is damaged.' }; });
    await p.getByRole('switch', { name: 'Claude Code' }).click();
    await p.getByText('The settings file is damaged.').waitFor();
    await tell({ ...all, 'claude-code': { state: 'on', message: '', note: '' } });
    assert.equal(await p.getByRole('switch', { name: 'Claude Code' }).getAttribute('aria-checked'), 'true');
    assert.equal(await p.getByText('The settings file is damaged.').count(), 0);
    assert.equal(await dirty(), false);
  });

  test('flat plan: name and price go together', async () => {
    await open('locale=de-DE');
    await provider('codex');
    const row = p.locator('[data-id=codex]');
    await row.getByLabel('Flat plan').fill('Plus');
    await pill().click({ force: true });
    assert.match(await row.innerText(), /Enter the price too/);
    assert.equal((await calls('saveSettings')).length, 0);
    await row.getByLabel('Price per month').fill('22,90');
    await saved();
    assert.deepEqual((await calls('saveSettings'))[0][0].providers[0].plan, { name: 'Plus', price: 22.9 });
    await row.getByLabel('Price per month').fill('');
    await row.getByLabel('Flat plan').fill('');
    await row.getByLabel('Name').focus();
    assert.equal(await row.getByLabel('Price per month').inputValue(), '', 'an emptied price does not come back');
    await saved();
    assert.equal((await calls('saveSettings'))[1][0].providers[0].plan, null);
  });

  test('what a click opens; click, gestures and recap', async () => {
    await open('fixture=plans');
    await provider('codex');
    const opens = p.locator('[data-id=codex]').getByLabel('Opens');
    assert.deepEqual(await opens.locator('option').allTextContents(), ['Automatic', 'Claude', 'iTerm']);
    await opens.selectOption({ label: 'iTerm' });
    await p.locator('[data-id=claude-code] .st-provider-main').click();
    assert.equal(await p.locator('[data-id=claude-code]').getByLabel('Opens').evaluate((el) => el.selectedOptions[0].text), 'Claude');
    await p.locator('[data-id=claude-code]').getByLabel('Opens').selectOption({ label: 'Automatic' });
    assert.equal((await calls('listOpeners')).length, 1);
    await section('Behaviour');
    await p.getByRole('radio', { name: 'Pins it' }).click();
    await p.getByRole('button', { name: 'Show the gestures' }).click();
    assert.ok(await p.getByText('Swipe up or down').isVisible());
    await p.getByRole('switch', { name: 'Trackpad gestures' }).click();
    assert.equal(await p.getByText('Swipe up or down').isVisible(), false);
    await costs();
    await section('Recap and history');
    await p.getByRole('radio', { name: 'Weekly' }).click();
    await saved();
    const [[s]] = await calls('saveSettings');
    assert.deepEqual([s.click, s.gestures, s.recap, s.providers[0].open, s.providers[1].open], ['pin', false, 'weekly', { type: 'terminal', target: '/Applications/iTerm.app' }, null]);
  });

  test('history: says since when, and is deleted only on the second click', async () => {
    await open();
    await costs();
    assert.equal((await calls('getInsights')).length, 0);
    await section('Recap and history');
    await p.getByText('since Nov 3, 2026').waitFor();
    await p.getByRole('button', { name: 'Delete history' }).click();
    await p.getByRole('button', { name: 'Keep it' }).click();
    assert.equal((await calls('clearHistory')).length, 0);
    await p.getByRole('button', { name: 'Delete history' }).click();
    await p.getByRole('button', { name: 'Really delete?' }).click();
    await p.getByText('The history is deleted.').waitFor();
    assert.equal((await calls('clearHistory')).length, 1);
    await p.getByRole('button', { name: 'Open insights' }).click();
    assert.deepEqual(await p.evaluate(() => [t.insights, t.closed]), [1, 0]);
  });

  test('cost table: a flat plan is never called spent or left', async () => {
    await open('fixture=allplans');
    await costs();
    const all = await p.locator('.st-costs').innerText();
    assert.match(all, /At API prices[\s\S]*Total\s+€612\.98/);
    assert.doesNotMatch(all, /Spent|Left/);
    await open('fixture=plans');
    await costs();
    const [paid, flat] = await p.locator('.st-table').allInnerTexts();
    assert.match(paid, /Spent\s+Left[\s\S]*Total\s+12%\s+€0\.58\s+€4\.42/);
    assert.match(flat, /At API prices[\s\S]*62%\s+€612\.40/);
    assert.doesNotMatch(flat, /Spent|Left|Total/);
  });

  test('position: right and left edge', async () => {
    await open();
    assert.equal(await p.getByRole('radio', { name: 'Right edge' }).getAttribute('aria-checked'), 'true');
    await p.getByRole('radio', { name: 'Left edge' }).click();
    await saved();
    assert.equal((await calls('saveSettings'))[0][0].edge, 'left');
  });

  test('position: the notch, with a width to correct', async () => {
    await open('notch=1');
    await section('Behaviour');
    const width = p.getByLabel('Notch width');
    assert.equal(await width.isVisible(), false);
    await p.getByRole('radio', { name: 'Left edge' }).click();
    await p.getByRole('radio', { name: 'Notch' }).click();
    assert.equal(await width.getAttribute('placeholder'), '200');
    await width.fill('190');
    await saved();
    const [[s]] = await calls('saveSettings');
    assert.deepEqual([s.place, s.edge, s.notchWidth], ['notch', 'left', 190]);
    await p.evaluate(() => t.panel.open({ ...t.state, settings: { ...t.state.settings, place: 'notch' }, notch: { width: 160, height: 24, real: false } }));
    assert.ok(await p.getByText('This display has no notch').isVisible());
    await p.getByRole('radio', { name: 'Right edge' }).click();
    assert.equal(await p.getByText('This display has no notch').isVisible(), false);
  });

  test('more providers than the sidebar holds: says which are not shown', async () => {
    await open();
    await p.evaluate((max) => {
      const s = structuredClone(t.state.settings);
      const feed = s.providers.find((x) => x.kind === 'feed');
      while (s.providers.filter((x) => x.enabled).length <= max) s.providers.push({ ...feed, id: `more-${s.providers.length}`, name: `Feed ${s.providers.length}`, enabled: true, options: { source: '/a.json' } });
      t.panel.open({ ...t.state, settings: s });
    }, MAX_RAIL);
    await section('Providers');
    assert.match(await p.locator('.st-over').innerText(), new RegExp(`shows the first ${MAX_RAIL}\\. Not shown: Feed \\d+\\.`));
  });

  test('destroy: lets go of the shortcut and empties the host', async () => {
    await open();
    await section('Behaviour');
    await p.locator('.st-recorder:visible').first().click();
    await p.evaluate(() => t.panel.destroy());
    assert.deepEqual(await calls('suspend'), [[true], [false]]);
    assert.equal(await p.locator('#root > *').count(), 0);
    assert.deepEqual(p.errors, []);
  });

  test('a 1.0 bridge: nothing new is offered, nothing breaks', async () => {
    await open('bare=1');
    await provider('claude-code');
    assert.equal(await p.locator('.st-limits').isVisible(), false);
    assert.equal(await p.getByRole('button', { name: 'Payment and plan' }).count(), 0);
    assert.equal(await p.locator('.st-disclosure', { hasText: 'Permissions' }).isVisible(), false);
    assert.equal(await p.getByRole('button', { name: 'Open insights' }).count(), 0);
    await section('Behaviour');
    await p.locator('.st-recorder:visible').first().click();
    await p.keyboard.press('Control+Shift+KeyK');
    assert.equal(await p.locator('.st-recorder:visible').first().textContent(), '⌃⇧K');
    assert.deepEqual(p.errors, []);
  });

  test('colours: a theme shows at once and is gone again when it is not saved', async () => {
    await open('');
    const previews = () => p.evaluate(() => t.previews.map((x) => x && x.name));
    const accent = () => p.evaluate(() => getComputedStyle(document.querySelector('.st-tab')).getPropertyValue('--accent'));
    assert.deepEqual(await previews(), []);
    await p.getByRole('radio', { name: 'Neon' }).click();
    assert.equal(await p.getByRole('radio', { name: 'Neon' }).getAttribute('aria-checked'), 'true');
    assert.equal(await accent(), THEMES.neon.accent);
    await p.keyboard.press('ArrowRight');
    assert.deepEqual(await previews(), ['neon', 'pastel']);
    await p.getByRole('radio', { name: 'Original' }).click();
    assert.deepEqual(await previews(), ['neon', 'pastel', null], 'back to the saved one: nothing to preview');
    assert.equal(await dirty(), false);
    await p.getByRole('radio', { name: 'Forest' }).click();
    await p.evaluate(() => t.panel.requestClose());
    await p.getByRole('button', { name: 'Discard' }).click();
    assert.deepEqual((await previews()).slice(-2), ['forest', null]);
    assert.equal(await accent(), THEMES.original.accent);
    assert.equal((await calls('saveSettings')).length, 0);
    await open('');
    await p.getByRole('radio', { name: 'Mono' }).click();
    await p.evaluate(() => t.panel.close());
    assert.deepEqual(await previews(), ['mono', null], 'closed by the host');
    await open('');
    await p.getByRole('radio', { name: 'Ocean' }).click();
    await saved();
    const [sent] = await calls('saveSettings').then((c) => c[0]);
    assert.deepEqual(sent.theme, { name: 'ocean', accent: null, code: true });
    assert.equal(sent.providers.find((x) => x.id === 'codex').color, STOCK[0], 'the file keeps the stock colour');
    assert.deepEqual(p.errors, []);
  });

  test('colours: own accent and coloured code', async () => {
    await open('');
    await p.getByRole('button', { name: 'Accent and coloured code' }).click();
    const own = p.locator('.st-accents input');
    await own.fill('#301060');
    assert.equal(await p.getByText('Shown a little lighter').isVisible(), true);
    const sampled = () => p.locator('.st-code span').first().evaluate((e) => getComputedStyle(e).color);
    assert.notEqual(await sampled(), 'rgb(255, 255, 255)');
    await p.getByRole('switch', { name: 'Coloured code' }).click();
    assert.equal(await sampled(), 'rgb(255, 255, 255)');
    await saved();
    assert.deepEqual((await calls('saveSettings'))[0][0].theme, { name: 'original', accent: '#301060', code: false });
    await p.getByRole('button', { name: 'Accent of Original' }).click();
    assert.equal(await p.getByText('Shown a little lighter').isVisible(), false);
    await saved();
    assert.equal((await calls('saveSettings'))[1][0].theme.accent, null);
  });

  test('colours: tool swatches show the theme, store the stock colour, and take an own one', async () => {
    await open('theme=neon');
    await provider('codex');
    const row = p.locator('[data-id="codex"]');
    const swatches = row.locator('.st-swatch');
    assert.equal(await swatches.nth(1).evaluate((e) => e.style.getPropertyValue('--swatch')), THEMES.neon.colors[1]);
    await swatches.nth(1).click();
    await saved();
    assert.equal((await calls('saveSettings'))[0][0].providers.find((x) => x.id === 'codex').color, STOCK[1]);
    await row.locator('.st-own input').fill('#000000');
    assert.equal(await row.locator('.st-swatch[aria-checked=true]').count(), 0);
    await saved();
    const { color } = (await calls('saveSettings'))[1][0].providers.find((x) => x.id === 'codex');
    assert.ok(contrast(color, '#000000') >= 4.5, `${color} can be seen on black`);
    assert.deepEqual(p.errors, []);
  });

  test('restore defaults: sets back looks and habits, leaves providers and prices, and needs a save', async () => {
    await open('theme=sunset');
    await p.getByRole('radio', { name: 'Tokens' }).click();
    await saved();
    const was = (await calls('saveSettings'))[0][0];
    await section('Behaviour');
    await p.getByRole('button', { name: 'Restore defaults' }).click();
    assert.equal(await p.getByRole('radio', { name: 'Original' }).getAttribute('aria-checked'), 'true');
    assert.equal(await p.evaluate(() => t.previews.at(-1).name), 'original');
    assert.equal((await calls('saveSettings')).length, 1);
    await saved();
    const now = (await calls('saveSettings'))[1][0];
    assert.deepEqual(now.theme, { name: 'original', accent: null, code: true });
    assert.equal(now.ringLabel, defaultSettings().ringLabel);
    for (const k of ['providers', 'rates', 'currency', 'mode', 'welcomed']) assert.deepEqual(now[k], was[k], k);
  });

  test('accents: the panel has its colours without a host that sets them; text is readable in every theme', async () => {
    await open('novars=1&bare=1');
    const line = () => p.locator('.st-tab').first().evaluate((e) => getComputedStyle(e, '::after').backgroundColor);
    assert.equal(await line(), 'rgb(138, 180, 255)');
    await p.getByRole('radio', { name: 'Neon' }).click();
    assert.equal(await line(), 'rgb(94, 241, 255)');
    for (const name of Object.keys(THEMES)) {
      const v = themeVars({ name });
      assert.ok(contrast(v['--accent'], '#000000') >= 4.5 && contrast(v['--on-accent'], v['--accent']) >= 4.5, name);
      for (const part of Object.keys(THEMES[name].code)) assert.ok(contrast(v[`--code-${part}`], '#141416') >= 4.5, `${name} ${part}`);
    }
  });

  test('every control has a name, and nothing overflows sideways', async () => {
    for (const q of ['fixture=big&locale=de-DE', 'fixture=manual', 'fixture=first', 'fixture=none', 'fixture=demo', 'fixture=problems&limits=broken', 'fixture=long&locale=de-DE', 'fixture=plans', 'fixture=allplans&locale=de-DE']) {
      await open(q);
      for (const tab of ['Sidebar', 'Token costs']) {
        await p.getByRole('tab', { name: tab }).click();
        for (const d of await p.locator('.st-disclosure:visible, .st-more-colours:visible').all()) await d.click();
        const found = await p.evaluate(() => {
          const scroller = document.querySelector('.st-scroll');
          const wide = [...scroller.querySelectorAll('*')].filter((e) => e.checkVisibility() && !e.closest('.st-sr') && e.getBoundingClientRect().right > scroller.getBoundingClientRect().right + 1);
          const nameless = [...document.querySelectorAll('button, input, select')].filter((e) => {
            const by = (e.getAttribute('aria-labelledby') ?? '').split(' ').map((i) => document.getElementById(i)?.textContent ?? '').join('');
            return !(e.getAttribute('aria-label') || by || e.textContent.trim() || e.labels?.[0]?.textContent);
          });
          const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
          return { wide: wide.map((e) => e.className), nameless: nameless.map((e) => e.outerHTML), twice: ids.filter((x, i) => ids.indexOf(x) !== i) };
        });
        assert.deepEqual(found, { wide: [], nameless: [], twice: [] }, `${q} ${tab}`);
      }
      assert.deepEqual(p.errors, [], q);
    }
  });
});
