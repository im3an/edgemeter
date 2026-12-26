import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { groupOf, ordered } from '../../src/renderer/panels/board.js';
import { listOf } from '../../src/renderer/panels/project-parts.js';
import { THEMES } from '../../src/shared/themes.js';
import { launch } from '../settings/browser.mjs';
import { contrastProblems, small } from '../project/look.mjs';

const kit = await launch();

test('groups: what waits for somebody counts most, and who has waited longest is first', () => {
  const p = (id, sessions = [], more = {}) => ({ id, name: id, lastUsed: 1, sessions: sessions.map(([state, since], i) => ({ id: `${id}${i}`, state, since })), ...more });
  const list = listOf({ enabled: true, projects: [
    p('quiet-old'), p('quiet-new', [], { lastUsed: 9 }), p('done-old', [['done', 1]]), p('done-new', [['done', 5]]), p('works', [['done', 1], ['working', 7]]), p('works-longer', [['working', 3]]),
    p('error', [['error', 1]]), p('waits', [['working', 1], ['waiting', 6]]), p('waits-longer', [['waiting', 4]]), p('asks', [['waiting', 8]], { requestId: 'r' }), p('only-request', [], { requestId: 'r2' }),
  ] }).projects;
  assert.deepEqual(ordered(list).map(([g, l]) => [g, l.map((x) => x.id)]), [
    ['waiting', ['only-request', 'asks', 'waits-longer', 'waits', 'error']], ['working', ['works-longer', 'works']], ['done', ['done-new', 'done-old']], ['quiet', ['quiet-new', 'quiet-old']]]);
  assert.equal(groupOf(listOf({ projects: [p('x', [], { activity: 'working' })] }).projects[0]), 'working');
});

describe('board', { skip: kit ? false : 'Playwright is not installed' }, () => {
  let p;
  const open = async (query = '', options) => { await p?.context().close(); p = await kit.page(query, { area: 'board', reducedMotion: 'reduce', ...options }); p.setDefaultTimeout(3000); return p; };
  const did = () => p.evaluate(() => t.did);
  const say = (...a) => p.evaluate((x) => t.say(...x), a);
  const row = (name) => p.locator('.bd-row', { has: p.getByText(name, { exact: true }) });
  const shape = () => p.evaluate(() => Object.fromEntries([...document.querySelectorAll('.bd-group:not([hidden])')].map((g) => [g.dataset.group, [...g.querySelectorAll('.bd-row bdi')].map((b) => b.textContent)])));
  const words = () => p.locator('#root').innerText();
  after(async () => { await p?.context().close(); await kit?.close(); });

  test('every project once, in its group, with who, what, how long and the cost of today', async () => {
    await open();
    assert.deepEqual(await shape(), { waiting: ['edgemeter', 'website'], working: ['shop-api', 'handbook'], done: ['notes'], quiet: ['shop-api', 'infra'] });
    assert.match(await words(), /€8\.16 today/);
    assert.equal(await row('website').getByRole('button').getAttribute('aria-label'), 'website, Codex: Stopped: limit reached, 9 min, €1.94 today');
    assert.equal(await p.getByRole('button', { name: /^shop-api, in Developer/ }).count(), 1);
    assert.equal(await p.getByRole('button', { name: /^shop-api, in Archive/ }).count(), 1, 'the same name twice can be told apart');
    assert.doesNotMatch(await row('infra').innerText(), /Developer/, 'only then');
  });

  test('a card opens the project, Answer opens the request', async () => {
    await open();
    await row('website').click();
    await row('edgemeter').locator('.bd-name').click();
    await p.getByRole('button', { name: 'Answer the request in edgemeter' }).click();
    await p.getByRole('button', { name: 'Back' }).click();
    await p.getByRole('button', { name: 'Close' }).click();
    assert.deepEqual(await did(), [['project', 'b2'], ['project', 'b1'], ['request', 'r1'], ['back'], ['close']]);
    await open('bare=1');
    assert.equal(await p.getByRole('button', { name: /Answer|Back/ }).count(), 0);
  });

  test('news comes in without opening it again', async () => {
    await open();
    await say('b7', 'working');
    assert.deepEqual((await shape()).working, ['shop-api', 'handbook', 'infra']);
    await say('b1', null);
    assert.deepEqual((await shape()).waiting, ['website']);
    assert.equal(await p.getByRole('button', { name: /^Answer/ }).count(), 0);
    await p.evaluate(() => t.add('n1', 'brand-new'));
    assert.ok((await shape()).quiet.includes('brand-new'));
    await p.evaluate(() => { t.projects = t.projects.filter((x) => x.id !== 'b2'); t.panel.update(t.list()); });
    assert.equal((await shape()).waiting, undefined);
    assert.equal(await p.evaluate(() => t.reads), 1, 'no polling');
  });

  test('no card moves while the pointer is on one; its words change, and it moves as soon as the pointer has gone', async () => {
    await open();
    const before = await shape();
    await row('notes').hover();
    await say('b4', 'waiting', { requestId: 'r7' });
    await p.evaluate(() => t.add('n1', 'brand-new'));
    assert.deepEqual(await shape(), before);
    assert.match(await row('handbook').innerText(), /Needs you/);
    assert.equal(await row('handbook').getByRole('button', { name: /Answer/ }).count(), 0, 'no button appears under a pointer');
    await p.mouse.move(10, 400);
    await p.waitForFunction(() => document.querySelector('[data-group=waiting]').innerText.includes('handbook'));
    assert.ok((await shape()).quiet.includes('brand-new'));
  });

  test('a press that has begun ends on the card where it began', async () => {
    await open('', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const box = await row('handbook').boundingBox();
    const cdp = await p.context().newCDPSession(p);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 40, y: box.y + 20 }] });
    await say('b5', 'waiting');
    await say('b7', 'waiting');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.waitForFunction(() => t.did.length > 0);
    assert.deepEqual(await did(), [['project', 'b4']]);
    await p.waitForFunction(() => document.querySelectorAll('[data-group=waiting] .bd-row').length === 4);
  });

  test('a card glides to its new place, slightly past it, and can change its mind on the way', async () => {
    await open('', { reducedMotion: 'no-preference' });
    const path = await p.evaluate(async () => {
      const node = [...document.querySelectorAll('.bd-row')].find((n) => n.textContent.includes('handbook'));
      const y = () => node.getBoundingClientRect().y;
      const out = [y()];
      const frames = async (n) => { for (let i = 0; i < n; i += 1) { await new Promise(requestAnimationFrame); out.push(y()); } };
      t.say('b4', 'waiting');
      out.push(y());
      await frames(8);
      const turn = y();
      t.say('b4', 'working');
      const jump = Math.abs(y() - turn);
      await frames(90);
      return { out, jump, left: document.querySelectorAll('.bd-row[style*=translate], .moving').length };
    });
    assert.ok(Math.abs(path.out[0] - path.out[1]) < 1, 'it begins where it was');
    assert.ok(path.jump < 1, `${path.jump}`);
    assert.ok(Math.min(...path.out) < path.out[0] - 20);
    assert.ok(path.out.every((v, i) => !i || Math.abs(v - path.out[i - 1]) < 90), 'no jump');
    assert.equal(path.left, 0);
  });

  test('with reduced motion it is simply there', async () => {
    await open();
    await say('b4', 'waiting');
    assert.equal(await p.locator('.bd-row[style*=translate], .bd-row.new').count(), 0);
  });

  test('the focus stays on the card that moves; arrow keys go from card to card', async () => {
    await open();
    await row('notes').getByRole('button').focus();
    await say('b5', 'waiting');
    assert.match(await p.evaluate(() => document.activeElement.getAttribute('aria-label')), /^notes/);
    await p.keyboard.press('ArrowUp');
    assert.match(await p.evaluate(() => document.activeElement.getAttribute('aria-label')), /^edgemeter/);
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    assert.deepEqual(await did(), [['project', 'b5']]);
  });

  test('200 projects: they can be searched, and news costs little', async () => {
    await open('case=many');
    assert.equal(await p.locator('.bd-row').count(), 200);
    const cost = await p.evaluate(() => { const times = [0, 1, 2, 3, 4].map((i) => { t.projects[150 + i].today.spent = 9; const at = performance.now(); t.panel.update(t.list()); return performance.now() - at; }); return times.sort((a, b) => a - b)[2]; });
    assert.ok(cost < 60, `${cost} ms`);
    await p.getByRole('searchbox').fill('PROJECT-19');
    assert.equal(await p.locator('.bd-row').count(), 11);
    await p.getByRole('searchbox').fill('nothing');
    assert.match(await words(), /No project called “nothing”/);
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('.bd-row').count(), 200);
    await open();
    assert.equal(await p.getByRole('searchbox').count(), 0);
  });

  test('off, empty, loading, failed', async () => {
    await open('off=1');
    assert.match(await words(), /Never session titles or prompts/);
    await p.getByRole('button', { name: 'Switch on projects' }).click();
    await row('notes').waitFor();
    await p.evaluate(() => { t.enabled = false; t.panel.update(t.list()); });
    assert.match(await words(), /Switch on projects/);
    await open('case=empty');
    assert.match(await words(), /No projects yet/);
    await p.evaluate(() => { t.reading = true; t.panel.update(t.list()); });
    assert.match(await words(), /Reading the logs of your tools/);
    await p.evaluate(() => t.add('n1', 'first'));
    await row('first').waitFor();
    await open('hold=1');
    assert.match(await words(), /Looking…/);
    await p.evaluate(() => t.go());
    await row('notes').waitFor();
    await open('fail=1');
    assert.match(await words(), /could not be read\. Too many open files/);
    await p.evaluate(() => { t.fail = false; });
    await p.getByRole('button', { name: 'Try again' }).click();
    await row('notes').waitFor();
  });

  test('names are text, what cannot be seen is written out, and nothing is wider than the panel', async () => {
    for (const q of ['case=odd', 'case=odd&wide=480', 'wide=480']) {
      await open(q, { viewport: { width: q.includes('wide') ? 520 : 390, height: 844 } });
      assert.equal(await p.locator('#root img, #root b').count(), 0);
      assert.equal(await p.evaluate(() => { const s = document.querySelector('.st-scroll'); return s.scrollWidth - s.clientWidth; }), 0, q);
    }
    assert.ok(await p.evaluate(() => { const [a, b] = document.querySelectorAll('[data-group=quiet] .bd-row'); return Math.abs(a.getBoundingClientRect().y - b.getBoundingClientRect().y) < 1; }), 'two columns');
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.bd-what, bdi')].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent)), [], 'nothing is cut off');
  });

  test('the longest words of every state fit, with the time, in both widths', async () => {
    for (const q of ['', 'wide=480']) {
      await open(q);
      for (const [state, detail] of [['waiting', 'permission'], ['waiting', 'question'], ['waiting', 'plan'], ['error', 'limit'], ['error', 'login'], ['error', null], ['working', 'agents'], ['done', null]]) for (const requestId of state === 'waiting' ? [null, 'r1'] : [null]) {
        await p.evaluate(([s, d, r]) => t.say('b1', s, { requestId: r, sessions: [1, 2].map((i) => ({ id: `s${i}`, providerId: 'codex', state: s, detail: d, since: Date.now() - 42 * 60e3 })).slice(0, s === 'working' ? 2 : 1) }), [state, detail, requestId]);
        const cut = await row('edgemeter').locator('.bd-what').evaluate((e) => (e.scrollWidth > e.clientWidth ? e.textContent : ''));
        assert.equal(cut, '', `${q} ${detail}`);
      }
    }
  });

  test('every theme can be read, and with a finger everything is big enough', async () => {
    for (const name of Object.keys(THEMES)) { await open(`theme=${name}`); assert.deepEqual(await contrastProblems(p), [], name); }
    await open('case=many', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    assert.deepEqual(await small(p), []);
    assert.deepEqual(p.errors, []);
  });
});
