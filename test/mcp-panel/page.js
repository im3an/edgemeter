// Mounts the MCP panel alone, with a bridge stub that records every call.
// ?case=two|one|none|empty|broken|many|same|odd & ask=broken|missing & hold=1 & fail=1 & bare=1 & theme=neon & project=edgemeter
import { mountMcp } from '/src/renderer/panels/mcp.js';
import { applyTheme } from '/src/shared/themes.js';
import { overviews, statuses } from './fixtures.js';

const q = new URLSearchParams(location.search);
const root = document.getElementById('root');
const hull = document.getElementById('hull');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const theme = { name: q.get('theme') ?? 'original', accent: null, code: true };
let go;
const gate = q.has('hold') ? new Promise((r) => { go = r; }) : null;
window.t = {
  calls: [], heights: [], closed: 0, delay: 40, go, fail: q.has('fail'), result: null, mcp: overviews[q.get('case') ?? 'two'](),
  status: statuses({ broken: { 'claude-code': { state: 'broken', message: 'The entry in Claude Code was changed.', lastAsked: null } }, missing: Object.fromEntries(['claude-code', 'codex'].map((k) => [k, { state: 'missing', message: '', lastAsked: null }])) }[q.get('ask')]),
};
const answer = async (name, args, ok) => {
  t.calls.push([name, ...args]);
  await wait(t.delay);
  if (t.result === 'throw') throw new Error("Error invoking remote method 'edge:mcp': Error: gone");
  if (t.result) return t.result;
  return ok();
};
const all = () => t.mcp.tools.flatMap((x) => [...x.servers, ...x.projects.flatMap((p) => p.servers)]);
const edge = {
  getState: async () => ({ mcpServer: structuredClone(t.status) }),
  getMcp: async () => { await gate; if (t.fail) throw new Error("Error invoking remote method 'edge:get-mcp': Error: Too many open files"); return structuredClone(t.mcp); },
  checkMcp: (tool) => answer('checkMcp', [tool], () => { for (const s of all()) if (s.state === 'unknown') s.state = 'trouble'; return { ok: true, message: 'Checked: 1 of 2 answers.', mcp: structuredClone(t.mcp) }; }),
  setMcp: (what) => answer('setMcp', [what], () => { all().find((s) => s.id === what.server).state = what.enabled ? 'on' : 'off'; return { ok: true, message: 'Sessions that are already running stay as they are.', mcp: structuredClone(t.mcp) }; }),
  connectMcp: (tool) => answer('connectMcp', [tool], () => { t.status[tool] = { state: 'on', message: '', lastAsked: null }; return { ok: true, message: '', status: structuredClone(t.status) }; }),
  disconnectMcp: (tool) => answer('disconnectMcp', [tool], () => { t.status[tool] = { state: 'off', message: '', lastAsked: null }; return { ok: true, message: '', status: structuredClone(t.status) }; }),
};
if (q.has('bare')) for (const k of Object.keys(edge)) if (k !== 'getState') delete edge[k];
applyTheme(hull, theme);
t.panel = mountMcp(root, { edge, getSettings: () => ({ theme }), onClose: () => { t.closed += 1; } });
const fit = () => { hull.style.height = `${Math.min(712, t.panel.height())}px`; };
root.addEventListener('settings:resize', (e) => { t.heights.push(e.detail.height); fit(); });
const opened = t.panel.open();
fit();
if (!gate) await opened;
if (q.has('project')) { const s = root.querySelector('select'); s.value = q.get('project'); s.dispatchEvent(new Event('change')); }
document.documentElement.dataset.ready = '1';
