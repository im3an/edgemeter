import { defaultSettings } from '../../src/shared/defaults.js';

const LOOKS = { codex: ['Codex', 'openai', '#a78bfa'], 'claude-code': ['Claude Code', 'claude', '#e8636f'], 'gemini-cli': ['Gemini CLI', 'gemini', '#4ff0b7'] };
const tool = (kind, over = {}) => ({
  id: kind, kind, name: LOOKS[kind][0], icon: LOOKS[kind][1], color: LOOKS[kind][2],
  found: true, spent30: 0, tokens30: 0, suggested: null, hasLimits: false, ...over,
});

/** { settings, snapshot, welcome }: the state behind one situation. */
export function makeWelcome(fixture = 'two', { locale = 'en-US' } = {}) {
  const settings = { ...defaultSettings({ locale }), currency: 'EUR', welcomed: false };
  for (const p of settings.providers) Object.assign(p, { budget: null, plan: null, open: null });
  const by = (id) => settings.providers.find((p) => p.id === id);
  const windows = {};
  const codex = { spent30: 38.4, tokens30: 21e6, suggested: 50 };
  const claude = { spent30: 412.3, tokens30: 512e6, suggested: 450 };
  let tools = [tool('codex', codex), tool('claude-code', claude), tool('gemini-cli', { found: false })];
  let claudeLimits = 'off';
  switch (fixture) {
    case 'one': tools = [tool('codex', { found: false }), tool('claude-code', claude), tool('gemini-cli', { found: false })]; break;
    case 'three': tools[2] = tool('gemini-cli', { spent30: 3.1, tokens30: 4e6, suggested: 5 }); break;
    case 'none': tools = tools.map((t) => tool(t.kind, { found: false })); break;
    case 'unused': tools[0] = tool('codex'); break;
    case 'unpriced': tools[0] = tool('codex', { spent30: null, tokens30: 12.4e6 }); break;
    case 'huge': tools[1] = tool('claude-code', { spent30: 12480.7, tokens30: 9.2e9, suggested: 13000 }); tools[0] = tool('codex', { spent30: 1234567, tokens30: 3e12, suggested: 1500000 }); break;
    case 'limits':
      tools[0].hasLimits = true;
      windows.codex = [{ label: '5h', pct: 62, resetsAt: null }, { label: 'Week', pct: 18, resetsAt: null }];
      break;
    case 'connected': // both report, Claude Code has only just been connected
      tools[0].hasLimits = true;
      windows.codex = [{ label: '5h', pct: 62, resetsAt: null }];
      claudeLimits = 'on';
      break;
    case 'broken': claudeLimits = 'broken'; break;
    case 'v1': by('codex').budget = 100; by('claude-code').budget = 250; by('claude-code').name = 'Work'; by('gemini-cli').enabled = false; tools[2] = tool('gemini-cli', { spent30: 1.2, tokens30: 1e6, suggested: 5 }); break;
    case 'again': settings.welcomed = true; by('codex').budget = 60; by('claude-code').ringSource = 'plan'; by('claude-code').plan = { name: 'Max', price: 90 }; claudeLimits = 'on'; tools[1].hasLimits = true; windows['claude-code'] = [{ label: '5h', pct: 62, resetsAt: null }]; by('gemini-cli').enabled = false; break;
    case 'demo': settings.mode = 'demo'; break;
    default:
  }
  const snapshot = {
    generatedAt: 1766700000000, mode: settings.mode, period: 'today', currency: 'EUR', pricesAsOf: '2026-12-26', rates: [], totals: {},
    items: tools.map((t) => ({ id: t.id, kind: t.kind, name: t.name, status: t.found ? 'ok' : 'setup', windows: windows[t.id] ?? [], breakdown: [] })),
  };
  return { settings, snapshot, welcome: { currency: 'EUR', tools, claudeLimits } };
}
