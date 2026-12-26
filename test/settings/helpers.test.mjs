// What came with 1.7: Higgsfield among the providers, the shortcut of the quick prompt, what is always allowed, the way to the MCP panel.
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { costNotes, explain, legible } from '../../src/renderer/panels/settings.js';
import { defaultSettings } from '../../src/shared/defaults.js';
import { launch } from './browser.mjs';
import { makeState } from './fixtures.js';

const kit = await launch();
const higgsfield = { id: 'higgsfield', kind: 'higgsfield', name: 'Higgsfield', title: 'Higgsfield', icon: 'higgsfield', color: '#d4f24a', status: 'ok', message: '', pct: 38, spent: null, estimated: false, budget: null, left: null, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, breakdown: [], windows: [], history: [], credits: { left: 1840, of: 3000, plan: 'ultra' } };

test('credits are not money: no word about amounts, sources or budgets', () => {
  const s = defaultSettings({ locale: 'en-US' });
  const plain = explain(s);
  s.providers.find((p) => p.kind === 'higgsfield').enabled = true;
  assert.equal(explain(s), plain);
  for (const p of s.providers) p.enabled = p.kind === 'higgsfield';
  assert.equal(explain(s), 'The ring of Higgsfield shows the credits that are left.');
  const { snapshot } = makeState('live');
  const notes = costNotes(snapshot, 'en-US');
  assert.deepEqual(costNotes({ ...snapshot, items: [...snapshot.items, higgsfield] }, 'en-US'), notes);
});

test('hidden characters in a name are written out', () => {
  assert.equal(legible('a\u200bb\u202ec\nd\u{e0041}é 日本'), 'a⟨200B⟩b⟨202E⟩c⟨000A⟩d⟨E0041⟩é 日本');
  assert.equal(legible(null), '');
});

describe('settings: helpers', { skip: kit ? false : 'Playwright is not installed' }, () => {
  let p;
  const open = async (query = '', options) => { await p?.context().close(); p = await kit.page(query, { reducedMotion: 'reduce', ...options }); p.setDefaultTimeout(3000); return p; };
  const calls = (name) => p.evaluate((n) => t.calls.filter(([x]) => x === n).map(([, args]) => args), name);
  const section = (name) => p.getByRole('button', { name: new RegExp(`^${name}`) }).click();
  const account = () => p.locator('.st-sign-in');
  const higgs = async () => { await section('Providers'); await p.locator('.st-provider[data-id=higgsfield] .st-provider-main').click(); };
  const save = async () => { await p.getByRole('button', { name: 'Save changes' }).click(); await p.waitForFunction(() => !t.panel.isDirty()); };
  const press = (name) => account().getByRole('button', { name, exact: true }).click();
  after(async () => { await p?.context().close(); await kit?.close(); });

  test('Higgsfield: only a click signs in, the host is named, and it can be given up', async () => {
    await open();
    await higgs();
    assert.deepEqual(await calls('connectHiggsfield'), []);
    assert.match(await account().innerText(), /Not connected[\s\S]*EdgeMeter only reads: credits, running jobs, finished files\. It never starts anything that costs credits\./);
    for (const word of ['Budget per 30 days', 'API key', 'Ring shows', 'Flat plan']) assert.equal(await p.locator('.st-provider[data-id=higgsfield]').getByText(word).isVisible(), false, word);
    await press('Connect');
    assert.match(await account().innerText(), /Connecting…[\s\S]*Go on in your browser\. You sign in at higgsfield\.ai\./);
    assert.equal(await account().getByRole('button', { name: 'Connect', exact: true }).count(), 0);
    await press('Cancel');
    await p.waitForFunction(() => /Not connected/.test(document.querySelector('.st-sign-in').innerText));
    await p.evaluate(() => t.signIn(false));
    await p.waitForTimeout(50);
    assert.doesNotMatch(await account().innerText(), /Cancelled/, 'the one that was given up says nothing');
    await press('Connect');
    await p.evaluate(() => t.signIn());
    await p.waitForFunction(() => /Connected/.test(document.querySelector('.st-sign-in').innerText));
    assert.match(await account().innerText(), /Signed in at higgsfield\.ai\./);
    await press('Disconnect');
    await p.waitForFunction(() => /Not connected/.test(document.querySelector('.st-sign-in').innerText));
    assert.equal((await calls('connectHiggsfield')).length, 2);
    assert.equal((await calls('disconnectHiggsfield')).length, 2);
    assert.equal(await p.evaluate(() => t.panel.isDirty()), false);
    assert.deepEqual(p.errors, []);
  });

  test('Higgsfield: signed out by itself; switching it on without a sign-in opens it', async () => {
    await open('higgsfield=broken');
    await section('Providers');
    await p.locator('.st-provider[data-id=higgsfield] [role=switch]').click();
    assert.match(await account().innerText(), /Signed out[\s\S]*does not know this sign-in any more/);
    assert.equal(await p.locator('.st-provider[data-id=higgsfield] .st-alert').isVisible(), true);
    await press('Sign in again');
    assert.equal((await calls('connectHiggsfield')).length, 1);
    await p.evaluate(() => t.external(t.state.settings, { higgsfield: { state: 'on', message: '', host: 'higgsfield.ai' } }));
  });

  test('Higgsfield: credits per month are optional and saved; the cost table does not know it', async () => {
    await open('higgsfield=on');
    await p.evaluate((item) => { t.state.snapshot.items.push(item); t.panel.update(structuredClone(t.state.snapshot)); }, higgsfield);
    await higgs();
    assert.match(await account().innerText(), /1,840 credits left\./);
    const field = p.getByLabel('Credits per month');
    await field.fill('3000');
    await save();
    const credits = async () => (await calls('saveSettings')).at(-1)[0].providers.find((x) => x.kind === 'higgsfield').options.credits;
    assert.equal(await credits(), 3000);
    await field.fill('');
    await save();
    assert.equal(await credits(), undefined);
    await field.fill('-4');
    await field.blur();
    assert.match(await p.locator('.st-provider[data-id=higgsfield]').innerText(), /Can’t be negative/);
    await field.fill('');
    await p.getByRole('tab', { name: 'Token costs' }).click();
    assert.doesNotMatch(await p.locator('.st-table').first().innerText(), /Higgsfield/);
  });

  test('two shortcuts: each its own, never the same keys, and a taken one is named', async () => {
    await open();
    await section('Behaviour');
    const [main, prompt] = [/^Shortcut(?! for)/, /^Quick prompt shortcut/].map((name) => p.locator('.st-row', { hasText: name }).locator('.st-recorder'));
    assert.equal(await prompt.textContent(), '⌥⌘K');
    await prompt.click();
    await p.keyboard.press('Alt+Meta+KeyE');
    assert.match(await p.locator('.st-row', { hasText: 'Quick prompt shortcut' }).innerText(), /This one opens and closes EdgeMeter\./);
    await p.keyboard.press('Control+Shift+KeyP');
    assert.equal(await prompt.textContent(), '⌃⇧P');
    assert.equal(await main.textContent(), '⌥⌘E');
    await main.click();
    await p.keyboard.press('Control+Shift+KeyP');
    assert.match(await p.locator('.st-row', { hasText: /^Shortcut(?! for)/ }).innerText(), /This one opens the quick prompt\./);
    await prompt.click();
    assert.equal(await main.textContent(), '⌥⌘E');
    assert.equal(await prompt.textContent(), 'Press keys…');
    await p.keyboard.press('Escape');
    assert.deepEqual((await calls('suspend')).at(-1), [false]);
    await p.evaluate(() => { t.promptHotkeyOk = false; });
    await save();
    assert.equal((await calls('saveSettings'))[0][0].promptHotkey, 'Control+Shift+P');
    assert.match(await p.locator('.st-message').innerText(), /⌃⇧P is taken by another app/);
    assert.match(await p.locator('.st-row', { hasText: 'Quick prompt shortcut' }).innerText(), /Another app already uses/);
    await p.getByRole('button', { name: 'Remove quick prompt shortcut' }).click();
    await save();
    assert.equal((await calls('saveSettings'))[1][0].promptHotkey, '');
    await p.getByRole('button', { name: 'Restore defaults' }).click();
    assert.equal(await prompt.textContent(), '⌥⌘K');
  });

  test('what is always allowed: listed with its place, removed at once; a failure says so; nothing there, nothing shown', async () => {
    await open('rules=some');
    await section('Permissions');
    const rules = () => p.locator('.st-rule');
    assert.equal(await rules().count(), 3);
    assert.match(await rules().first().innerText(), /npm test\s+in edgemeter · Claude Code/);
    assert.match(await rules().nth(2).innerText(), /git status⟨200B⟩/);
    await p.evaluate(() => { t.ruleResult = { ok: false, message: 'The file has a mistake in it.' }; });
    await p.getByRole('button', { name: 'Remove npm test' }).click();
    await p.waitForSelector('text=The file has a mistake in it.');
    assert.equal(await rules().count(), 3);
    await p.evaluate(() => { t.ruleResult = null; });
    await p.getByRole('button', { name: 'Remove npm test' }).focus();
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => document.querySelectorAll('.st-rule').length === 2);
    assert.deepEqual(await calls('removeRule'), [['r1'], ['r1']]);
    assert.equal(await p.locator('text=The file has a mistake in it.').isVisible(), false);
    assert.equal(await p.evaluate(() => document.activeElement.closest('.st-rule') !== null), true);
    assert.equal(await p.evaluate(() => t.panel.isDirty()), false);
    await open();
    await section('Permissions');
    assert.equal(await p.locator('.st-rule-part').isVisible(), false);
    await p.evaluate(() => { t.rules = 'throw'; t.panel.close(); t.panel.open(t.state); });
    await section('Permissions');
    await p.waitForSelector('text=could not be read');
    assert.deepEqual(p.errors, []);
  });

  test('MCP servers: a way to that panel, asking first about unsaved changes; an old bridge has none of all this', async () => {
    await open();
    await p.getByRole('button', { name: 'MCP servers' }).click();
    assert.equal(await p.evaluate(() => t.mcp), 1);
    await p.evaluate(() => t.panel.open(t.state));
    await p.getByRole('radio', { name: 'Tokens' }).click();
    await p.getByRole('button', { name: 'MCP servers' }).click();
    assert.equal(await p.evaluate(() => t.mcp), 1);
    await p.getByRole('button', { name: 'Discard' }).click();
    assert.equal(await p.evaluate(() => t.mcp), 2);
    await open('bare=1');
    assert.equal(await p.getByRole('button', { name: 'MCP servers' }).count(), 0);
    await higgs();
    assert.equal(await account().isVisible(), false);
    assert.deepEqual(p.errors, []);
  });

  test('controls have names, nothing sticks out', async () => {
    for (const q of ['rules=some&higgsfield=broken', 'rules=some&higgsfield=on&locale=de-DE']) {
      await open(q);
      await higgs();
      for (const name of ['Permissions', 'Behaviour']) await section(name);
      const found = await p.evaluate(() => ({
        wide: [...document.querySelectorAll('.st-scroll *')].filter((e) => e.checkVisibility() && !e.closest('.st-sr') && e.getBoundingClientRect().right > document.querySelector('.st-scroll').getBoundingClientRect().right + 1).map((e) => e.className),
        twice: [...document.querySelectorAll('[id]')].map((e) => e.id).filter((x, i, a) => a.indexOf(x) !== i),
      }));
      assert.deepEqual(found, { wide: [], twice: [] });
    }
  });
});
