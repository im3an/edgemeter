// The global shortcuts. Never throws; ok() says whether the wished shortcut works.

const MODIFIERS = new Set(['command', 'cmd', 'control', 'ctrl', 'commandorcontrol', 'cmdorctrl', 'alt', 'option', 'altgr', 'shift', 'super', 'meta']);

/** At least one real modifier plus exactly one key; a bare letter would swallow normal typing everywhere. */
export function isUsableAccelerator(accelerator) {
  if (typeof accelerator !== 'string' || accelerator.length > 64) return false;
  const parts = accelerator.split('+').map((p) => p.trim());
  if (parts.some((p) => !p)) return false;
  const keys = parts.filter((p) => !MODIFIERS.has(p.toLowerCase()));
  if (keys.length !== 1 || MODIFIERS.has(parts.at(-1).toLowerCase())) return false;
  const strong = parts.some((p) => MODIFIERS.has(p.toLowerCase()) && p.toLowerCase() !== 'shift');
  return strong || /^f([1-9]|1\d|2[0-4])$/i.test(keys[0]);
}

const SAME = { cmd: 'command', super: 'command', meta: 'command', ctrl: 'control', option: 'alt', cmdorctrl: 'commandorcontrol', escape: 'esc', return: 'enter' };
/** The same keys in one spelling: 'Option+Cmd+K' and 'Command+Alt+k' are one shortcut. */
export function canonical(accelerator, platform = process.platform) {
  const parts = String(accelerator).toLowerCase().split('+').map((p) => p.trim()).map((p) => SAME[p] ?? p)
    .map((p) => (p === 'commandorcontrol' ? (platform === 'darwin' ? 'command' : 'control') : p));
  return [...parts.slice(0, -1).sort(), parts.at(-1)].join('+');
}

export function createHotkey({ globalShortcut, onPress, log = () => {} }) {
  let current = null; // registered now
  let wanted = '';
  let suspended = false;
  let blocked = false; // another shortcut of ours has the same keys
  let ok = true;
  const drop = () => {
    if (current === null) return;
    try {
      globalShortcut.unregister(current);
    } catch { /* already gone */ }
    current = null;
  };
  const register = (accelerator) => {
    if (accelerator === '') return (ok = true);
    ok = false;
    if (blocked || !isUsableAccelerator(accelerator)) return ok;
    try {
      ok = globalShortcut.register(accelerator, onPress) === true;
    } catch (err) {
      log(`shortcut ${accelerator} is not valid: ${err.message}`);
    }
    if (ok) current = accelerator;
    return ok;
  };
  return {
    /** A new shortcut ends a suspension: only a real registration says whether it works. */
    set(accelerator, { taken = false } = {}) {
      if (taken === blocked && (accelerator === current || (suspended && accelerator === wanted))) return ok;
      blocked = taken;
      suspended = false;
      wanted = accelerator;
      drop();
      return register(accelerator);
    },
    /** While the shortcut recorder listens, the shortcut must reach the page instead of toggling the sidebar. */
    suspend(on) {
      if (on === suspended) return;
      suspended = on;
      if (on) drop();
      else register(wanted);
    },
    suspended: () => suspended,
    ok: () => ok,
    dispose: drop,
  };
}

/**
 * Several shortcuts of one app, an earlier one has precedence. handlers: { [name]: onPress }.
 * set({ [name]: accelerator }) · suspend(on) · ok(name) · dispose()
 */
export function createHotkeys({ globalShortcut, handlers, log = () => {}, platform = process.platform }) {
  const keys = Object.entries(handlers).map(([name, onPress]) => ({ name, wanted: '', key: createHotkey({ globalShortcut, onPress, log }) }));
  const of = (name) => keys.find((k) => k.name === name).key;
  return {
    set(wishes) {
      // Given back first: two may have changed places.
      for (const k of keys) if (k.wanted !== wishes[k.name]) k.key.dispose();
      const taken = new Set();
      for (const k of keys) {
        k.wanted = wishes[k.name];
        const same = canonical(k.wanted, platform);
        k.key.set(k.wanted, { taken: k.wanted !== '' && taken.has(same) });
        taken.add(same);
      }
    },
    suspend: (on) => keys.forEach((k) => k.key.suspend(on)),
    suspended: () => keys.some((k) => k.key.suspended()),
    ok: (name) => of(name).ok(),
    dispose: () => keys.forEach((k) => k.key.dispose()),
  };
}
