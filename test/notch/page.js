// The notch alone on a drawn MacBook screen. ?real=0&w=185&h=32&scenario=…&click=pin&bare=1 (a bridge without the newer calls)&ghost=1
import { createNotch } from '/src/renderer/surfaces/notch.js';
import { createMock } from '/src/renderer/mock/mock-bridge.js';

const q = new URLSearchParams(location.search);
const real = q.get('real') !== '0';
const notch = { real, width: Number(q.get('w') ?? 185), height: Number(q.get('h') ?? (real ? 32 : 24)) };
document.body.style.setProperty('--bar', `${notch.height}px`);
document.body.classList.toggle('ghost', q.has('ghost'));
const hole = document.getElementById('hole');
Object.assign(hole.style, real ? { width: `${notch.width}px`, height: `${notch.height}px` } : { display: 'none' });

const { edge, mock } = createMock({ scenario: q.get('scenario') ?? 'demo', settings: { place: 'notch', click: q.get('click') ?? 'open', ...JSON.parse(q.get('settings') ?? '{}') } });
const { calls } = mock;
const getState = edge.getState;
edge.getState = async () => ({ ...await getState(), notch, naturalScroll: true });
// What src/main/floating.js does, roughly: the ring is under the pointer, and near the tray it says how near.
if (!q.has('bare')) {
  const listeners = new Set();
  let float = null;
  const tell = () => { for (const cb of listeners) cb(float ? [float] : []); };
  edge.onFloating = (cb) => { listeners.add(cb); return () => listeners.delete(cb); };
  const put = (e, more) => {
    const box = document.getElementById('stage').getBoundingClientRect();
    const [x, y] = [e.screenX - box.left, e.screenY];
    const gap = y - 32 - mock.sidebar.inspect().shape.g.bottom;
    float = { ...float, x, y, u: x, v: y, near: Math.min(1, Math.max(0, (90 - gap) / 52)), live: true, attached: false, ...more };
    tell();
  };
  const save = async (floating) => edge.saveSettings({ ...(await edge.getState()).settings, floating });
  edge.floatStart = (id, e) => { calls.push(['floatStart', id, e]); float = { id }; put(e, { phase: 'held' }); save([{ id, x: 0, y: 0 }]); };
  edge.floatMove = (e) => { calls.push(['floatMove', e]); put(e); };
  edge.floatEnd = (e) => { calls.push(['floatEnd', e]); put(e, { phase: float.near >= 1 ? 'dock' : 'rest', near: float.near >= 1 ? 1 : 0 }); };
  edge.floatDock = (id, i) => { calls.push(['floatDock', id, i]); float = null; tell(); save([]); };
}
for (const name of ['openTool', 'showMenu', 'openSession']) {
  edge[name] = async (...args) => { calls.push([name, ...args]); return window.answers?.[name] ?? { ok: true, message: '' }; };
}
const sidebar = createNotch({
  stage: document.getElementById('stage'), edge,
  loadSettings: () => import('/src/renderer/panels/settings.js').then((m) => m.mountSettings),
  loadWelcome: () => import('/src/renderer/panels/welcome.js').then((m) => m.mountWelcome),
  loadRequests: () => import('/src/renderer/panels/requests.js').then((m) => m.mountRequests),
  loadInsights: () => import('/src/renderer/panels/insights.js').then((m) => m.mountInsights),
});
let last = null;
edge.onSnapshot((s) => { last = s; sidebar.setSnapshot(s); });
edge.onSettings((p) => sidebar.setSettings(p.settings, p.anchorY, p.notch ?? notch));
edge.onRequests((l) => sidebar.setRequests(l));
edge.onCommand((c) => sidebar.command(c));
/** Turns item `i` into a subscription with limit windows. */
mock.plan = async (i, windows = [['5h', 62, 1.6], ['Week', 31, 80]]) => {
  const s = structuredClone(last ?? (await edge.getState()).snapshot);
  Object.assign(s.items[i], { plan: { name: 'Max', price: 90 }, flat: true, budget: null, left: null, forecast: null, pct: windows[0]?.[1] ?? null, spent: 20.4, windows: windows.map(([label, pct, h]) => ({ label, pct, resetsAt: Date.now() + h * 3600e3 })) });
  mock.set({ snapshot: s });
};
window.mock = Object.assign(mock, { sidebar, inspect: sidebar.inspect });
await sidebar.start(await edge.getState());
document.documentElement.dataset.ready = '1';
