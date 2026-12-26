// The orb: that its states differ, that it rests when nothing goes on, and that it never needs more than it has to.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright } from './browser.mjs';

const playwright = await loadPlaywright();
const chromium = playwright?.chromium;
const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');

async function open(browser, base, { reduced = false, webgl = true } = {}) {
  const page = await browser.newPage({ viewport: { width: 600, height: 400 }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (!webgl) await page.addInitScript(() => { const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function get(kind, ...rest) { return kind === 'webgl' ? null : real.call(this, kind, ...rest); }; });
  await page.goto(base);
  await page.evaluate(async () => {
    window.o = await import('/renderer/parts/orb.js');
    window.put = (state, more = {}) => { const node = o.createOrb({ size: 40, color: '#6cb6ff', key: 'k', state, ...more }); document.body.replaceChildren(node); return node; };
    window.data = (node) => { const c = document.createElement('canvas'); c.width = c.height = node.width; const x = c.getContext('2d'); x.drawImage(node, 0, 0); return [...x.getImageData(0, 0, c.width, c.height).data]; };
    window.sum = (node) => { const d = data(node); const out = [0, 0, 0]; for (let i = 0; i < d.length; i += 4) for (const c of [0, 1, 2]) out[c] += d[i + c]; return out; };
    window.differ = (a, b) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length;
    window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  });
  return { page, errors };
}

test('the orb', { skip: playwright ? false : 'playwright is not installed' }, async (t) => {
  const server = http.createServer(async (req, res) => {
    if (req.url === '/') { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><body style="margin:0;background:#000">'); return; }
    try { res.setHeader('content-type', 'text/javascript'); res.end(await readFile(path.join(src, path.normalize(req.url)))); } catch { res.statusCode = 404; res.end(); }
  }).listen(0);
  await new Promise((r) => { server.once('listening', r); });
  const base = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); server.close(); });
  const { page, errors } = await open(browser, base);

  await t.test('every state looks different, and the light inside has its colour', async () => {
    const seen = await page.evaluate(async () => {
      const out = {};
      for (const state of Object.keys(o.ORB_STATES)) { const n = put(state, { key: `x${state}`, seed: 'same' }); out[state] = { sum: sum(n), data: data(n) }; }
      const names = Object.keys(out);
      const near = names.flatMap((a, i) => names.slice(i + 1).map((b) => [a, b, differ(out[a].data, out[b].data)]));
      return { sums: Object.fromEntries(names.map((n) => [n, out[n].sum])), near };
    });
    for (const [a, b, by] of seen.near) assert.ok(by > 1.5, `${a} and ${b}: ${by}`);
    const { idle, loading, waiting, done, error } = seen.sums;
    assert.ok(loading[2] > idle[2] * 1.3, 'loading is brighter than quiet');
    assert.ok(waiting[0] > waiting[2] * 1.5, `amber: ${waiting}`);
    assert.ok(done[1] > done[0] * 1.4 && done[1] > done[2] * 1.2, `green: ${done}`);
    assert.ok(error[0] > error[1] * 1.2 && error[0] > error[2] * 1.2, `red: ${error}`);
  });

  await t.test('done, error and quiet settle and ask for nothing more; working goes on', async () => {
    for (const state of ['done', 'error', 'idle']) {
      const [running, a, b] = await page.evaluate(async (s) => { put('working', { key: s }); await sleep(120); const n = put(s, { key: s }); await sleep(1100); const first = data(n); await sleep(200); return [o.orbsRunning(), first.join(), data(n).join()]; }, state);
      assert.equal(running, false, state);
      assert.equal(a, b);
    }
    const moved = await page.evaluate(async () => { const n = put('working'); await sleep(300); const a = data(n); await sleep(400); return [o.orbsRunning(), differ(a, data(n))]; });
    assert.equal(moved[0], true);
    assert.ok(moved[1] > 0.3, String(moved[1]));
  });

  await t.test('hidden, scrolled away or removed it stops, and goes on when it is back', async () => {
    for (const [hide, show] of [['document.body.style.visibility = "hidden"', 'document.body.style.visibility = ""'], ['document.querySelector("canvas").style.translate = "0 900px"', 'document.querySelector("canvas").style.translate = ""'],
      ['window.kept = document.querySelector("canvas"); kept.remove()', 'document.body.append(kept)']]) {
      const got = await page.evaluate(async ([away, back]) => {
        put('loading'); await sleep(200);
        const before = o.orbsRunning();
        (0, eval)(away); await sleep(2600);
        const gone = o.orbsRunning();
        (0, eval)(back); o.wakeOrbs(document.body); await sleep(300);
        return [before, gone, o.orbsRunning()];
      }, [hide, show]);
      assert.deepEqual(got, [true, false, true], hide);
    }
  });

  await t.test('made anew it goes on where it was, and another project looks different', async () => {
    const [same, other] = await page.evaluate(async () => {
      const n = put('working', { key: 'one' }); await sleep(500);
      const a = data(n);
      const again = data(put('working', { key: 'one' }));
      return [differ(a, again), differ(a, data(put('working', { key: 'two' })))];
    });
    assert.ok(same < 2.5, `jumped by ${same}`);
    assert.ok(other > same, `${other} against ${same}`);
  });

  await t.test('forty at once cost only what moves', async () => {
    const running = await page.evaluate(async () => {
      document.body.replaceChildren(...Array.from({ length: 40 }, (_, i) => o.createOrb({ size: 24, color: '#4ff0b7', key: `many${i}` })));
      await sleep(900);
      return o.orbsRunning();
    });
    assert.equal(running, false);
  });
  assert.deepEqual(errors, []);

  await t.test('with reduced motion it stands still, in every state', async () => {
    const calm = await open(browser, base, { reduced: true });
    const got = await calm.page.evaluate(async () => { const n = put('loading'); const a = data(n).join(); await sleep(500); return [o.orbsRunning(), a === data(n).join(), sum(n)[2] > 0]; });
    assert.deepEqual(got, [false, true, true]);
    assert.deepEqual(calm.errors, []);
  });

  await t.test('without a graphics chip it is a plain ball in the right colour', async () => {
    const plain = await open(browser, base, { webgl: false });
    const got = await plain.page.evaluate(() => [sum(put('idle')), sum(put('error', { key: 'e' }))]);
    assert.ok(got[0][2] > got[0][0]);
    assert.ok(got[1][0] > got[1][2]);
    assert.deepEqual(plain.errors, []);
  });
});

test('orb: one state fades into the next without passing through white', async () => {
  globalThis.window ??= { matchMedia: () => ({ matches: false }) };
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(path.join(src, 'renderer/parts/orb.js'), 'utf8');
  const code = text.slice(text.indexOf('export const ORB_STATES'), text.indexOf('/* ------------------------------------------------------------------ the shared surface'));
  const { blend, targetOf } = await import(`data:text/javascript,${encodeURIComponent(`${code}\nexport { targetOf };`)}`);
  const half = blend(targetOf('error'), targetOf('working'), 0.5);
  assert.deepEqual(half.tint, targetOf('error').tint);
  assert.ok(half.share > 0 && half.share < 1);
  assert.equal(blend(targetOf('error'), targetOf('working'), 1).share, 0);
});
