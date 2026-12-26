// Menu bar item and the (invisible) application menu that makes Cmd+C, Cmd+V… work in text fields.

import { Menu, Tray, nativeImage, nativeTheme } from 'electron';
import { MONEYLESS_KINDS } from '../shared/defaults.js';
import { wireTray } from './quick-actions.js';
import { ringBitmap, ringColor, ringStep } from './tray-icon.js';

const PERIODS = [['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['month', 'This month']];
const PERIOD_WORDS = { today: 'today', '7d': 'in 7 days', '30d': 'in 30 days', month: 'this month' };

/** Byte order of this platform's bitmaps, read off a red pixel. */
const RED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
let rgba;

function ringImage(percent, color = null) {
  rgba ??= nativeImage.createFromDataURL(RED).toBitmap()[0] > 128;
  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) image.addRepresentation({ scaleFactor, ...ringBitmap(percent, scaleFactor, { color, rgba }) });
  image.setTemplateImage(color === null);
  return image;
}

/** Items that are about money and tokens, not about credits. */
const withMoney = (snapshot) => (snapshot?.items ?? []).filter((i) => !MONEYLESS_KINDS.includes(i.kind));

/** Items whose ring shows a plan limit: a percentage without a budget. */
const onPlan = (snapshot) => withMoney(snapshot).filter((i) => i.budget === null && Number.isFinite(i.pct));

/** The next plan limit that will be used up before its reset: "Claude Code: 5h limit used up at about 15:40", or null. */
export function forecastLine(snapshot) {
  let next = null;
  for (const item of snapshot?.items ?? []) {
    for (const w of item.windows ?? []) {
      if (w.runsOutAt && w.runsOutAt > snapshot.generatedAt && (!next || w.runsOutAt < next.at)) next = { at: w.runsOutAt, item, w };
    }
  }
  if (!next) return null;
  const far = next.at - snapshot.generatedAt > 20 * 3600_000;
  const at = new Date(next.at).toLocaleString(undefined, { ...(far ? { weekday: 'short' } : {}), hour: 'numeric', minute: '2-digit' });
  return `${next.item.name}: ${next.w.label} limit used up at about ${at}`;
}

/** Share of all budgets, or without any, the fullest plan limit. null: nothing is measured. */
export function trayPercent(snapshot) {
  const pct = snapshot?.totals?.pct;
  if (Number.isFinite(pct)) return pct;
  const limits = onPlan(snapshot).map((i) => i.pct);
  return limits.length ? Math.max(...limits) : null;
}

function limitText(item) {
  const top = (item.windows ?? []).reduce((a, w) => (a && a.pct >= w.pct ? a : w), null);
  return `${item.name} ${Math.round(item.pct)}% of the ${top ? `${top.label} ` : ''}limit`;
}

export function trayTooltip(snapshot) {
  const totals = snapshot?.totals;
  if (!totals || !Number.isFinite(totals.spent)) return 'EdgeMeter';
  const money = (v) => {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: snapshot.currency }).format(v);
    } catch {
      return `${v.toFixed(2)} ${snapshot.currency}`;
    }
  };
  let of = '';
  let rest = '';
  if (Number.isFinite(totals.budget)) {
    // Spending of providers without a budget is not part of the budget.
    const used = totals.budget - totals.left;
    if (Math.abs(totals.spent - used) < 0.005) of = ` of ${money(totals.budget)}`;
    else rest = ` (budgets: ${money(used)} of ${money(totals.budget)})`;
  }
  const demo = snapshot.mode === 'demo' ? ' (demo)' : '';
  const limits = onPlan(snapshot).map(limitText);
  const when = PERIOD_WORDS[snapshot.period] ?? '';
  // Whoever pays a flat price did not spend this.
  const spent = (limits.length || withMoney(snapshot).some((i) => i.flat)) && !Number.isFinite(totals.budget) && withMoney(snapshot).every((i) => i.estimated)
    ? `${money(totals.spent)} at API prices ${when}`.trimEnd() : `${money(totals.spent)}${of} spent ${when}`.trimEnd() + rest;
  if (snapshot.items?.length && !withMoney(snapshot).length) return `EdgeMeter${demo}`;
  return `EdgeMeter: ${[...limits, spent].join(' · ')}${demo}`;
}

/** The first lines of the menu while there is a new version. */
function updateItems(update, actions) {
  if (!update || update.state === 'none') return [];
  const busy = { loading: `Downloading the update… ${update.percent}%`, installing: 'Installing the update…' }[update.state];
  return [
    { id: 'update', label: busy ?? (update.self ? `Update to ${update.version}` : `Get version ${update.version}…`), enabled: !busy, click: actions.update },
    { id: 'whatsnew', label: `What is new in ${update.version}…`, click: actions.whatsNew },
    { type: 'separator' },
  ];
}

/** getState: () => { visible, period, launchAtLogin, loginSupported, snapshot, theme, promptHotkey, projects, boardHotkey }. Returns { update, destroy }. */
export function createTray({ getState, actions }) {
  let picture;
  let tooltip;
  let signature;
  let open = false;
  const tray = new Tray(ringImage(null));
  const setMenu = wireTray({ tray, onToggle: actions.toggleSidebar });

  function update() {
    const s = getState();
    const percent = trayPercent(s.snapshot);
    const color = ringColor(s.snapshot?.items, s.theme, nativeTheme.shouldUseDarkColors);
    if (`${ringStep(percent)} ${color}` !== picture) {
      picture = `${ringStep(percent)} ${color}`;
      tray.setImage(ringImage(percent, color));
    }
    const tip = trayTooltip(s.snapshot);
    if (tip !== tooltip) tray.setToolTip((tooltip = tip));
    // Replacing a menu while it is open would close it under the pointer; menu-will-close catches up.
    const forecast = forecastLine(s.snapshot);
    const sig = JSON.stringify([s.visible, s.period, s.launchAtLogin, s.loginSupported, s.promptHotkey, s.projects, s.boardHotkey, forecast, s.update]);
    if (open || sig === signature) return;
    signature = sig;
    const menu = Menu.buildFromTemplate([
      ...updateItems(s.update, actions),
      ...(forecast ? [{ id: 'forecast', label: forecast, enabled: false }, { type: 'separator' }] : []),
      { id: 'toggle', label: s.visible ? 'Hide sidebar' : 'Show sidebar', click: actions.toggleVisible },
      {
        id: 'prompt', label: 'Quick prompt…', click: actions.prompt,
        // Shown only: the shortcut itself is registered for the whole system, or not at all.
        ...(s.promptHotkey ? { accelerator: s.promptHotkey, registerAccelerator: false } : {}),
      },
      ...(s.projects ? [{
        id: 'board', label: 'Project board…', click: actions.board,
        ...(s.boardHotkey ? { accelerator: s.boardHotkey, registerAccelerator: false } : {}),
      }] : []),
      { id: 'mcp', label: 'MCP servers…', click: actions.mcp },
      { type: 'separator' },
      {
        id: 'period', label: 'Period', submenu: PERIODS.map(([id, label]) => ({
          id: `period-${id}`, label, type: 'radio', checked: s.period === id, click: () => actions.setPeriod(id),
        })),
      },
      { id: 'refresh', label: 'Refresh now', click: actions.refresh },
      { type: 'separator' },
      { id: 'settings', label: 'Settings…', click: actions.settings },
      {
        id: 'login', label: 'Launch at login', type: 'checkbox', checked: s.launchAtLogin, enabled: s.loginSupported,
        click: () => actions.setLaunchAtLogin(!s.launchAtLogin),
      },
      { type: 'separator' },
      { id: 'quit', label: 'Quit EdgeMeter', click: actions.quit },
    ]);
    menu.on('menu-will-show', () => { open = true; });
    menu.on('menu-will-close', () => {
      open = false;
      setTimeout(refreshAfterClose, 0); // a click handler runs after the menu closed
    });
    setMenu(menu);
    api.menu = menu;
  }
  function refreshAfterClose() {
    if (tray.isDestroyed()) return;
    signature = undefined; // radio and checkbox items toggle themselves; go back to the real state
    update();
  }

  const api = { update, menu: null, destroy: () => tray.destroy() };
  update();
  return api;
}

export function installApplicationMenu({ actions, development }) {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'EdgeMeter',
      submenu: [
        { label: 'Settings…', accelerator: 'CommandOrControl+,', click: actions.settings },
        { type: 'separator' },
        { label: 'Quit EdgeMeter', accelerator: 'CommandOrControl+Q', click: actions.quit },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' },
      ],
    },
    ...(development ? [{ label: 'Develop', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }] }] : []),
  ]));
}
