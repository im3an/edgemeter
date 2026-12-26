import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceleratorFromEvent, costNotes, explain, formatHotkey, formatInput, formatMoney, formatPercent, formatTokens, isEqual, moveItem, parseNumber, rebase,
  sourceProblem,
} from '../../src/renderer/panels/settings.js';
import { defaultSettings, normalizeSettings } from '../../src/shared/defaults.js';
import { makeState } from './fixtures.js';

const plain = (s) => s.replace(/[\u00a0\u202f]/g, ' ');

test('numbers: comma and point both work, in every locale', () => {
  for (const locale of ['de-DE', 'en-US', 'fr-FR', 'de-CH']) {
    for (const [text, value] of [
      ['2,50', 2.5], ['2.50', 2.5], ['2.5', 2.5], [' 3 ', 3], ['0,125', 0.125], ['0.125', 0.125], ['.5', 0.5], [',5', 0.5], ['2,', 2],
      ['1.234,56', 1234.56], ['1,234.56', 1234.56], ['1.234.567', 1234567], ['1,234,567', 1234567], ['12,34,567', 1234567], ['1 234,5', 1234.5], ["1'234.50", 1234.5],
      ['€ 12,30', 12.3], ['12.30 €', 12.3], ['80 %', 80], ['EUR 5', 5], ['5 USD', 5], ['-4', -4], ['12345', 12345],
    ]) assert.equal(parseNumber(text, { locale }), value, `${text} in ${locale}`);
  }
});

test('numbers: the one ambiguous form follows the locale, and rates never group', () => {
  assert.equal(parseNumber('1.250', { locale: 'de-DE' }), 1250);
  assert.equal(parseNumber('1.250', { locale: 'en-US' }), 1.25);
  assert.equal(parseNumber('1,250', { locale: 'en-US' }), 1250);
  assert.equal(parseNumber('1,250', { locale: 'de-DE' }), 1.25);
  assert.equal(parseNumber('1.250', { locale: 'de-DE', grouping: false }), 1.25);
});

test('numbers: blank is null, nonsense is NaN', () => {
  assert.equal(parseNumber(''), null);
  assert.equal(parseNumber('   '), null);
  for (const t of ['abc', '1,2,3', '1.2.3', '1,23.4,5', '1,23,45', '1e5', '--1', '.', '2x', '1.2M', 'Infinity', '0x10']) assert.ok(Number.isNaN(parseNumber(t)), t);
  assert.equal(parseNumber('1.2M', { suffix: true }), 1.2e6);
  assert.equal(parseNumber('300k', { suffix: true }), 3e5);
  assert.equal(parseNumber('1,2 b', { suffix: true }), 1.2e9);
});

test('numbers: what an input shows is read back unchanged', () => {
  for (const locale of ['de-DE', 'en-US', 'fr-FR', 'ar-EG', 'hi-IN']) {
    for (const v of [0, 0.1, 2.5, 3.33, 100, 1250, 1234.5, 99999.99]) assert.equal(parseNumber(formatInput(v, { locale }), { locale }), v, `${v} in ${locale}`);
    for (const v of [1000, 1200000, 1234]) {
      assert.equal(parseNumber(formatInput(v, { locale, decimals: 0, grouping: true }), { locale, suffix: true }), v, `${v} tokens in ${locale}`);
    }
    for (const v of [0.075, 1.125, 0.000125]) assert.equal(parseNumber(formatInput(v, { locale, decimals: 6 }), { locale, grouping: false }), v);
  }
  assert.equal(formatInput(null), '');
  assert.equal(formatInput(2.5, { locale: 'de-DE' }), '2,50');
});

test('formatting stays short for large and tiny figures', () => {
  assert.equal(plain(formatMoney(2.44, 'EUR', 'de-DE')), '2,44 €');
  assert.equal(formatMoney(2.44, 'EUR', 'en-US'), '€2.44');
  assert.equal(formatMoney(0.004, 'EUR', 'en-US'), '<€0.01');
  assert.equal(plain(formatMoney(12842.5, 'EUR', 'de-DE')), '12,8K €');
  assert.equal(formatMoney(-11842.5, 'EUR', 'en-US'), '-€11.8K');
  assert.equal(formatMoney(999999, 'EUR', 'en-US'), '€1M');
  assert.equal(formatMoney(null, 'EUR', 'en-US'), '–');
  assert.equal(formatTokens(999, 'en-US'), '999');
  assert.equal(formatTokens(999700, 'en-US'), '1M');
  assert.equal(formatTokens(3120000, 'de-DE'), '3,1M');
  assert.equal(formatPercent(0.4, 'en-US'), '<1%');
  assert.equal(formatPercent(1284, 'en-US'), '>999%');
  assert.equal(formatPercent(0, 'en-US'), '0%');
});

test('reorder', () => {
  assert.deepEqual(moveItem([1, 2, 3], 0, 2), [2, 3, 1]);
  assert.deepEqual(moveItem([1, 2, 3], 2, 0), [3, 1, 2]);
  assert.deepEqual(moveItem([1, 2, 3], 1, 9), [1, 3, 2]);
  assert.deepEqual(moveItem([1, 2, 3], 7, 0), [1, 2, 3]);
});

test('equality ignores key order and sees nested changes', () => {
  assert.ok(isEqual({ a: 1, b: [{ c: null }] }, { b: [{ c: null }], a: 1 }));
  assert.ok(!isEqual({ a: { b: 1 } }, { a: { b: 2 } }));
  assert.ok(!isEqual({ a: undefined }, { b: undefined }));
  assert.ok(!isEqual([], {}));
});

test('rebase keeps edits and takes everything else from outside', () => {
  const base = defaultSettings({ locale: 'de-DE' });
  const draft = structuredClone(base);
  draft.period = '7d';
  draft.providers[0].budget = 40;
  const incoming = { ...structuredClone(base), offsetY: 0.8, period: 'month' };
  const out = rebase(base, draft, incoming);
  assert.equal(out.period, '7d');
  assert.equal(out.providers[0].budget, 40);
  assert.equal(out.offsetY, 0.8);
});

const key = (code, mods = '') => ({ code, ctrlKey: mods.includes('c'), altKey: mods.includes('a'), shiftKey: mods.includes('s'), metaKey: mods.includes('m') });

test('shortcut recorder: key combinations become Electron accelerators', () => {
  for (const [code, mods, want] of [
    ['KeyE', 'am', 'Alt+Command+E'], ['Digit5', 'cs', 'Control+Shift+5'], ['Space', 'a', 'Alt+Space'], ['F6', '', 'F6'], ['F24', 's', 'Shift+F24'],
    ['ArrowUp', 'cam', 'Control+Alt+Command+Up'], ['Comma', 'am', 'Alt+Command+,'], ['Numpad3', 'c', 'Control+num3'], ['Enter', 'm', 'Command+Return'],
  ]) assert.equal(acceleratorFromEvent(key(code, mods)).accelerator, want);
  assert.equal(acceleratorFromEvent(key('KeyE', 'm'), 'linux').accelerator, 'Super+E');
});

test('shortcut recorder: refuses what would break typing or macOS', () => {
  for (const [code, mods] of [['KeyE', ''], ['KeyE', 's'], ['KeyC', 'm'], ['KeyQ', 'm'], ['Space', 'm'], ['F25', 'm'], ['AudioVolumeUp', 'm']]) {
    const got = acceleratorFromEvent(key(code, mods));
    assert.ok(got.error && !got.accelerator, `${mods}+${code}`);
  }
  assert.equal(acceleratorFromEvent(key('AltLeft', 'am')).pending, '⌥⌘');
  assert.equal(acceleratorFromEvent(key('', '')).pending, '');
});

test('shortcut display', () => {
  assert.equal(formatHotkey('Alt+Command+E'), '⌥⌘E');
  assert.equal(formatHotkey('CommandOrControl+Shift+Up'), '⇧⌘↑');
  assert.equal(formatHotkey('Command+Y', { Y: 'Z' }), '⌘Z');
  assert.equal(formatHotkey(''), '');
});

test('feed address', () => {
  for (const ok of ['https://a.example/u.json', 'https://a.example/u?p={period}', '/Users/me/u.json', 'http://localhost:8080/u']) assert.equal(sourceProblem(ok), null, ok);
  for (const bad of ['', '/', 'http://a.example', 'file:///etc/passwd', 'usage.json', 'javascript:alert(1)']) assert.ok(sourceProblem(bad), bad);
});

test('the sentence tells the truth about the chosen combination', () => {
  const s = defaultSettings();
  for (const p of s.providers) p.budget = null;
  assert.equal(explain(s), 'Real usage from the logs on this Mac. No budget is set, so each ring only shows the money spent today.');
  s.providers[0].budget = 100;
  assert.match(explain(s), /Each ring shows the share of today’s budget used\. Without a budget it shows the amount\.$/);
  for (const p of s.providers) p.budget = 100;
  assert.equal(explain(s), 'Real usage from the logs on this Mac. Each ring shows the share of today’s budget used.');
  s.providers.find((p) => p.kind === 'openai-api').enabled = true;
  s.period = '7d';
  s.ringLabel = 'money';
  assert.match(explain(s), /logs on this Mac and your API accounts.*money spent in the last 7 days and the share of the 7-day budget/);
  s.providers[0].ringSource = 'plan';
  assert.match(explain(s), /budget or plan limit used/);
  s.mode = 'demo';
  assert.match(explain(s), /^Made-up sample numbers/);
  assert.doesNotMatch(explain(s), /plan limit/);
  s.providers.forEach((p) => { p.enabled = false; });
  assert.match(explain(s), /No provider is switched on/);
});

test('the cost note separates estimates from billed amounts', () => {
  const { snapshot } = makeState('big');
  const [first, second] = costNotes(snapshot, 'en-US').map(plain);
  assert.match(first, /Codex, Claude Code, and Gemini CLI: estimated from tokens at API prices of Dec 26, 2026\. OpenAI API and OpenRouter: as reported/);
  assert.match(first, /\$1 = 0\.8612 EUR \(ECB, Dec 24, 2026\)/);
  assert.doesNotMatch(first, /Anthropic API|Custom feed/);
  assert.match(second, /flat plan/);
  snapshot.items = snapshot.items.filter((i) => i.id === 'openai-api');
  assert.equal(costNotes(snapshot, 'en-US').length, 1);
  assert.deepEqual(costNotes({ ...snapshot, mode: 'demo' }, 'en-US'), ['Sample numbers, not your usage.']);
  assert.match(costNotes({ ...snapshot, fx: { rate: 0.9, source: 'fallback', asOf: '2026-12-01' } }, 'en-US')[0], /built-in rate/);
  assert.doesNotMatch(costNotes({ ...snapshot, currency: 'USD' }, 'en-US')[0], /\$1 =/);
});

test('fixtures are valid settings', () => {
  for (const f of ['live', 'big', 'manual', 'none']) { const { settings } = makeState(f); assert.deepEqual(normalizeSettings(settings), settings); }
});
