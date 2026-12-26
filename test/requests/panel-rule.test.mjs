import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { ruleOf, describe as facts } from '../../src/renderer/panels/requests.js';
import { withRule } from './fixtures.js';
import { active, answers, button, ids, open, p, phase, skip, until } from './panel-kit.mjs';

test('a rule is offered only for exactly the command on screen, and never beside something to be warned of', () => {
  const of = (request) => ruleOf(request, facts(request));
  const good = withRule('npm test');
  assert.deepEqual(of(good), { text: 'npm test', where: 'edgemeter', file: '.claude/settings.local.json' });
  const no = {
    'no rule': { rule: null }, undefined: { rule: undefined }, 'true': { rule: true }, 'another command': { rule: { ...good.rule, text: 'npm run test' } }, 'a longer one': { rule: { ...good.rule, text: 'npm test ' } },
    'no file': { rule: { ...good.rule, file: '' } }, 'no project': { rule: { text: 'npm test' } }, 'no strings': { rule: { text: ['npm test'], where: 1, file: 2 } },
    'only in the terminal': { answerable: false }, 'a file': { kind: 'edit' },
    'without the sandbox': { detail: { command: 'npm test', json: { command: 'npm test', dangerouslyDisableSandbox: true } } },
  };
  for (const [name, over] of Object.entries(no)) assert.equal(of({ ...good, ...over }), null, name);
  for (const text of ['npm test\u200b', 'npm\u00a0test', 'nрm test', 'npm test\r', 'npm  test\u202e']) assert.equal(of(withRule(text)), null, JSON.stringify(text));
  assert.equal(of({ ...good, rule: null, detail: { command: 'npm test', json: { command: 'npm test', rule: good.rule } } }), null, 'input cannot bring its own');
});

describe('request panel: "Always allow"', { skip }, () => {
  const place = () => p.evaluate(() => ['deny', 'allow'].map((a) => document.querySelector(`[data-answer=${a}]`).getBoundingClientRect()).map((r) => [r.x, r.y, r.width, r.height]));
  const offer = () => p.locator('.rq-rule');
  const sure = () => p.locator('.rq-always');
  const explain = async () => { await offer().click(); await p.waitForSelector('.rq-always[aria-disabled=false]'); };

  test('in two steps: what, where and in which file; nothing moves, no focus is taken', async () => {
    await open('case=rule');
    await until('ready');
    assert.equal(await offer().innerText(), 'Always allow npm test in edgemeter');
    const before = [await place(), await p.evaluate(() => t.panel.height())];
    await offer().hover();
    await p.evaluate(() => document.querySelector('.rq-rule').click());
    await p.waitForTimeout(100);
    assert.equal(await active(), 'elsewhere');
    assert.equal(await sure().getAttribute('aria-disabled'), 'true');
    assert.deepEqual([await place(), await p.evaluate(() => t.panel.height())], before);
    assert.equal(await p.locator('.rq-meaning').innerText(), 'Claude Code stops asking for npm test in edgemeter. It runs your project’s own script, whatever it contains then. Saved in .claude/settings.local.json.');
    assert.equal(await offer().isVisible(), false);
    await p.waitForSelector('.rq-always[aria-disabled=false]');
    assert.deepEqual(await answers(), []);
    const [small, big] = [await sure().boundingBox(), await button('Allow').boundingBox()];
    assert.ok(small.width <= big.width && small.height <= big.height && small.y >= big.y + big.height);
    await sure().click();
    assert.deepEqual(await answers(), [['id-1', 'always']]);
    await until('done');
    assert.equal(await p.locator('.rq-result-text').innerText(), 'Always allowed');
    await p.waitForFunction(() => t.empty === 1);
  });

  test('one thing at a time: ready 600 ms after it opened, not before', async () => {
    await open('case=rule');
    await until('ready');
    const ms = await p.evaluate(() => new Promise((resolve) => {
      const from = performance.now();
      document.querySelector('.rq-rule').click();
      const go = () => { document.querySelector('.rq-always').click(); if (t.answers.length) resolve(performance.now() - from); else setTimeout(go, 5); };
      go();
    }));
    assert.ok(ms >= 595, `after ${ms} ms`);
  });

  test('Not now and Esc go back, Esc then leaves; the focus goes along, but to no button that decides', async () => {
    await open('case=rule');
    await until('ready');
    await explain();
    assert.equal(await active(), 'rq-meaning');
    await button('Not now').click();
    assert.equal(await active(), 'rq-rule');
    await p.waitForSelector('.rq-rule[aria-disabled=false]');
    await explain();
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => t.back), 0);
    assert.equal(await offer().isVisible(), true);
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => t.back), 1);
    assert.deepEqual(await answers(), []);
  });

  test('the rule cannot be written: said, nothing answered, the same request can still be answered', async () => {
    await open('case=rules');
    await until('ready');
    await explain();
    await p.evaluate(() => { t.result = { ok: false, confirmed: false, open: true, message: 'The settings file has an error in line 3.' }; });
    await sure().click();
    await p.waitForSelector('.rq-rule-failed:visible');
    assert.equal(await p.locator('.rq-rule-failed').innerText(), 'The rule could not be saved, and nothing was answered. The settings file has an error in line 3.');
    assert.equal(await offer().isVisible(), false);
    assert.equal(await button('Allow').getAttribute('aria-disabled'), 'true');
    assert.deepEqual(await ids(), ['id-1', 'id-2', 'id-3']);
    await until('ready');
    await p.evaluate(() => { t.result = { ok: true, confirmed: true, message: '' }; });
    await button('Allow').click();
    assert.deepEqual(await answers(), [['id-1', 'always'], ['id-1', 'allow']]);
    await p.waitForSelector('.rq-page:not(.leaving) :text("npm run lint")');
    await until('ready');
    assert.equal(await offer().innerText(), 'Always allow npm run lint in edgemeter');
    assert.equal(await p.locator('.rq-rule-failed').isVisible(), false);
  });

  test('the rule was saved, but this request not answered: nothing claims that the rule failed', async () => {
    await open('case=rules');
    await until('ready');
    await explain();
    const said = 'From now on npm test is always allowed in edgemeter, but this one request was not answered from here. This was already denied in the terminal.';
    await p.evaluate((message) => { t.result = { ok: false, confirmed: true, message }; }, said);
    await sure().click();
    await p.waitForSelector('text=This one was not allowed here');
    assert.equal(await p.locator('.rq-rule-failed').isVisible(), false);
    assert.ok((await p.locator('#root').innerText()).includes(said));
    assert.deepEqual(await answers(), [['id-1', 'always']]);
  });

  test('nobody knows whether it worked: then it is not asked again', async () => {
    for (const result of ["'throw'", "{ ok: false, message: 'This request was already answered.' }"]) {
      await open('case=rules');
      await until('ready');
      await explain();
      await p.evaluate(`t.result = ${result}`);
      await sure().click();
      await until('failed');
      await button('OK').click();
      await p.waitForSelector('.rq-page:not(.leaving) :text("npm run lint")');
      assert.deepEqual(await answers(), [['id-1', 'always']]);
    }
    await open('case=rules');
    await until('ready');
    await explain();
    await p.evaluate(() => { t.delay = 300; t.result = { ok: false, message: 'No.' }; });
    await sure().click();
    await p.evaluate(() => t.set(t.list.slice(1))); // gone meanwhile
    await until('failed');
  });

  test('requests with and without a rule: Deny and Allow keep their place', async () => {
    await open('case=rulelater');
    await until('ready');
    const first = await place();
    assert.equal(await offer().isVisible(), false);
    for (const has of [true, false, true]) {
      await button('Allow').click();
      await p.waitForSelector('.rq-foot:not([data-phase=ready])');
      await until('ready');
      assert.equal(await offer().isVisible(), has);
      assert.deepEqual(await place(), first);
      if (has) { await explain(); assert.deepEqual(await place(), first); await p.keyboard.press('Escape'); await p.waitForSelector('.rq-rule[aria-disabled=false]'); }
    }
  });

  test('show(id) with no room for it below the buttons: they stay, and there is no third choice', async () => {
    await open('case=short');
    await until('ready');
    const first = await place();
    await p.evaluate(async () => { const { withRule } = await import('/test/requests/fixtures.js'); const r = { ...withRule('npm test'), id: 'late' }; t.set([...t.list, r]); t.panel.show('late'); });
    await until('ready');
    assert.deepEqual(await place(), first);
    assert.equal(await offer().isVisible(), false);
  });

  test('out of time while it is open', async () => {
    await open('');
    await p.evaluate(() => { const [r] = t.cases.rule(); t.set([{ ...r, since: Date.now(), expiresAt: Date.now() + 2200 }]); });
    await until('ready');
    await explain();
    await until('gone');
    assert.equal(await sure().isVisible(), false);
    await p.evaluate(() => document.querySelector('.rq-always').click());
    assert.deepEqual(await answers(), []);
    assert.equal(await phase(), 'gone');
  });

  test('every text can be read in every theme, touch targets are 44 px, nothing sticks out', async () => {
    const { THEMES, contrast } = await import('../../src/shared/themes.js');
    const hex = (rgb) => `#${rgb.match(/[\d.]+/g).slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
    for (const theme of Object.keys(THEMES)) {
      await open(`case=rulelong&theme=${theme}`);
      await until('ready');
      for (const step of ['offer', 'explain']) {
        if (step === 'explain') await explain();
        const colours = await p.evaluate(() => [...document.querySelectorAll('.rq-under :is(button, p, span, code, b)')].filter((e) => e.checkVisibility({ visibilityProperty: true }) && e.textContent).map((e) => { const back = getComputedStyle(e).backgroundColor; return [getComputedStyle(e).color, back === 'rgba(0, 0, 0, 0)' ? 'rgb(31, 31, 34)' : back]; }));
        assert.ok(colours.length > 3);
        for (const [ink, ground] of colours) assert.ok(contrast(hex(ink), hex(ground)) >= 4.5, `${theme} ${step} ${ink} on ${ground}`);
        for (const b of await p.locator('.rq-under button:visible').all()) assert.ok((await b.boundingBox()).height >= 44);
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.rq-under *')].filter((e) => e.scrollWidth > 340 || e.getBoundingClientRect().right > document.getElementById('hull').getBoundingClientRect().right).length), 0);
      }
      assert.deepEqual(p.errors, []);
    }
  });
});
