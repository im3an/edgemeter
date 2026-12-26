import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { answers, button, ids, open, p, phase, text, title, until, skip } from './panel-kit.mjs';

describe('request panel: after an answer', { skip }, () => {
  test('not delivered: says so, stays until read, and never comes back', async () => {
    for (const [result, says] of [['{ ok: false, message: "x\u200b" }', 'Not confirmed xZERO WIDTH'], ['"throw"', 'Not confirmed Have a look at the terminal.'], ['undefined', 'Not confirmed Have a look at the terminal.']]) {
      await open('case=codex');
      await until('ready');
      await p.evaluate(`t.result = ${result}`);
      await button('Allow').click();
      await until('failed');
      assert.equal((await p.locator('.rq-status').innerText()).replace(/\s+/g, ' '), says);
      await p.evaluate(() => t.set(t.list));
      await button('OK').click();
      assert.equal(await p.evaluate(() => t.empty), 1);
      await p.evaluate(() => t.set(t.list));
      assert.equal(await p.evaluate(() => t.answers.length), 1);
    }
  });

  test('3: "Allowed" and "Denied" only when that is confirmed; what main says is shown', async () => {
    const cases = [
      ['Deny', { ok: true, confirmed: false, message: 'Sent, but Claude Code did not confirm it. Have a look at the terminal.' }, 'Sent Sent, but Claude Code did not confirm it. Have a look at the terminal.'],
      ['Allow', { ok: true, confirmed: false, message: 'Sent. If Codex asks again in the terminal, it needs your answer there.' }, 'Sent If Codex asks again in the terminal, it needs your answer there.'],
      ['Allow', { ok: true, message: '' }, 'Sent Have a look at the terminal.'],
      ['Deny', { ok: true, confirmed: 'yes', message: 'Sent to Codex.' }, 'Sent Sent to Codex.'],
      ['Deny', { ok: false, confirmed: false, message: 'This was already allowed in the terminal.' }, 'Deny was not applied This was already allowed in the terminal.'],
      ['Allow', { ok: false, confirmed: true, message: 'This was already denied in the terminal.' }, 'Allow was not applied This was already denied in the terminal.'],
      ['Allow', { ok: false, message: 'This request is no longer open.' }, 'Allow was not applied This request is no longer open.'],
      ['Allow', { ok: false, message: 'Codex did not confirm your answer. Have a look at the terminal.' }, 'Not confirmed Codex did not confirm your answer. Have a look at the terminal.'],
    ];
    for (const [name, result, shown] of cases) {
      await open('case=short');
      await until('ready');
      await p.evaluate((r) => { t.result = r; }, result);
      await button(name).click();
      await until(result.ok ? 'sent' : 'failed');
      assert.equal((await p.locator('.rq-status').innerText()).replace(/\s+/g, ' '), shown);
      assert.equal(await p.locator('.rq-result').isVisible(), false);
      assert.match(await p.locator('.rq-foot').innerText(), /OK/);
      const [box, foot] = [await p.locator('.rq-status').boundingBox(), await p.locator('.rq-foot').boundingBox()];
      assert.ok(box.x >= foot.x + 19 && box.x + box.width <= foot.x + foot.width - 19);
      const covered = await p.evaluate(() => { const a = document.querySelector('.rq-status-text').getBoundingClientRect(); const b = document.querySelector('.rq-dismiss span').getBoundingClientRect(); return a.bottom > b.top; });
      assert.equal(covered, false, 'the text does not run into the button');
    }
    await open('case=short');
    await until('ready');
    await button('Deny').click();
    await until('done');
    assert.equal(await p.locator('.rq-result').innerText(), 'Denied');
    // Codex never confirms: that goes by itself. With Claude Code it stays.
    for (const [name, left] of [['codex', 1], ['short', 0]]) {
      await open(`case=${name}`);
      await until('ready');
      await p.evaluate(() => { t.result = { ok: true, confirmed: false, message: 'x' }; });
      await button('Allow').click();
      await until('sent');
      await p.waitForTimeout(6300);
      assert.equal(await p.evaluate(() => t.empty), left);
    }
  });

  const show = (id) => p.evaluate((i) => t.panel.show(i), id);
  test('show(id): the answer of another one is waited for and can be read, then it comes', async () => {
    const [ok, sent, no] = [{ ok: true, confirmed: true, message: '' }, { ok: true, confirmed: false, message: '' }, { ok: false, message: '' }];
    for (const [result, name, words] of [[ok, 'done', /Allowed/], [sent, 'sent', /Sent/], [no, 'failed', /Not confirmed/]]) for (const early of [true, false]) {
      await open('case=three');
      await p.evaluate((r) => { t.result = r; t.delay = 300; }, result);
      await until('ready');
      const [a, , c] = await ids();
      const wanted = await p.evaluate(() => t.list[2].title);
      await button('Allow').click();
      if (!early) await until(name);
      assert.equal(await show(c), true);
      assert.equal(await phase(), early ? 'sending' : name);
      assert.equal(await show(a), false, 'the one that was answered cannot come back');
      await until(name);
      assert.match(await p.locator('.rq-status').innerText(), words);
      await p.waitForTimeout(500);
      assert.equal(await phase(), name, 'not cut off');
      if (name !== 'done') await p.getByRole('button', { name: 'OK', exact: true }).last().click();
      await until('arming');
      assert.equal(await title(), wanted);
      assert.deepEqual(await answers(), [[a, 'allow']]);
    }
  });
});
