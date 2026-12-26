// Mounts the panel alone, with a bridge stub that records every call. ?fixture=six|empty|manual|demo|big & locale=de-DE
import { mountSettings } from '/src/renderer/panels/settings.js';
import { applyTheme } from '/src/shared/themes.js';
import { makeState } from './fixtures.js';

const q = new URLSearchParams(location.search);
const locale = q.get('locale') || 'en-US';
const state = makeState(q.get('fixture') || 'live', { locale });
const listeners = [];
const calls = [];
const log = (name, ...args) => calls.push([name, structuredClone(args)]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const edge = {
  saveSettings: async (s) => {
    log('saveSettings', s);
    await wait(window.t.delay);
    if (window.t.failSave) window.t.external(s); // like the app: applied at once, then not written to disk
    if (window.t.failSave) throw new Error("Error invoking remote method 'edge:save': Error: The disk is full");
    return { settings: s, hotkeyOk: window.t.hotkeyOk, promptHotkeyOk: window.t.promptHotkeyOk, boardHotkeyOk: window.t.boardHotkeyOk };
  },
  setSecret: async (id, v) => { log('setSecret', id, v); await wait(window.t.delay); return window.t.secretResult; },
  testProvider: async (id) => { log('testProvider', id); await wait(window.t.delay); return window.t.testResult; },
  refresh: async () => { log('refresh'); },
  quit: () => log('quit'),
  getState: async () => ({ ...state, login: window.t.login }),
  onSettings: (cb) => { listeners.push(cb); return () => {}; },
};
if (!q.has('bare')) {   // what came with 1.1; ?bare=1 is a 1.0 bridge
  edge.getWelcome = async () => { log('getWelcome'); return { currency: 'EUR', tools: [], claudeLimits: 'off' }; };
  edge.connectClaudeLimits = async () => { log('connect'); await wait(window.t.delay); return window.t.connectResult; };
  edge.disconnectClaudeLimits = async () => { log('disconnect'); await wait(window.t.delay); return { ok: true, message: '', state: 'off' }; };
  edge.connectPermissions = async (tool) => { log('connectPermissions', tool); await wait(window.t.delay); return window.t.permissionResult ?? { ok: true, message: '', status: { ...state.permissions, [tool]: { state: 'on', message: '', note: '' } } }; };
  edge.disconnectPermissions = async (tool) => { log('disconnectPermissions', tool); await wait(window.t.delay); return { ok: true, message: '', status: { ...state.permissions, [tool]: { state: 'off', message: '', note: '' } } }; };
  edge.listOpeners = async () => { log('listOpeners'); return [{ type: 'app', target: '/Applications/Claude.app', label: 'Claude' }, { type: 'terminal', target: '/Applications/iTerm.app', label: 'iTerm' }]; };
  edge.getInsights = async (o) => { log('getInsights', o); return { since: Date.UTC(2026, 10, 3, 12) }; };
  edge.clearHistory = async () => { log('clearHistory'); await wait(window.t.delay); return { ok: true, message: '' }; };
  edge.connectHiggsfield = async () => {
    log('connectHiggsfield');
    window.t.external(state.settings, { higgsfield: { state: 'connecting', message: 'Waiting for you to allow the access in the browser.', host: 'higgsfield.ai' } });
    return new Promise((r) => { window.t.signIn = (ok = true) => { const status = ok ? { state: 'on', message: '', host: 'higgsfield.ai' } : state.higgsfield; window.t.external(state.settings, { higgsfield: status }); r(ok ? { ok, message: 'Connected.', status } : { ok, message: 'Cancelled.', status }); }; });
  };
  edge.disconnectHiggsfield = async () => { log('disconnectHiggsfield'); await wait(window.t.delay); const status = { state: 'off', message: '', host: null }; window.t.external(state.settings, { higgsfield: status }); return { ok: true, message: '', status }; };
  edge.getRules = async () => { log('getRules'); if (window.t.rules === 'throw') throw new Error('no'); return window.t.rules; };
  edge.removeRule = async (id) => { log('removeRule', id); await wait(window.t.delay); if (window.t.ruleResult) return window.t.ruleResult; window.t.rules = window.t.rules.filter((r) => r.id !== id); return { ok: true, message: '', rules: window.t.rules }; };
  edge.getProjects = async () => ({ enabled: state.settings.projects, since: null, kept: window.t.kept, projects: [] });
  edge.clearProjects = async () => { log('clearProjects'); await wait(window.t.delay); return window.t.clearResult ?? { ok: true, message: '' }; };
  edge.installUpdate = async () => { log('installUpdate'); };
  edge.setHotkeySuspended = (on) => { log('suspend', on); };
}
const rule = (id, text, where = 'edgemeter') => ({ id, tool: 'claude-code', text, where, file: '.claude/settings.local.json', at: Date.now() });
const RULES = { none: [], some: [rule('r1', 'npm test'), rule('r2', 'npm run lint:styles -- --max-warnings 0 --config config/stylelint.config.mjs', 'a-very-long-project-name-that-does-not-fit-here'), rule('r3', 'git status\u200b', 'shop-api')] };
const root = document.getElementById('root');
const hull = document.getElementById('hull');
if (q.has('notch')) hull.classList.add('notch');
window.t = {
  calls, state, delay: 30, kept: q.has('kept'), failSave: false, hotkeyOk: true, heights: [], dirty: [], closed: 0, previews: [], welcome: 0, insights: 0, mcp: 0, board: 0, promptHotkeyOk: true, boardHotkeyOk: true, ruleResult: null, rules: RULES[q.get('rules') ?? 'none'], permissionResult: null,
  login: undefined, connectResult: { ok: true, message: '', state: 'on' },
  secretResult: { ok: true, message: '' }, testResult: { ok: true, message: 'Connected. 14 days of costs found.' },
  external: (settings, more) => listeners.forEach((l) => l({ settings, anchorY: 300, ...more })),
};
const panel = mountSettings(root, {
  edge, locale, getSnapshot: () => state.snapshot, onDirty: (d) => window.t.dirty.push(d), onClose: () => { window.t.closed += 1; },
  onWelcome: q.has('bare') ? undefined : () => { window.t.welcome += 1; },
  onPreview: q.has('bare') ? undefined : (s) => { window.t.previews.push(s && structuredClone(s.theme)); applyTheme(document.body, (s ?? state.settings).theme); },
  onBoard: q.has('bare') ? undefined : () => { window.t.board += 1; },
  onMcp: q.has('bare') ? undefined : () => { window.t.mcp += 1; },
  onInsights: q.has('bare') ? undefined : () => { window.t.insights += 1; },
});
window.t.panel = panel;
const fit = () => { hull.style.height = `${Math.min(712, panel.height())}px`; };
root.addEventListener('settings:resize', (e) => { window.t.heights.push(e.detail.height); fit(); });
if (!q.has('bare')) state.higgsfield = { off: { state: 'off', message: '', host: null }, on: { state: 'on', message: '', host: 'higgsfield.ai' }, broken: { state: 'broken', message: 'Higgsfield does not know this sign-in any more. Sign in again.', host: 'higgsfield.ai' } }[q.get('higgsfield') ?? 'off'];
if (q.has('limits')) state.claudeLimits = q.get('limits');
if (q.has('bare')) delete state.claudeLimits;
if (q.has('theme')) state.settings.theme.name = q.get('theme');
if (!q.has('novars')) applyTheme(document.body, state.settings.theme); // the host's part
panel.open(state);
fit();
document.documentElement.dataset.ready = '1';
