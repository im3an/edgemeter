import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from '../settings/browser.mjs';

const kit = await launch();

describe('welcome panel', { skip: kit ? false : 'Playwright is not installed' }, () => {
  let p;
  const open = async (query = '', options) => { await p?.context().close(); p = await kit.page(query, { area: 'welcome', reducedMotion: 'reduce', ...options }); p.setDefaultTimeout(3000); return p; };
  const calls = (name) => p.evaluate((n) => t.calls.filter((c) => c[0] === n).map((c) => c[1]), name);
  const row = (id) => p.locator(`[data-id="${id}"]`);
  const pick = (id, name) => row(id).getByRole('radio', { name }).click();
  const chosen = (id) => row(id).locator('[aria-checked=true]').allTextContents();
  const start = () => p.locator('.st-footer .st-pill');
  const done = () => p.waitForFunction(() => t.done.length > 0).then(() => p.evaluate(() => t.done[0]));
  const text = () => p.locator('#root').innerText();
  const of = (s, id) => { const { enabled, budget, ringSource } = s.providers.find((x) => x.id === id); return [enabled, budget, ringSource]; };
  after(async () => { await p?.context().close(); await kit?.close(); });

  test('no evidence, no guess: Start keeps the tools on without a budget and says so', async () => {
    await open();
    assert.deepEqual([await chosen('codex'), await chosen('claude-code')], [[], []]);
    assert.match(await text(), /Skip it: the ring then shows the amount/);
    assert.match(await text(), /switched off: Gemini CLI/);
    await start().click();
    const s = await done();
    assert.deepEqual([of(s, 'codex'), of(s, 'claude-code'), of(s, 'gemini-cli')[0]], [[true, null, 'budget'], [true, null, 'budget'], false]);
    assert.equal(s.welcomed, true);
    assert.equal(s.providers.length, 8, 'the whole object is saved');
    assert.equal(await p.evaluate(() => t.closed), 0);
    assert.deepEqual(p.errors, []);
  });

  test('pay per use: the suggestion is filled in; a German amount is saved', async () => {
    await open('locale=de-DE');
    await pick('claude-code', 'Pay per use');
    const input = p.getByLabel('Budget per 30 days (Claude Code)');
    assert.equal(await input.inputValue(), '450');
    await input.fill('62,5');
    assert.match(await row('claude-code').innerText(), /2,08\s€ a day/);
    await pick('claude-code', 'Flat plan');
    await pick('claude-code', 'Pay per use');
    assert.equal(await input.inputValue(), '62,50', 'looking at the other option loses nothing');
    await input.press('Enter');
    assert.deepEqual(of(await done(), 'claude-code'), [true, 62.5, 'budget']);
  });

  test('a wrong amount stops Start, is explained and focused; blank means none', async () => {
    await open();
    await pick('codex', 'Pay per use');
    const input = p.getByLabel('Budget per 30 days (Codex)');
    await input.fill('zwei');
    await start().click();
    assert.match(await row('codex').innerText(), /Enter a number, such as 20 or 12\.50/);
    assert.ok(await input.evaluate((el) => el === document.activeElement));
    assert.equal((await calls('saveSettings')).length, 0);
    await input.fill('');
    assert.match(await row('codex').innerText(), /The ring shows the amount/);
    await start().click();
    assert.deepEqual(of(await done(), 'codex'), [true, null, 'budget']);
  });

  test('flat plan: the price is optional, checked, and saved', async () => {
    await open('fixture=again&locale=de-DE');
    const price = p.getByLabel('What do you pay per month? (Claude Code)');
    assert.equal(await price.inputValue(), '90');
    await price.fill('viel');
    await start().click();
    assert.match(await row('claude-code').innerText(), /Enter a number/);
    assert.equal((await calls('saveSettings')).length, 0);
    await price.fill('99,50');
    await start().click();
    const claude = (await done()).providers.find((x) => x.id === 'claude-code');
    assert.deepEqual([claude.plan, claude.budget, claude.ringSource], [{ name: 'Max', price: 99.5 }, null, 'plan']);
  });

  test('a reported limit preselects the flat plan and is shown', async () => {
    await open('fixture=limits');
    assert.deepEqual(await chosen('codex'), ['Flat plan']);
    assert.match(await row('codex').innerText(), /Would be €38\.40 at API prices[\s\S]*Your limits now: 5h 62% · Week 18%/);
    await start().click();
    assert.deepEqual(of(await done(), 'codex'), [true, null, 'plan']);
  });

  test('users of 1.0 see their amounts, their names and their switches', async () => {
    await open('fixture=v1');
    assert.deepEqual([await chosen('codex'), await chosen('claude-code'), await chosen('gemini-cli')], [['Pay per use'], ['Pay per use'], []]);
    assert.equal(await p.getByLabel('Budget per 30 days (Work)').inputValue(), '250');
    assert.match(await row('gemini-cli').innerText(), /Off until you choose/);
    await start().click();
    const s = await done();
    assert.deepEqual([of(s, 'codex'), of(s, 'claude-code'), of(s, 'gemini-cli')[0]], [[true, 100, 'budget'], [true, 250, 'budget'], false]);
  });

  test('connecting: only on a click, once, and confirmed; limits appear as they arrive', async () => {
    await open();
    await pick('claude-code', 'Flat plan');
    assert.equal((await calls('connect')).length, 0);
    assert.match(await row('claude-code').innerText(), /Changes Claude Code’s status line\. You can undo it\./);
    await p.getByRole('button', { name: 'Show my plan limits' }).dblclick();
    await row('claude-code').getByText('Connected. Your limits show after').waitFor();
    assert.equal((await calls('connect')).length, 1);
    await p.evaluate(() => {
      const s = structuredClone(t.state.snapshot);
      s.items.find((i) => i.id === 'claude-code').windows = [{ label: '5h', pct: 62, resetsAt: null }];
      t.snapshot(s);
    });
    assert.match(await row('claude-code').innerText(), /Connected: 5h 62%/);
    assert.equal((await calls('saveSettings')).length, 0);
  });

  test('connecting fails, then works; a broken connection can be made again', async () => {
    await open();
    await p.evaluate(() => { t.connectResult = { ok: false, message: 'The file <b>settings.json</b> is damaged.', state: 'off' }; });
    await pick('claude-code', 'Flat plan');
    await p.getByRole('button', { name: 'Show my plan limits' }).click();
    await row('claude-code').getByText('The file <b>settings.json</b> is damaged.').waitFor();
    await p.evaluate(() => { t.connectResult = { ok: true, message: '', state: 'on' }; });
    await p.getByRole('button', { name: 'Try again' }).click();
    await row('claude-code').getByText('Connected').waitFor();
    await open('fixture=broken');
    assert.deepEqual(await chosen('claude-code'), ['Flat plan']);
    await p.getByRole('button', { name: 'Connect again' }).click();
    await row('claude-code').getByText('Connected').waitFor();
  });

  test('saving fails: it says so, keeps the answers and can be tried again', async () => {
    await open();
    await p.evaluate(() => { t.failSave = true; });
    await pick('codex', 'Pay per use');
    await start().click();
    await p.getByText('Not saved. The disk is full.').waitFor();
    assert.equal(await start().innerText(), 'Try again');
    assert.equal(await p.evaluate(() => t.done.length), 0);
    await p.evaluate(() => { t.failSave = false; });
    await start().click();
    assert.equal(of(await done(), 'codex')[1], 50);
  });

  test('Not now and Escape close and save nothing; the listener goes too', async () => {
    await open();
    assert.equal(await p.evaluate(() => t.listeners.size), 1);
    await pick('codex', 'Flat plan');
    assert.equal(await p.evaluate(() => t.panel.isDirty()), true);
    await p.getByRole('button', { name: 'Not now' }).click();
    assert.equal(await p.evaluate(() => t.closed), 1);
    assert.equal(await p.evaluate(() => t.listeners.size), 0);
    await p.evaluate(() => t.panel.open());
    assert.deepEqual(await chosen('codex'), []);
    await p.evaluate(() => t.panel.focus());
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => t.closed), 2);
    assert.equal((await calls('saveSettings')).length, 0);
  });

  test('while the figures load: a skeleton, no Start, but Not now', async () => {
    await open('hold=1');
    assert.match(await text(), /Looking for AI tools/);
    assert.equal(await p.locator('#root').getAttribute('aria-busy'), 'true');
    assert.equal(await start().getAttribute('aria-disabled'), 'true');
    await start().click({ force: true });
    assert.equal((await calls('saveSettings')).length, 0);
    await p.evaluate(() => t.go());
    await row('codex').waitFor();
    assert.equal(await start().getAttribute('aria-disabled'), 'false');
    assert.equal(await p.locator('#root').getAttribute('aria-busy'), null);
    await open('hold=1');
    await p.getByRole('button', { name: 'Not now' }).click();
    await p.evaluate(() => t.go());
    await p.waitForTimeout(50);
    assert.equal(await row('codex').count(), 0, 'a late answer does not fill a closed panel');
  });

  test('nothing found: says what to do, offers the settings, and Start works', async () => {
    await open('fixture=none');
    assert.match(await text(), /No usage of Codex, Claude Code, or Gemini CLI was found[\s\S]*Use one of them once/);
    await p.getByRole('button', { name: 'Open settings' }).click();
    assert.equal(await p.evaluate(() => t.settingsOpened), 1);
    await open('fixture=none&nosettings=1');
    assert.match(await text(), /with the gear under the rings/);
    await start().click();
    const s = await done();
    assert.ok(s.welcomed && of(s, 'codex')[0]);
  });

  test('a 1.0 bridge or a failed reading still gives a usable panel', async () => {
    await open('bare=1&fixture=limits');
    assert.deepEqual(await chosen('codex'), ['Flat plan']);
    await pick('claude-code', 'Flat plan');
    assert.equal(await row('claude-code').getByRole('button').count(), 0);
    assert.doesNotMatch(await text(), /€\d|API prices|Not used/);
    await start().click();
    assert.equal((await done()).welcomed, true);
    await open('failread=1');
    assert.match(await text(), /Your usage could not be read: Too many open files\./);
    await start().click();
    assert.equal((await done()).welcomed, true);
    assert.deepEqual(p.errors, []);
  });

  test('opened again: present answers, Save and Cancel', async () => {
    await open('fixture=again');
    assert.match(await text(), /Payment and plan/);
    assert.deepEqual([await chosen('codex'), await chosen('claude-code')], [['Pay per use'], ['Flat plan']]);
    assert.match(await row('claude-code').innerText(), /Connected: 5h 62%/);
    assert.equal(await start().innerText(), 'Save');
    assert.ok(await p.getByRole('button', { name: 'Cancel' }).isVisible());
  });

  test('keyboard: one stop per question, arrows choose', async () => {
    await open();
    await p.evaluate(() => t.panel.focus());
    await p.keyboard.press('Tab');
    await p.keyboard.press('ArrowRight');
    assert.equal(await p.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid', 'the focus can be seen');
    assert.deepEqual(await chosen('codex'), ['Pay per use']);
    await p.keyboard.press('ArrowLeft');
    assert.deepEqual(await chosen('codex'), ['Flat plan']);
    await p.keyboard.press('Tab');   // the optional price
    await p.keyboard.press('Tab');
    await p.keyboard.press('Space');
    assert.deepEqual(await chosen('claude-code'), ['Flat plan']);
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement.getAttribute('aria-label')), 'What do you pay per month? (Claude Code)');
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement.textContent), 'Show my plan limits');
  });

  test('height: at most 460 with two tools paid per use, 480 with a flat plan, announced at its final value while things glide', async () => {
    await open('', { reducedMotion: 'no-preference' });
    const all = async (name) => { for (const id of ['codex', 'claude-code']) await pick(id, name); return p.evaluate(() => t.panel.height()); };
    assert.ok(await all('Pay per use') <= 460);
    await pick('codex', 'Pay per use');
    const mixed = await (async () => { await pick('claude-code', 'Flat plan'); return p.evaluate(() => t.panel.height()); })();
    assert.ok(mixed <= 480, String(mixed));
    assert.equal(await p.evaluate(() => t.heights.at(-1)), mixed);
    const n = await p.evaluate(() => t.heights.length);
    await p.waitForTimeout(450);
    assert.equal(await p.evaluate(() => t.heights.length), n);
  });

  test('names, overflow and contrast in every situation', async () => {
    for (const f of ['two', 'one', 'three', 'none', 'unused', 'unpriced', 'huge', 'limits', 'connected', 'broken', 'v1', 'again', 'demo']) {
      await open(`fixture=${f}&locale=de-DE`);
      const looks = () => p.evaluate(() => {
        const lum = (c) => { const [r, g, b] = c.match(/[\d.]+/g).map(Number).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const seen = [...document.querySelectorAll('#root *')].filter((e) => e.checkVisibility() && !e.closest('.st-sr'));
        const right = document.querySelector('.st-scroll').getBoundingClientRect().right;
        const texts = seen.filter((e) => e instanceof HTMLElement && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()));
        const back = (e) => { for (let x = e; x; x = x.parentElement) { const c = getComputedStyle(x).backgroundColor; if (!/, 0\)$|transparent/.test(c)) return c; } return 'rgb(0, 0, 0)'; };
        const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
        return {
          wide: seen.filter((e) => e.getBoundingClientRect().right > right + 1).map((e) => e.className),
          cut: texts.filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.textContent),
          faint: texts.filter((e) => { const [a, b] = [lum(getComputedStyle(e).color), lum(back(e))].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05) < 4.5; }).map((e) => e.textContent),
          twice: ids.filter((x, i) => ids.indexOf(x) !== i),
        };
      });
      const clean = { wide: [], cut: [], faint: [], twice: [] };
      assert.deepEqual(await looks(), clean, f);
      for (const name of ['Pay per use', 'Flat plan']) {
        for (const r of await p.getByRole('radio', { name }).all()) await r.click();
        await p.waitForTimeout(20);
        assert.deepEqual(await looks(), clean, `${f}, ${name}`);
      }
      assert.deepEqual(p.errors, [], f);
    }
  });
});
