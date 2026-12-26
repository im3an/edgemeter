// The real sidebar (src/renderer) on the first screen of the website, with sample data in place of the Mac.
import { createFloatLayer } from '../src/renderer/surfaces/float.js';
import { createHost } from '../src/renderer/surfaces/host.js';
import { createNotch } from '../src/renderer/surfaces/notch.js';
import { createSidebar } from '../src/renderer/surfaces/sidebar.js';
import { createMock } from '../src/renderer/mock/mock-bridge.js';
import { mountBoard } from '../src/renderer/panels/board.js';
import { mountInsights } from '../src/renderer/panels/insights.js';
import { mountMcp } from '../src/renderer/panels/mcp.js';
import { mountProject } from '../src/renderer/panels/project.js';
import { mountPrompt } from '../src/renderer/panels/prompt.js';
import { mountRequests } from '../src/renderer/panels/requests.js';
import { mountSettings } from '../src/renderer/panels/settings.js';
import { mountWelcome } from '../src/renderer/panels/welcome.js';

const stage = document.getElementById('stage');
const anchor = () => Math.round(stage.clientHeight * 0.44);
const { edge, mock } = createMock({ scenario: 'demo', settings: { edge: 'right' }, anchorY: anchor() });
createFloatLayer({ root: document.querySelector('.screen'), edge, insets: { top: 0, bottom: 0 }, onOpen() { app.command('open'); return true; } });
const app = createHost({
  stage,
  edge,
  make: { edge: async () => createSidebar, notch: async () => createNotch },
  options: {
    loadSettings: async () => mountSettings, loadWelcome: async () => mountWelcome, loadRequests: async () => mountRequests, loadInsights: async () => mountInsights,
    loadPrompt: async () => mountPrompt, loadMcp: async () => mountMcp, loadProject: async () => mountProject, loadBoard: async () => mountBoard,
  },
});

let run = 0; // a new number stops what the last button began
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
const TRY = {
  Rings: () => app.goto('card:1'),
  Permission: async () => { await app.goto('dot'); mock.request('edit'); },
  Projects: async (mine) => { mock.projects('demo', { running: true }); await wait(260); if (mine === run) await app.goto('board'); },
  Insights: () => app.goto('insights:heatmap'),
  Settings: () => app.goto('settings'),
};
const row = document.getElementById('try');
for (const [label, act] of Object.entries(TRY)) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  // The sidebar closes when something outside of it is pressed. These buttons do not count.
  for (const type of ['pointerdown', 'pointerup']) button.addEventListener(type, (event) => event.stopPropagation());
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    run += 1;
    mock.withdraw();
    act(run);
    for (const other of row.children) other.setAttribute('aria-pressed', String(other === button));
  });
  row.append(button);
}

edge.onSnapshot((snapshot) => app.setSnapshot(snapshot));
edge.onSettings((all) => app.setSettings(all.settings, all.anchorY, all.notch, all.naturalScroll, all));
edge.onRequests((list) => app.setRequests(list));
edge.onProjects((list) => app.setProjects(list));
edge.onCommand((command) => app.command(command));

let height = 0;
new ResizeObserver(() => {
  if (stage.clientHeight === height) return;
  height = stage.clientHeight;
  mock.set({ anchorY: anchor() });
}).observe(stage);

await app.start(await edge.getState());
await edge.refresh();
await wait(600);
if (run === 0) app.goto('card:1'); // open, so that there is something to see at once
