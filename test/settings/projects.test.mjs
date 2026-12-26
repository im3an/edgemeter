// What came with 1.8: the switch for projects, the shortcut of the board, deleting what is kept.
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './browser.mjs';

const kit = await launch();

describe('settings: projects', { skip: kit ? false : 'Playwright is not installed' }, () => {
  let p;
  const open = async (query = '') => { await p?.context().close(); p = await kit.page(query, { reducedMotion: 'reduce' }); p.setDefaultTimeout(3000); await section().click(); return p; };
  const section = () => p.getByRole('button', { name: 'Projects', exact: true });
  const area = () => p.locator('.st-section', { has: section() });
  const calls = (name) => p.evaluate((n) => t.calls.filter(([x]) => x === n).map(([, args]) => args), name);
  const flip = () => p.getByRole('switch', { name: 'Sessions and costs per project' });
  const press = (name) => area().getByRole('button', { name, exact: true }).click();
  const save = async () => { await p.getByRole('button', { name: 'Save changes' }).click(); await p.waitForFunction(() => !t.panel.isDirty()); };
  after(async () => { await p?.context().close(); await kit?.close(); });

  test('off at first; what is kept is said before it is on; nothing to delete is not offered', async () => {
    await open();
    assert.equal(await flip().getAttribute('aria-checked'), 'false');
    assert.match(await area().innerText(), /only on this Mac[\s\S]*Never session titles or prompts/);
    for (const name of ['Delete project data', 'Show all projects']) assert.equal(await area().getByRole('button', { name }).count(), 0, name);
    assert.equal(await area().getByText('Shortcut for all projects').isVisible(), false);
    await flip().click();
    await save();
    assert.equal((await calls('saveSettings'))[0][0].projects, true);
    await press('Show all projects');
    assert.equal(await p.evaluate(() => t.board), 1);
  });

  test('switching off offers to delete what was counted; it takes two presses', async () => {
    await open();
    await flip().click();
    await save();
    await flip().click();
    assert.match(await area().innerText(), /What was counted so far stays until you delete it/);
    await save();
    await press('Delete project data');
    await press('Keep it');
    assert.deepEqual(await calls('clearProjects'), []);
    await press('Delete project data');
    await press('Really delete?');
    await area().getByText('The project data is deleted.').waitFor();
    assert.equal((await calls('clearProjects')).length, 1);
    assert.doesNotMatch(await area().innerText(), /What was counted so far/);
    await open('kept=1');
    await area().getByRole('button', { name: 'Delete project data' }).waitFor();
    await p.evaluate(() => { t.clearResult = { ok: false, message: 'The file could not be deleted.' }; });
    await press('Delete project data');
    await press('Really delete?');
    await area().locator('.error', { hasText: 'could not be deleted' }).waitFor();
  });

  test('the shortcut of the board: off, never one that is used already, and a taken one is named', async () => {
    await open();
    await flip().click();
    const keys = area().locator('.st-recorder');
    assert.equal(await keys.innerText(), 'Off');
    await keys.click();
    await p.keyboard.press('Alt+Meta+KeyE');
    assert.match(await area().innerText(), /This one opens and closes EdgeMeter\./);
    await p.keyboard.press('Alt+Meta+KeyK');
    assert.match(await area().innerText(), /This one opens the quick prompt\./);
    await p.keyboard.press('Alt+Meta+KeyB');
    assert.equal(await keys.innerText(), '⌥⌘B');
    await p.evaluate(() => { t.boardHotkeyOk = false; });
    await save();
    assert.equal((await calls('saveSettings'))[0][0].boardHotkey, 'Alt+Command+B');
    assert.match(await p.locator('.st-message').innerText(), /⌥⌘B is taken by another app/);
    await p.getByRole('button', { name: /^Behaviour/ }).click();
    await p.locator('.st-row', { hasText: /^Quick prompt shortcut/ }).locator('.st-recorder').click();
    await p.keyboard.press('Alt+Meta+KeyB');
    assert.match(await p.locator('.st-row', { hasText: /^Quick prompt shortcut/ }).innerText(), /This one shows your projects\./);
    await p.keyboard.press('Escape');
    assert.deepEqual(p.errors, []);
  });

  test('a bridge without projects: the switch, but nothing that needs more', async () => {
    await open('bare=1');
    await flip().click();
    for (const name of ['Delete project data', 'Show all projects']) assert.equal(await area().getByRole('button', { name }).count(), 0, name);
    assert.deepEqual(p.errors, []);
  });
});
