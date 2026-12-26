import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { THEMES } from '../../src/shared/themes.js';
import { open, p, text, until, skip } from './panel-kit.mjs';

describe('request panel: looks', { skip }, () => {
  test('every text has a contrast of 4.5:1 in every theme, touch targets are 44 px', async () => {
    const all = [...['risky', 'web', 'hostile', 'codex', 'alert', 'huge', 'mcp', 'reason'].map((name) => [name, 'original']), ...Object.keys(THEMES).flatMap((theme) => ['colours', 'edit', 'marked', 'patch'].map((name) => [name, theme]))];
    await open('', { hasTouch: true });
    for (const [name, theme] of all) {
      await p.goto(p.url().replace(/\?.*|$/, `?case=${name}&theme=${theme}`));
      await p.waitForSelector('html[data-ready]');
      await until('ready');
      const poor = await p.evaluate(() => {
        const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const paint = (colors) => { for (const c of colors) { pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); } return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const lum = ([r, g, b]) => [r, g, b].map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
        const out = [];
        const walk = document.createTreeWalker(document.querySelector('.rq-dialog'), NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) {
          const el = walk.currentNode.parentElement;
          if (!walk.currentNode.data.trim() || !el.checkVisibility({ visibilityProperty: true }) || el.closest('.rq-sr, .rq-faint')) continue;
          // Backgrounds may be see-through and colours mixed: painted on top of each other, they are what one sees.
          const grounds = [];
          for (let e = el; e; e = e.parentElement) {
            const pill = e.matches('.rq-pill');
            grounds.unshift(getComputedStyle(pill ? e.querySelector('.rq-fill') : e).backgroundColor);
            if (pill) break;
          }
          const [a, b] = [lum(paint(['#000', ...grounds, getComputedStyle(el).color])), lum(paint(['#000', ...grounds]))].sort((x, y) => y - x);
          const ratio = (a + 0.05) / (b + 0.05);
          if (ratio < 4.5) out.push([el.className, walk.currentNode.data.slice(0, 20), ratio.toFixed(2)]);
        }
        return out;
      });
      assert.deepEqual(poor, [], `${name}, ${theme}`);
      for (const b of await p.locator('.rq-foot button:visible').all()) assert.ok((await b.boundingBox()).height >= 44);
    }
  });
});
