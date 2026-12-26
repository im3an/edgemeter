// A small app around src/main/floating.js: one overlay window with the body of host.js, and nothing else of EdgeMeter.
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, protocol, screen, systemPreferences } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFloating } from '../../../src/main/floating.js';
import { createHandler, SCHEME } from '../../../src/main/protocol.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
app.setPath('userData', process.env.FLOAT_TEST_DATA);
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.on('window-all-closed', () => {});
// Not awaited at the top level: Electron is only ready once this module has been evaluated.
app.whenReady().then(run).catch((err) => { console.error(err); app.exit(1); });

async function run() {
protocol.handle(SCHEME, createHandler({ renderer: path.join(root, 'src/renderer'), shared: path.join(root, 'src/shared'), src: path.join(root, 'src'), test: path.join(root, 'test') }));

const side = process.env.FLOAT_TEST_SIDE ?? 'right';
const area = screen.getPrimaryDisplay().workArea;
const width = side === 'top' ? 640 : 480;
const bounds = { width, height: Math.min(680, area.height), y: area.y, x: side === 'left' ? area.x : side === 'top' ? Math.round(area.x + (area.width - width) / 2) : area.x + area.width - width };
const win = new BrowserWindow({
  ...bounds, frame: false, transparent: true, backgroundColor: '#00000000', focusable: false, alwaysOnTop: true, resizable: false, show: false,
  webPreferences: { preload: path.join(here, 'overlay-preload.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false },
});
const colors = ['#f0a35e', '#6cb6ff', '#a78bfa', '#4ff0b7'];
const items = ['claude', 'codex', 'cursor', 'gemini'].map((id, i) => ({ id, icon: id, color: colors[i], name: id, title: id, status: 'ok', pct: 30 + 15 * i, spent: 3, left: 4, tokens: { total: 5 } }));
let settings = {
  place: side === 'top' ? 'notch' : 'edge', edge: side, currency: 'EUR', ringLabel: 'percent', theme: { name: 'original' },
  providers: items.map((i) => ({ id: i.id, name: i.name, icon: i.icon, color: i.color, enabled: true })), floating: JSON.parse(process.env.FLOAT_TEST_RINGS ?? '[]'),
};
const seen = { saves: [], drags: [], logs: [], sent: [] };
let visible = true;
const notch = { width: 200, height: 32, real: true };
const overlay = { win, isVisible: () => visible, anchorY: () => bounds.height / 2, notch: () => notch, guard: { dragging: (on) => seen.drags.push(on) } };
const floating = createFloating({
  electron: { BrowserWindow, screen, ipcMain, Menu, globalShortcut, systemPreferences },
  preload: path.join(root, 'src/main/float-preload.cjs'), overlay: () => overlay, getSettings: () => settings, getSnapshot: () => ({ currency: 'EUR', items }),
  save(change) { settings = { ...settings, ...change }; seen.saves.push(change); floating.sync(); },
  send: (list) => { seen.sent.push(list); if (!win.isDestroyed()) win.webContents.send('edge:floating', list); },
  log: (...a) => seen.logs.push(a.map((x) => x?.stack ?? String(x)).join(' ')),
});
for (const [channel, name] of [['edge:float-start', 'start'], ['edge:float-move', 'move'], ['edge:float-end', 'end'], ['edge:float-dock', 'dock']]) {
  ipcMain.on(channel, (_event, ...args) => { try { floating.fromPage[name](...args); } catch (err) { seen.logs.push(`${name}: ${err.message}`); } });
}
ipcMain.handle('test:state', () => ({ side, items, notch, anchorY: bounds.height / 2 }));
await win.loadURL('edge://app/test/floating/app/overlay.html');
win.showInactive();
floating.sync();
app.on('before-quit', () => floating.stop());
globalThis.floatTest = { floating, seen, win, getSettings: () => settings, setSettings: (s) => { settings = { ...settings, ...s }; floating.sync(); }, setVisible: (v) => { visible = v; } };
}
