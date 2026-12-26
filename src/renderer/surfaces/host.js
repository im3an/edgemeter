// Shows the sidebar at the edge or the island at the notch, whichever the settings ask for, and swaps them live.
// To the outside it is one of them: the same methods, the same states.

/**
 * createHost({ stage, edge, make }): make = { edge, notch }, two functions that resolve to createSidebar and createNotch;
 * the one that is not needed is never loaded. `options` go to both (the panel loaders).
 */
export function createHost({ stage, edge, make, options = {} }) {
  const watchers = new Set();
  const basis = stage.className.split(/\s+/).filter((c) => c && c !== 'edge-stage' && c !== 'notch-stage').join(' ');
  let current = null;
  let place = null;
  let payload = {}; // the newest { settings, anchorY, notch, naturalScroll }
  let snapshot;
  let requests = [];
  let projects = null; // edge.getProjects(), while they are switched on
  let speed = 1;
  let unwatch = null;
  let turn = 0;
  let dead = false;

  const placeOf = (settings) => (settings?.place === 'notch' ? 'notch' : 'edge');

  function clear() {
    unwatch?.();
    current?.destroy();
    current = null;
    stage.replaceChildren();
    for (const name of Object.keys(stage.dataset)) delete stage.dataset[name];
    for (const name of stage.getAttributeNames()) if (name.startsWith('data-')) stage.removeAttribute(name);
    stage.removeAttribute('style');
    stage.className = basis;
  }

  /** Puts the right one on the stage. `greet`: somebody has just moved it, so it shows where it is now. */
  async function mount(state, greet, wanted = placeOf(state.settings)) {
    const mine = (turn += 1);
    place = wanted;
    try {
      await put(state, greet, wanted, mine);
    } catch (error) {
      if (wanted === 'edge' || dead || mine !== turn) throw error;
      console.error('The island could not be shown, so the sidebar stays at the edge', error);
      await put(state, greet, 'edge', mine);
    }
  }

  async function put(state, greet, wanted, mine) {
    const create = await make[wanted]();
    if (dead || mine !== turn) return;
    clear();
    if (wanted === 'edge') stage.classList.add('edge-stage');
    current = create({ stage, edge, ...options });
    current.setTimeScale(speed);
    unwatch = current.onState((name) => { for (const cb of watchers) cb(name); });
    const now = current;
    // What has come in while it was loading is newer than `state`.
    await now.start({ ...state, ...payload, snapshot: snapshot === undefined ? state.snapshot : snapshot, requests });
    if (projects && now === current && !dead) now.setProjects(projects);
    if (greet && now === current && !dead) now.command('open');
  }

  /** What changes later comes through setProjects(). */
  async function readProjects() {
    try {
      const list = await edge.getProjects?.();
      if (list && !dead && !projects?.enabled) api.setProjects(list);
    } catch (error) { console.error(error); }
  }

  const api = {
    async start(state) {
      requests = state.requests ?? [];
      snapshot = snapshot ?? state.snapshot;
      if (state.settings?.projects) readProjects();
      await mount(state, false);
    },
    setSnapshot(next) { snapshot = next; current?.setSnapshot(next); },
    setSettings(settings, anchorY, notch, naturalScroll, more) {
      const given = { settings, anchorY, notch, naturalScroll };
      if (place !== null && settings?.projects && !projects?.enabled) readProjects();
      else if (settings && !settings.projects && projects?.enabled) api.setProjects({ enabled: false, since: null, projects: [] });
      for (const [key, value] of Object.entries(given)) if (value !== undefined) payload[key] = value;
      if (place !== null && placeOf(settings) !== place) mount(payload, true).catch((error) => console.error(error));
      else current?.setSettings(settings, anchorY, notch, naturalScroll, more);
    },
    setRequests(list) { requests = list ?? []; current?.setRequests(requests); },
    setProjects(list) { projects = list ?? null; current?.setProjects(projects); },
    command(name) { current?.command(name); },
    goto: async (state) => { await current?.goto(state); },
    setTimeScale(value) { speed = value; current?.setTimeScale(value); },
    onState(cb) {
      watchers.add(cb);
      return () => watchers.delete(cb);
    },
    inspect: () => current?.inspect(),
    destroy() {
      dead = true;
      clear();
    },
  };
  return api;
}
