// Drives the real sidebar (src/renderer) inside the preview page, with the mock bridge in place of Electron.
import { createHost } from '../src/renderer/surfaces/host.js';
import { createSidebar } from '../src/renderer/surfaces/sidebar.js';
import { createNotch } from '../src/renderer/surfaces/notch.js';
import { createFloatLayer } from '../src/renderer/surfaces/float.js';
import { STOCK, THEMES } from '../src/shared/themes.js';
import { createOrb } from '../src/renderer/parts/orb.js';
import { createMock } from '../src/renderer/mock/mock-bridge.js';
import { mountSettings } from '../src/renderer/panels/settings.js';
import { mountWelcome } from '../src/renderer/panels/welcome.js';
import { mountInsights } from '../src/renderer/panels/insights.js';
import { mountRequests } from '../src/renderer/panels/requests.js';
import { mountPrompt } from '../src/renderer/panels/prompt.js';
import { mountMcp } from '../src/renderer/panels/mcp.js';
import { mountProject } from '../src/renderer/panels/project.js';
import { mountBoard } from '../src/renderer/panels/board.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const desk = $('desk');
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

const STATES = [
  ['welcome', 'First start'], ['dot', 'Idle dot'], ['peek', 'Alert'], ['rail', 'Rings'], ['card:1', 'Card'], ['pinned:2', 'Pinned'],
  ['settings', 'Settings'], ['costs', 'Token costs'],
];
const ASKS = [['command', 'Claude asks'], ['codex', 'Codex asks'], ['edit', 'File change'], ['three', 'Three at once'], ['rule', 'Always allow']];
const MAKES = [['image', 'Make an image'], ['video', 'Make a video'], ['several', 'Several pictures'], ['fail', 'Generation failed']];
const HELPS = [['prompt', 'Quick prompt'], ['mcp', 'MCP servers'], ['runsout', 'Limit runs out'], ['update', 'New version']];
const PROJECTS = [['card', 'Project card'], ['continue', 'Continue a session'], ['budget', 'Project budget'], ['board', 'Project board'], ['many', 'Many projects']];
const USAGE = [['plan', 'Subscription'], ['recap', 'Recap'], ['heatmap', 'Heatmap'], ['models', 'Models']];
const CODE = [['working', 'Working'], ['waiting', 'Needs you'], ['done', 'Done'], ['error', 'Error'], ['several', 'Several']];
const SCENES = [
  ['demo', 'Normal'], ['warn', 'Almost used up'], ['over', 'Over budget'], ['nobudget', 'No budget'], ['loading', 'Loading'],
  ['empty', 'Nothing used'], ['setup', 'Not set up'], ['error', 'Connection error'], ['one', 'One tool'], ['six', 'Six tools'], ['twelve', 'Twelve tools'], ['none', 'No tools'],
];
const SPEEDS = [[1, 'Real time'], [0.5, '0.5×'], [0.25, '0.25×'], [0.1, '0.1×']];

const anchor = () => Math.round(Math.min(stage.clientHeight * 0.44, stage.clientHeight - 280));
const { edge, mock } = createMock({ scenario: 'demo', settings: { edge: 'right' }, anchorY: anchor() });
mock.set({ notch: { width: matchMedia('(max-width:699px)').matches ? 124 : 190, height: 34, real: true } });
// Before the sidebar: it adds the calls for floating rings to the bridge. On a phone the controls below are not desktop.
const insets = { top: 34, bottom: 0 };
const layer = createFloatLayer({ root: desk, edge, insets, onOpen(id) { // a click on a floating ring whose tool waits: exactly that question
  const kind = items.find((i) => i.id === id)?.kind;
  const r = asking.find((x) => x.tool === kind);
  sidebar.command(r ? `request:${r.id}` : 'open');
  return true;
} });
let items = [];
let asking = [];
const sidebar = createHost({ stage, edge, make: { edge: async () => createSidebar, notch: async () => createNotch }, options: { loadSettings: async () => mountSettings, loadWelcome: async () => mountWelcome, loadRequests: async () => mountRequests, loadInsights: async () => mountInsights, loadPrompt: async () => mountPrompt, loadMcp: async () => mountMcp, loadProject: async () => mountProject, loadBoard: async () => mountBoard } });

let speed = 1;
let tour = 0; // a new number stops the running tour

function buttons(root, list, onPress) {
  const all = list.map(([key, label, cls]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (cls) b.className = cls;
    b.addEventListener('click', (event) => { event.stopPropagation(); onPress(key); });
    // The sidebar closes when something outside is tapped; the controls are not "outside".
    for (const type of ['pointerdown', 'pointerup']) b.addEventListener(type, (event) => event.stopPropagation());
    $(root).append(b);
    return [key, b];
  });
  return (current) => { for (const [key, b] of all) b.setAttribute('aria-pressed', String(key === current)); };
}

/** Leaves what only some demos need: the first start, questions nobody answered, and the projects, once their panel is out of sight. */
function tidy({ projects = false } = {}) {
  mock.withdraw();
  clearTimeout(offAt);
  if (!projects && projectsOn) offAt = setTimeout(() => { projectsOn = null; mock.projects('off'); }, 700 / speed);
  if (first) { first = false; scene('demo'); mock.set({ settings: { welcomed: true } }); }
}
let first = false;
let projectsOn = null; // 'demo' | 'many' | 'cards': which ones, and whether their sessions run
let offAt = null;
function withProjects(kind) {
  if (projectsOn === kind) return;
  projectsOn = kind;
  mock.projects(kind === 'cards' ? 'demo' : kind, { running: kind !== 'cards' });
}
async function firstStart() {
  await sidebar.goto('dot');
  const me = tour;
  await wait(500 / speed);
  if (me !== tour) return;
  first = true;
  mock.set({ scenario: 'first', settings: { welcomed: false } });
  sidebar.command('welcome');
}
async function ask(key) {
  for (const kind of key === 'three' ? ['command', 'codex', 'edit'] : [key]) mock.request(kind);
}

function go(state) {
  tour += 1;
  tidy();
  if (state === 'welcome') firstStart(); else sidebar.goto(state);
}

async function play() {
  const me = (tour += 1);
  tidy();
  scene('demo');
  await firstStart();
  await wait(3200 / speed);
  if (me !== tour) return;
  tidy();
  for (const [state, ms] of [['dot', 700], ['rail', 1300], ['card:0', 1200], ['card:1', 1100], ['card:2', 1100], ['pinned:2', 1200],
    ['settings', 1900], ['costs', 1900], ['dot', 1300], ['peek', 2600], ['card:1', 1600], ['insights:heatmap', 2600], ['dot', 900], ['ask', 3400], ['dot', 0]]) {
    if (me !== tour) return;
    if (state === 'ask') ask('command');
    else { tidy(); sidebar.goto(state); }
    await wait(ms / speed);
  }
}

const markState = buttons('states', [...STATES, ['play', 'Play all', 'p-play']], (key) => (key === 'play' ? play() : go(key)));
const markSpeed = buttons('speeds', SPEEDS, (n) => { speed = n; sidebar.setTimeScale(n); layer.setTimeScale(n); markSpeed(n); });
const markScene = buttons('scenes', SCENES, (key) => {
  tidy();
  scene(key);
  if (/^dot|^peek/.test(now)) go('rail');
});
/* The orb by itself, as large as it is nowhere in the app, so that it can be looked at. */
const ORBS = [['loading', 'Loading', 'Something is being read or opened. The light flows quickly.'], ['working', 'Working', 'A session is busy. The light flows calmly.'],
  ['waiting', 'Needs you', 'A session has a question. The light gathers in amber and breathes.'], ['done', 'Finished', 'The light is even and green, and rests.'],
  ['error', 'Error', 'The light sinks down in red, and stays there.'], ['idle', 'Quiet', 'Nothing goes on. It is dim and stands still.']];
let orbNow = 'loading';
let orbTint = STOCK[4];
function showOrb() {
  $('orb').replaceChildren(createOrb({ size: 112, color: orbTint, key: 'show', state: orbNow }));
  $('orbnote').textContent = ORBS.find(([key]) => key === orbNow)[2];
}
const markOrb = buttons('orbs', ORBS.map(([key, name]) => [key, name]), (key) => { orbNow = key; markOrb(key); showOrb(); });
const markTint = buttons('orbtints', STOCK.map((c) => [c, '']), (c) => { orbTint = c; markTint(c); showOrb(); });
STOCK.forEach((c, i) => {
  const b = $('orbtints').children[i];
  const dot = document.createElement('i');
  dot.style.setProperty('--c', c);
  b.append(dot);
  b.setAttribute('aria-label', `Colour ${i + 1}`);
});
markOrb(orbNow); markTint(orbTint); showOrb();
buttons('projects', PROJECTS, async (key) => {
  const me = (tour += 1);
  tidy({ projects: true });
  const later = async (ms) => { await wait(ms / speed); return me === tour; };
  if (sceneNow !== 'demo') scene('demo');
  projectsOn = null; // every time from the beginning
  withProjects(key === 'many' ? 'many' : 'demo');
  if (key === 'board' || key === 'many') {
    if (!await later(260)) return; // the rings get their sessions first
    await sidebar.goto('board');
    // It is a question's turn while the board is open: the row says so, and leads there.
    if (key === 'board' && await later(1700)) mock.request('command');
    return;
  }
  // From the card of a tool, the way somebody would go.
  const [ring, project] = { card: [1, 0], continue: [1, 2], budget: [0, 1] }[key];
  await sidebar.goto(`card:${ring}`);
  if (!await later(1000)) return;
  await sidebar.goto(`project:project-${project}`);
  if (key === 'continue' && await later(1500)) stage.querySelector('.project .pj-go')?.click();
  if (key === 'budget' && await later(1500)) {
    stage.querySelector('.project .pj-budget')?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    if (!await later(700)) return;
    mock.projectSpend('project-1', 3.2);
    if (await later(1700)) mock.projectSpend('project-1', 7.4);
  }
});
buttons('code', CODE, (key) => {
  tour += 1;
  tidy({ projects: true });
  withProjects('cards');
  mock.sessions(1, ...(key === 'several' ? ['working', 'waiting', 'working', 'done'] : [key]));
  mock.sessions(0, ...(key === 'several' ? ['working'] : []));
  if (!/^(card|pinned):1/.test(now)) sidebar.goto('card:1');
});
buttons('floats', [['out', 'Pull one out'], ['back', 'Put all back']], async (key) => {
  tour += 1;
  tidy();
  if (key === 'back') { for (const { id } of layer.floats.list()) layer.recall(id); return; }
  await sidebar.goto('rail');
  const me = tour;
  await wait(650 / speed);
  if (me !== tour) return;
  const { place } = sidebar.inspect();
  const nodes = [...stage.querySelectorAll('.meter:not([inert])')];
  const i = Math.min(1, nodes.length - 1);
  const { items } = (await edge.getState()).snapshot ?? { items: [] };
  const free = items.filter((it) => !layer.floats.has(it.id));
  if (!free[i]) return;
  const top = desk.dataset.place === 'notch';
  layer.launch(free[i].id, top ? { x: place.rings[i], y: place.ringsY[i] } : { x: desk.dataset.edge === 'left' ? 36 : stage.clientWidth - 36, y: place.rings[i] });
});
const markUsage = buttons('usage', USAGE, async (key) => {
  tour += 1;
  tidy();
  usage = key;
  if (sceneNow !== 'plan') {
    // The rings and cards behind the panel get their new numbers when it is open: until then nothing else shall move.
    if (key !== 'plan') { held = true; setTimeout(letIn, 1100 / speed); }
    scene('plan');
  }
  await sidebar.goto(key === 'plan' ? 'card:1' : `insights:${key}`);
  markUsage(usage);
});
// How long it takes here: long enough to see the ring fill, short enough to wait for.
const TAKES = { image: 6000, video: 10000 };
buttons('makes', MAKES, async (key) => {
  tour += 1;
  tidy();
  const out = layer.floats.has('higgsfield');
  const top = desk.dataset.place === 'notch';
  // The closed island says it itself. At the edge the rings are open, so that there is something to see.
  if (!out && now !== (top ? 'dot' : 'rail')) sidebar.goto(top ? 'dot' : 'rail');
  const make = (type, ms) => {
    const id = mock.make(type, { expect: ms / speed });
    setTimeout(() => { if (key === 'fail') mock.fail(id); else mock.finish(id); }, ms / speed);
  };
  await wait((out ? 0 : 450) / speed);
  if (key !== 'several') { make(key === 'video' ? 'video' : 'image', key === 'fail' ? 3500 : TAKES[key]); return; }
  for (const [type, ms] of [['image', 5000], ['image', 5600], ['video', 7600]]) make(type, ms);
});
buttons('helps', HELPS, async (key) => {
  tour += 1;
  tidy();
  if (key === 'update') {
    mock.set({ update: { state: 'available', version: '1.10.0', page: 'https://github.com/im3an/edgemeter/releases', percent: 0, message: '', self: true } });
    sidebar.command('settings');
    return;
  }
  if (key !== 'runsout') { sidebar.command(key); return; }
  scene('runsout');
  sidebar.goto('card:1');
});
buttons('asks', ASKS, (key) => { 
  tour += 1;
  if (now === 'welcome') tidy();
  if (/^(welcome|settings|costs|insights)/.test(now)) sidebar.goto('rail'); // behind settings it would only mark the gear
  ask(key);
});
buttons('events', [['spend', 'Spend €0.20'], ['cross', 'Pass a limit'], ['reset', 'New day']], (key) => {
  tour += 1;
  tidy();
  if (key === 'cross') { sidebar.goto('dot'); wait(450 / speed).then(() => mock.cross(1)); return; }
  if (/^dot/.test(now)) sidebar.goto('rail');
  if (key === 'spend') mock.spend(1, 0.2); else mock.reset(1);
});
const markTheme = buttons('themes', Object.entries(THEMES).map(([key, t]) => [key, t.name]), (key) => mock.set({ settings: { theme: { name: key, accent: null, code: true } } }));
for (const [i, t] of Object.values(THEMES).entries()) {
  const dots = document.createElement('i');
  dots.className = 'p-dots';
  dots.style.background = `linear-gradient(90deg, ${[0, 1, 2].map((n) => `${t.colors[n]} ${n * 10}px ${n * 10 + 10}px`).join(',')})`;
  $('themes').children[i].prepend(dots);
}
const markEdge = buttons('edges', [['right', 'Right edge'], ['left', 'Left edge'], ['notch', 'Notch']], (key) => {
  tour += 1;
  mock.set({ settings: key === 'notch' ? { place: 'notch' } : { place: 'edge', edge: key } });
});

let sceneNow = 'demo';
let usage = null;
function scene(key) { sceneNow = key; mock.set({ scenario: key }); markScene(key); }

let now = 'dot';
function onState(state) {
  now = state;
  const name = STATES.find(([key]) => key.split(':')[0] === state.split(':')[0]);
  if (!/^insights/.test(state) && !(usage === 'plan' && /^(card|rail)/.test(state))) { usage = null; markUsage(null); }
  $('now').textContent = state === 'request' ? 'Permission' : state === 'insights' ? 'Insights' : state === 'prompt' ? 'Quick prompt' : state === 'mcp' ? 'MCP servers' : state === 'project' ? 'Project' : state === 'board' ? 'Project board' : name ? name[1] : 'Idle dot';
  markState(name?.[0]);
}

let held = false;
async function letIn() {
  held = false;
  sidebar.setSnapshot((await edge.getState()).snapshot);
}
edge.onSnapshot((s) => {
  items = s?.items ?? [];
  if (!held) sidebar.setSnapshot(s);
  const top = (s?.items ?? []).reduce((a, i) => (i.pct !== null && !(a?.pct >= i.pct) ? i : a), null); // closest to its limit, like the real one
  const pct = top?.pct ?? 0;
  $('tray').setAttribute('stroke-dasharray', `${Math.min(100, pct)} 100`);
  $('traytext').textContent = top ? `${Math.round(pct)}%` : '–';
});
edge.onSettings((payload) => {
  const { settings } = payload;
  desk.dataset.edge = settings.edge;
  desk.dataset.place = settings.place ?? 'edge';
  sidebar.setSettings(settings, payload.anchorY, payload.notch, payload.naturalScroll, payload);
  markEdge(settings.place === 'notch' ? 'notch' : settings.edge);
  markTheme(payload.settings.theme?.name ?? 'original');
});
edge.onRequests((list) => { asking = list; sidebar.setRequests(list); });
edge.onProjects((list) => sidebar.setProjects(list));
edge.onCommand((c) => sidebar.command(c));
sidebar.onState(onState);

/* On a phone the controls are a small window: these lead to each part of them. */
const side = document.querySelector('.p-side');
const parts = [...side.querySelectorAll('.p-group')].map((group) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = group.querySelector('h2').textContent.replace(/^New: the o/, 'O');
  b.addEventListener('click', () => group.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
  $('jump').append(b);
  return { group, b };
});
let part = null;
function whichPart() {
  if (getComputedStyle($('jump')).display === 'none') return;
  const top = side.getBoundingClientRect().top + 90;
  const end = side.scrollTop + side.clientHeight > side.scrollHeight - 4;
  const now = end ? parts.at(-1) : parts.findLast(({ group }) => group.getBoundingClientRect().top <= top) ?? parts[0];
  if (now === part) return;
  part?.b.removeAttribute('aria-current');
  part = now;
  part.b.setAttribute('aria-current', 'true');
  const [box, bar] = [part.b.getBoundingClientRect(), $('jump').getBoundingClientRect()];
  $('jump').scrollBy({ left: box.left - bar.left - 40, behavior: 'smooth' });
}
side.addEventListener('scroll', whichPart, { passive: true });
whichPart();

const clock = () => { $('day').textContent = new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(); $('clock').textContent = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(); };
clock();
setInterval(clock, 10000);
if (matchMedia('(hover: none)').matches) $('makenote').textContent = 'The finished picture pops out of the black. Tap it to open it, or press a stack to spread it.';
if (matchMedia('(hover: none)').matches) $('hint').textContent = "This screen is your Mac's screen. Tap the small dot on the edge or swipe it out, drag a ring away, or press a state below.";
let size = 0;
new ResizeObserver(() => {
  insets.bottom = matchMedia('(max-width:699px)').matches ? 216 : 0;
  if (stage.clientHeight !== size) { size = stage.clientHeight; mock.set({ anchorY: anchor() }); }
}).observe(stage);

markSpeed(1); markScene('demo'); markEdge('right'); markTheme('original'); onState('dot');
start();
async function start() {
  await sidebar.start(await edge.getState());
  await edge.refresh();
  await wait(500);
  if (tour === 0) sidebar.goto('card:1'); // open mid-use, so there is something to see at once
}
