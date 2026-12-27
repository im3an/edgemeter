// The real sidebar (src/renderer), fixed on the website while the text scrolls past, with sample data in place of the Mac.
import './downloads.js';
import './theme.js';
import { createFloatLayer } from '../src/renderer/surfaces/float.js';
import { createHost } from '../src/renderer/surfaces/host.js';
import { createNotch } from '../src/renderer/surfaces/notch.js';
import { createSidebar } from '../src/renderer/surfaces/sidebar.js';
import { createMock } from '../src/renderer/mock/mock-bridge.js';
import { createOrb } from '../src/renderer/parts/orb.js';
import { mountBoard } from '../src/renderer/panels/board.js';
import { mountInsights } from '../src/renderer/panels/insights.js';
import { mountMcp } from '../src/renderer/panels/mcp.js';
import { mountProject } from '../src/renderer/panels/project.js';
import { mountPrompt } from '../src/renderer/panels/prompt.js';
import { mountRequests } from '../src/renderer/panels/requests.js';
import { mountSettings } from '../src/renderer/panels/settings.js';
import { mountWelcome } from '../src/renderer/panels/welcome.js';

const stage = document.getElementById('stage');

// On a Mac the sidebar closes when the pointer leaves it or another window is clicked. Here the text decides what is open, so
// it does not hear of either. These come before the listeners of the sidebar, which are added when it starts.
const open = () => (stage.dataset.mode ?? 'dot') !== 'dot';
const onApp = ({ target }) => target instanceof Element && target !== stage && Boolean(target.closest('#screen')) && target.id !== 'screen' && target.id !== 'tap';
const keep = (event) => { if (open()) event.stopImmediatePropagation(); };
addEventListener('mousemove', (event) => { if (!event.buttons && !onApp(event)) keep(event); }, true);
addEventListener('mouseout', (event) => { if (!event.relatedTarget && !event.buttons) keep(event); }, true);
document.addEventListener('mouseleave', (event) => { if (!event.buttons) keep(event); }, true);
addEventListener('pointerup', (event) => { if (event.pointerType !== 'mouse' && !onApp(event)) keep(event); }, true);
addEventListener('blur', (event) => { if (event.target === window) keep(event); }, true);

const anchor = () => Math.round(stage.clientHeight * 0.44);
const { edge, mock } = createMock({ scenario: 'demo', projects: 'demo', settings: { edge: 'right', click: 'pin' }, anchorY: anchor() });
createFloatLayer({ root: document.getElementById('screen'), edge, insets: { top: 0, bottom: 0 }, onOpen() { app.command('open'); return true; } });
const app = createHost({
  stage,
  edge,
  make: { edge: async () => createSidebar, notch: async () => createNotch },
  options: {
    loadSettings: async () => mountSettings, loadWelcome: async () => mountWelcome, loadRequests: async () => mountRequests, loadInsights: async () => mountInsights,
    loadPrompt: async () => mountPrompt, loadMcp: async () => mountMcp, loadProject: async () => mountProject, loadBoard: async () => mountBoard,
  },
});

// The text is in charge: each part of it (data-beat) has a state of the app. `steps` divides a part further, so that the app
// also moves while one text goes by. `enter` comes first, then `step` with the number of the step.
const THEMES = ['original', 'neon', 'sunset', 'ocean'];
const BEATS = {
  start: { enter: () => app.goto('card:1') },
  rings: { steps: 3, step: (n) => app.goto(`card:${n}`) },
  permission: { enter() { mock.request('edit'); asking = true; return app.goto('request'); } },
  projects: { enter: () => app.goto('board') },
  project: { enter: async () => app.goto(`project:${(await edge.getProjects()).projects.find((p) => p.name === 'edgemeter').id}`) },
  insights: { enter: () => app.goto('insights:heatmap') },
  colours: { steps: THEMES.length, enter: () => app.goto('settings'), step: (n) => theme(THEMES[n]) },
  notch: { place: 'notch', enter: () => app.goto('card:1') },
  sheet: { enter: () => app.goto('dot') }, // it covers the app
  end: { enter: () => app.goto('rail') },
};
const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
const beats = [...document.querySelectorAll('[data-beat]')];
const hover = matchMedia('(hover: hover)').matches;
let run = 0; // a new number stops what the last part began
let beat = null; // the part that is shown, and its step
let step = 0;
let ready = false;
let used = false; // somebody has touched it
let asking = false; // the request is on screen

function theme(name) {
  mock.set({ settings: { theme: { name, accent: null, code: true } } });
}

/** To the edge or into the notch: it closes, moves while it is small, and opens again. */
async function move(place, still) {
  if (($('screen').dataset.place ?? 'edge') === place) return;
  await app.goto('dot');
  await wait(240);
  if (!still()) return;
  mock.set({ settings: { place } });
  await wait(60);
}

async function show(name, n) {
  const { place = 'edge', enter, step: go } = BEATS[name];
  const fresh = name !== beat;
  const mine = (run += 1);
  const still = () => mine === run;
  beat = name;
  step = n;
  if (fresh) {
    asking = false;
    mock.withdraw();
    if (name !== 'colours') theme('original');
    $('answer').textContent = name === 'permission' ? 'Try it: press Allow or Deny.' : '';
    $('tap').classList.toggle('on', name === 'start' && !used); // the other parts need its place
    await move(place, still);
    if (still()) await enter?.(still);
  }
  if (still()) await go?.(n);
}

/** The part that is coming in, and how far it has gone by. It counts shortly before its heading can be seen: the app moves at
    its own calm pace, and is there when the text is. */
function where() {
  const line = innerHeight * (innerWidth > 820 ? 0.76 : 0.92);
  const part = beats.findLast((b) => b.getBoundingClientRect().top <= line) ?? beats[0];
  const { top, height } = part.getBoundingClientRect();
  const { steps = 1 } = BEATS[part.dataset.beat];
  return [part.dataset.beat, Math.max(0, Math.min(steps - 1, Math.floor(((line - top) / height) * steps)))];
}

const REST = 90;
let last = 0;
let timer = 0;
/** At once. Only whoever races past several parts gets them no faster than one in REST ms. */
function follow() {
  const [name, n] = where();
  for (const b of beats) b.classList.toggle('on', b.dataset.beat === name);
  if (!ready || (name === beat && n === step)) return;
  clearTimeout(timer);
  const left = REST - (performance.now() - last);
  if (left > 0) { timer = setTimeout(follow, left); return; }
  last = performance.now();
  show(name, n);
}

const ORBS = { working: '#6cb6ff', waiting: '#ffb340', done: '#57e39b' };
for (const li of $('orbs').children) li.prepend(createOrb({ size: innerWidth > 820 ? 92 : 68, color: ORBS[li.dataset.state], key: `page|${li.dataset.state}`, state: li.dataset.state }));

edge.onRequests((list) => {
  if (!asking || list.length) return;
  asking = false;
  const mine = run;
  setTimeout(() => { if (mine === run) app.goto('dot'); }, 900); // long enough to see the answer arrive
  $('answer').textContent = `Answered. This small bump is all you see the rest of the time. ${hover ? 'Point at it' : 'Tap it'} to open it again.`;
});

function touched() {
  used = true;
  $('tap').classList.remove('on');
}
// The sidebar closes when something outside of it is pressed. This button does not count.
for (const type of ['pointerdown', 'pointerup']) $('tap').addEventListener(type, (event) => event.stopPropagation());
$('tap').addEventListener('click', (event) => {
  event.stopPropagation();
  touched();
  app.goto('card:1');
  $('says').textContent = hover ? 'It is yours now: point at the rings, click one to keep it open, or drag one onto the page.' : 'It is yours now: tap the rings, or drag one onto the page.';
});
// On a Mac two fingers on the sidebar open and close it. Here they scroll the page, also when the pointer rests on the app.
addEventListener('wheel', (event) => { if (!event.ctrlKey && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) event.stopImmediatePropagation(); }, { capture: true, passive: true });
// Whoever takes over keeps what is on screen until the next part of the text.
stage.addEventListener('pointerdown', (event) => { if (event.isTrusted) touched(); }, true);

edge.onSnapshot((snapshot) => app.setSnapshot(snapshot));
edge.onSettings((all) => {
  // Also when a visitor changes it in the settings of the app.
  $('screen').dataset.place = all.settings.place;
  $('screen').dataset.edge = all.settings.edge;
  app.setSettings(all.settings, all.anchorY, all.notch, all.naturalScroll, all);
});
edge.onRequests((list) => app.setRequests(list));
edge.onProjects((list) => app.setProjects(list));
edge.onCommand((command) => app.command(command));

let height = 0;
new ResizeObserver(() => {
  if (stage.clientHeight === height) return;
  height = stage.clientHeight;
  mock.set({ anchorY: anchor() });
}).observe(stage);
follow();

await app.start(await edge.getState());
await edge.refresh();
addEventListener('scroll', follow, { passive: true });
addEventListener('resize', follow, { passive: true });
ready = true;
document.documentElement.classList.add('running');
follow(); // open, so that there is something to see at once
