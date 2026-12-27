// The real sidebar (src/renderer) on the first screen of the website, with sample data in place of the Mac.
import './downloads.js';
import './mode.js';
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
import { createWallpaper } from './wallpaper.js';

createWallpaper(document.getElementById('wall'), () => document.documentElement.dataset.theme === 'light');

const stage = document.getElementById('stage');
const anchor = () => Math.round(stage.clientHeight * 0.44);
const { edge, mock } = createMock({ scenario: 'demo', settings: { edge: 'right', click: 'pin' }, anchorY: anchor() });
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

// The tour: one step after the other until somebody touches the app or a button.
const STEP = 6500;
const STEPS = [
  ['Rings', 'One ring for each tool. Point at one to see what is spent and what is left.', () => app.goto('card:1')],
  ['Permission', 'Claude wants to change a file. Read it, then press Allow or Deny.', async () => { await app.goto('dot'); mock.request('edit'); }],
  ['Projects', 'Every project, and first of all the one that waits for you.', async (mine) => {
    mock.projects('demo', { running: true });
    await wait(260); // the rings get their sessions first
    if (mine === run) await app.goto('board');
  }],
  ['Insights', 'A year of usage at a glance, and the hours you really work.', () => app.goto('insights:heatmap')],
  ['Colours', 'Seven colour themes, or a colour of your own.', async (mine) => {
    await app.goto('settings');
    for (const name of ['neon', 'sunset', 'ocean', 'original']) {
      await wait(1150);
      if (mine !== run) return;
      mock.set({ settings: { theme: { name, accent: null, code: true } } });
    }
  }],
];
const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
let run = 0; // a new number stops what the last step began
let next = 0;
let used = false; // somebody has touched it
let asking = false; // the request of the second step is on screen

function show(i) {
  const mine = (run += 1);
  const [, says, act] = STEPS[i];
  next = (i + 1) % STEPS.length;
  asking = false;
  mock.withdraw();
  mock.set({ settings: { theme: { name: 'original', accent: null, code: true } } });
  $('says').textContent = says;
  $('tap').classList.toggle('on', i === 0 && !used); // the other steps need its place
  [...$('steps').querySelectorAll('button')].forEach((b, n) => b.setAttribute('aria-pressed', String(n === i)));
  act(mine);
  asking = i === 1;
  return mine;
}

const touring = () => $('try').classList.contains('touring');
function stopTour() {
  if (!touring()) return;
  $('try').classList.remove('touring');
  run += 1;
}
async function tour() {
  $('try').style.setProperty('--step', `${STEP}ms`);
  $('try').classList.add('touring');
  for (let n = 0; n < STEPS.length + 1 && touring(); n += 1) {
    const mine = show(next);
    await wait(STEP);
    while (touring() && (document.hidden || !seen)) await wait(500); // nobody is looking
    if (mine !== run) return;
  }
  stopTour();
}
let seen = true;
new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; }, { threshold: 0.3 }).observe(stage);

STEPS.forEach(([label], i) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.setAttribute('aria-pressed', 'false');
  // The sidebar closes when something outside of it is pressed. These buttons do not count.
  for (const type of ['pointerdown', 'pointerup']) button.addEventListener(type, (event) => event.stopPropagation());
  button.addEventListener('click', (event) => { event.stopPropagation(); touched(); show(i); });
  $('steps').append(button);
});
const all = document.createElement('a');
all.href = 'demo/';
all.textContent = 'Full demo';
$('steps').append(all);

edge.onRequests((list) => {
  if (!asking || list.length) return;
  asking = false;
  $('says').textContent = `Answered. This small bump is all you see the rest of the time. ${matchMedia('(hover: hover)').matches ? 'Point at it' : 'Tap it'} to open it again.`;
});

function touched() {
  stopTour();
  used = true;
  $('tap').classList.remove('on');
}
for (const type of ['pointerdown', 'pointerup']) $('tap').addEventListener(type, (event) => event.stopPropagation());
$('tap').addEventListener('click', (event) => { event.stopPropagation(); touched(); show(0); $('says').textContent = matchMedia('(hover: hover)').matches
  ? 'It is yours now: point at the rings, click one to keep it open, or drag one onto the page.' : 'It is yours now: tap the rings, or drag one onto the page.'; });
// Whoever takes over keeps what is on screen. Only the tour ends. The page itself lies behind the app, so ask what was hit.
stage.addEventListener('pointerdown', (event) => { if (event.isTrusted) touched(); }, true);
stage.addEventListener('pointerover', (event) => { if (event.isTrusted && event.pointerType === 'mouse' && touring()) stopTour(); }, true);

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
await wait(500);
if (run === 0 && !touring()) {
  // Open, so that there is something to see at once. The tour moves by itself, so not for those who asked for less motion.
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) show(0); else tour();
}
