import { createFloatLayer } from '/src/renderer/surfaces/float.js';
import { createHost } from '/src/renderer/surfaces/host.js';
import { createMock } from '/src/renderer/mock/mock-bridge.js';

const q = new URLSearchParams(location.search);
const side = q.get('side') ?? 'right';
const { edge, mock } = createMock({ scenario: q.get('scenario') ?? 'demo', settings: { edge: side === 'left' ? 'left' : 'right', place: side === 'top' ? 'notch' : 'edge' }, anchorY: innerHeight / 2 });
mock.set({ notch: { width: 190, height: 34, real: true } });
const layer = createFloatLayer({ root: document.getElementById('desktop'), edge, insets: { top: 24 } });
const host = createHost({ stage: document.getElementById('stage'), edge, make: { edge: () => import('/src/renderer/surfaces/sidebar.js').then((m) => m.createSidebar), notch: () => import('/src/renderer/surfaces/notch.js').then((m) => m.createNotch) }, options: {
  loadSettings: () => import('/src/renderer/panels/settings.js').then((m) => m.mountSettings), loadWelcome: () => import('/src/renderer/panels/welcome.js').then((m) => m.mountWelcome),
  loadInsights: () => import('/src/renderer/panels/insights.js').then((m) => m.mountInsights), loadRequests: () => import('/src/renderer/panels/requests.js').then((m) => m.mountRequests),
} });
edge.onSnapshot((s) => host.setSnapshot(s));
edge.onSettings((p) => host.setSettings(p?.settings ?? p, p?.anchorY, p?.notch, p?.naturalScroll));
edge.onRequests((list) => host.setRequests(list));
edge.onCommand((c) => host.command(c));
await host.start(await edge.getState());
await host.goto('rail');
window.test = { layer, edge, host, mock };
document.documentElement.dataset.ready = '1';
