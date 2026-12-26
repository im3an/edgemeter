import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAnswers, firstAnswer, roughMoney, usageLine, windowsText, worthLine } from '../../src/renderer/panels/welcome.js';
import { makeWelcome } from './fixtures.js';

const plain = (s) => s.replace(/[\u00a0\u202f]/g, ' ');
const tool = { kind: 'codex', suggested: 50, hasLimits: false };
const provider = { kind: 'codex', enabled: true, budget: null, ringSource: 'budget' };

test('preselection: only on evidence, present settings first', () => {
  const pick = (t, p, o) => firstAnswer({ ...tool, ...t }, { ...provider, ...p }, o);
  assert.deepEqual(pick(), { choice: null, budget: 50, price: null });
  assert.equal(pick({ hasLimits: true }).choice, 'flat');
  assert.equal(pick({ kind: 'claude-code' }, {}, { limits: 'on' }).choice, 'flat');
  assert.equal(pick({ kind: 'claude-code' }, {}, { limits: 'broken' }).choice, 'flat');
  assert.equal(pick({}, {}, { limits: 'on' }).choice, null, 'the Claude connection says nothing about Codex');
  assert.deepEqual(pick({}, { budget: 100 }), { choice: 'pay', budget: 100, price: null }, 'a stored 1.0 budget');
  assert.deepEqual(pick({ hasLimits: true }, { budget: 80 }), { choice: 'pay', budget: 80, price: null });
  assert.deepEqual(pick({ hasLimits: true }, { budget: 100 }), { choice: 'flat', budget: 50, price: null }, 'the budget 1.0 made up loses against a reported limit');
  assert.deepEqual(pick({ hasLimits: true }, { budget: 100 }, { welcomed: true }), { choice: 'pay', budget: 100, price: null });
  assert.equal(pick({}, { ringSource: 'plan' }, { welcomed: true }).choice, 'flat');
  assert.equal(pick({ hasLimits: true }, {}, { welcomed: true }).choice, null, 'left open last time stays open');
  assert.equal(pick({ hasLimits: true }, { enabled: false }).choice, null, 'nothing is switched on by a guess');
  assert.deepEqual(pick({}, { plan: { name: 'Max', price: 90 } }, { welcomed: true }), { choice: 'flat', budget: 50, price: 90 });
  assert.deepEqual(firstAnswer({ ...tool, suggested: null }, undefined), { choice: null, budget: null, price: null });
});

test('Start: budget, ring and switch per tool', () => {
  const { settings } = makeWelcome('three');
  settings.providers.find((p) => p.id === 'openai-api').budget = 70;
  const before = structuredClone(settings);
  const out = applyAnswers(settings, new Map([['codex', { choice: 'pay', budget: 42.5 }], ['claude-code', { choice: 'flat', budget: 99 }]]), ['gemini-cli']);
  const get = (id) => { const { enabled, budget, ringSource } = out.providers.find((p) => p.id === id); return [enabled, budget, ringSource]; };
  assert.deepEqual(get('codex'), [true, 42.5, 'budget']);
  assert.deepEqual(get('claude-code'), [true, null, 'plan']);
  assert.equal(get('gemini-cli')[0], false);
  assert.deepEqual(get('openai-api'), [false, 70, 'budget'], 'other providers are left alone');
  assert.equal(out.welcomed, true);
  assert.deepEqual(settings, before, 'the settings passed in are not changed');
});

test('Start without an answer: on, no budget; a tool that was off stays off', () => {
  const { settings } = makeWelcome();
  settings.providers.find((p) => p.id === 'claude-code').enabled = false;
  const out = applyAnswers(settings, new Map([['codex', { choice: null, budget: 50 }], ['claude-code', { choice: null, budget: 450 }]]));
  assert.deepEqual(out.providers.slice(0, 2).map((p) => [p.id, p.enabled, p.budget]), [['codex', true, null], ['claude-code', false, null]]);
});

test('Start with nothing found keeps the tools on; numbers typed in by hand are never switched off', () => {
  const { settings } = makeWelcome('none');
  const all = ['codex', 'claude-code', 'gemini-cli'];
  assert.ok(applyAnswers(settings, new Map(), all).providers.slice(0, 3).every((p) => p.enabled));
  const one = new Map([['codex', { choice: null, budget: null }]]);
  assert.ok(applyAnswers({ ...settings, mode: 'manual' }, one, all).providers.slice(0, 3).every((p) => p.enabled));
  assert.equal(applyAnswers(settings, one, all).providers[1].enabled, false);
});

test('the usage line', () => {
  const line = (spent30, tokens30, choice = null, locale = 'en-US') => plain(usageLine({ spent30, tokens30 }, choice, 'EUR', locale));
  assert.equal(line(412.3, 1e6), '€412 in 30 days at API prices');
  assert.equal(line(412.3, 1e6, 'flat'), '€412 in 30 days at API prices, not what you pay');
  assert.equal(line(12480.7, 1e6, 'pay', 'de-DE'), '12.481 € in 30 days at API prices');
  assert.equal(line(null, 12.4e6), '12.4M tokens in 30 days. Their price is not known.');
  assert.equal(line(0, 0, 'flat'), 'Not used in the last 30 days.');
  assert.equal(line(null, 0), 'Not used in the last 30 days.');
  assert.equal(usageLine({}, null, 'EUR', 'en-US'), '', 'no figures, no claim');
});

test('what a flat plan costs: kept with its name, and gone with "Pay per use"', () => {
  const { settings } = makeWelcome('again');
  const plan = (answer) => applyAnswers(settings, new Map([['claude-code', answer]])).providers.find((p) => p.id === 'claude-code').plan;
  assert.deepEqual(plan({ choice: 'flat', budget: 450, price: 100 }), { name: 'Max', price: 100 });
  assert.equal(plan({ choice: 'flat', budget: 450, price: null }), null, 'optional');
  assert.equal(plan({ choice: 'pay', budget: 450, price: 100 }), null);
  assert.equal(worthLine({ spent30: 412.3, tokens30: 1 }, 'EUR', 'en-US'), 'Would be €412 at API prices');
  assert.equal(worthLine({ spent30: 0, tokens30: 0 }, 'EUR', 'en-US'), 'Not used in the last 30 days.');
});

test('money and limits stay short', () => {
  assert.equal(roughMoney(2.4, 'EUR', 'en-US'), '€2.40');
  assert.equal(roughMoney(1234567, 'EUR', 'en-US'), '€1.2M');
  assert.equal(windowsText([{ label: '5h', pct: 62.4 }, { label: 'Week', pct: 18 }, { label: 'Opus', pct: 3 }], 'en-US'), '5h 62% · Week 18%');
  assert.equal(windowsText(undefined, 'en-US'), '');
});
