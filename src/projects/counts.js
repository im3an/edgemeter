// Counts tokens per project and day, from the logs of the coding tools.
//
//  - Every answer counts for the folder it was given in. It counts once, by the same key as in src/data, however many
//    copies of it the logs hold, and still counts when its log is gone.
//  - The logs are read again from the day before the last complete reading on; what is older is final. Which answers of that
//    time are in the saved sums already is saved with them, as numbers made of their ids, and with the project and the day
//    they were counted for: whatever copies of a log come or go meanwhile, an answer stays where it is. Those only make a
//    sum higher if the logs say more than was saved. All others are new and are added.
//  - A clock that was ahead and has been put right leaves times that are still to come. Then nobody can say any more which
//    answers were counted: the days there are become "vague", all logs are read again, and on those days the higher sum counts.
//  - A day is that of the time zone the computer was in then, and a folder belongs to the project it belonged to then. Both
//    are kept for as long as the longest period, because the logs of that time may be read again. Otherwise a journey, or `git init`, could make the same
//    answer count on two days or in two projects.
//  - What belongs to no project is counted in memory only (key 0).
import path from 'node:path';
import { SIZES, stableModel } from '../data/archive.js';
import { LogSource } from '../data/logs.js';
import { dayStart, longestStart } from '../data/periods.js';
import { projectRoot } from '../data/regular.js';
import { claudeParser, claudeRoots } from '../data/providers/claude.js';
import { codexParser, codexRoots } from '../data/providers/codex.js';
import { geminiParser, geminiRoots } from '../data/providers/gemini.js';
import { createYielder } from '../data/util.js';
import { inside } from './roots.js';

const DAY = 86400000;
const SLOT = 900000;
const HOUR = 3600000;
const LOOK_AGAIN = 4 * DAY; // how long a folder is looked at after it was last used
export const NONE = 0;
/** Before that there was no EdgeMeter with projects: a clock that says so has not been set yet, and proves nothing. */
export const isSet = (clock) => clock >= Date.UTC(2026, 11, 1);
const SEP = '\u0000';

/* ---- the parsers of src/data, which also say where ------------------------------------------------------------------ */

/** What the folder of a log is called for a folder: src/permissions/rules.js has measured the same. */
export const encoded = (folder) => folder.replace(/[^A-Za-z0-9]/g, '-');

/**
 * Where a session of Claude Code was started: its log lies in a folder that is called after it. Later lines, and the first
 * ones of a helper, may already come from somewhere else. '' if `cwd` is not in there.
 */
function startIn(file, cwd) {
  const at = file.lastIndexOf(`${path.sep}projects${path.sep}`);
  const name = file.slice(at + 10).split(path.sep)[0];
  for (let f = cwd; at >= 0 && path.isAbsolute(f); f = path.dirname(f)) {
    if (encoded(f) === name) return f;
    if (f === path.dirname(f)) break;
  }
  return '';
}

const claude = {
  ...claudeParser,
  want: (buf, st) => claudeParser.want(buf, st) || (!st.first && buf.includes('"cwd":')),
  init: () => ({ ...claudeParser.init(), start: '', first: '', cwd: '' }),
  line(rec, st, emit, file) {
    if (typeof rec?.cwd === 'string' && rec.cwd !== st.cwd) {
      st.cwd = rec.cwd;
      st.first ||= st.cwd;
      st.start ||= startIn(file, st.cwd);
    }
    // A fork copies the lines of another session, and says so in each of them; older versions left the id of that session.
    const copy = Boolean(rec?.forkedFrom) || (typeof rec?.sessionId === 'string' && !file.includes(rec.sessionId));
    claudeParser.line(rec, st, (r) => emit({ ...r, cwd: st.cwd, start: st.start || st.first, copy }), file);
  },
};
const codex = {
  ...codexParser,
  init: () => ({ ...codexParser.init(), start: '', cwd: '' }),
  line(rec, st, emit, file) {
    const cwd = rec?.payload?.cwd;
    if (typeof cwd === 'string' && cwd) {
      // Further heads come with copied history.
      if (rec.type === 'session_meta' && !st.start) st.cwd = st.start = cwd;
      if (rec.type === 'turn_context') st.cwd = cwd;
    }
    codexParser.line(rec, st, (r) => emit({ ...r, cwd: st.cwd, start: st.start }), file);
  },
};
/** Its logs say nothing about the folder. The file .project_root beside them does; it is looked up in resolve(). */
const gemini = {
  ...geminiParser,
  line(rec, st, emit, file) {
    const dir = file.slice(0, file.lastIndexOf(`${path.sep}chats${path.sep}`));
    geminiParser.line(rec, st, (r) => emit({ ...r, cwd: `gemini:${dir}`, start: '' }), file);
  },
};
export const COUNTED = {
  'claude-code': { parser: claude, roots: claudeRoots },
  codex: { parser: codex, roots: codexRoots },
  'gemini-cli': { parser: gemini, roots: geminiRoots },
};

/* ---- the ledger ------------------------------------------------------------------------------------------------------ */

const sizeOf = (prompt) => {
  let c = 0;
  while (c < SIZES.length && prompt > SIZES[c]) c += 1;
  return c;
};
const FIELDS = ['input', 'output', 'cacheRead', 'write5m', 'write1h', 'searches'];

/** cells of one day: 'tool|size|flags|model' -> numbers in the order of FIELDS */
export function readCell(key) {
  const [tool, size, flags, ...model] = key.split('|');
  return { tool, size: Number(size), fast: (flags & 1) === 1, us: (flags & 2) === 2, model: model.join('|') };
}
function put(days, day, cell, counts, how) {
  let cells = days.get(day);
  if (!cells) days.set(day, cells = new Map());
  const old = cells.get(cell);
  if (!old) cells.set(cell, [...counts]);
  else for (let i = 0; i < old.length; i += 1) old[i] = how(old[i], counts[i]);
}
const add = (a, b) => a + b;
const higher = Math.max;
function pour(from, into, how) {
  for (const [day, cells] of from) for (const [cell, counts] of cells) put(into, day, cell, counts, how);
}

const formats = new Map();
function labelIn(zone, ms) {
  let f = formats.get(zone);
  if (!f) formats.set(zone, f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }));
  const { year, month, day } = Object.fromEntries(f.formatToParts(ms).map((p) => [p.type, p.value]));
  return `${year}-${month}-${day}`;
}
const validZone = (zone) => {
  try {
    labelIn(zone, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * roots: createRoots(). zone(): name of the present time zone. onNews(): something has changed.
 * Everything is in memory; index.js saves what data() says and hands it to a new one.
 */
export function createCounts({ home, env = {}, now = Date.now, log = () => {}, roots, saved = null, since = null, zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone }) {
  const projects = new Map(); // key -> { key, folder, was, mark, name, color, icon, budget, told, lastUsed, days }, see fresh()
  const places = new Map(); // cwd + start -> { cwd, start, last, turns: [[from, key], …] }
  const loose = new Map(); // place -> its entries that belong to no project so far
  const none = new Map(); // days of what belongs to none
  const sources = new Map(); // tool -> { source, floor, known: record key -> entry }
  const labels = new Map(); // quarter of an hour -> day
  const read = { ...saved?.read };
  const zones = (saved?.zones ?? []).filter(([, z]) => validZone(z));
  const vague = new Set(saved?.vague); // days on which it is not certain which answers the saved sums have in them
  /** Answers that are in the saved sums: tool -> { from, answers: record key -> { key: of the project, day } }. Complete from `from` on. */
  const lately = new Map();
  /** base: what was saved. again: answers that are in base as well. more: those that are not. sum: all of it, or null. */
  const fresh = (base = new Map()) => ({ base, again: new Map(), more: new Map(), sum: null });
  let next = 1;
  let stopped = false;
  let version = 0; // of the projects and of what belongs to them

  let begun = saved ? saved.since : since ?? longestStart(now());
  for (const { days, ...p } of saved?.projects ?? []) {
    projects.set(p.key, { ...p, ...fresh(days) });
    next = Math.max(next, p.key + 1);
  }
  for (const { tool, from, answers } of saved?.lately ?? []) {
    const known = new Map();
    for (const [key, day, ids] of answers) if (projects.has(key)) for (const id of ids) known.set(id, { key, day });
    lately.set(tool, { from, answers: known });
  }
  // Saved without a word on which answers they are: a damaged file.
  for (const p of projects.values()) for (const [day, cells] of p.base) if ([...cells.keys()].some((c) => !lately.has(readCell(c).tool))) vague.add(day);
  for (const [cwd, start, from, key, last] of saved?.places ?? []) {
    if (!projects.has(key)) continue;
    const place = placeOf(cwd, start);
    place.turns.push([from, key]);
    place.last = Math.max(place.last, last);
  }
  for (const p of places.values()) p.turns.sort((a, b) => a[0] - b[0]);

  function placeOf(cwd, start) {
    const id = `${cwd}${SEP}${start}`;
    let p = places.get(id);
    if (!p) places.set(id, p = { id, cwd, start, last: 0, turns: [], folder: null });
    return p;
  }

  /* ---- days ---- */

  function followZone() {
    const z = zone();
    if (zones.at(-1)?.[1] === z || !validZone(z) || (zones.length && !isSet(now()))) return;
    zones.push([zones.length ? now() : 0, z]);
    if (zones.length > 20) zones.splice(0, zones.length - 20);
    labels.clear();
  }
  function label(ts) {
    const slot = Math.floor(ts / SLOT);
    let day = labels.get(slot);
    if (!day) {
      // The quarter of an hour in which the zone changed counts as a whole, whoever asks.
      const z = zones.findLast(([from]) => Math.floor(from / SLOT) <= slot) ?? zones[0];
      if (labels.size > 20000) labels.clear();
      labels.set(slot, day = labelIn(z[1], slot * SLOT));
    }
    return day;
  }

  /* ---- entries ---- */

  followZone();

  /** The clock was ahead, or a time in the file is damaged: otherwise nothing would be read until that time has come. */
  const wasAhead = () => {
    const t = now();
    return begun > t || Object.values(read).some((at) => at > t + HOUR) || [...lately.values(), ...sources.values()].some((x) => (x.from ?? x.floor) > t);
  };
  function startOver() {
    settleSums();
    const today = label(now());
    for (const p of projects.values()) {
      // If counting is to begin only now, nothing of the past is read again.
      for (const day of p.base.keys()) if (begun <= now() || day > today) vague.add(day);
      p.again = new Map();
    }
    for (const m of [sources, lately, none, loose]) m.clear();
    for (const tool of Object.keys(read)) delete read[tool];
    begun = Math.min(begun, now());
    version += 1;
  }
  /** What has happened has not happened later than now. */
  function noFuture() {
    const t = now();
    for (const place of places.values()) {
      place.last = Math.min(place.last, t);
      for (const turn of place.turns) turn[0] = Math.min(turn[0], t);
    }
    for (const p of projects.values()) p.lastUsed = Math.min(p.lastUsed, t);
    for (const z of zones) {
      if (z[0] <= t) continue;
      z[0] = t;
      labels.clear();
    }
  }

  const keyAt = (place, ts) => place.turns.findLast(([from]) => from <= ts)?.[1] ?? place.turns[0]?.[1] ?? NONE;
  function book(e, sign) {
    const project = projects.get(e.key);
    if (project) project.sum = null;
    put(!project ? none : e.again ? project.again : project.more, e.day, e.cell, sign > 0 ? e.counts : e.counts.map((n) => -n), add);
  }
  function enter(e) {
    if (!projects.has(e.key)) e.key = keyAt(e.place, e.ts);
    book(e, 1);
    e.place.last = Math.max(e.place.last, Math.min(e.ts, now()));
    const project = projects.get(e.key);
    if (project) {
      project.lastUsed = Math.max(project.lastUsed, Math.min(e.ts, now()));
      return;
    }
    let waiting = loose.get(e.place);
    if (!waiting) loose.set(e.place, waiting = new Set());
    waiting.add(e);
  }
  function leave(e) {
    book(e, -1);
    loose.get(e.place)?.delete(e);
  }

  /* ---- folders ---- */

  /** The project for a root; made if there is none. */
  async function projectAt(root) {
    for (const p of projects.values()) if (p.folder === root) return p;
    const mark = await roots.markOf(root);
    for (const p of projects.values()) {
      if (!mark || p.mark !== mark || await roots.markOf(p.folder) !== null) continue;
      for (const list of ['was', 'moved']) p[list] = [...p[list].filter((f) => f !== root), p.folder].slice(-5);
      p.folder = root;
      version += 1;
      return p;
    }
    for (const p of projects.values()) if (p.folder === root) return p; // made in the meantime
    const p = { key: next, folder: root, was: [], moved: [], mark, name: null, color: null, icon: null, budget: null, told: null, lastUsed: 0, ...fresh() };
    next += 1;
    projects.set(p.key, p);
    version += 1;
    return p;
  }

  /** The known project a folder that is not there lay in, by its present or a former name. */
  function around(folder) {
    let best = null;
    for (const p of projects.values()) {
      if (roots.isHome(p.folder) && folder !== p.folder) continue; // everything lies in there
      for (const f of [p.folder, ...p.was]) if (inside(f, folder) && (!best || f.length > best.length)) best = { length: f.length, key: p.key };
    }
    return best?.key ?? NONE;
  }

  /** The folder a place stands for. */
  async function folderOf(place) {
    if (!place.cwd.startsWith('gemini:')) return place.cwd;
    return (place.folder ||= await projectRoot(place.cwd.slice(7)));
  }

  /** Key of the project a place belongs to now; NONE without one; null: cannot be said now. */
  async function lookUp(place, seen) {
    const folder = await folderOf(place);
    if (!folder) return NONE;
    const found = await roots.find(folder, place.start, seen);
    if (found.gone) {
      const known = around(path.resolve(folder));
      if (known !== NONE) return known;
      return found.root ? (await projectAt(found.root)).key : null;
    }
    return found.root ? (await projectAt(found.root)).key : NONE;
  }

  /** Says from when on a place belongs to a project. */
  function settle(place, key) {
    const last = place.turns.at(-1);
    if (last?.[1] === key) return;
    place.turns.push([last ? Math.max(last[0], Math.min(place.last + 1, now())) : 0, key]); // what has been counted there stays where it is
    version += 1;
    const waiting = last ? null : loose.get(place);
    if (!waiting) return;
    loose.delete(place);
    for (const e of waiting) {
      book(e, -1);
      enter(e);
    }
  }

  async function resolve(list, seen) {
    for (const place of list) {
      const key = await lookUp(place, seen);
      if (stopped) return;
      if (key) settle(place, key);
    }
  }

  /** From here on all that was counted is in `base`. */
  function settleSums() {
    for (const p of projects.values()) {
      p.base = new Map(sumOf(p));
      pour(p.more, p.again, add);
      p.more = new Map();
      p.sum = null;
    }
    for (const { known } of sources.values()) for (const e of known.values()) e.again ||= projects.has(e.key);
  }

  function merge(from, into) {
    settleSums();
    pour(from.base, into.base, add);
    pour(from.again, into.again, add);
    into.sum = null;
    into.lastUsed = Math.max(into.lastUsed, from.lastUsed);
    for (const f of ['name', 'color', 'icon', 'budget']) into[f] ??= from[f];
    into.was = [...into.was, from.folder, ...from.was].slice(0, 5);
    for (const p of places.values()) {
      for (const turn of p.turns) if (turn[1] === from.key) turn[1] = into.key;
    }
    for (const { known } of sources.values()) for (const e of known.values()) if (e.key === from.key) e.key = into.key;
    for (const { answers } of lately.values()) for (const a of answers.values()) if (a.key === from.key) a.key = into.key;
    projects.delete(from.key);
    version += 1;
  }

  /** What has changed on the disk since: repositories made around a folder, folders that came back or were renamed. */
  async function lookAgain() {
    const seen = new Map();
    for (const p of [...projects.values()]) {
      const mark = await roots.markOf(p.folder);
      if (stopped) return;
      if (mark === null || !projects.has(p.key)) continue;
      p.mark = mark;
      const { root } = await roots.find(p.folder, '', seen);
      if (stopped) return;
      if (!root || root === p.folder) continue;
      const other = [...projects.values()].find((x) => x.folder === root);
      if (other) merge(p, other);
      else {
        p.was = [...p.was, p.folder].slice(-5);
        p.moved = []; // it was not renamed: it has become part of something larger
        p.folder = root;
        version += 1;
        p.mark = await roots.markOf(root);
      }
    }
    await resolve([...places.values()].filter((p) => !p.turns.length || now() - p.last < LOOK_AGAIN), seen);
  }

  /* ---- reading ---- */

  /** From when on the logs of a tool are read. */
  function floorOf(tool) {
    const t = now();
    const longest = longestStart(t);
    return Math.max(begun, read[tool] ? Math.max(longest, dayStart(Math.min(read[tool], t), -1)) : longest);
  }
  function sourceOf(tool) {
    const { parser, roots: where } = COUNTED[tool];
    return {
      source: new LogSource({ parser, roots: where({ home, env }), log }), known: new Map(), upTo: 0,
      floor: Math.max(floorOf(tool), lately.get(tool)?.from ?? 0),
    };
  }

  async function readTool(tool, pause) {
    let s = sources.get(tool);
    if (!s) sources.set(tool, s = sourceOf(tool));
    const at = now();
    const upTo = dayStart(at, 2);
    // On a new day answers may count whose time was still to come.
    if (!await s.source.scan(s.floor, pause) && s.upTo === upTo) {
      if (!s.source.unreadable && !stopped) read[tool] = at;
      return false;
    }
    const best = new Map();
    let n = 0;
    for (const f of s.source.files.values()) {
      for (const r of f.recs.values()) {
        if (!(r.ts >= s.floor && r.ts < upTo)) continue; // a damaged time would be a day of its own, or none at all
        const b = best.get(r.key);
        // Of the copies of an answer the first one says where it was given, else always the same one, in whatever order the files come.
        const where = `${r.copy ? 1 : 0}${r.cwd}${SEP}${r.start}`;
        if (!b) best.set(r.key, { r, where });
        else {
          if (r.output > b.r.output || (r.output === b.r.output && r.ts < b.r.ts)) b.r = r;
          if (where < b.where) b.where = where;
        }
        if ((n += 1) % 5000 === 0) await pause();
      }
    }
    const news = [];
    const unknown = new Set();
    const counted = lately.get(tool)?.answers;
    for (const [key, b] of best) {
      const e = s.known.get(key);
      if (e && (e.r === b.r || b.r.output < e.r.output)) continue;
      const [cwd, start] = b.where.slice(1).split(SEP);
      const place = e?.place ?? placeOf(cwd, start);
      if (!place.turns.length || at - place.last >= LOOK_AGAIN) unknown.add(place);
      news.push([key, b.r, place]);
      if ((n += 1) % 5000 === 0) await pause();
    }
    await resolve(unknown, new Map());
    if (stopped) return false;
    for (const [key, r, place] of news) {
      const old = s.known.get(key);
      if (old) leave(old);
      const before = old?.key ? old : counted?.get(key);
      const day = before?.day ?? label(r.ts);
      const e = {
        r, ts: r.ts, place, key: before?.key ?? NONE, day, again: old?.again ?? (Boolean(before) || vague.has(day)), counts: FIELDS.map((f) => r[f]),
        cell: `${tool}|${sizeOf(r.prompt)}|${(r.fast ? 1 : 0) + (r.us ? 2 : 0)}|${stableModel(r.model)}`,
      };
      s.known.set(key, e);
      enter(e);
      if ((n += 1) % 5000 === 0) await pause();
      if (stopped) return false;
    }
    s.upTo = upTo;
    if (!s.source.unreadable) read[tool] = at;
    return news.length > 0;
  }

  /** A day that is over for good leaves the memory; its sums stay. */
  function fold() {
    for (const [tool, s] of sources) {
      const floor = floorOf(tool);
      if (floor <= s.floor) continue;
      s.floor = floor;
      settleSums();
      for (const [key, e] of s.known) {
        if (e.ts >= floor || !projects.has(e.key)) continue; // the others are kept nowhere else
        leave(e);
        s.known.delete(key);
      }
    }
  }

  function sumOf(p) {
    if (p.sum) return p.sum;
    const sum = new Map();
    pour(p.base, sum, higher);
    pour(p.again, sum, higher);
    pour(p.more, sum, add);
    return (p.sum = sum);
  }
  /** What a file has to say about the answers whose logs will be read again. */
  function latelyIn(tool, kept) {
    const s = sources.get(tool);
    const was = lately.get(tool);
    if (!s) return { tool, from: was.from, answers: grouped(was.answers, kept) };
    const from = Math.max(floorOf(tool), s.floor);
    const all = new Map();
    // Also those whose log is gone: a copy may turn up later.
    for (const [id, a] of was?.answers ?? []) if (a.day >= label(from)) all.set(id, a);
    for (const [id, e] of s.known) if (e.ts >= from) all.set(id, e);
    return { tool, from, answers: grouped(all, kept) };
  }
  function grouped(answers, kept) {
    const by = new Map();
    for (const [id, { key, day }] of answers) {
      if (!kept.has(key)) continue;
      const g = `${key}|${day}`;
      if (!by.has(g)) by.set(g, [key, day, []]);
      by.get(g)[2].push(id);
    }
    return [...by.values()];
  }
  const oldest = () => label(longestStart(now()));

  return {
    get since() { return begun; },
    projects,
    label,
    today: () => label(now()),
    /** Days -> cells of a project, or of what belongs to none. Not to be changed. */
    days: (p) => (p === null ? none : sumOf(p)),
    /** Reads what is new. thorough: also looks whether folders have changed. Resolves to whether anything has. */
    async round(tools, thorough) {
      if (!isSet(now())) return false;
      const pause = createYielder();
      const before = version;
      if (wasAhead()) startOver();
      noFuture();
      followZone();
      if (thorough) await lookAgain();
      let changed = false;
      for (const tool of tools) {
        if (stopped) return false;
        try {
          if (await readTool(tool, pause)) changed = true;
        } catch (err) {
          log(`projects: ${tool}: ${err.code ?? err.name}`); // not which folder
        }
      }
      if (stopped) return false;
      fold();
      return changed || before !== version;
    },
    /** Key of the project of a folder; null when that is not known yet: then settled(cwd, start) finds out. */
    keyOf(cwd, start) {
      const p = places.get(`${cwd}${SEP}${start}`);
      return p?.turns.length ? p.turns.at(-1)[1] : null;
    },
    /**
     * The same for what was done there at a time. A folder that was renamed took its past along: what stands in its old
     * place now is another project.
     */
    keyThen(cwd, start, at) {
      const p = places.get(`${cwd}${SEP}${start}`);
      if (!p?.turns.length) return null;
      const then = keyAt(p, at);
      return projects.get(then)?.moved.some((was) => inside(was, path.resolve(cwd))) ? then : p.turns.at(-1)[1];
    },
    /** Folders that are known to belong to a project, as the logs name them. */
    foldersOf: (key) => [...new Set([...places.values()].filter((p) => p.turns.at(-1)?.[1] === key).flatMap((p) => [p.cwd, p.start]).filter((f) => path.isAbsolute(f)))],
    /** Looks a folder up and remembers it. NONE: no project. */
    async settled(cwd, start) {
      followZone();
      const place = placeOf(cwd, start);
      const key = await lookUp(place, new Map());
      if (key && !stopped) {
        settle(place, key);
        place.last = Math.max(place.last, now());
      }
      return key ?? NONE;
    },
    /** The folder a running session last worked in, by the first letters of its id; null if that is not clear. */
    async folderOfSession(tool, thread) {
      if (!sources.has(tool) || !/^[\w-]{6,}$/.test(thread)) return null;
      const found = [...sources.get(tool).source.files].filter(([file]) => path.basename(file).includes(thread));
      const last = found.length === 1 ? [...found[0][1].recs.values()].at(-1) : null;
      return last ? folderOf(placeOf(last.cwd, last.start)) : null;
    },
    /** What is to be saved. */
    data() {
      const from = oldest();
      const listed = [...projects.values()].map(({ base: _base, again: _again, more: _more, sum: _sum, ...p }) => {
        const days = {};
        for (const [day, cells] of [...sumOf(projects.get(p.key))].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
          if (day < from) continue;
          for (const [cell, counts] of cells) {
            if (!counts.some((n) => n > 0)) continue;
            const { tool, size, model } = readCell(cell);
            ((days[day] ??= {})[tool] ??= []).push([model, size, Number(cell.split('|')[2]), ...counts]);
          }
        }
        return { ...p, days };
      }).filter((p) => Object.keys(p.days).length || p.name || p.color || p.icon || p.budget);
      const kept = new Set(listed.map((p) => p.key));
      const late = longestStart(now());
      return {
        since: begun, zones, read: { ...read },
        lately: [...new Set([...lately.keys(), ...sources.keys()])].map((tool) => latelyIn(tool, kept)),
        vague: [...vague].filter((day) => day >= from),
        places: [...places.values()].filter((p) => p.last >= late)
          .flatMap((p) => p.turns.filter(([, key]) => kept.has(key)).map(([t, key]) => [p.cwd, p.start, t, key, p.last])),
        projects: listed,
      };
    },
    /** Days before the longest period are of no use to anybody. */
    prune() {
      const from = oldest();
      for (const p of projects.values()) {
        for (const days of [p.base, p.again, p.more]) for (const day of days.keys()) if (day < from) days.delete(day);
        p.sum = null;
      }
      for (const day of vague) if (day < from) vague.delete(day);
    },
    stop() { stopped = true; },
  };
}
