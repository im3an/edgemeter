import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { active, answers, button, ids, open, p, phase, text, title, until, skip } from './panel-kit.mjs';

describe('request panel', { skip }, () => {
  test('deaf for 600 ms, and a press that began before does not count', async () => {
    await open();
    const ms = await p.evaluate(() => new Promise((resolve) => {
      const allow = document.querySelector('[data-answer=allow]');
      const from = performance.now();
      t.set(t.cases.short());
      const go = () => { allow.click(); if (t.answers.length) resolve(performance.now() - from); else setTimeout(go, 5); };
      go();
    }));
    assert.ok(ms >= 595, `answered after ${ms} ms`);

    await open('case=short');
    assert.equal(await button('Allow').getAttribute('aria-disabled'), 'true');
    await button('Allow').hover();
    await p.mouse.down();
    await until('ready');
    await p.mouse.up();
    await p.waitForTimeout(60);
    assert.deepEqual(await answers(), []);
    await button('Allow').click();
    assert.equal((await answers()).length, 1);
  });

  test('counts from when it can be seen, and again after it was away', async () => {
    await open();
    await p.evaluate(() => { document.getElementById('hull').style.visibility = 'hidden'; t.set(t.cases.short()); });
    await p.waitForTimeout(900);
    assert.equal(await phase(), 'waiting');
    await p.evaluate(() => { document.getElementById('hull').style.visibility = ''; });
    await until('ready');
    await p.evaluate(() => { t.panel.close(); });
    assert.equal(await phase(), 'waiting');
    await p.evaluate(() => { t.panel.open(); });
    assert.equal(await phase(), 'waiting', 'until it has been painted');
    await until('arming');
    await until('ready');
  });

  test('one answer only, however often it is pressed', async () => {
    await open('case=short');
    await until('ready');
    const [id] = await ids();
    await p.evaluate(() => { for (const b of document.querySelectorAll('.rq-foot button')) { b.click(); b.click(); } });
    await p.waitForTimeout(100);
    assert.deepEqual(await answers(), [[id, 'deny']]);
    assert.match(await p.locator('.rq-status').innerText(), /Denied/);
    await p.waitForFunction(() => t.empty === 1);
    await p.waitForTimeout(1300);
    assert.equal(await p.locator('.rq-page').count(), 0, 'nothing of it stays in the page');
    assert.deepEqual(p.errors, []);
  });

  test('never takes the focus; Enter elsewhere does nothing', async () => {
    await open('case=three');
    await until('ready');
    assert.equal(await active(), 'elsewhere');
    await p.keyboard.press('Enter');
    await p.keyboard.press('Escape');
    assert.deepEqual([await answers(), await p.evaluate(() => t.back)], [[], 0]);
    await button('Allow').evaluate((b) => b.click());
    await p.waitForTimeout(1000);
    assert.equal(await active(), 'elsewhere', 'nor with the next request');
  });

  test('keyboard: focus lands on no button, Esc keeps the request, the next one starts at its title', async () => {
    await open('case=three');
    await until('ready');
    await p.evaluate(() => t.panel.focus());
    assert.equal(await active(), 'rq-title');
    await p.keyboard.press('Enter');
    assert.deepEqual(await answers(), []);
    await p.keyboard.press('Escape');
    assert.deepEqual([await p.evaluate(() => t.back), (await ids()).length, await phase()], [1, 3, 'ready']);
    await p.evaluate(() => t.panel.focus());
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement.dataset.answer), 'allow');
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => document.querySelector('.rq-place').textContent === '2 of 3');
    assert.equal(await active(), 'rq-title');
    await until('ready');
    await p.keyboard.press('Enter');
    assert.equal((await answers()).length, 1);
  });

  test('oldest first; a newcomer moves nothing, even an older one', async () => {
    await open();
    await p.evaluate(() => { const [a, b] = t.cases.three(); t.set([b, a]); });
    await until('ready');
    assert.match(await text(), /npm test/);
    const look = () => p.evaluate(() => [document.querySelector('.rq-page'), ...document.querySelectorAll('.rq-title, [data-answer=allow]')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
    const before = await look();
    await p.evaluate(() => { window.node = document.querySelector('.rq-page'); t.set([...t.list, { ...t.cases.huge()[0], since: 1 }]); });
    assert.deepEqual(await look(), before);
    assert.deepEqual([await phase(), await p.evaluate(() => window.node.isConnected), await p.locator('.rq-place').innerText()], ['ready', true, '1 of 3']);
  });

  test('a computer that was busy: a press made before the panel was painted does not count, and what scrolls says so', async () => {
    await open();
    await p.evaluate(() => t.set(t.cases.short()));
    const box = await button('Allow').boundingBox();
    await p.reload();
    await p.waitForSelector('html[data-ready]');
    await p.mouse.move(box.x + 20, box.y + 20);
    await p.evaluate(() => { setTimeout(() => { t.set(t.cases.short()); const end = performance.now() + 1200; while (performance.now() < end); }, 30); });
    await p.waitForTimeout(100);
    await p.mouse.down();
    await p.mouse.up();
    await p.waitForTimeout(300);
    assert.deepEqual(await answers(), []);
    await p.reload();
    await p.waitForSelector('html[data-ready]');
    await p.evaluate(() => { const hull = document.getElementById('hull'); hull.style.display = 'none'; t.set(t.cases.huge()); setTimeout(() => { hull.style.display = ''; }, 100); });
    await until('ready');
    assert.equal(await p.locator('.rq-box-foot').first().isVisible(), true);
  });

  test('withdrawn, or out of time: buttons are dead at once, then it goes', async () => {
    await open('case=short');
    await until('ready');
    await p.evaluate(() => { t.set([]); document.querySelector('[data-answer=allow]').click(); });
    assert.match(await p.locator('.rq-status').innerText(), /No longer waiting/);
    assert.deepEqual(await answers(), []);
    await p.waitForFunction(() => t.empty === 1);
    await p.evaluate(() => { const [r] = t.cases.codex(); t.set([{ ...r, expiresAt: Date.now() + 1200 }]); });
    assert.match(await p.locator('.rq-time').innerText(), /^Goes back to the terminal in 0:0[12]$/);
    assert.equal(await p.locator('.rq-time').getAttribute('aria-hidden'), 'true');
    await until('gone');
    assert.match(await p.locator('.rq-status').innerText(), /Back in the terminal/);
    assert.deepEqual(await answers(), []);
  });

  test('a reminder has one button and decides nothing', async () => {
    await open('case=alert');
    await until('ready');
    assert.deepEqual(await p.locator('.rq-foot button:visible').allInnerTexts(), ['OK']);
    assert.match(await p.locator('#root').innerText(), /Waiting for you in the terminal/);
    await button('OK').click();
    await p.waitForFunction(() => t.empty === 1);
    assert.equal((await answers())[0][1], 'terminal');
  });

  test('a reason stands above the way to the terminal, is read out, and there is no Allow', async () => {
    await open('case=reason');
    await until('ready');
    const why = p.locator('.rq-why');
    assert.equal(await why.innerText(), 'Contains a number EdgeMeter cannot show exactly.');
    assert.equal(await why.evaluate((el) => getComputedStyle(el).color), 'rgb(255, 196, 107)');
    assert.equal(await button('Allow').count() + await button('Deny').count(), 0);
    assert.ok((await text()).includes('0.1000000000000000055'));
    assert.equal((await text()).includes('cannot show exactly'), false);
    const [a, b, foot] = [await why.boundingBox(), await button('OK').boundingBox(), await p.locator('.rq-foot').boundingBox()];
    assert.ok(a.y >= foot.y && a.y + a.height <= b.y);
    await p.waitForFunction(() => document.querySelector('[role=alert]').textContent.includes('Contains a number EdgeMeter cannot show exactly. Waiting in the terminal.'));
    await button('OK').click();
    assert.deepEqual((await answers()).map((x) => x[1]), ['terminal']);
    await p.waitForFunction(() => t.empty === 1);
    await p.evaluate(() => t.set(t.cases.short()));
    assert.equal(await why.isVisible(), false);
  });

  test('Answer in terminal', async () => {
    await open('case=short');
    await until('ready');
    await button('Answer in terminal').click();
    await p.waitForFunction(() => t.empty === 1);
    assert.equal((await answers())[0][1], 'terminal');
  });
});
