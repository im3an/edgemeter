// Mounts the project card alone. ?case=<name in cards> & off=1 & missing=1 & hold=1 & fail=1 & bare=1 & theme=neon
import { mountProject } from '/src/renderer/panels/project.js';
import { applyTheme } from '/src/shared/themes.js';
import { bridge, cards } from './fixtures.js';

const q = new URLSearchParams(location.search);
const root = document.getElementById('root');
const hull = document.getElementById('hull');
const theme = { name: q.get('theme') ?? 'original', accent: null, code: true };
let go;
const settings = { theme, currency: 'EUR', projects: !q.has('off'), providers: [{ id: 'claude-code', kind: 'claude-code', name: 'Claude Code', color: '#f0a35e' }, { id: 'codex', kind: 'codex', name: 'Codex', color: '#6cb6ff' }] };
window.t = {
  calls: [], heights: [], did: [], delay: 40, fail: q.has('fail'), result: null, enabled: !q.has('off'), since: Date.now() - 40 * 86400e3, settings,
  gate: q.has('hold') ? new Promise((r) => { go = r; }) : null, projects: [cards[q.get('case') ?? 'full']()], go: () => { t.gate = null; go(); },
  list: () => structuredClone({ enabled: t.enabled, since: t.since, projects: t.projects.map(({ resume, byModel, days, ...p }) => p) }),
};
const edge = bridge(t);
const act = (name) => (...args) => { t.did.push([name, ...args]); };
const more = q.has('bare') ? {} : { onBack: act('back'), onPrompt: act('prompt'), onBoard: act('board'), onRequest: act('request') };
if (q.has('bare')) for (const k of ['setProject', 'openProject', 'resumeSession']) delete edge[k];
applyTheme(hull, theme);
t.panel = mountProject(root, { edge, getSettings: () => t.settings, onClose: act('close'), ...more });
const fit = () => { hull.style.height = `${Math.min(innerHeight - 24, t.panel.height())}px`; };
root.addEventListener('settings:resize', (e) => { t.heights.push(e.detail.height); fit(); });
const opened = t.panel.open(q.has('missing') ? 'nobody' : 'p1');
fit();
if (!t.gate) await opened;
document.documentElement.dataset.ready = '1';
