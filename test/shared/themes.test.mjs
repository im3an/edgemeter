import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROVIDER_PRESETS } from '../../src/shared/defaults.js';
import { STOCK, THEMES, contrast, normalizeTheme, shade, themeVars, themed } from '../../src/shared/themes.js';

test('every tool starts with a stock colour, and every theme replaces all of them', () => {
  for (const p of Object.values(PROVIDER_PRESETS)) assert.ok(STOCK.includes(p.color), p.name);
  for (const [id, t] of Object.entries(THEMES)) {
    assert.equal(t.colors.length, STOCK.length, id);
    assert.equal(new Set(t.colors).size, STOCK.length, `${id}: two tools would look the same`);
  }
});

test('every colour can be read where it is used', () => {
  for (const [id, t] of Object.entries(THEMES)) {
    for (const c of t.colors) assert.ok(contrast(c, '#000000') >= 4.5, `${id} ${c}`);
    for (const c of [t.accent, t.allow, t.deny]) assert.ok(contrast(c, '#000000') >= 4.5, `${id} ${c}`);
    assert.ok(contrast('#ffffff', shade(t.allow, 0.17)) >= 7 && contrast('#ffffff', shade(t.deny, 0.17)) >= 7, id);
    for (const [part, c] of Object.entries(t.code)) {
      for (const back of ['#141416', shade(t.allow, 0.17), shade(t.deny, 0.17)]) assert.ok(contrast(c, back) >= 4.5, `${id} ${part} on ${back}: ${contrast(c, back).toFixed(2)}`);
    }
  }
});

test('Allow and Deny belong to their theme and carry the same weight', () => {
  const pairs = Object.entries(THEMES).map(([id, t]) => {
    const [a, d] = [shade(t.allow, 0.17), shade(t.deny, 0.17)].map((c) => contrast('#ffffff', c));
    assert.ok(Math.max(a, d) / Math.min(a, d) < 1.25, `${id}: one of the buttons is louder`);
    return `${t.allow} ${t.deny}`;
  });
  assert.equal(new Set(pairs).size, pairs.length);
});

test('own colours and own accents are respected, nonsense is not', () => {
  assert.equal(themed('#123456', { name: 'neon' }), '#123456');
  assert.equal(themed('#E8636F', { name: 'neon' }), '#ff4f8b');
  assert.equal(themed('#e8636f', undefined), '#e8636f');
  assert.equal(themeVars({ accent: '#abcdef' })['--accent'], '#abcdef');
  assert.ok(contrast(themeVars({ accent: '#000010' })['--accent'], '#000000') >= 4.5);
  assert.deepEqual(normalizeTheme({ name: '__proto__', accent: 'red;}', code: 0 }), { name: 'original', accent: null, code: true });
  assert.deepEqual(normalizeTheme(null), { name: 'original', accent: null, code: true });
  assert.equal(themeVars({ code: false })['--code-string'], '#ffffff');
});
