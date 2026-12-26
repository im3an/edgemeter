// "Continue where you left off": the newest sessions of a project, from the tools' own logs. Read only when somebody opens
// the project, kept only in memory. A page gets a title, a time and a random id, never the id or the file of a session.
//
// How each tool goes on with a session, and in which folder:
//  - Claude Code: `claude --resume <id>`, in the folder the session was started in (that is what its log folder is called
//    after); found from anywhere, but the folder decides about settings and permissions. Read in its documentation and in
//    the published Agent SDK 0.3.358, not tried.
//  - Codex: `codex resume <id>`; in another folder than its last one Codex asks which of both is meant. Tried with 0.180.
//  - Gemini CLI: `gemini --resume <id>` finds only sessions of the project it is started in. Tried with 0.74.
// None of these lets two programs work on one session, but none prevents it either. So whether it is open is asked again
// right before; when that cannot be said, it is not opened.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { claudeRoots } from '../data/providers/claude.js';
import { codexRoots } from '../data/providers/codex.js';
import { geminiRoots } from '../data/providers/gemini.js';
import { openRegular, projectRoot, readSmall } from '../data/regular.js';
import { isObj } from '../data/util.js';
import { createProcesses } from '../sessions/processes.js';
import { Register } from '../sessions/register.js';
import { TOOLS } from '../sessions/tools.js';
import { encoded } from './counts.js';
import { clean } from './names.js';
import { inside, usable } from './roots.js';

const MOST = 12;
const LOOK = 60; // logs per folder that are opened to find so many
const CODEX_LOGS = 600;
const HEAD = 256 * 1024;
const TAIL = 128 * 1024;
const WIDEST = 4 * 1024 * 1024; // the first line of a Codex log holds its whole instructions
const INDEX = 4 * 1024 * 1024;
const FRESH = 3000;
const OPENING = 3 * 60_000; // for a session that was just opened to show among the running ones: a terminal may ask first
const LATELY = 10 * 60_000;
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };

const list = (dir) => fs.readdir(dir, { withFileTypes: true }).catch(() => []);
const isFolder = (dir) => fs.stat(dir).then((s) => s.isDirectory(), () => false);

/** The newest logs of a folder: [{ file, at, size }] */
async function newest(dir, accept) {
  const files = (await list(dir)).filter((e) => e.isFile() && accept(e.name)).map((e) => path.join(dir, e.name));
  const seen = await Promise.all(files.map((file) => fs.stat(file).then((s) => ({ file, at: s.mtimeMs, size: s.size }), () => null)));
  return seen.filter(Boolean).sort((a, b) => b.at - a.at);
}

/** Records at the beginning and at the end of a log; a line that was cut off is not one of them. */
async function ends(file, size, head = HEAD) {
  const handle = await openRegular(file);
  const parse = (lines) => lines.map((line) => {
    try {
      const rec = JSON.parse(line);
      return isObj(rec) ? rec : null;
    } catch {
      return null;
    }
  }).filter(Boolean);
  const part = async (from, length) => {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, from);
    return buffer.toString('utf8', 0, bytesRead).split('\n');
  };
  try {
    let first = await part(0, Math.min(head, size));
    for (let more = head * 4; first.length < 2 && more / 4 < size && more <= WIDEST; more *= 4) first = await part(0, Math.min(more, size));
    const last = size > head ? (await part(Math.max(0, size - TAIL), TAIL)).slice(1) : [];
    return { first: parse(first), last: parse(last) };
  } finally {
    await handle.close();
  }
}

const textOf = (content) => (typeof content === 'string' ? content
  : (Array.isArray(content) ? content : []).filter((p) => isObj(p) && typeof p.text === 'string').map((p) => p.text).join(' '));
/** Things that stand where the user's words would, but are not. */
const notWords = (text) => !text.trim() || /^\s*(<|\[Request interrupted|Caveat:|# AGENTS\.md|\/|\?)/.test(text);

/* ---- what a log says about its session: { id, start, cwd, title } or null if it is none to go on with -------------- */

async function claudeFacts({ file, size }) {
  const { first, last } = await ends(file, size);
  const id = path.basename(file, '.jsonl');
  // Work of a session's helpers, and runs without a terminal: Claude Code does not offer them either.
  if (first.some((r) => r.isSidechain === true || /^sdk-/.test(r.entrypoint ?? ''))) return null;
  const said = (key) => [...first, ...last].findLast((r) => typeof r[key] === 'string' && r[key].trim())?.[key];
  const prompt = first.find((r) => r.type === 'user' && !r.isMeta && !r.isCompactSummary && !notWords(textOf(r.message?.content)));
  if (![...first, ...last].some((r) => r.type === 'user' || r.type === 'assistant')) return null;
  const folders = [...first, ...last].map((r) => r.cwd).filter(usable);
  const name = path.basename(path.dirname(file));
  return {
    id, start: folders.find((f) => encoded(f) === name) ?? folders[0] ?? null, cwd: folders.at(-1) ?? null,
    title: said('customTitle') ?? said('aiTitle') ?? said('lastPrompt') ?? said('summary') ?? textOf(prompt?.message?.content),
  };
}

async function codexFacts({ file, size }, titles) {
  const { first, last } = await ends(file, size);
  const head = first.find((r) => r.type === 'session_meta')?.payload;
  if (!isObj(head) || typeof head.id !== 'string' || !file.includes(head.id)) return null;
  const { source } = head;
  if ((isObj(source) && ('subagent' in source || 'internal' in source)) || source === 'exec'
    || ['subagent', 'guardian_review', 'memory_consolidation'].includes(head.thread_source)) return null;
  const words = (r) => {
    const p = r.payload;
    if (r.type === 'event_msg' && p?.type === 'user_message') return p.message;
    return r.type === 'response_item' && p?.type === 'message' && p.role === 'user' ? textOf(p.content) : null;
  };
  const prompt = first.map(words).find((t) => typeof t === 'string' && !notWords(t));
  if (!prompt && !titles.get(head.id)) return null; // nobody has said anything in it yet
  const moved = last.findLast((r) => r.type === 'turn_context' && usable(r.payload?.cwd)) ?? first.findLast((r) => r.type === 'turn_context' && usable(r.payload?.cwd));
  const start = usable(head.cwd) ? head.cwd : null;
  return { id: head.id, start, cwd: moved?.payload.cwd ?? start, title: titles.get(head.id) ?? prompt };
}

async function geminiFacts({ file, size }) {
  const { first, last } = await ends(file, size);
  let head = first.find((r) => typeof r.sessionId === 'string');
  let records = [...first, ...last];
  if (file.endsWith('.json')) {
    if (size > WIDEST) return null;
    try {
      head = JSON.parse(await readSmall(file, WIDEST));
    } catch {
      return null;
    }
    records = Array.isArray(head?.messages) ? [head, ...head.messages] : [];
  }
  if (!head || head.kind === 'subagent') return null;
  const flat = records.flatMap((r) => [r, ...(isObj(r.$set) ? [r.$set, ...(Array.isArray(r.$set.messages) ? r.$set.messages : [])] : [])]).filter(isObj);
  const summary = flat.findLast((r) => typeof r.summary === 'string' && r.summary.trim())?.summary;
  const prompt = flat.filter((r) => r.type === 'user').map((r) => textOf(r.content)).find((t) => !notWords(t));
  if (!prompt || !flat.some((r) => r.type === 'gemini')) return null; // Gemini CLI would not go on with it
  return { id: head.sessionId, start: null, cwd: null, title: summary ?? prompt };
}

/* ---------------------------------------------------------------------------------------------------------------------- */

/**
 * keyOf(cwd, start, at): Promise of the key of the project a session belongs to that was last used at that time.
 * rootOf(folder, start): Promise of the folder of the project that is there now, looked up afresh; null without one. launcher: src/main/launch.js.
 * opened: Map(tool and session -> when it was opened from here), kept by the caller for as long as the app runs.
 * bringUp(file): shows an app that is running. processes, platform: for tests.
 */
export function createTalks({
  home, env = {}, now = Date.now, log = () => {}, keyOf, rootOf, launcher, opened = new Map(), bringUp = null, platform = process.platform,
  processes = createProcesses({ platform, now }),
}) {
  const facts = new Map(); // file -> { stamp, work }
  const folders = new Map(); // log folder of Claude Code -> the folder it is about
  const ids = new Map(); // tool and session -> the id a page gets
  const given = new Map(); // that id -> { tool, project, id, file, folder, at }
  const recent = new Map(); // project -> { at, work }
  let titles = { stamp: '', map: new Map() };
  let opening = false;

  function factsOf(read, log_, ...more) {
    const stamp = `${log_.at}|${log_.size}`;
    const old = facts.get(log_.file);
    if (old?.stamp === stamp) return old.work;
    const work = read(log_, ...more).catch(() => null);
    if (facts.size > 3000) facts.clear();
    facts.set(log_.file, { stamp, work });
    return work;
  }

  const FIND = {
    async 'claude-code'(add, wanted, project) {
      // Different folders can share a log folder: my-app and my.app are both called my-app there. So each log is asked.
      const names = new Set((project.folders ?? [project.folder]).map(encoded));
      for (const root of claudeRoots({ home, env })) {
        for (const entry of await list(root)) {
          if (!entry.isDirectory()) continue;
          const dir = path.join(root, entry.name);
          let logs = null;
          if (!folders.has(dir)) {
            logs = await newest(dir, (name) => SESSION_ID.test(name.slice(0, -6)) && name.endsWith('.jsonl'));
            for (const file of logs.slice(0, 3)) {
              const f = await factsOf(claudeFacts, file);
              if (f?.start) {
                folders.set(dir, f.start);
                break;
              }
            }
          }
          const start = folders.get(dir);
          if (!start || !(names.has(entry.name) || await wanted(start, start, now()))) continue;
          logs ??= await newest(dir, (name) => SESSION_ID.test(name.slice(0, -6)) && name.endsWith('.jsonl'));
          let left = MOST;
          for (const file of logs.slice(0, LOOK)) {
            const f = await factsOf(claudeFacts, file);
            if (!f?.start || !await wanted(f.start, f.start, file.at)) continue;
            add({ ...f, file: file.file, at: file.at, folder: f.start });
            if ((left -= 1) === 0) break;
          }
        }
      }
    },
    async codex(add, wanted) {
      const [root] = codexRoots({ home, env });
      const index = path.join(path.dirname(root), 'session_index.jsonl');
      const s = await fs.stat(index).catch(() => null);
      const stamp = s ? `${s.mtimeMs}|${s.size}` : '';
      if (stamp !== titles.stamp) {
        const map = new Map();
        if (s) {
          const handle = await openRegular(index);
          try {
            const from = Math.max(0, s.size - INDEX);
            const { buffer, bytesRead } = await handle.read(Buffer.alloc(Math.min(INDEX, s.size)), 0, Math.min(INDEX, s.size), from);
            for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
              try {
                const r = JSON.parse(line);
                if (typeof r.id === 'string' && typeof r.thread_name === 'string' && r.thread_name.trim()) map.set(r.id, r.thread_name);
              } catch { /* cut off, or being written */ }
            }
          } finally {
            await handle.close();
          }
        }
        titles = { stamp, map };
      }
      let left = CODEX_LOGS;
      let found = 0;
      const down = async (dir) => (await list(dir)).filter((e) => e.isDirectory() && /^\d+$/.test(e.name)).map((e) => path.join(dir, e.name)).sort().reverse();
      for (const year of await down(root)) for (const month of await down(year)) for (const day of await down(month)) {
        for (const file of await newest(day, (name) => /^rollout-.*\.jsonl$/.test(name))) {
          if ((left -= 1) < 0 || found >= MOST * 2) return; // a day's folder is that of the beginning: a few more than are shown
          const f = await factsOf(codexFacts, file, titles.map);
          if (!f?.cwd || !await wanted(f.cwd, f.start ?? f.cwd, file.at)) continue;
          found += 1;
          add({ ...f, title: titles.map.get(f.id) ?? f.title, file: file.file, at: file.at, folder: f.cwd });
        }
      }
    },
    async 'gemini-cli'(add, wanted) {
      for (const root of geminiRoots({ home, env })) {
        for (const entry of await list(root)) {
          if (!entry.isDirectory()) continue;
          const dir = path.join(root, entry.name);
          const folder = await projectRoot(dir);
          if (!usable(folder) || !await wanted(folder, folder, now())) continue;
          let left = MOST;
          for (const file of (await newest(path.join(dir, 'chats'), (name) => /^session-.*\.jsonl?$/.test(name))).slice(0, LOOK)) {
            const f = await factsOf(geminiFacts, file);
            if (!f) continue;
            add({ ...f, file: file.file, at: file.at, folder });
            if ((left -= 1) === 0) break;
          }
        }
      }
    },
  };

  /* ---- is it open? ---- */

  /** Asks once for all sessions of a tool. -> (talk) => { running: true | false | null, pid } */
  const OPEN = {
    async 'claude-code'() {
      const dirs = TOOLS['claude-code'].registers({ home, env });
      const register = new Register(dirs, { ...processes, platform });
      await register.update();
      const kept = (await Promise.all(dirs.map(isFolder))).some(Boolean);
      return (t) => {
        const r = register.sessions.get(t.id);
        if (r) return { running: true, pid: r.foreign ? null : r.pid };
        // Versions without a register: only the log can tell, and only roughly.
        return { running: kept || Math.abs(now() - t.at) > LATELY ? false : null }; // a time to come: the clock was wrong then
      };
    },
    async codex() {
      const open = await processes.openFiles(/codex|chatgpt/i);
      return (t) => {
        if (open === null) return { running: null };
        const p = open.find((x) => x.names.some((n) => n === t.file || n.includes(t.id)));
        return { running: Boolean(p), pid: p?.pid };
      };
    },
    async 'gemini-cli'() {
      const at = await processes.foldersOf(/^(node|bun|gemini.*)$/i);
      const begun = new Map();
      for (const p of at ?? []) begun.set(p.pid, await processes.startedAt(p.pid));
      const real = new Map();
      for (const p of at ?? []) for (const n of p.names) real.set(n, await fs.realpath(n).catch(() => n));
      return (t, folder) => {
        if (at === null) return { running: null };
        // It writes into the log when it takes a session up, so one that was quiet since before a program began is not open in it.
        const p = at.find((x) => x.names.some((n) => real.get(n) === folder) && (begun.get(x.pid) === null || t.at >= begun.get(x.pid) - 2000));
        return { running: p ? null : false, pid: p?.pid };
      };
    },
  };

  /**
   * The real folder, if what is there now is the project the session belongs to. Another one may have taken the place of a
   * folder that was renamed, or a link. Nothing that is remembered counts here.
   */
  async function placeNow(t, folder, start) {
    const real = await fs.realpath(folder).catch(() => null);
    return real && await rootOf(real, start ?? folder) === t.root && await isFolder(real) ? real : null;
  }

  /** { running, resumable, why, app, folder } of a session. asked: tool -> answers of OPEN */
  async function stateOf(t, asked) {
    const tool = NAMES[t.tool];
    asked[t.tool] ??= OPEN[t.tool]().catch(() => () => ({ running: null }));
    const folder = await fs.realpath(t.folder).catch(() => null);
    const { running, pid } = (await asked[t.tool])(t, folder);
    if (running) {
      opened.delete(`${t.tool}|${t.id}`); // seen: from now on it can be told when it is closed
      const app = pid ? await processes.appOf(pid).catch(() => null) : null;
      return { running: true, resumable: false, why: app ? `Still open in ${app.name}` : 'Still open somewhere else', app };
    }
    if (Math.abs(now() - (opened.get(`${t.tool}|${t.id}`) ?? -Infinity)) < OPENING) return { running: false, resumable: false, why: 'Was just opened' };
    if (running === null) return { running: false, resumable: false, why: `${tool} may still have it open` };
    const place = await placeNow(t, t.folder, t.start);
    if (!place) return { running: false, resumable: false, why: 'Its folder is not there any more' };
    return { running: false, resumable: true, why: '', folder: place };
  }

  async function find(project, tools) {
    const all = [];
    for (const tool of tools) {
      try {
        await FIND[tool]((t) => { if (SESSION_ID.test(t.id)) all.push({ ...t, tool }); }, async (cwd, start, at) => await keyOf(cwd, start, at) === project.key, project);
      } catch (err) {
        log(`projects: sessions of ${tool}: ${err.code ?? err.name}`);
      }
    }
    const once = new Map();
    for (const t of all.sort((a, b) => b.at - a.at)) if (!once.has(`${t.tool}|${t.id}`)) once.set(`${t.tool}|${t.id}`, t);
    return [...once.values()].slice(0, MOST);
  }

  /**
   * Where a session goes on. The log of a folder that was renamed still says the old name: then in the same place of the new
   * one. Never anywhere else: what was meant for a worktree that is gone would start working in the main checkout.
   */
  async function placeOf(t, project) {
    const root = { root: project.folder };
    const old = { folder: t.folder, start: t.start ?? t.folder };
    if (t.tool === 'gemini-cli' || await placeNow(root, old.folder, old.start)) return old;
    for (const was of [...project.moved ?? []].sort((a, b) => b.length - a.length)) {
      const moved = (folder) => (inside(was, path.resolve(folder)) ? path.join(project.folder, path.relative(was, path.resolve(folder))) : folder);
      if (!inside(was, path.resolve(t.folder))) continue;
      const next = { folder: moved(old.folder), start: moved(old.start) };
      if (await placeNow(root, next.folder, next.start)) return next;
    }
    return old;
  }

  return {
    /**
     * The newest sessions of a project: [{ id, tool, title, at, running, resumable, why }].
     * project: { key, folder, moved: former names of it, folders: all that are known to belong to it }
     */
    async list(project, tools) {
      const known = recent.get(project.key);
      if (!known || Math.abs(now() - known.at) > FRESH) recent.set(project.key, { at: now(), work: find(project, tools) });
      const talks = await recent.get(project.key).work;
      const asked = {};
      return Promise.all(talks.map(async (t) => {
        const real = `${t.tool}|${t.id}`;
        if (!ids.has(real)) ids.set(real, `s-${crypto.randomUUID()}`);
        const id = ids.get(real);
        const talk = { tool: t.tool, project: project.key, id: t.id, file: t.file, ...await placeOf(t, project), root: project.folder, at: t.at };
        given.set(id, talk);
        const { running, resumable, why } = await stateOf(talk, asked);
        return { id, tool: t.tool, title: clean(t.title ?? '', 120) || 'Session without a title', at: Math.round(Math.min(t.at, now())), running, resumable, why };
      }));
    },
    /** Opens a session in the user's terminal. Only one that list() has named for this project. */
    async resume(project, id) {
      const t = given.get(id);
      if (!t || t.project !== project.key) return { ok: false, message: 'This session is not there any more.' };
      if (opening) return { ok: false, message: 'One moment, a session is just being opened.' };
      opening = true;
      try {
        const s = await fs.stat(t.file).catch(() => null);
        if (!s) return { ok: false, message: 'This session is not there any more.' };
        const { running, resumable, why, app, folder } = await stateOf({ ...t, root: project.folder, at: s.mtimeMs }, {});
        if (running) {
          const up = app && bringUp ? await bringUp(app) : false;
          return { ok: up, message: up ? `It is still open in ${app.name}.` : `${why}. Go on there, or close it first.` };
        }
        if (!resumable) return { ok: false, message: `${why}.` };
        // From here on a second click finds it taken, whatever the terminal does with the first one.
        opened.set(`${t.tool}|${t.id}`, now());
        const result = await launcher.resume({ tool: t.tool, folder, name: project.shown, session: t.id });
        if (!result.ok) opened.delete(`${t.tool}|${t.id}`);
        else opened.set(`${t.tool}|${t.id}`, now());
        return result;
      } finally {
        opening = false;
      }
    },
    clear() {
      for (const m of [facts, folders, given, recent, ids]) m.clear();
      titles = { stamp: '', map: new Map() };
    },
  };
}
