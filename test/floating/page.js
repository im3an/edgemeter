// ?side=right|left|top&count=4&notch=1&reduce … A drawn desktop with one body and the rings that float in it.
import { createFloatLayer } from '/src/renderer/surfaces/float.js';
import { createBody } from '/test/floating/host.js';

const q = new URLSearchParams(location.search);
const side = q.get('side') ?? 'right';
const theme = { name: q.get('theme') ?? 'original' };
const all = [
  { id: 'claude', icon: 'claude', color: '#f0a35e', name: 'Claude', title: 'Claude', pct: 62, spent: 12.4, left: 7.6 },
  { id: 'codex', icon: 'codex', color: '#6cb6ff', name: 'Codex', title: 'Codex', pct: 38, spent: 7.6, left: 12.4 },
  { id: 'cursor', icon: 'cursor', color: '#a78bfa', name: 'Cursor', title: 'Cursor', pct: 84, spent: 16.8, left: 3.2 },
  { id: 'gemini', icon: 'gemini', color: '#4ff0b7', name: 'Gemini', title: 'Gemini', pct: 121, spent: 24.2, left: -4.2, status: 'over' },
];
const count = Number(q.get('count') ?? 4);
const items = Array.from({ length: count }, (_, i) => ({ status: 'ok', tokens: { total: 1e6 }, ...all[i % 4], ...(i > 3 ? { id: `tool-${i}` } : {}) }));
if (q.get('sessions')) {
  const now = Date.now();
  items[0].sessions = [
    { id: 'a', providerId: 'claude', project: 'edgemeter', state: 'waiting', since: now - 60000, detail: 'permission' },
    { id: 'b', providerId: 'claude', project: 'website', state: 'working', since: now - 540000, detail: null },
  ];
  items[0].activity = items[0].sessions[0];
}
const notch = { width: 200, height: 32, real: q.get('notch') !== '0' };
const listeners = [];
const edge = {
  getState: async () => ({ settings: { edge: side, currency: 'EUR', theme, providers: items.map((i) => ({ ...i, enabled: true })) }, snapshot: { currency: 'EUR', items }, notch, anchorY: innerHeight / 2 }),
  onSnapshot: (cb) => { listeners.push(cb); return () => {}; },
  onSettings: () => () => {},
};
const root = document.getElementById('desktop');
const stage = document.createElement('div');
stage.className = side === 'top' ? 'stage notch-stage' : 'stage edge-stage';
if (side !== 'top') stage.dataset.edge = side;
const calls = [];
const layer = createFloatLayer({ root, edge, insets: { top: 24 } });
for (const k of ['floatStart', 'floatEnd', 'floatDock']) { const f = edge[k]; edge[k] = (...a) => { calls.push([k, ...a]); f(...a); }; }
root.prepend(stage);
const body = createBody({ stage, edge, side, items, notch, theme });
window.test = { body, layer, edge, calls, items, push: (list) => listeners.forEach((cb) => cb({ currency: 'EUR', items: list })) };
document.documentElement.dataset.ready = '1';
