import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { answers, button, ids, open, p, phase, text, title, until, skip } from './panel-kit.mjs';

describe('request panel: from one request to the next', { skip }, () => {
  test('buttons keep their place from request to request, and wait again', async () => {
    await open('case=three');
    await until('ready');
    const at = async () => { const { x, y, width } = await button('Allow').boundingBox(); return [x, y, width]; };
    const first = await at();
    const { width: deny } = await button('Deny').boundingBox();
    assert.equal(deny, first[2]);
    await button('Allow').click();
    await until('arming');
    assert.match(await text(), /git status/);
    assert.match(await text(), /c3d4/, 'two sessions of one project are told apart');
    await button('Allow').evaluate((b) => b.click());
    assert.equal((await answers()).length, 1);
    await until('ready');
    assert.deepEqual(await at(), first);
    await button('Allow').click();
    await until('arming');
    assert.deepEqual([await title(), await at()], ['Change 2 lines in place.js', first]);
  });

  const at = async () => Promise.all(['Deny', 'Allow'].map(async (name) => { const { x, y, width, height } = await button(name).boundingBox(); return [x, y, width, height]; }));
  const show = (id) => p.evaluate((i) => t.panel.show(i), id);

  test('show(id): comes to the front, the buttons wait again in the same place, the other one stays unanswered', async () => {
    await open('case=three', { reducedMotion: 'no-preference' });
    await until('ready');
    const [a, b, c] = await ids();
    const [first, before] = [await title(), await at()];
    const ms = await p.evaluate((id) => new Promise((resolve) => {
      const allow = document.querySelector('[data-answer=allow]');
      const from = performance.now();
      t.panel.show(id);
      const go = () => { allow.click(); if (t.answers.length) resolve(performance.now() - from); else setTimeout(go, 5); };
      go();
    }), c);
    assert.ok(ms >= 595, `answered after ${ms} ms`);
    assert.deepEqual(await answers(), [[c, 'allow']]);
    await until('ready');
    assert.equal(await title(), first, 'then the oldest again');
    assert.deepEqual(await at(), before);
    assert.equal(await show(b), true);
    await until('ready');
    assert.deepEqual(await at(), before);
    await button('Deny').click();
    await until('ready');
    await button('Allow').click();
    await p.waitForFunction(() => t.empty === 1);
    assert.deepEqual(await answers(), [[c, 'allow'], [b, 'deny'], [a, 'allow']]);
  });

  test('show(id): a much longer one that came later does not move the buttons either; it scrolls', async () => {
    await open('case=short');
    await until('ready');
    const before = await at();
    await p.evaluate(() => t.set([...t.list, t.make({ id: 'long', since: Date.now(), detail: { command: Array.from({ length: 12 }, (_, i) => `echo ${i}`).join('\n') } })]));
    assert.equal(await show('long'), true);
    await until('ready');
    assert.deepEqual(await at(), before);
    assert.equal(await p.locator('.rq-cue').isVisible(), true, 'and says so');
    assert.match(await text(), /echo 11/);
  });

  test('show(id): unknown, ended or already open changes nothing', async () => {
    await open('case=three');
    await until('ready');
    const [a, b] = await ids();
    const state = () => p.evaluate(() => [t.list.length, document.querySelector('.rq-dialog').innerHTML]);
    const before = await state();
    for (const id of ['nope', '', null, undefined, '__proto__', {}]) assert.equal(await show(id), false);
    assert.equal(await show(a), true);
    assert.deepEqual(await state(), before);
    await button('Allow').click();
    await until('ready');
    // the list may still name it
    const used = await p.evaluate((id) => { t.panel.set([{ ...t.make(), id }, ...t.list]); const html = document.querySelector('.rq-dialog').innerHTML; return [t.panel.show(id), document.querySelector('.rq-dialog').innerHTML === html]; }, a);
    assert.deepEqual(used, [false, true]);
    await p.evaluate((id) => t.set(t.list.filter((r) => r.id !== id)), b);
    assert.equal(await show(b), false, 'withdrawn');
    await open();
    assert.equal(await show('id-1'), false, 'nothing is there');
    assert.equal(await phase(), 'empty');
  });

  test('a button held down while the request changes does not count for the next one', async () => {
    const ways = {
      shown: () => t.panel.show(t.list[2].id),
      withdrawn: () => t.set(t.list.slice(1)),
      'closed and opened': () => { t.panel.close(); t.panel.open(); },
    };
    for (const [name, way] of Object.entries(ways)) for (const key of [false, true]) {
      await open('case=three');
      await until('ready');
      if (key) await button('Allow').focus(); else await button('Allow').hover();
      await (key ? p.keyboard.down('Space') : p.mouse.down());
      await p.evaluate(way);
      if (name === 'withdrawn') await until('gone');
      await until('ready');
      await (key ? p.keyboard.up('Space') : p.mouse.up());
      await p.waitForTimeout(60);
      assert.deepEqual(await answers(), [], `${name}, ${key ? 'key' : 'mouse'}`);
      await button('Allow').click();
      assert.equal((await answers()).length, 1, 'a new press does');
    }
  });

  test('show(id): a press that was made before and only had to wait does not count', async () => {
    await open('case=three');
    await until('ready');
    const { x, y, width, height } = await button('Allow').boundingBox();
    const busy = p.evaluate(() => { const end = performance.now() + 900; while (performance.now() < end); t.panel.show(t.list[1].id); });
    await p.waitForTimeout(100);
    await Promise.all([busy, p.mouse.click(x + width / 2, y + height / 2)]);
    await until('ready');
    assert.deepEqual(await answers(), []);
  });

  test('show(id): opening with it never paints the oldest', async () => {
    for (const hidden of [false, true]) {
      await open('', { reducedMotion: 'no-preference' });
      const seen = await p.evaluate((hide) => new Promise((resolve) => {
        const hull = document.getElementById('hull');
        const out = new Set();
        const frame = () => { for (const e of document.querySelectorAll('.rq-page')) out.add(e.querySelector('.rq-title').textContent); };
        if (hide) { hull.style.visibility = 'hidden'; t.panel.close(); }
        const list = t.cases.three();
        t.set(list);
        const shown = t.panel.show(list[2].id);
        if (hide) { hull.style.visibility = ''; t.panel.open(); }
        frame();
        const until = performance.now() + 900;
        const go = () => { frame(); if (performance.now() < until) requestAnimationFrame(go); else resolve([shown, [...out], list[2].title, document.querySelector('.rq-sr[role=alert]').textContent.includes(list[2].title)]); };
        requestAnimationFrame(go);
      }), hidden);
      assert.deepEqual(seen, [true, [seen[2]], seen[2], true]);
      await until('ready');
    }
  });
});
