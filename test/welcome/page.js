// Mounts the welcome panel alone, with a bridge stub that records every call.
// ?fixture=two|one|three|none|unused|unpriced|huge|limits|connected|broken|v1|again|demo & locale=de-DE & bare=1 (a 1.0 bridge) & hold=1 (figures wait for t.go())
import { mountWelcome } from '/src/renderer/panels/welcome.js';
import { makeWelcome } from './fixtures.js';

const q = new URLSearchParams(location.search);
const locale = q.get('locale') || 'en-US';
const state = makeWelcome(q.get('fixture') || 'two', { locale });
const calls = [];
const listeners = new Set();
const log = (name, ...args) => calls.push([name, structuredClone(args)]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let go;
const gate = q.has('hold') ? new Promise((r) => { go = r; }) : null;
const edge = {
  getState: async () => ({ settings: state.settings, snapshot: state.snapshot }),
  saveSettings: async (s) => {
    log('saveSettings', s);
    await wait(window.t.delay);
    if (window.t.failSave) throw new Error("Error invoking remote method 'edge:save-settings': Error: The disk is full");
    state.settings = structuredClone(s);
    return { settings: s, hotkeyOk: true };
  },
  onSnapshot: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
};
if (!q.has('bare')) {
  edge.getWelcome = async () => {
    await gate;
    if (window.t.failRead) throw new Error("Error invoking remote method 'edge:get-welcome': Error: Too many open files");
    return structuredClone(state.welcome);
  };
  edge.connectClaudeLimits = async () => { log('connect'); await wait(window.t.delay); return window.t.connectResult; };
}
const root = document.getElementById('root');
const hull = document.getElementById('hull');
window.t = {
  calls, state, listeners, delay: 30, failSave: false, failRead: q.has('failread'), heights: [], done: [], closed: 0, settingsOpened: 0, go,
  connectResult: { ok: true, message: '', state: 'on' },
  snapshot: (s) => listeners.forEach((l) => l(s)),
};
const panel = mountWelcome(root, {
  edge, locale, getSettings: () => state.settings, onDone: (s) => window.t.done.push(structuredClone(s)), onClose: () => { window.t.closed += 1; },
  onSettings: q.has('nosettings') ? undefined : () => { window.t.settingsOpened += 1; },
});
window.t.panel = panel;
const fit = () => { hull.style.height = `${Math.min(712, panel.height())}px`; };
root.addEventListener('settings:resize', (e) => { window.t.heights.push(e.detail.height); fit(); });
const opened = panel.open();
fit();
if (!q.has('hold')) await opened;
document.documentElement.dataset.ready = '1';
