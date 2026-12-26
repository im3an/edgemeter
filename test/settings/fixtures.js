import { defaultSettings } from '../../src/shared/defaults.js';

const B = (model, title, input, output, cacheRead, cacheWrite, spent, priced = true) => ({ model, title, input, output, cacheRead, cacheWrite, spent, priced });
const R = (model, title, input, output, cacheRead, cacheWrite, known = true, overridden = false) => ({ model, title, input, output, cacheRead, cacheWrite, known, overridden });

function item(p, over) {
  const breakdown = over.breakdown ?? [];
  const sum = (f) => breakdown.reduce((n, b) => n + b[f], 0);
  const tokens = { input: sum('input'), output: sum('output'), cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite') };
  tokens.total = Object.values(tokens).reduce((a, b) => a + b, 0);
  return {
    id: p.id, kind: p.kind, name: p.name, icon: p.icon, color: p.color, title: p.name, status: 'ok', message: '', pct: null, spent: 0,
    budget: null, left: null, tokens, tokensLeft: null, estimated: true, forecast: null, history: [], windows: [], breakdown, ...over,
  };
}

export function makeState(fixture, { locale = 'en-US' } = {}) {
  const settings = { ...defaultSettings({ locale }), currency: 'EUR' };
  const by = (id) => settings.providers.find((p) => p.id === id);
  Object.assign(settings, { click: 'open', gestures: true, recap: 'off', theme: { name: 'original', accent: null, code: true } });
  for (const p of settings.providers) Object.assign(p, { plan: null, open: null });
  for (const p of settings.providers) p.budget = { codex: 100, 'claude-code': 100, 'gemini-cli': 50 }[p.kind] ?? null;
  const snapshot = {
    generatedAt: 1766700000000, mode: 'live', period: 'today', currency: 'EUR', fx: { rate: 0.8612, source: 'ecb', asOf: '2026-12-24' }, pricesAsOf: '2026-12-26',
    items: [
      item(by('codex'), { title: 'GPT-6.3 Astra', pct: 17.4, spent: 0.58, budget: 3.33, left: 2.75, windows: [{ label: '5h', pct: 42, resetsAt: null }, { label: 'Week', pct: 18, resetsAt: null }],
        breakdown: [B('gpt-6.3-astra', 'GPT-6.3 Astra', 182000, 21400, 940000, 0, 0.58)] }),
      item(by('claude-code'), { title: 'Claude Opus 5.6', status: 'warn', pct: 73.2, spent: 2.44, budget: 3.33, left: 0.89,
        breakdown: [B('claude-opus-5-6', 'Claude Opus 5.6', 8400, 41200, 3120000, 188000, 2.12), B('claude-haiku-5-5', 'Claude Haiku 5.5', 91000, 12100, 210000, 0, 0.32)] }),
      item(by('gemini-cli'), { status: 'empty', message: 'No Gemini CLI usage today.', pct: 0, spent: 0, budget: 1.67, left: 1.67 }),
    ],
    totals: { spent: 3.02, budget: 8.33, left: 5.31, pct: 36.3, tokens: 4814100 },
    rates: [
      R('gpt-6.3-astra', 'GPT-6.3 Astra', 1.25, 10, 0.125, null), R('claude-opus-5-6', 'Claude Opus 5.6', 5, 25, 0.5, 6.25), R('claude-haiku-5-5', 'Claude Haiku 5.5', 1, 5, 0.1, 1.25),
    ],
  };
  const state = {
    settings, snapshot, secrets: { 'openai-api': true }, platform: 'darwin', version: '1.0.0', hotkeyOk: true,
    permissions: {
      'claude-code': { state: 'off', message: '', note: '' },
      codex: { state: 'on', message: '', note: 'Open Codex once and trust the hook under /hooks.' },
      'gemini-cli': { state: 'missing', message: '', note: '' },
    },
    claudeLimits: 'off',
    notch: { width: 200, height: 32, real: true },
    displays: [{ id: 1, label: 'Built-in Retina Display' }, { id: 7, label: 'LG UltraFine 27-inch' }],
  };
  if (fixture === 'first') { state.snapshot = null; state.secrets = {}; state.displays = state.displays.slice(0, 1); }
  if (fixture === 'none') { settings.providers.forEach((p) => { p.enabled = false; }); snapshot.items = []; snapshot.rates = []; }
  if (fixture === 'manual') { settings.mode = 'manual'; snapshot.mode = 'manual'; by('codex').manual = { spent: 12.5, tokens: 1200000 }; }
  if (fixture === 'problems') { // a key that cannot be decrypted, a login item that waits, one model with own prices
    by('openai-api').enabled = true;
    state.secretProblems = { 'openai-api': 'macOS could not unlock this key. Enter it again.' };
    state.login = { wanted: true, active: false, needsApproval: true };
    settings.launchAtLogin = true;
    settings.rates = { 'claude-opus-5-6': { input: 4 } };
    snapshot.rates[1] = R('claude-opus-5-6', 'Claude Opus 5.6', 4, 25, 0.5, 6.25, true, true);
  }
  if (fixture === 'long') { // long names and five digits: the cost table at its fullest
    Object.assign(snapshot.items[0], { title: 'GPT-6.3 Astra Extended Thinking Preview', pct: 842, spent: 84212.5, budget: 10000, left: -74212.5 });
    Object.assign(snapshot.items[1], { title: 'claude-opus-5-6-thinking-preview-20261130', pct: 100.2, spent: 9998.2, budget: 9980, left: -18.2 });
    Object.assign(snapshot.items[2], { status: 'ok', title: 'Gemini 4 Flash Lite', pct: 61, spent: 1234.56, budget: 2000, left: 765.44 });
    Object.assign(snapshot.totals, { spent: 95445.26, budget: 21980, left: -73465.26, pct: 434 });
  }
  if (fixture === 'plans' || fixture === 'allplans') { // flat plans, alone or beside pay per use
    Object.assign(by('claude-code'), { budget: null, ringSource: 'plan', plan: { name: 'Max', price: 90 }, open: { type: 'app', target: '/Applications/Claude.app' } });
    Object.assign(snapshot.items[1], { pct: 62, spent: 612.4, budget: null, left: null, windows: [{ label: '5h', pct: 62, resetsAt: null }] });
    if (fixture === 'allplans') {
      Object.assign(by('codex'), { budget: null, ringSource: 'plan' });
      Object.assign(snapshot.items[0], { pct: 42, budget: null, left: null });
      by('gemini-cli').enabled = false;
      snapshot.items.pop();
    }
    Object.assign(snapshot.totals, { spent: 612.98, budget: 5, left: 4.42, pct: 11.6 });
  }
  if (fixture === 'demo') { settings.mode = 'demo'; snapshot.mode = 'demo'; }
  if (fixture === 'big') {
    settings.providers.forEach((p) => { p.enabled = true; });
    settings.providers.push({ ...structuredClone(by('feed')), id: 'feed-2', color: '#f48fc4', name: 'A very long provider name that will', options: { source: 'https://billing.example.com/usage.json' } });
    by('claude-code').ringSource = 'plan';
    snapshot.items.push(
      item(by('anthropic-api'), { title: 'Anthropic API', status: 'setup', message: 'Add an admin key to read your costs.', spent: null }),
      item(by('openai-api'), { title: 'GPT-6.3 Astra Extended Thinking Preview', status: 'over', estimated: false, pct: 1284, spent: 12842.5, budget: 1000, left: -11842.5,
        breakdown: [B('gpt-6.3-astra-extended-thinking-preview-2026-11-30', 'GPT-6.3 Astra Extended Thinking Preview', 1284000000, 98100000, 8840000000, 0, 12842.5)] }),
      item(by('openrouter'), { title: 'Mystery-1', estimated: false, pct: 0.4, spent: 0.004, budget: 1.67, left: 1.666, breakdown: [B('acme/mystery-1', 'Mystery-1', 5200, 800, 0, 0, 0, false)] }),
    );
    snapshot.rates.push(R('gpt-6.3-astra-extended-thinking-preview-2026-11-30', 'GPT-6.3 Astra Extended Thinking Preview', 15, 120, 1.5, null), R('acme/mystery-1', 'Mystery-1', null, null, null, null, false));
    Object.assign(snapshot.totals, { spent: 12845.52, budget: 1010, left: -11835.5, pct: 1271.8 });
    snapshot.items.push(item({ ...by('feed') }, { status: 'error', message: 'The file was not found.', spent: null }));
  }
  return state;
}
