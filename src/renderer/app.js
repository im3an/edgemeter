// Start-up: pick the bridge (Electron or the browser mock), then hand over to the sidebar or the island.
import { createHost } from './surfaces/host.js';

async function start() {
  if (!window.edge) {
    if (!new URLSearchParams(location.search).has('mock')) {
      throw new Error('window.edge is missing. In a browser, open index.html?mock=1.');
    }
    const { installMock } = await import('./mock/mock-bridge.js');
    installMock();
  }
  const edge = window.edge;
  const sidebar = createHost({
    stage: document.getElementById('stage'),
    edge,
    make: {
      edge: () => import('./surfaces/sidebar.js').then((m) => m.createSidebar),
      notch: () => import('./surfaces/notch.js').then((m) => m.createNotch),
    },
    // The panels are loaded when they are needed: a broken file must not take the meter down with it.
    options: {
      loadSettings: () => import('./panels/settings.js').then((m) => m.mountSettings),
      loadWelcome: () => import('./panels/welcome.js').then((m) => m.mountWelcome),
      loadInsights: () => import('./panels/insights.js').then((m) => m.mountInsights),
      loadRequests: () => import('./panels/requests.js').then((m) => m.mountRequests),
      loadPrompt: () => import('./panels/prompt.js').then((m) => m.mountPrompt),
      loadMcp: () => import('./panels/mcp.js').then((m) => m.mountMcp),
      loadProject: () => import('./panels/project.js').then((m) => m.mountProject),
      loadBoard: () => import('./panels/board.js').then((m) => m.mountBoard),
    },
  });
  // Listen first, then ask, so nothing that arrives in between is lost.
  if (window.mock) Object.assign(window.mock, { inspect: sidebar.inspect, sidebar });
  edge.onSnapshot((s) => sidebar.setSnapshot(s));
  edge.onSettings((payload) => sidebar.setSettings(payload?.settings ?? payload, payload?.anchorY, payload?.notch, payload?.naturalScroll, payload));
  edge.onRequests?.((list) => sidebar.setRequests(list));
  edge.onProjects?.((list) => sidebar.setProjects(list));
  edge.onCommand((c) => sidebar.command(c));
  await sidebar.start(await edge.getState());
  document.documentElement.dataset.ready = '1';
}

start().catch((error) => console.error(error));
