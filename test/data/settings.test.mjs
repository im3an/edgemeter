import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PROVIDERS, SECRET_KINDS, currencyForLocale, defaultSettings, normalizeSettings } from '../../src/shared/defaults.js';

test('the default settings', () => {
  const s = defaultSettings({ locale: 'de-DE' });
  assert.equal(s.currency, 'EUR');
  assert.deepEqual(s.providers.filter((p) => p.enabled).map((p) => p.kind), ['codex', 'claude-code', 'gemini-cli']);
  assert.deepEqual(s.providers.slice(0, 3).map((p) => p.color), ['#a78bfa', '#e8636f', '#4ff0b7']);
  assert.deepEqual(normalizeSettings(s), s);
  assert.equal(s.welcomed, false);
  assert.ok(s.providers.every((p) => p.budget === null), 'no invented budgets');
});

test('a file of 1.0 keeps its budgets and has not been welcomed', () => {
  const old = defaultSettings();
  delete old.welcomed;
  old.providers = old.providers.filter((p) => p.kind !== 'higgsfield').map((p, i) => ({ ...p, budget: i === 1 ? 250 : i === 2 ? null : 100 }));
  const s = normalizeSettings(JSON.parse(JSON.stringify(old)));
  assert.equal(s.welcomed, false);
  assert.deepEqual(s.providers.map((p) => p.budget), [...old.providers.map((p) => p.budget), null]);
  const added = s.providers.at(-1);
  assert.deepEqual([added.kind, added.enabled, added.options], ['higgsfield', false, {}], 'what is new is offered, switched off');
  assert.equal(normalizeSettings({ ...s, welcomed: true }).welcomed, true);
  for (const odd of [1, 'true', null, {}]) assert.equal(normalizeSettings({ ...s, welcomed: odd }).welcomed, false);
});

test('subscription, opener, click, recap, gestures', () => {
  const d = defaultSettings();
  assert.deepEqual([d.click, d.recap, d.gestures], ['open', 'off', true]);
  assert.ok(d.providers.every((p) => p.plan === null && p.open === null));
  const s = normalizeSettings({ ...d, click: 'pin', recap: 'weekly', gestures: false });
  assert.deepEqual([s.click, s.recap, s.gestures], ['pin', 'weekly', false]);
  const bad = normalizeSettings({ ...d, click: 'x', recap: true, gestures: 1 });
  assert.deepEqual([bad.click, bad.recap, bad.gestures], ['open', 'off', true]);

  const one = (change) => normalizeSettings({ providers: [{ kind: 'codex', ...change }] }).providers[0];
  assert.deepEqual(one({ plan: { name: ' Pro ', price: '100', x: 1 } }).plan, { name: 'Pro', price: 100 });
  assert.deepEqual(one({ plan: { price: 20 } }).plan, { name: '', price: 20 });
  for (const plan of [undefined, null, 'Pro', [], {}, { name: 'Pro' }, { price: 0 }, { price: -5 }, { price: NaN }]) assert.equal(one({ plan }).plan, null);

  for (const open of [{ type: 'app', target: '/Applications/Cläude App.app' }, { type: 'terminal', target: 'com.apple.Terminal' }, { type: 'url', target: 'https://claude.ai/' }]) {
    assert.deepEqual(one({ open: { ...open, more: 1 } }).open, open);
  }
  for (const open of [null, {}, { type: 'app' }, { type: 'app', target: ' ' }, { type: 'shell', target: 'x' }, { type: 'url', target: 'http://a.b' }, { type: 'url', target: 'https://u:p@a.b' },
    { type: 'url', target: 'file:///etc/passwd' }, { type: 'app', target: '-a Calculator' }, { type: 'app', target: 'a/b' }, { type: 'app', target: '/Applications/../x.app' }, { type: 'app', target: 'a\nb' }]) {
    assert.equal(one({ open }).open, null, JSON.stringify(open));
  }
});

test('place, notch, theme, code states and floating rings', () => {
  const d = defaultSettings();
  assert.deepEqual([d.place, d.notchWidth, d.codeStates, d.floating, d.theme], ['edge', null, true, [], { name: 'original', accent: null, code: true }]);
  const of = (change) => normalizeSettings({ ...d, ...change });
  assert.equal(of({ place: 'notch' }).place, 'notch');
  assert.equal(of({ place: 'top' }).place, 'edge');
  for (const [given, want] of [[200, 200], ['190.4', 190], [10, 80], [9999, 400], [0, null], [-5, null], [null, null], ['x', null], [NaN, null], [{}, null]]) {
    assert.equal(of({ notchWidth: given }).notchWidth, want, String(given));
  }
  assert.equal(of({ codeStates: false }).codeStates, false);
  assert.deepEqual(of({ theme: { name: 'neon', accent: '#ABCDEF', code: false, x: 1 } }).theme, { name: 'neon', accent: '#abcdef', code: false });
  assert.deepEqual(of({ theme: 'neon' }).theme, d.theme);
  const floating = [
    { id: 'codex', x: 100.4, y: '-20', displayId: 7, more: 1 }, { id: 'codex', x: 1, y: 1 }, // twice
    { id: 'openrouter', x: 1, y: 1 }, { id: 'nobody', x: 1, y: 1 }, // switched off, unknown
    { id: 'claude-code', x: NaN, y: 1 }, null, 5,
  ];
  assert.deepEqual(of({ floating }).floating, [{ id: 'codex', x: 100, y: -20, displayId: 7 }]);
  assert.deepEqual(of({ floating: {} }).floating, []);
});

test('currency from locale', () => {
  assert.equal(currencyForLocale('en-US'), 'USD');
  assert.equal(currencyForLocale('de_CH'), 'CHF');
  assert.equal(currencyForLocale('zh-Hant-HK'), 'HKD');
  assert.equal(currencyForLocale('de'), 'EUR');
  assert.equal(currencyForLocale(undefined), 'EUR');
});

test('garbage becomes valid settings', () => {
  const trap = { get providers() { throw new Error('no'); } };
  for (const bad of [null, undefined, 0, '', 'x', '{', [], [1], true, () => {}, Symbol('x'), new Date(), NaN, trap]) {
    assert.deepEqual(normalizeSettings(bad), defaultSettings());
  }
  const s = normalizeSettings({
    mode: 'nope', period: 5, currency: 'euro', fxOverride: -3, edge: 'top', offsetY: 9, warnAt: 'abc', hotkey: 7, collapse: 'no',
    providers: [null, 3, { kind: 'x' }, { kind: 'codex', budget: -5, color: 'red', name: '', manual: null, options: [], icon: {} },
      { kind: 'codex', id: 'codex', budget: Infinity }, { kind: 'feed', id: '__proto__', options: { source: ' https://a ', x: { y: 1 }, __proto__: { z: 1 } }, manual: { spent: '12.5', tokens: -4 } }],
    rates: { m: { input: '3', output: 'x', cacheRead: -1 }, n: 4, o: {}, constructor: { input: 1 } },
  });
  assert.equal(s.mode, 'live');
  assert.equal(s.offsetY, 1);
  assert.equal(s.warnAt, 80);
  assert.equal(s.currency, 'EUR');
  assert.equal(s.fxOverride, null);
  const [a, b, c] = s.providers;
  assert.deepEqual([a.id, b.id, c.id], ['codex', 'codex-2', 'feed']);
  assert.equal(a.budget, null);
  assert.equal(a.color, '#a78bfa');
  assert.equal(b.budget, null); // not a number: none, rather than a guess
  assert.deepEqual(c.options, { source: 'https://a' });
  assert.deepEqual(c.manual, { spent: 12.5, tokens: 0 });
  assert.deepEqual(s.rates, { m: { input: 3, cacheRead: 0 } });
  assert.deepEqual(normalizeSettings(s), s);
});

test('extra providers survive, ids are unique, missing built-ins are offered switched off', () => {
  const s = normalizeSettings({ providers: [{ kind: 'feed', id: 'my.feed' }, { kind: 'feed', id: 'my.feed' }, { kind: 'claude-code', id: 'cc', enabled: true }] });
  assert.deepEqual(s.providers.slice(0, 3).map((p) => p.id), ['my.feed', 'my.feed-2', 'cc']);
  assert.ok(s.providers.slice(3).every((p) => !p.enabled && p.kind !== 'feed' && p.kind !== 'claude-code'));
  assert.equal(new Set(s.providers.map((p) => p.id)).size, s.providers.length);
  assert.ok(normalizeSettings({ providers: Array(999).fill({ kind: 'feed' }) }).providers.length <= MAX_PROVIDERS + 7);
});

test('projects are off until they are switched on; the board has no keys', () => {
  assert.deepEqual([normalizeSettings({}).projects, normalizeSettings({}).boardHotkey], [false, '']);
  assert.deepEqual([true, 1, 'true', null].map((projects) => normalizeSettings({ projects }).projects), [true, false, false, false]);
  assert.deepEqual(['Ctrl+B', 'Ctrl+é', 5].map((boardHotkey) => normalizeSettings({ boardHotkey }).boardHotkey), ['Ctrl+B', '', '']);
});

test('Higgsfield counts credits, not money; quick prompt', () => {
  const higgsfield = (changes) => normalizeSettings({ providers: [{ kind: 'higgsfield', ...changes }] }).providers[0];
  const p = higgsfield({ enabled: true, budget: 50, plan: { name: 'Ultra', price: 99 }, options: { credits: '3000', other: 'x' } });
  assert.deepEqual([p.enabled, p.budget, p.plan, p.options, p.color, p.icon], [true, null, null, { credits: 3000, other: 'x' }, '#d4f24a', 'higgsfield']);
  for (const credits of [0, -5, 'lots', null, true, Infinity]) assert.deepEqual(higgsfield({ options: { credits } }).options, {});
  assert.ok(!SECRET_KINDS.includes('higgsfield'));

  const s = normalizeSettings({});
  assert.deepEqual([s.promptHotkey, s.promptTool], ['Alt+Command+K', 'claude-code']);
  assert.deepEqual(['', 'Ctrl+J', 'Ctrl+é', 5].map((promptHotkey) => normalizeSettings({ promptHotkey }).promptHotkey), ['', 'Ctrl+J', 'Alt+Command+K', 'Alt+Command+K']);
  assert.deepEqual(['codex', 'higgsfield', '__proto__', null].map((promptTool) => normalizeSettings({ promptTool }).promptTool), ['codex', 'claude-code', 'claude-code', 'claude-code']);
});
