// Mounts the board alone. ?case=mixed|quiet|many|odd|empty & off=1 & hold=1 & fail=1 & bare=1 & wide=460 & theme=neon
import { mountBoard } from '/src/renderer/panels/board.js';
import { applyTheme } from '/src/shared/themes.js';
import { boards, bridge, project, session } from '/test/project/fixtures.js';

const q = new URLSearchParams(location.search);
const root = document.getElementById('root');
const hull = document.getElementById('hull');
const theme = { name: q.get('theme') ?? 'original', accent: null, code: true };
let go;
const settings = { theme, currency: 'EUR', projects: !q.has('off'), providers: [{ id: 'claude-code', kind: 'claude-code', name: 'Claude Code', color: '#f0a35e' }, { id: 'codex', kind: 'codex', name: 'Codex', color: '#6cb6ff' }] };
window.t = {
  calls: [], heights: [], did: [], delay: 40, fail: q.has('fail'), result: null, enabled: !q.has('off'), since: Date.now() - 40 * 86400e3, settings,
  gate: q.has('hold') ? new Promise((r) => { go = r; }) : null, projects: boards[q.get('case') ?? 'mixed'](), go: () => { t.gate = null; go(); },
  list: () => structuredClone({ enabled: t.enabled, since: t.since, reading: Boolean(t.reading), projects: t.enabled ? t.projects : [] }),
  /** Changes the sessions of one project and says so, as main does. */
  say(id, state, more = {}) { Object.assign(t.projects.find((p) => p.id === id), { sessions: state ? [session(`${id}-s`, 'claude-code', state, 1000)] : [], activity: state, requestId: null, ...more }); t.panel.update(t.list()); },
  add(id, name) { t.projects.push(project(id, name)); t.panel.update(t.list()); },
};
const act = (name) => (...args) => { t.did.push([name, ...args]); };
applyTheme(hull, theme);
if (q.has('wide')) hull.style.width = `${q.get('wide')}px`;
t.panel = mountBoard(root, { edge: bridge(t), getSettings: () => t.settings, onClose: act('close'), onProject: act('project'), ...(q.has('bare') ? {} : { onBack: act('back'), onRequest: act('request') }) });
const fit = () => { hull.style.height = `${Math.min(innerHeight - 24, t.panel.height())}px`; };
root.addEventListener('settings:resize', (e) => { t.heights.push(e.detail.height); fit(); });
const opened = t.panel.open();
fit();
if (!t.gate) await opened;
document.documentElement.dataset.ready = '1';
