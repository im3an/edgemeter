// What the coding sessions on this computer are doing now. Reads the tools' own logs, never writes, and keeps nothing
// but a state and the name of the folder. When the evidence is not enough there is no state.
import { watch } from 'node:fs';
import path from 'node:path';
import { Finder } from './finder.js';
import { folderName } from './parsers.js';
import { createProcesses } from './processes.js';
import { Register } from './register.js';
import { Tail } from './tail.js';
import { TOOLS } from './tools.js';

const MIN = 60000;
const HOT = 1000; // look at busy sessions this often
const REST = 15000; // the net below the watchers
const REST_BLIND = 3000; // where whole trees cannot be watched
const FULL = 5 * MIN; // ask for every old file: a session may be taken up again
const RELEVANT = 12 * 60 * MIN; // older logs are not opened
const QUIET = 20000; // a turn without a new line: is anybody there?
const PROBE = 30000;
const UNSURE = 10 * MIN; // working, silent, and nobody can say whether it still runs
const UNSURE_ASK = 30 * MIN;
const LOOSE = 20000; // logs that do not mark the last line of an answer
const AGENT_IDLE = 3 * MIN;
const AGENT_CALL = 15 * MIN; // an agent in the middle of a tool call
const AGENT_AFTER = 3000; // when the last agent is through, the session usually goes on
const KEEP = { done: 30 * MIN, error: 120 * MIN };

const RANK = { waiting: 0, error: 1, done: 2, working: 3 };
const WAITS = { 'permission prompt': 'permission', 'sandbox request': 'permission', 'worker request': 'permission', 'input needed': 'question' };

/** What a ring shows for its sessions: the most urgent one, and how many are in the same state. */
export function activityOf(sessions) {
  const activity = (sessions ?? []).reduce((a, b) => (!a || RANK[b.state] < RANK[a.state] ? b : a), null);
  return { activity, count: activity ? sessions.filter((s) => s.state === activity.state).length : 0 };
}

/**
 * @param {{ home: string, env?: object, now?: () => number, onChange?: (list: object[]) => void, tools?: string[] }} options
 * For tests: auto: false (nothing runs by itself, call look()), processes, platform.
 */
export function createSessions({
  home, env = process.env, now = Date.now, onChange = () => {}, tools = Object.keys(TOOLS), auto = true,
  platform = process.platform, processes = createProcesses({ platform, now }),
}) {
  const begun = now();
  const sources = tools.filter((t) => TOOLS[t]).map((id) => {
    const tool = TOOLS[id];
    const roots = tool.roots({ home, env });
    return { id, tool, finder: new Finder({ ...tool, roots }), register: tool.registers ? new Register(tool.registers({ home, env }), { ...processes, platform }) : null };
  });
  const sessions = new Map(); // file -> session
  let requests = [];
  const held = new Map(); // session id -> a question that went on in the terminal
  let shown = [];
  let places = new Map(); // id of what is shown -> what only the main process gets
  let text = '[]';
  let more = '';
  let stopped = false;

  /* ---------------------------------------------------------------- reading */

  function adopt(source, file, hit) {
    let s = sessions.get(file);
    if (!s) {
      s = {
        source, file, id: hit.id, tail: new Tail(file, () => source.tool.parser(hit)), touched: 0, agents: new Map(),
        serial: null, seen: false, since: null, verdict: null, denied: 0, probed: -Infinity, unproven: false, registered: false, root: '',
      };
      sessions.set(file, s);
    }
    return s;
  }

  async function readMain(source, file, hit, stats) {
    const s = adopt(source, file, hit);
    const news = await s.tail.update(stats);
    if (!news) return;
    const { parser } = s.tail;
    const time = now();
    if (source.tool.folder && !s.root) s.root = await source.tool.folder(file);
    const first = news === 'first' && s.serial === null;
    // Copied logs are new files with old lines.
    s.touched = first ? Math.min(stats.mtimeMs, time, parser.last ?? Infinity) : time;
    s.verdict = null;
    s.denied = 0;
    s.unproven = first && time - s.touched > QUIET;
    const serial = `${parser.phase}|${parser.at}|${parser.turn}`;
    if (serial === s.serial) return;
    // What ended before we came is no news.
    s.seen = first && !(parser.at >= begun);
    s.since = parser.at !== null && parser.at <= time && (first || time - parser.at < 5 * MIN) ? parser.at : time;
    if (parser.phase === 'open' && parser.turn !== null && parser.turn <= s.since) s.since = parser.turn;
    s.changed = first ? s.since : time;
    s.serial = serial;
  }

  async function readAgent(source, file, hit, stats) {
    const parent = [...sessions.values()].find((s) => s.source === source && s.id === hit.id && !s.gone);
    if (!parent) return;
    let a = parent.agents.get(file);
    if (!a) parent.agents.set(file, a = { tail: new Tail(file, () => source.tool.parser(hit), { first: 32 << 10, widest: 512 << 10 }) });
    const first = !a.tail.parser;
    if (await a.tail.update(stats)) a.touched = first ? Math.min(stats.mtimeMs, now()) : now();
  }

  async function read(source, changed) {
    const time = now();
    const later = [];
    for (const [file, stats] of changed) {
      const hit = source.finder.files.get(file)?.hit;
      if (!stats || !hit) {
        sessions.delete(file);
        for (const s of sessions.values()) s.agents.delete(file);
      } else if (hit.sub) {
        if (time - stats.mtimeMs < AGENT_CALL) later.push([file, hit, stats]);
      } else if (time - stats.mtimeMs < RELEVANT) {
        await readMain(source, file, hit, stats).catch(() => source.finder.files.delete(file)); // read again when it can be
      }
    }
    for (const [file, hit, stats] of later) await readAgent(source, file, hit, stats).catch(() => {});
  }

  /* ---------------------------------------------------------------- judging */

  function agentsBusy(s, time) {
    let busy = false;
    for (const [file, a] of s.agents) {
      const p = a.tail.parser;
      const silent = time - a.touched;
      if (silent > AGENT_CALL) s.agents.delete(file);
      else if (p?.phase === 'open' && silent < (p.calls ? AGENT_CALL : AGENT_IDLE)) busy = true;
    }
    if (busy) {
      s.agentsAt = time;
      s.seen = false; // that they are through is news again
    }
    return busy;
  }

  /** What the log alone says. live: does the program still run? true, false or null (cannot be known) */
  function fromLog(s, time, live) {
    const p = s.tail.parser;
    const silent = time - s.touched;
    switch (p.phase) {
      case 'open':
        if (live === false || s.unproven || (p.loose && silent > LOOSE) || (live !== true && silent > UNSURE)) return null;
        return { state: 'working', since: s.since, detail: null };
      case 'ask':
        if (live === false || s.unproven || (live !== true && silent > UNSURE_ASK)) return null;
        return { state: 'waiting', since: s.since, detail: p.detail };
      default:
        return ended(s, time);
    }
  }

  function ended(s, time) {
    const p = s.tail.parser;
    if (agentsBusy(s, time)) return { state: 'working', since: s.since, detail: 'agents' };
    if (s.agentsAt && time - s.agentsAt < AGENT_AFTER) return s.last;
    if (p.phase === 'end') return s.seen || time - s.since > KEEP.done ? null : { state: 'done', since: s.agentsAt ?? s.since, detail: null };
    if (p.phase === 'fail') return s.seen || time - s.since > KEEP.error ? null : { state: 'error', since: s.since, detail: p.detail };
    return null;
  }

  function judge(s, time) {
    const p = s.tail.parser;
    if (!p || p.hidden) return null;
    const { register } = s.source;
    const r = register?.sessions.get(s.id);
    if (r) {
      s.registered = true;
      s.entry = r;
      const trusted = !r.foreign || time - Math.max(s.touched, Math.min(r.at, time)) < UNSURE;
      const at = Math.min(r.at, time);
      const turn = p.phase === 'open' || p.phase === 'ask';
      if (trusted && r.status) {
        if (r.status === 'busy') return { state: 'working', since: p.phase === 'open' ? s.since : at, detail: null };
        // "dialog open" may also be a menu the user opened without any turn going on.
        const wait = WAITS[r.waitingFor];
        if (r.status === 'waiting' && (wait || turn)) return { state: 'waiting', since: at, detail: p.phase === 'ask' ? p.detail : wait ?? null };
        // Idle, but the log does not say how the turn ended: interrupted, or its last line is still on the way.
        if (turn && !agentsBusy(s, time)) return time - at < 1500 ? s.last : null;
        return ended(s, time);
      }
      return trusted ? fromLog(s, time, true) : null;
    }
    if (s.registered) {
      // The program has ended. A finished run without a terminal of its own does so right after the last line.
      if (p.phase === 'end' || p.phase === 'fail') return time - s.changed < 5000 || s.last?.kept ? { ...ended(s, time), kept: true } : null;
      return s.touched > (s.entry.gone ??= time) ? fromLog(s, time, null) : null;
    }
    if (p.phase === 'end' && time - s.since < s.source.tool.settle) {
      return s.last?.state === 'waiting' ? { state: 'working', since: s.since, detail: null } : s.last;
    }
    return fromLog(s, time, s.verdict);
  }

  /** All sessions with a log: their id -> what a card needs. */
  function known() {
    const found = new Map();
    for (const s of sessions.values()) {
      const p = s.tail.parser;
      if (!p || p.hidden) continue;
      const short = p.thread?.length > 8 ? p.thread : s.id;
      const id = `${s.source.id}:${short}`;
      if (found.get(id)?.session.touched > s.touched) continue; // a session may have two logs, the newer one counts
      const start = s.root || p.cwd || s.entry?.cwd || '';
      found.set(id, { id, short, tool: s.source.id, project: folderName(s.entry?.cwd || s.root || p.cwd, home), folder: s.entry?.cwd || start, start, session: s, state: s.last });
    }
    return found;
  }

  function compute() {
    const time = now();
    for (const s of sessions.values()) {
      const state = judge(s, time);
      s.last = state?.state ? state : null;
    }
    const found = known();
    // Just begun: the register knows a session before its log has been found.
    for (const { id: tool, register } of sources) {
      for (const [short, r] of register?.sessions ?? []) {
        const id = `${tool}:${short}`;
        if (found.has(id) || r.foreign || time - r.at > RELEVANT) continue;
        const wait = r.status === 'waiting' && WAITS[r.waitingFor];
        const state = r.status === 'busy' || wait ? { state: wait ? 'waiting' : 'working', since: Math.min(r.at, time), detail: wait || null } : null;
        found.set(id, { id, short, tool, project: folderName(r.cwd, home), folder: r.cwd, start: r.cwd, state });
      }
    }
    // Permission requests know best that somebody is waited for.
    for (const r of requests) {
      const detail = r.kind === 'question' || r.kind === 'plan' ? r.kind : 'permission';
      const state = { state: 'waiting', since: Math.min(r.since ?? time, time), detail };
      const own = match(found, r);
      if (own) {
        own.state = state;
        own.requestId ??= r.id; // the oldest
      } else found.set(`request:${r.id}`, { id: `request:${r.id}`, requestId: r.id, thread: r.session, tool: r.tool, project: folderName(r.project ?? '', home), state });
    }
    for (const [key, h] of held) {
      const own = found.get(key);
      const s = own?.session;
      // Answered in the terminal: the log goes on.
      if (!s || s.entry || s.touched > h.touched || s.verdict === false || time - h.at > UNSURE_ASK) held.delete(key);
      else own.state = { state: 'waiting', since: h.since, detail: 'permission' };
    }
    places = new Map([...found.values()].map((f) => [f.id, { folder: f.folder ?? '', start: f.start ?? '', requestId: f.requestId ?? null, thread: f.short ?? f.thread ?? '' }]));
    return [...found.values()].filter((f) => f.state).map((f) => ({
      id: f.id, providerId: f.tool, project: f.project, state: f.state.state, since: Math.round(f.state.since ?? time), detail: f.state.detail ?? null,
    })).sort((a, b) => RANK[a.state] - RANK[b.state] || b.since - a.since || (a.id < b.id ? -1 : 1));
  }

  /** A request names its session by the first letters of the id. */
  function match(found, r) {
    const same = [...found.values()].filter((f) => f.tool === r.tool && f.short);
    const byId = r.session ? same.filter((f) => f.short.startsWith(r.session)) : [];
    if (byId.length === 1) return byId[0];
    const byFolder = (byId.length ? byId : same).filter((f) => f.project && f.project === r.project);
    return byFolder.length === 1 && (byId.length || !r.session) ? byFolder[0] : null;
  }

  function publish() {
    if (stopped) return;
    const next = compute();
    const t = JSON.stringify(next);
    const m = JSON.stringify(next.map((s) => [places.get(s.id).folder, places.get(s.id).requestId]));
    if (t === text && m === more) return;
    text = t;
    more = m;
    shown = next;
    onChange(shown.map((s) => ({ ...s })));
  }

  /* ---------------------------------------------------------------- looking */

  const isHot = (s, time) => {
    const p = s.tail.parser;
    if (!p || p.hidden) return false;
    return time - s.touched < QUIET || s.last?.state === 'working' || s.last?.state === 'waiting'
      || ((p.phase === 'open' || p.phase === 'ask') && s.verdict === true);
  };

  async function probe(time) {
    for (const s of sessions.values()) {
      const p = s.tail.parser;
      const { alive } = s.source.tool;
      if (!alive || !p || p.hidden || (p.phase !== 'open' && p.phase !== 'ask')) continue;
      if (time - s.touched < QUIET || Math.abs(time - s.probed) < PROBE) continue;
      if (time - s.touched > UNSURE_ASK && s.verdict !== true && !s.unproven) continue;
      s.probed = time;
      const answer = await alive(processes, s).catch(() => null);
      // Once may be a program that is just starting or changing its files.
      s.denied = answer === false ? s.denied + 1 : 0;
      if (answer === false && (s.unproven || s.denied > 1)) s.verdict = false;
      else if (answer === false) s.probed = time - PROBE + 3000;
      else s.verdict = answer;
      if (answer !== null) s.unproven = false;
      else if (time - s.touched < UNSURE) s.unproven = false;
    }
  }

  let quickAt = -Infinity;
  let fullAt = -Infinity;
  const hints = new Set();
  const rest = auto && (platform === 'darwin' || platform === 'win32') ? REST : REST_BLIND;

  async function round() {
    const time = now();
    const full = Math.abs(time - fullAt) >= FULL;
    const quick = full || Math.abs(time - quickAt) >= rest;
    if (full) fullAt = time;
    if (quick) quickAt = time;
    const asked = [...hints];
    hints.clear();
    for (const source of sources) {
      const { finder, register } = source;
      // Before the log: when the register says "idle" the last line is there to be read.
      await register?.update();
      const changed = quick ? await finder.look(time, full) : new Map();
      const files = new Set(asked.filter((f) => [...finder.real.values()].some((r) => f.startsWith(r + path.sep))));
      for (const s of sessions.values()) {
        if (s.source !== source || !isHot(s, time)) continue;
        files.add(s.file);
        for (const file of s.agents.keys()) files.add(file);
      }
      for (const file of files) if (!changed.has(file)) await finder.check(file, changed);
      await read(source, changed);
    }
    await probe(time);
    for (const [file, s] of sessions) if (time - s.touched > RELEVANT && !s.source.register?.sessions.has(s.id)) sessions.delete(file);
    publish();
    if (auto && !stopped && quick) rewatch();
  }

  let lane = Promise.resolve();
  let queued = null;
  /** One look at a time; a look that has not begun yet is shared. */
  function look() {
    queued ??= lane = lane.then(() => {
      queued = null;
      return stopped ? null : round();
    }).catch(() => {});
    return queued;
  }

  /* ---------------------------------------------------------------- by itself */

  const watchers = new Map(); // path -> FSWatcher
  let timer = null;
  let soon = null;

  function plan() {
    clearTimeout(timer);
    if (stopped) return;
    const time = now();
    const hot = held.size > 0 || shown.some((s) => s.state === 'working' || s.state === 'waiting') || [...sessions.values()].some((s) => isHot(s, time));
    timer = setTimeout(() => look().then(plan), hot ? HOT : rest);
    timer.unref?.();
  }

  function hint(root, name) {
    if (name && !name.endsWith('.jsonl')) return; // things a tool keeps beside its logs
    if (name) hints.add(path.join(root, name));
    else if (name === undefined) hints.add(root);
    else quickAt = -Infinity; // something, somewhere
    if (soon || stopped) return;
    soon = setTimeout(() => {
      soon = null;
      look().then(plan);
    }, 200);
    soon.unref?.();
  }

  function rewatch() {
    const want = new Map();
    for (const { tool, finder, register } of sources) {
      if (rest === REST) for (const root of finder.real.values()) want.set(root, true);
      if (register) for (const dir of register.dirs) want.set(dir, false);
      if (tool.watchFiles) for (const file of finder.recent(8)) if (now() - finder.files.get(file).mtime < RELEVANT) want.set(file, false);
    }
    for (const [file, w] of watchers) {
      if (want.has(file)) continue;
      w.close();
      watchers.delete(file);
    }
    for (const [file, tree] of want) {
      if (watchers.has(file)) continue;
      try {
        const w = watch(file, { recursive: tree, persistent: false }, (_, name) => hint(file, tree ? name && String(name) : undefined));
        w.on('error', () => {
          w.close();
          watchers.delete(file);
        });
        watchers.set(file, w);
      } catch { /* not there yet: the next round tries again */ }
    }
  }

  if (auto) look().then(plan);

  return {
    list: () => shown.map((s) => ({ ...s })),
    /** The same with folder (where it works now), start, requestId and thread. Not for a page. */
    raw: () => shown.map((s) => ({ ...s, ...places.get(s.id) })),

    /** The open requests of src/permissions. */
    setRequests(list) {
      requests = (Array.isArray(list) ? list : []).filter((r) => r && r.id !== undefined);
      publish();
    },

    /**
     * Optional: how a request ended. After 'terminal' or 'expired' the question goes on in the terminal, and Codex and
     * Gemini CLI log nothing about that. Call it before setRequests.
     */
    requestEnded(id, how) {
      const r = requests.find((x) => x.id === id);
      if (!r || (how !== 'terminal' && how !== 'expired')) return;
      const own = match(known(), r);
      if (own) held.set(own.id, { at: now(), since: r.since ?? now(), touched: own.session.touched });
    },

    /** The user has seen how it ended: done and error go away until there is news. */
    seen(id) {
      const s = known().get(id)?.session;
      if (!s || !['done', 'error'].includes(s.last?.state)) return;
      s.seen = true;
      publish();
    },

    look,

    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(soon);
      for (const w of watchers.values()) w.close();
      watchers.clear();
      sessions.clear();
      shown = [];
      return lane;
    },
  };
}
