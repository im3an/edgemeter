import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { detailOf, doing, lastDays, listOf, whenText } from '../../src/renderer/panels/project-parts.js';
import { starOf } from '../../src/renderer/panels/project.js';
import { THEMES } from '../../src/shared/themes.js';
import { launch } from '../settings/browser.mjs';
import { contrastProblems, small } from './look.mjs';

const kit = await launch();
const HOUR = 3600e3;

test('what main says: nothing broken gets through, and no project comes twice', () => {
  for (const bad of [null, undefined, 7, {}, { projects: 'x' }, { projects: [null, 1, { id: 2, name: 'a' }, { id: 'a', name: '' }] }]) assert.deepEqual(listOf(bad), { enabled: false, since: null, reading: false, projects: [] });
  const [p, ...rest] = listOf({ enabled: true, since: 5, projects: [{ id: 'a', name: 'x', color: 'red', budget: -3, icon: 7, sessions: [{ id: 's', state: 'odd' }, { id: 's1', state: 'done', since: 1 }, { id: 's2', state: 'waiting', since: 9 }] }, { id: 'a', name: 'y' }] }).projects;
  assert.equal(rest.length, 0);
  assert.equal(p.budget, null);
  assert.equal(p.icon, null);
  assert.match(p.color, /^#[0-9a-f]{6}$/);
  assert.deepEqual(p.sessions.map((s) => s.id), ['s2', 's1'], 'the most urgent first');
  assert.equal(detailOf({ id: 'a' }), null);
  assert.deepEqual(detailOf({ id: 'a', name: 'x', resume: [{ id: 's', tool: 'rm' }, { id: 't', tool: 'codex', at: 1 }, { id: 'u', tool: 'codex', at: 2 }] }).resume.map((s) => [s.id, s.resumable]), [['u', false], ['t', false]]);
});

test('the large one is the newest that can be continued; without one, the newest', () => {
  const s = (id, more) => ({ id, running: false, resumable: false, ...more });
  assert.deepEqual(starOf([]), { star: null, older: [] });
  assert.equal(starOf([s('a'), s('b', { resumable: true }), s('c', { running: true })]).star.id, 'b');
  assert.deepEqual(starOf([s('a'), s('b')]).older.map((x) => x.id), ['b']);
});

test('days: only since counting began, today last, a day without use is zero', () => {
  const now = new Date(2026, 11, 26, 15).getTime();
  const since = new Date(2026, 11, 22, 23).getTime();
  assert.deepEqual(lastDays([{ date: '2026-12-26', spent: 2 }, { date: '2026-12-23', spent: 1 }, { date: '2026-12-01', spent: 9 }], since, now), [0, 1, 0, 0, 2]);
  assert.equal(lastDays([{ date: '2026-01-01', spent: 1 }], new Date(2026, 0, 1).getTime(), now).length, 30);
  assert.deepEqual(lastDays([], null, now), []);
});

test('times in words', () => {
  const now = new Date(2026, 11, 26, 15).getTime();
  assert.deepEqual([0, 20e3, 5 * 60e3, 3 * HOUR, 26 * HOUR, 3 * 24 * HOUR, 9 * 24 * HOUR].map((ago) => whenText(ago ? now - ago : 0, now, 'en-US')), ['', 'just now', '5 min ago', '3 h ago', 'yesterday', '3 days ago', 'Dec 17']);
  assert.equal(whenText(new Date(2025, 4, 3).getTime(), now, 'de-DE'), '3 May 2025');
  assert.equal(doing({ sessions: [] }), null);
});

describe('project card', { skip: kit ? false : 'Playwright is not installed' }, () => {
  let p;
  const open = async (query = '', options) => { await p?.context().close(); p = await kit.page(query, { area: 'project', reducedMotion: 'reduce', ...options }); p.setDefaultTimeout(3000); return p; };
  const calls = async (name) => (await p.evaluate(() => t.calls)).filter(([n]) => n === name).map(([, ...a]) => a);
  const did = () => p.evaluate(() => t.did);
  const button = (name, exact = true) => p.getByRole('button', { name, exact });
  const words = () => p.locator('#root').innerText();
  const set = (fn, arg) => p.evaluate(fn, arg);
  after(async () => { await p?.context().close(); await kit?.close(); });

  test('Continue resumes that very session, once, says so and leaves', async () => {
    await open();
    assert.match(await p.locator('.pj-star').innerText(), /Make the rings move like liquid[\s\S]*Claude Code · 2 h ago/);
    await set(() => { t.delay = 400; });
    await button('Continue Make the rings move like liquid').click();
    await p.getByText('Opening…').waitFor();
    await p.locator('.pj-go').click({ force: true });
    await p.locator('.pj-old').first().click({ force: true });
    await p.getByText('Opened in Terminal').first().waitFor();
    assert.deepEqual(await calls('resumeSession'), [[{ project: 'p1', session: 't1' }]]);
    await p.waitForFunction(() => t.did.length > 0);
    assert.deepEqual(await did(), [['close']]);
  });

  test('an older session is one press as well; one that cannot be continued is no button and says why', async () => {
    await open();
    await button(/^Continue Release notes/, false).click();
    await p.waitForFunction(() => t.calls.some(([n]) => n === 'resumeSession'));
    assert.deepEqual(await calls('resumeSession'), [[{ project: 'p1', session: 't2' }]]);
    await open('case=gone');
    assert.equal(await p.getByRole('button', { name: /^Continue/ }).count(), 0);
    assert.match(await words(), /no record of it any more[\s\S]*Untitled session[\s\S]*folder is gone/);
  });

  test('a session that is open elsewhere is shown, not started again', async () => {
    await open('case=running');
    assert.match(await p.locator('.pj-star').innerText(), /open now[\s\S]*Show session/);
  });

  test('when it does not work the reason stands there, and it can be tried again; nothing closes', async () => {
    await open();
    for (const [result, text] of [[{ ok: false, message: 'Terminal did not allow it.' }, 'Terminal did not allow it.'], ['throw', 'gone'], [{}, 'It could not be opened.']]) {
      await set((r) => { t.result = r; }, result);
      await p.locator('.pj-go').click();
      await p.locator('.pj-said', { hasText: text }).waitFor();
    }
    assert.equal((await calls('resumeSession')).length, 3);
    assert.deepEqual(await did(), []);
  });

  test('nothing changes under a pointer that rests on a session', async () => {
    await open();
    await p.locator('.pj-go').hover();
    await set(() => { t.projects[0].resume.unshift({ id: 'new', tool: 'codex', title: 'Newer', at: Date.now(), running: false, resumable: true, why: '' }); t.projects[0].lastUsed += 1; return t.panel.open('p1'); });
    await set(() => { t.panel.update(t.list()); });
    await p.waitForTimeout(150);
    await p.mouse.down();
    await p.mouse.up();
    await p.waitForFunction(() => t.calls.some(([n]) => n === 'resumeSession'));
    const [[what]] = await calls('resumeSession');
    assert.equal(what.session, await p.evaluate(() => t.projects[0].resume.find((r) => r.title === document.querySelector('.pj-star-title').textContent).id), 'what was on the button was started');
  });

  test('budget: in place, in the format of the user, with what is wrong with it; Esc keeps the old one', async () => {
    await open('case=flat');
    assert.equal(await p.locator('.pj-bar').count(), 0);
    await button('Set a monthly budget').click();
    await p.keyboard.type('abc');
    await p.keyboard.press('Enter');
    assert.match(await words(), /Enter a number, such as 50/);
    assert.equal((await calls('setProject')).length, 0);
    await p.keyboard.press('ControlOrMeta+A');
    await p.keyboard.type('50');
    await p.keyboard.press('Enter');
    await p.locator('.pj-bar').waitFor();
    assert.deepEqual(await calls('setProject'), [['p1', { budget: 50 }]]);
    assert.match(await words(), /€8\.20 left of €50\.00/);
    assert.equal(await p.locator('.pj-bar').getAttribute('aria-valuenow'), '84');
    await button('Change the monthly budget').click();
    await p.keyboard.type('9');
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('form').count(), 0);
    assert.deepEqual(await did(), [], 'Esc closed only the field');
    assert.equal((await calls('setProject')).length, 1);
    await button('Change the monthly budget').click();
    await p.keyboard.press('Delete');
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => !document.querySelector('.pj-bar'));
    assert.deepEqual((await calls('setProject'))[1], ['p1', { budget: null }]);
  });

  test('a budget field in use is not taken away by news', async () => {
    await open('case=warn');
    await button('Change the monthly budget').click();
    await p.keyboard.type('77');
    await set(() => { t.projects[0].month.spent = 49; t.panel.update(t.list()); });
    await p.getByText('€49.00').waitFor();
    assert.equal(await p.locator('form input').inputValue(), '77');
    assert.equal(await p.evaluate(() => document.activeElement.dataset.key), 'budget-field');
  });

  test('name, colour and icon in the card; automatic is one press away', async () => {
    await open();
    await p.locator('.pj-title').click();
    assert.equal(await p.getByRole('radio', { name: 'Automatic colour' }).getAttribute('aria-checked'), 'true');
    assert.equal(await p.getByRole('radio', { name: 'Bolt' }).getAttribute('aria-checked'), 'true');
    await p.getByRole('textbox', { name: 'Name' }).fill('  My meter ');
    await p.keyboard.press('Enter');
    await p.getByRole('heading', { name: 'My meter' }).waitFor();
    await p.getByRole('radio', { name: 'Mint' }).click();
    await p.waitForFunction(() => t.projects[0].color === '#4ff0b7');
    await p.keyboard.press('ArrowRight');
    await p.waitForFunction(() => t.projects[0].color === '#f0a35e');
    await p.getByRole('radio', { name: 'Orb' }).click();
    await p.waitForFunction(() => t.projects[0].icon === null);
    await p.getByRole('radio', { name: 'Automatic colour' }).click();
    await p.waitForFunction(() => t.projects[0].own.color === false);
    assert.deepEqual((await calls('setProject')).map(([, c]) => c), [{ name: 'My meter' }, { color: '#4ff0b7' }, { color: '#f0a35e' }, { icon: null }, { color: null }]);
    await p.getByRole('textbox', { name: 'Name' }).fill('');
    await p.keyboard.press('Enter');
    await p.getByRole('heading', { name: 'folder' }).waitFor();
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('.pj-look').isVisible(), false);
    assert.equal(await p.evaluate(() => document.activeElement.className), 'pj-title');
  });

  test('a change that is refused is taken back and says why', async () => {
    await open();
    await p.locator('.pj-title').click();
    await set(() => { t.result = { ok: false, message: 'The disk is full.' }; });
    await p.getByRole('radio', { name: 'Coral' }).click();
    await p.locator('.pj-look').getByText('The disk is full.').waitFor();
    assert.equal(await p.getByRole('radio', { name: 'Automatic colour' }).getAttribute('aria-checked'), 'true');
  });

  test('prompt, places, board and request go to the right place', async () => {
    await open('case=waiting');
    for (const name of ['New prompt here', 'All projects', 'Answer', 'Back']) await button(name).click();
    assert.deepEqual(await did(), [['prompt', 'p1'], ['board'], ['request', 'r1'], ['back']]);
    for (const name of ['Open in Finder', 'Open in editor', 'Open in terminal']) { await button(name).click(); await p.waitForTimeout(80); }
    assert.deepEqual(await calls('openProject'), [['p1', 'folder'], ['p1', 'editor'], ['p1', 'terminal']]);
    await set(() => { t.result = { ok: false, message: 'No editor found.' }; });
    await button('Open in editor').click();
    await p.locator('.pj-ways .error', { hasText: 'No editor found.' }).waitFor();
  });

  test('without the functions there are no such buttons', async () => {
    await open('bare=1');
    assert.equal(await p.getByRole('button').count(), 2, 'only the title, which does nothing, and Close');
    assert.equal(await p.locator('.pj-title').isDisabled(), true);
  });

  test('costs: warning, over, flat plans at API prices, and a line only from three days on', async () => {
    await open('case=warn');
    assert.equal(await p.locator('.pj-budget').getAttribute('data-status'), 'warn');
    await open('case=over');
    assert.match(await words(), /€1\.80 over the budget of €40\.00/);
    assert.equal(await p.locator('.pj-spark').count(), 1);
    await open('case=flat');
    assert.match(await words(), /At API prices\. Counted since/);
    await open('case=none');
    assert.equal(await p.locator('.pj-spark').count(), 0);
    assert.match(await words(), /No session to continue yet/);
    await set(() => { t.projects[0].days = [{ date: '2026-01-01', spent: 5 }]; t.since = Date.now() - 86400e3; t.panel.update(t.list()); return t.panel.open('p1'); });
    assert.equal(await p.locator('.pj-spark').count(), 0);
  });

  test('switched off: what is kept is said, and one press switches it on', async () => {
    await open('off=1');
    assert.match(await words(), /Never session titles or prompts/);
    await button('Switch on projects').click();
    await p.locator('.pj-star').waitFor();
    assert.equal((await calls('saveSettings'))[0][0].projects, true);
    await open('off=1');
    await set(() => { t.result = 'throw'; });
    await button('Switch on projects').click();
    await p.getByRole('status').getByText('gone').waitFor();
  });

  test('loading, failed, gone, and gone while it is open', async () => {
    await open('hold=1');
    assert.match(await words(), /Looking…/);
    await set(() => t.go());
    await p.locator('.pj-star').waitFor();
    await open('fail=1');
    assert.match(await words(), /could not be read\. Too many open files/);
    await set(() => { t.fail = false; });
    await button('Try again').click();
    await p.locator('.pj-star').waitFor();
    await set(() => { t.projects = []; t.panel.update(t.list()); });
    await p.getByText('not there any more').waitFor();
    await button('All projects').click();
    assert.deepEqual(await did(), [['board']]);
    await open('missing=1');
    assert.match(await words(), /not there any more/);
  });

  test('names and titles are text; what cannot be seen is written out; nothing is wider than the card', async () => {
    await open('case=odd', { viewport: { width: 390, height: 844 } });
    assert.equal(await p.locator('#root img, #root b b').count(), 0);
    assert.match(await words(), /pay⟨202E⟩load⟨200B⟩/);
    assert.doesNotMatch(await words(), /[\u202e\u200b]/);
    assert.equal(await p.evaluate(() => [...document.querySelectorAll('#root *')].filter((e) => e.getBoundingClientRect().width > 0 && !e.closest('.st-sr') && e.getBoundingClientRect().right > 391).length), 0);
    assert.equal(await p.evaluate(() => document.querySelector('.st-scroll').scrollWidth), 340);
  });

  test('older sessions fill the room there is; the rest is one press away', async () => {
    await open('case=many', { viewport: { width: 480, height: 1000 } });
    const shown = () => p.locator('.pj-older > li:visible').count();
    const first = await shown();
    assert.ok(first > 6, `${first}`);
    assert.ok(await p.evaluate(() => t.panel.height()) <= 1000 - 72);
    assert.equal(await p.locator('.pj-more').innerText(), `${29 - first} older sessions`);
    await p.locator('.pj-more').click();
    assert.equal(await shown(), 29);
    await open();
    assert.equal(await p.locator('.pj-more:visible').count(), 0);
  });

  test('another project does not show anything of the last one', async () => {
    await open();
    await p.locator('.pj-title').click();
    await p.keyboard.press('ControlOrMeta+A');
    await p.keyboard.type('half');
    await set(() => { t.projects.push({ ...structuredClone(t.projects[0]), id: 'p2', name: 'other', resume: [] }); return t.panel.open('p2'); });
    assert.equal(await p.locator('h2').innerText(), 'other');
    assert.doesNotMatch(await words(), /Make the rings/);
    assert.equal(await p.locator('.pj-look').isVisible(), false);
    await p.waitForTimeout(100);
    assert.deepEqual(await calls('setProject'), [['p1', { name: 'half' }]], 'the name went to the project it was typed for');
    assert.equal(await p.locator('h2').innerText(), 'other');
  });

  test('every theme can be read, and with a finger everything is big enough', async () => {
    for (const name of Object.keys(THEMES)) for (const c of ['waiting', 'over', 'gone']) {
      await open(`case=${c}&theme=${name}`);
      assert.deepEqual(await contrastProblems(p), [], `${name} ${c}`);
    }
    await open('case=waiting', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await p.locator('.pj-title').click();
    assert.deepEqual(await small(p), []);
    assert.deepEqual(p.errors, []);
  });
});
