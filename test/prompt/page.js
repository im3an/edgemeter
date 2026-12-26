// Mounts the quick prompt alone, with a bridge stub that records every call.
// ?projects=many|none|odd & tools=claude-code,codex & hold=1 (targets wait for t.go()) & theme=neon & text=… & fail=1
import { mountPrompt } from '/src/renderer/panels/prompt.js';
import { defaultSettings } from '/src/shared/defaults.js';
import { applyTheme } from '/src/shared/themes.js';

const q = new URLSearchParams(location.search);
const hour = 3600e3;
const make = (names) => names.map(([name, hint, hours], i) => ({ id: `project-${i}`, name, hint, lastUsed: Date.now() - hours * hour }));
const PROJECTS = {
  some: make([['shop-api', 'Archive', 200], ['edgemeter', 'Developer', 0.4], ['shop-api', 'Developer', 3], ['website', 'Sites', 26], ['Übersicht', 'Documents', 50], ['infra', 'Developer', 320]]),
  many: make(Array.from({ length: 200 }, (_, i) => [`project-${String(i).padStart(3, '0')}`, 'Developer', i])),
  none: [],
  odd: make([['a-very-long-project-name-that-does-not-fit-anywhere-in-here', 'a/very/long/way/down/the/tree/of/folders', 1], ['inv\u200bisible\u202etxt', 'x', 2], ['<img src=x onerror=alert(1)>', '', 3], ['مشروع', 'عربي', 4]]),
};
let go;
const gate = q.has('hold') ? new Promise((r) => { go = r; }) : null;
const settings = { ...defaultSettings({ locale: 'en-US' }), promptTool: q.get('last') ?? 'claude-code', theme: { name: q.get('theme') ?? 'original', accent: null, code: true }, projects: q.has('onproject') };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const root = document.getElementById('root');
window.t = {
  calls: [], heights: [], closed: 0, delay: 40, go, settings, projects: PROJECTS[q.get('projects') ?? 'some'], tools: q.has('tools') ? q.get('tools').split(',').filter(Boolean) : ['claude-code', 'codex'],
  result: q.has('fail') ? { ok: false, message: 'Terminal could not be opened.' } : { ok: true, message: '' },
};
const edge = {
  getState: async () => ({ settings: t.settings }),
  getPromptTargets: async () => { await gate; if (t.targets === 'throw') throw new Error('no'); return structuredClone(t.targets ?? { projects: t.projects, tools: t.tools }); },
  startPrompt: async (what) => { t.calls.push(what); await wait(t.delay); if (t.result === 'throw') throw new Error("Error invoking remote method 'edge:start-prompt': Error: gone"); return t.result; },
};
applyTheme(document.getElementById('hull'), settings.theme);
t.mount = () => { t.panel = mountPrompt(root, { edge, onClose: () => { t.closed += 1; t.panel.close(); }, ...(q.has('onproject') ? { onProject: (id) => { t.shown = id; } } : {}), ...(q.has('nosettings') ? {} : { getSettings: () => t.settings }) }); };
t.mount();
const fit = () => { root.style.height = `${t.panel.height()}px`; };
root.addEventListener('settings:resize', (e) => { t.heights.push(e.detail.height); fit(); });
const opened = t.panel.open(q.has('for') ? { settings, project: q.get('for') } : undefined);
fit();
if (!gate) await opened;
if (q.has('text')) { const el = root.querySelector('textarea'); el.value = q.get('text'); el.dispatchEvent(new Event('input')); }
document.documentElement.dataset.ready = '1';
