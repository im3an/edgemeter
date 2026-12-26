import { SETTINGS_VERSION } from '../shared/defaults.js';

const seen = { version: SETTINGS_VERSION, snapshots: [], settings: [], commands: [], projects: [], moves: [], leaves: 0 };
window.seen = seen;
window.edge.onSnapshot((s) => seen.snapshots.push(s));
window.edge.onSettings((s) => seen.settings.push(s));
window.edge.onCommand((c) => seen.commands.push(c));
window.edge.onProjects((l) => seen.projects.push(l));
document.addEventListener('pointermove', (e) => seen.moves.push([e.clientX, e.clientY, e.screenX, e.screenY]));
document.documentElement.addEventListener('pointerleave', () => { seen.leaves += 1; });
seen.state = await window.edge.getState();
seen.ready = true;
