// Projects (docs/architecture.md): what each one costs, its budget, what runs in it, and its last sessions.
//
// With the setting off nothing here reads a log or writes a file. Folders, names and titles of sessions never leave this
// module but for a page of the app and the program the user opens; a page never gets a path. None of it is ever logged.
import fs from 'node:fs/promises';
import { isAbove } from '../data/archive.js';
import { dayStart, localLabel } from '../data/periods.js';
import { costOf } from '../data/prices.js';
import { modelTitle } from '../data/titles.js';
import { createIds } from '../main/projects.js';
import { COUNTED, NONE, createCounts, isSet, readCell } from './counts.js';
import { createDemo } from './demo.js';
import { createFile } from './file.js';
import { automaticColor, automaticName, clean, hintsFor } from './names.js';
import { createRoots } from './roots.js';
import { createTalks } from './talks.js';

const EVERY = 60_000; // the net below the news from the engine; also notices midnight
const SOON = 200;
const SAVE_AFTER = 30_000;
const TELL_EVERY = 1000;
const ASK_AGAIN = 60_000; // where a session is, if that could not be said
const MOST_SINGLE = 60; // folders without a project in the list of the quick prompt; projects are all in it, any of them may ask for it
const RANK = { waiting: 0, error: 1, working: 2, done: 3 };
const OFF = 'Projects are switched off in the settings.';
const GONE = 'This project is not there any more.';
const no = (message) => ({ ok: false, message });
const isFolder = (folder) => fs.stat(folder).then((s) => s.isDirectory(), () => false);

/** What the user may set. Returns the change in the form it is kept in, or a message. */
function checkChange(change) {
  const out = {};
  for (const [field, value] of Object.entries(change)) {
    if (field === 'name') {
      if (value !== null && typeof value !== 'string') return 'This is not a name.';
      out.name = clean(value ?? '', 40) || null;
    } else if (field === 'color') {
      if (value !== null && !(typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value))) return 'This is not a colour.';
      out.color = value && value.toLowerCase();
    } else if (field === 'icon') {
      if (value !== null && !(typeof value === 'string' && /^[a-z]{1,16}$/.test(value))) return 'This is not an icon.';
      out.icon = value;
    } else if (field === 'budget') {
      if (value !== null && !(typeof value === 'number' && Number.isFinite(value) && value <= 1e9)) return 'This is not an amount.';
      out.budget = value > 0 ? value : null;
    } else return 'This cannot be changed.';
  }
  return out;
}

function money(value, currency) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

/**
 * prices, fx: those of the engine. sessions: list() of src/main/code-states.js. launcher: src/main/launch.js.
 * recent: src/main/projects.js, for the quick prompt. idOf(folder): the ids both use. open: src/main/quick-actions.js.
 * notify({ title, body, opens }). onChange(list), at most once a second. processes, platform, every: for tests.
 */
export function createProjects18({
  home, env = {}, dataDir, getSettings, prices = null, fx = null, sessions = null, launcher = null, recent = null, idOf = createIds(), open = null,
  notify = () => {}, log = () => {}, now = Date.now, onChange = () => {}, processes, platform, every = EVERY,
}) {
  const roots = createRoots({ home });
  const file = createFile({ dir: dataDir, log });
  const colorOf = (folder) => automaticColor({ was: [], folder });
  let realHome = home;
  let demo = null;
  let counts = null; // null: switched off, or demo
  let talks = null;
  let tools = [];
  let active = false; // somebody is at the screen
  let reading = false; // for the first time
  let looking = null;
  let again = false;
  let lookedAt = -Infinity;
  let day = '';
  let timer = null;
  let soon = null;
  let saver = null;
  let teller = null;
  let toldAt = -Infinity;
  let said = '';
  let saveProblem = '';
  let places = new Map(); // id -> { folder, name }: targets of the quick prompt
  const opened = new Map(); // sessions that were just opened, see talks.js: switching off and on does not close them
  const whereabouts = new Map(); // session -> { from, key, at }

  const enabled = () => getSettings().projects === true;

  /* ---- money ---- */

  function pricing() {
    const settings = getSettings();
    const shown = fx?.display(settings, now()) ?? { currency: settings.currency, rate: 1 };
    const known = new Map();
    /** Price of one token of each kind in the display currency; null without a price for the model. */
    const costs = (key) => {
      if (!known.has(key)) {
        const { size, fast, us, model } = readCell(key);
        const rate = prices?.effective(model, settings.rates);
        const none = { input: 0, output: 0, cacheRead: 0, write5m: 0, write1h: 0, searches: 0, fast, us, above: Boolean(rate) && isAbove(size, prices.threshold(prices.resolve(model).price)) };
        known.set(key, rate ? ['input', 'output', 'cacheRead', 'write5m', 'write1h', 'searches'].map((f) => costOf({ ...none, [f]: 1 }, rate) * shown.rate) : null);
      }
      return known.get(key);
    };
    return {
      ...shown,
      /** Adds the cells of a day to { spent, tokens }. */
      add(sum, cells) {
        for (const [key, counted] of cells ?? []) {
          const cost = costs(key);
          for (let i = 0; i < counted.length; i += 1) {
            if (i < 5) sum.tokens += counted[i];
            if (cost) sum.spent += counted[i] * cost[i];
          }
        }
        return sum;
      },
      priced: (key) => costs(key) !== null,
      budget(b) {
        if (!b) return null;
        if (b.currency === shown.currency) return b.amount;
        const from = fx?.perUsd(b.currency) ?? b.rate;
        return from ? Math.round((b.amount / from) * shown.rate * 100) / 100 : null;
      },
    };
  }
  /** Tools somebody pays a flat price for: an amount is only what their tokens would cost at API prices. */
  const flatTools = () => new Set(getSettings().providers.filter((p) => COUNTED[p.kind] && (p.plan || p.ringSource === 'plan')).map((p) => p.kind));

  function sums(p, price) {
    const today = { spent: 0, tokens: 0 };
    const month = { spent: 0, tokens: 0 };
    const flat = flatTools();
    let isFlat = false;
    const at = counts.today();
    for (const [label, cells] of counts.days(p)) {
      if (label.slice(0, 7) !== at.slice(0, 7)) continue;
      price.add(month, cells);
      if (label === at) price.add(today, cells);
      isFlat ||= flat.size > 0 && [...cells.keys()].some((key) => flat.has(readCell(key).tool));
    }
    return { today, month, flat: isFlat };
  }
  // Not rounded up: a budget is reached when it is. The rest is for sums of fractions.
  const levelOf = (pct) => (pct >= 100 - 1e-6 ? 'over' : pct >= getSettings().warnAt - 1e-6 ? 'warn' : 'ok');
  const standing = (month, budget) => {
    const pct = budget ? (month.spent / budget) * 100 : null;
    return { budget, pct, status: pct === null ? null : levelOf(pct) };
  };

  /* ---- what runs where ---- */

  const listed = (p) => counts.days(p).size > 0 || p.name || p.color || p.icon || p.budget;

  /** Key of the project a session runs in, or null. What is not known yet is looked up, and told when it is. */
  function whereIs(s) {
    if (s.folder) {
      const key = counts.keyOf(s.folder, s.start || s.folder);
      if (key) return key;
    }
    const from = `${s.folder}\n${s.start}`;
    const known = whereabouts.get(s.id);
    if (known?.from === from && (known.key || known.at === null || Math.abs(now() - known.at) < ASK_AGAIN)) return known.key && counts.projects.has(known.key) ? known.key : null;
    const mine = counts;
    const entry = { from, key: null, at: null }; // at: null while it is being looked up
    if (whereabouts.size > 500) whereabouts.clear();
    whereabouts.set(s.id, entry);
    (async () => {
      const folder = s.folder || await mine.folderOfSession(s.providerId, s.thread ?? '');
      let key = folder ? await mine.settled(folder, s.start || folder) : NONE;
      if (!key && !folder && s.project) {
        // A request says only the name of its folder.
        const same = [...mine.projects.values()].filter((p) => listedIn(mine, p) && automaticName(p.folder, realHome) === s.project);
        if (same.length === 1) key = same[0].key;
      }
      entry.key = key || null;
    })().catch(() => {}).finally(() => {
      entry.at = now();
      if (entry.key && mine === counts) tell();
    });
    return null;
  }
  const listedIn = (which, p) => which === counts && listed(p);

  function running(keyOfSession) {
    const by = new Map();
    for (const s of sessions?.list?.() ?? []) {
      const key = keyOfSession(s);
      if (key) by.set(key, [...by.get(key) ?? [], s]);
    }
    return by;
  }
  /** What a summary says about the sessions in a project. */
  function activity(list = []) {
    const sorted = [...list].sort((a, b) => RANK[a.state] - RANK[b.state] || b.since - a.since);
    const asked = list.filter((s) => s.requestId).sort((a, b) => a.since - b.since)[0];
    return {
      activity: sorted[0]?.state ?? null,
      sessions: sorted.map(({ id, providerId, state, since, detail }) => ({ id, providerId, state, since, detail: detail ?? null })),
      requestId: asked?.requestId ?? null,
    };
  }

  /* ---- lists ---- */

  function summaries(only = null) {
    const price = pricing();
    if (demo) {
      const all = demo.projects();
      const by = running((s) => all.find((p) => p.folderName === s.project)?.key);
      const flat = flatTools();
      return all.filter((p) => !only || p.id === only).map(({ usd, key, folderName: _f, ...p }) => {
        const figures = (x) => ({ spent: x * price.rate, tokens: Math.round(x * 1.9e6) });
        const month = figures(usd.month);
        return { ...p, ...activity(by.get(key)), today: figures(usd.today), month, flat: demo.details(p.id).tools.some((t) => flat.has(t)), ...standing(month, usd.budget && usd.budget * price.rate) };
      });
    }
    const by = running(whereIs);
    const all = [...counts.projects.values()].filter((p) => listed(p) || by.has(p.key));
    for (const p of all) p.shown = p.name ?? automaticName(p.folder, realHome);
    const hints = hintsFor(all, realHome);
    return all.filter((p) => !only || idOf(p.folder) === only).map((p) => {
      const { today, month, flat } = sums(p, price);
      const runs = by.get(p.key) ?? [];
      return {
        id: idOf(p.folder), name: p.shown, hint: hints.get(p.key), color: p.color ?? automaticColor(p), icon: p.icon,
        own: { name: p.name !== null, color: p.color !== null, icon: p.icon !== null },
        lastUsed: Math.round(Math.max(p.lastUsed, ...runs.map((s) => s.since))), ...activity(runs), today, month, flat, ...standing(month, price.budget(p.budget)),
      };
    }).sort((a, b) => b.lastUsed - a.lastUsed || (a.id < b.id ? -1 : 1));
  }

  function list() {
    // kept: there is still something to delete.
    if (!enabled() || (!demo && !counts)) return { enabled: false, since: null, projects: [], kept: file.exists() };
    return { enabled: true, since: demo ? dayStart(now(), -29) : counts.since, projects: summaries(), reading };
  }

  function tell() {
    if (teller) return;
    const wait = Math.max(0, Math.min(TELL_EVERY, toldAt + TELL_EVERY - now()));
    teller = setTimeout(() => {
      teller = null;
      const next = list();
      const text = JSON.stringify(next);
      if (text === said) return;
      said = text;
      toldAt = now();
      onChange(next);
    }, wait);
    teller.unref?.();
  }

  const byId = (id) => [...counts?.projects.values() ?? []].find((p) => idOf(p.folder) === id) ?? null;

  async function get(id) {
    if (!enabled() || (!demo && !counts)) return null;
    const [summary] = summaries(id);
    if (!summary) return null;
    const price = pricing();
    if (demo) {
      const more = demo.details(id);
      return {
        ...summary, ...more, byModel: more.byModel.map(({ title, usd }) => ({ title, spent: usd * price.rate, tokens: Math.round(usd * 1.9e6) })),
        days: more.days.map(({ date, usd }) => ({ date, spent: usd * price.rate })),
      };
    }
    const p = byId(id);
    const days = counts.days(p);
    const today = counts.today();
    const models = new Map();
    const used = new Map();
    for (const [label, cells] of days) {
      for (const [key, counted] of cells) {
        const { tool, model } = readCell(key);
        if ((used.get(tool) ?? '') < label) used.set(tool, label);
        if (label.slice(0, 7) !== today.slice(0, 7)) continue;
        const title = modelTitle(model);
        if (!models.has(title)) models.set(title, { title, spent: 0, tokens: 0, priced: false });
        const m = models.get(title);
        price.add(m, [[key, counted]]);
        m.priced ||= price.priced(key);
      }
    }
    const t = now();
    const resume = await talks.list({ key: p.key, folder: p.folder, moved: p.moved, folders: [p.folder, ...p.was, ...counts.foldersOf(p.key)], shown: summary.name }, tools);
    return {
      ...summary, resume, tools: [...used].sort((a, b) => (a[1] < b[1] ? 1 : -1)).map(([tool]) => tool),
      // Without a price nobody knows what it cost; zero would be a claim.
      byModel: [...models.values()].filter((m) => m.tokens > 0).sort((a, b) => b.spent - a.spent || b.tokens - a.tokens)
        .map(({ title, spent, tokens, priced }) => ({ title, spent: priced ? spent : null, tokens })),
      days: Array.from({ length: 30 }, (_, i) => localLabel(dayStart(t, i - 29))).map((date) => ({ date, spent: price.add({ spent: 0, tokens: 0 }, days.get(date)).spent })),
    };
  }

  /* ---- budgets ---- */

  /** quiet: what has been passed already is old news, because the user has just set the budget. */
  function checkBudgets(quiet = null) {
    if (!isSet(now())) return false;
    const settings = getSettings();
    const price = pricing();
    const month = counts.today().slice(0, 7);
    let changed = false;
    for (const p of counts.projects.values()) {
      const budget = price.budget(p.budget);
      if (!budget) {
        changed ||= p.told !== null;
        p.told = null;
        continue;
      }
      const { month: spent, flat } = sums(p, price);
      const { pct, status } = standing(spent, budget);
      const before = p.told?.month === month ? p.told : null;
      const over = status === 'over';
      const warn = over || status === 'warn';
      const next = { month, warnAt: settings.warnAt, warn: warn || Boolean(before?.warn && before.warnAt === settings.warnAt), over: over || Boolean(before?.over) };
      if (JSON.stringify(next) === JSON.stringify(p.told)) continue;
      const sayOver = next.over && !before?.over;
      const sayWarn = !sayOver && next.warn && !before?.warn;
      // Another threshold, or a budget that was set a moment ago: only remembered.
      const old = p === quiet || (p.told && p.told.warnAt !== settings.warnAt);
      p.told = next;
      changed = true;
      if (old || !(sayOver || sayWarn) || !settings.notifications || !settings.welcomed) continue;
      const name = p.name ?? automaticName(p.folder, realHome);
      notify({
        title: sayOver ? `${name}: budget reached` : `${name}: ${Math.floor(pct)}% of its budget used`,
        body: `About ${money(spent.spent, price.currency)} of ${money(budget, price.currency)} ${flat ? 'at API prices ' : ''}this month.`,
        opens: `project:${idOf(p.folder)}`,
      });
    }
    return changed;
  }

  /* ---- reading and saving ---- */

  function save() {
    clearTimeout(saver);
    saver = null;
    if (!counts) return true;
    try {
      file.save(counts.data());
      saveProblem = '';
      return true;
    } catch (err) {
      const what = err.code ?? err.name;
      if (what !== saveProblem) log(`projects: the data could not be saved (${what})`);
      saveProblem = what;
      return false;
    }
  }
  function saveSoon() {
    saver ??= setTimeout(save, SAVE_AFTER);
    saver.unref?.();
  }

  async function round() {
    const mine = counts;
    realHome = await roots.home();
    const thorough = Math.abs(now() - lookedAt) >= every * 0.9;
    if (thorough) lookedAt = now();
    const changed = await mine.round(tools, thorough);
    if (mine !== counts) return;
    reading = false;
    if (isSet(now()) && mine.today() !== day) {
      if (day) mine.prune();
      day = mine.today();
    }
    if (checkBudgets() || changed) saveSoon();
    if (changed) for (const [id, w] of whereabouts) if (!w.key && w.at !== null) whereabouts.delete(id); // perhaps now
    tell();
  }
  /** One round at a time; whoever asks during one gets another one after it. */
  function look() {
    clearTimeout(soon);
    soon = null;
    if (!counts || !active) return looking ?? Promise.resolve();
    if (looking) {
      again = true;
      return looking;
    }
    looking = round().catch((err) => log(`projects: ${err.code ?? err.name}`)).finally(() => {
      looking = null;
      if (!again) return;
      again = false;
      look();
    });
    return looking;
  }
  function plan() {
    clearInterval(timer);
    timer = null;
    if (!active || !counts) return;
    timer = setInterval(look, every);
    timer.unref?.();
    look();
  }

  function begin({ since = null } = {}) {
    counts = createCounts({ home, env, now, log, roots, saved: since === null ? file.load() : null, since });
    talks = createTalks({
      home, env, now, log, launcher, opened, platform, processes, bringUp: open?.bringUp,
      keyOf: async (cwd, start, at) => counts && (counts.keyThen(cwd, start, at) ?? counts.settled(cwd, start)),
      rootOf: async (folder, start) => {
        const { root, gone } = await roots.find(folder, start);
        return gone ? null : root ?? null;
      },
    });
    reading = true;
    lookedAt = -Infinity;
    day = '';
    whereabouts.clear();
  }
  function end() {
    counts?.stop();
    counts = null;
    talks?.clear();
    talks = null;
    places = new Map();
    whereabouts.clear();
    for (const t of [timer, soon, saver]) clearTimeout(t);
    timer = soon = saver = null;
    reading = false;
  }

  return {
    /** Somebody is at the screen. */
    start() {
      active = true;
      plan();
    },
    /** Nobody is, or the app quits: saves. */
    stop() {
      if (!active) return;
      active = false;
      clearInterval(timer);
      clearTimeout(soon);
      timer = soon = null;
      if (counts) save();
    },
    /** Called with the settings at the start and after every change. */
    configure(settings) {
      const on = settings.projects === true;
      const sample = on && settings.mode === 'demo';
      const wanted = Object.keys(COUNTED).filter((kind) => settings.providers.some((p) => p.enabled && p.kind === kind));
      const changed = wanted.join() !== tools.join();
      tools = wanted;
      demo = sample ? demo ?? createDemo({ now, idOf, colorOf }) : null;
      if (counts && (!on || sample)) {
        if (on) save(); // switched off, nothing is written any more: the logs have what is not saved yet
        end();
      } else if (on && !sample && !counts) {
        begin();
        plan();
      } else if (counts) {
        if (checkBudgets()) saveSoon();
        if (changed) look();
      }
      tell();
    },
    /** The engine has read something new in the logs. */
    logsChanged() {
      if (!counts || !active || soon) return;
      soon = setTimeout(look, SOON);
      soon.unref?.();
    },
    sessionsChanged() {
      if (enabled()) tell();
    },

    list,
    get,

    async set(id, change) {
      if (!enabled()) return { ...no(OFF), project: null };
      const wish = checkChange(change);
      const p = demo ? demo.projects().find((x) => x.id === id) : byId(id);
      if (!p) return { ...no(GONE), project: null };
      if (typeof wish === 'string') return { ...no(wish), project: await get(id) };
      const price = pricing();
      if (demo) {
        demo.set(id, wish.budget ? { ...wish, budget: wish.budget / price.rate } : wish);
        tell();
        return { ok: true, message: '', project: await get(id) };
      }
      const { budget, ...own } = wish;
      Object.assign(p, own);
      if (budget !== undefined) {
        p.budget = budget && { amount: budget, currency: price.currency, rate: price.rate };
        checkBudgets(p);
      }
      const kept = save();
      tell();
      return { ok: kept, message: kept ? '' : 'This could not be saved.', project: await get(id) };
    },

    async resume(id, session) {
      if (!enabled()) return no(OFF);
      if (demo) return demo.refused();
      const p = byId(id);
      if (!p) return no(GONE);
      const mine = talks;
      const result = await mine.resume({ key: p.key, folder: p.folder, shown: p.name ?? automaticName(p.folder, realHome) }, session);
      tell();
      return result;
    },

    /** how: 'folder', 'editor' or 'terminal' */
    async open(id, how) {
      if (!enabled()) return no(OFF);
      if (demo) return demo.refused();
      const p = byId(id);
      if (!p) return no(GONE);
      // The folder that was read, not a link that has been put in its place.
      if (await fs.realpath(p.folder).catch(() => null) !== p.folder || !await isFolder(p.folder)) return no('Its folder is not there now.');
      const what = { folder: p.folder, name: p.name ?? automaticName(p.folder, realHome) };
      if (how === 'folder') return open.openFolder(what);
      return how === 'editor' ? open.openEditor(what) : launcher.shell(what);
    },

    /** Deletes everything that was ever kept. Switched on, counting starts again from now, not from the old logs. */
    async clear() {
      const on = Boolean(counts);
      end();
      demo = null;
      try {
        file.remove();
      } catch (err) {
        log(`projects: the data could not be deleted (${err.code ?? err.name})`);
        if (on) begin();
        plan();
        return no('The project data could not be deleted completely.');
      }
      if (enabled() && getSettings().mode === 'demo') demo = createDemo({ now, idOf, colorOf });
      if (on) {
        begin({ since: now() });
        save();
        plan();
      }
      tell();
      return { ok: true, message: on ? 'The project data was deleted. Counting starts again from now.' : 'The project data was deleted.' };
    },

    /**
     * Where a quick prompt can start: [{ id, name, hint, lastUsed, tools }], each repository once, at its main checkout. null: ask src/main/projects.js.
     * Folders of the logs that belong to no project stay as they are.
     */
    async targets() {
      if (!counts || !recent) return null;
      const mine = counts;
      const all = new Map(); // folder -> target
      const single = [];
      for (const f of await recent.folders()) {
        const p = mine.projects.get(mine.keyOf(f.folder, f.folder) ?? await mine.settled(f.folder, f.folder));
        if (!p) single.push(f);
        else {
          const t = all.get(p.folder) ?? { p, lastUsed: 0, tools: new Set() };
          t.lastUsed = Math.max(t.lastUsed, f.lastUsed);
          for (const tool of f.tools) t.tools.add(tool);
          all.set(p.folder, t);
        }
      }
      if (mine !== counts) return null;
      for (const p of mine.projects.values()) if (!all.has(p.folder) && listed(p)) all.set(p.folder, { p, lastUsed: p.lastUsed, tools: new Set() });
      const there = [];
      for (const t of all.values()) if (await isFolder(t.p.folder)) there.push(t);
      for (const { p } of there) p.shown = p.name ?? automaticName(p.folder, realHome);
      const hints = hintsFor(there.map((t) => t.p), realHome);
      const list_ = [
        ...there.map(({ p, lastUsed, tools: used }) => ({ id: idOf(p.folder), folder: p.folder, name: p.shown, hint: hints.get(p.key), lastUsed: Math.round(lastUsed), tools: [...used] })),
        ...single.slice(0, MOST_SINGLE),
      ].sort((a, b) => b.lastUsed - a.lastUsed);
      places = new Map(list_.map(({ id, folder, name }) => [id, { folder, name }]));
      return list_.map(({ folder: _folder, ...t }) => t);
    },
    /** { folder, name } of a target; only for ids that were given out. */
    place(id) {
      if (!counts) return null;
      const p = byId(id);
      return places.get(id) ?? (p && listed(p) ? { folder: p.folder, name: p.name ?? automaticName(p.folder, realHome) } : null);
    },

    /** For tests: the counts themselves, and the end of the present round. */
    look,
    counts: () => counts,
  };
}
