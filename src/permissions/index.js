// Permission requests of Claude Code, Codex and Gemini CLI (docs/architecture.md).
//
// Nothing here decides, and no rule is applied here: 'always' writes one into the list of Claude Code itself (rules.js) and
// then answers this one request like 'allow'. A request is answered by answer(), which main calls for a click of the user, or it goes back to the
// terminal: when the time is up, the app stops, the tool has gone, or it turns out to be answered there already.
// Logs say what went wrong in our own words, never with anything out of a request.

import crypto from 'node:crypto';
import path from 'node:path';
import { Refusal } from '../main/claude-settings.js';
import { createConfig } from './config.js';
import { parse, toRequest } from './request.js';
import { createRules, placeOf, ruleFor } from './rules.js';
import { TOOLS, WAIT, removeOldScript } from './script.js';
import { createServer } from './server.js';
import { fileOf, follow } from './transcript.js';

const NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };
const LOST_LOG_MS = 600_000;    // a request that cannot be found in the session log might be answered without us noticing
const LINGER_MS = 30_000;       // a mere message that a tool waits; nobody tells when that is over
const WATCH_MS = 2000;
const COUNTDOWN_MS = 120_000;   // longer waits are not announced

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * onChange(list, ended) whenever list() has changed. ended: [{ id, tool, how }], the requests that have left it since the
 * last call; how:
 *   'answered'  decided, here or in the terminal; the tool goes on
 *   'terminal'  the question goes on in the terminal: the user chose so, the app stopped listening, or the answer got lost
 *   'expired'   the time here is over; the question goes on in the terminal, as far as it is still open
 *   'gone'      the hook or its tool has ended by itself, for instance because the user pressed Esc
 * onStatus(status) after start, connect and disconnect, and within two seconds after status() has changed for any other
 * reason: an entry edited by somebody, the hook trusted in Codex, another instance.
 * env: CLAUDE_CONFIG_DIR and CODEX_HOME, as in the user's shell. tuning, system: for tests.
 */
export function createPermissions({ home, env = {}, onChange = () => {}, onStatus = () => {}, log = () => {}, now = Date.now, system, tuning = {} }) {
  const { pollMs = 300, confirmLogMs = 1500, waits = WAIT, lingerMs = LINGER_MS, lostLogMs = LOST_LOG_MS, watchMs = WATCH_MS, ...server } = tuning;
  const config = createConfig({ home, env, now, system });
  const rules = createRules({ home, now });
  const open = new Map();       // id -> { request, ticket, log, deadline, settling }
  const taken = new Set();
  let timer = null;
  let watcher = null;
  let seen = '';                // what status() depended on when we last looked
  let told = '';
  let unsure = false;           // whether to listen has to be looked at
  let running = false;

  const transport = createServer({ dir: config.dir, onAsk: receive, log, ...server });
  const list = () => [...open.values()].map((e) => structuredClone(e.request));
  const changed = (ended = []) => {
    if (open.size && !timer) {
      timer = setInterval(sweep, pollMs);
      timer.unref?.();
    } else if (!open.size) {
      clearInterval(timer);
      timer = null;
    }
    try {
      onChange(list(), ended);
    } catch (err) {
      log(`permission requests: ${err?.name ?? 'error'} in onChange`);
    }
  };
  function drop(id, how) {
    const entry = open.get(id);
    if (!entry) return;
    open.delete(id);
    entry.log?.close();
    entry.ticket?.release(how);
    changed([{ id, tool: entry.request.tool, how }]);
  }

  function receive({ tool, body, attended, hidden }, ticket) {
    let found;
    try {
      const { payload, ...rest } = parse(body);
      found = toRequest(tool, payload, rest);
    } catch (err) {
      log(`permission requests: could not read a request of ${NAMES[tool]} (${err.name})`);
    }
    // "dontAsk": the user has said that whatever is not allowed already is to be refused without a question.
    if (!running || !found || (tool === 'claude-code' && found.source.mode === 'dontAsk')) {
      ticket.release();
      return;
    }
    const { request, source } = found;
    // What is on screen has to be everything. Codex says nothing about additional permissions of a command.
    if (tool === 'codex' && source.name === 'Bash' && request.answerable && (hidden || config.codexHidesPermissions(request.cwd))) {
      request.answerable = false;
      request.detail.meta.reason = 'Codex may leave out additional permissions of this command.';
    }
    const since = now();
    // Claude Code itself asks in the terminal at the same time, so even a mere message can stay until that is answered.
    // Its subagents and the other tools ask there only when the hook has ended: a message must not hold them up.
    const who = tool !== 'claude-code' ? tool : !attended ? 'unattended' : source.agent ? 'subagent' : tool;
    const holds = request.answerable || who === 'claude-code';
    const span = holds ? waits[who] * 1000 : lingerMs;
    const id = crypto.randomUUID();
    const entry = {
      request: { id, ...request, rule: null, since, expiresAt: request.answerable && span <= COUNTDOWN_MS ? since + span : null },
      deadline: since + span,
      ticket: null,
      log: null,
      always: null,             // { rule, place }
      settling: false,
    };
    if (tool === 'claude-code') {
      const rule = ruleFor(request);
      const place = rule && placeOf({ cwd: request.cwd, transcript: source.transcript, home });
      if (place) {
        entry.always = { rule: rule.rule, place };
        entry.request.rule = { text: rule.text, where: path.basename(place.folder), file: rules.file(place) };
      }
      const file = fileOf(source);
      if (file) entry.log = follow({ file, name: source.name, input: source.input, loose: source.loose, size: body.length, taken });
      entry.log?.poll();
    }
    open.set(id, entry);
    if (holds) {
      entry.ticket = ticket;
      ticket.onGone((how) => {
        if (!entry.settling) drop(id, how);
      });
      if (!open.has(id)) return;
    } else ticket.release();
    changed();
  }

  function sweep() {
    const time = now();
    for (const [id, e] of [...open]) {
      if (e.settling) continue;
      const lost = e.request.tool === 'claude-code' && e.ticket && !e.log?.known() && time > e.request.since + lostLogMs;
      if (time >= e.deadline || lost) drop(id, 'expired');
      else if (e.log?.poll()) drop(id, 'answered');
    }
  }

  const closed = { ok: false, message: 'This request is no longer open.' };

  async function answer(id, word) {
    const entry = open.get(id);
    if (!entry || entry.settling) return closed;
    const { tool, answerable } = entry.request;
    const name = NAMES[tool];
    if (word === 'terminal') {
      drop(id, 'terminal');
      return { ok: true, message: `Answer it in the terminal of ${name}.` };
    }
    if (word === 'always') return always(id, entry);
    if (word !== 'allow' && word !== 'deny') throw new TypeError('answer');
    if (!answerable) return { ok: false, message: `${name} takes this answer only in the terminal.` };
    if (now() >= entry.deadline) {
      drop(id, 'expired');
      return closed;
    }
    if (entry.log?.poll()) {    // answered there a moment ago
      drop(id, 'answered');
      return { ok: false, message: 'This was already answered in the terminal.' };
    }
    entry.settling = true;
    const printed = await entry.ticket.answer(word);
    const failed = { ok: false, confirmed: false, message: `${name} did not confirm your answer. Have a look at the terminal.` };
    // Codex does not say what it made of the answer, and some commands it lets nobody but a human at the terminal allow.
    let result = printed ? { ok: true, confirmed: false, message: word === 'allow' ? 'Sent. If Codex asks again in the terminal, it needs your answer there.' : 'Sent to Codex.' } : failed;
    let how = printed ? 'answered' : entry.ticket.alive() ? 'terminal' : 'gone';
    if (tool === 'claude-code' && (printed || entry.log?.known())) {
      result = await outcome(entry, word);
      if (result.decided) how = 'answered';
      else if (!printed) result = failed;
      delete result.decided;
    }
    drop(id, how);
    return result;
  }

  const failure = (err, what) => {
    if (err instanceof Refusal) return err.message;
    log(`permission requests: ${what} (${err?.code ?? err?.name})`);
    return 'That did not work.';
  };

  /** The rule first, then the answer: a request is never allowed on the strength of a rule that could not be written.
   *  After `open: true` nothing was saved, nothing was answered,
   *  and the request still waits for its answer; the message is only the reason. */
  async function always(id, { always: wanted, deadline, log: follower, request: { answerable, rule } }) {
    if (!wanted || !answerable) return { ok: false, confirmed: false, open: true, message: 'There is no rule for this.' };
    if (now() >= deadline || follower?.poll()) return answer(id, 'allow'); // too late for both; it says why
    try {
      rules.add(wanted.rule, wanted.place);
    } catch (err) {
      return { ok: false, confirmed: false, open: true, message: failure(err, 'rule') };
    }
    const result = await answer(id, 'allow');
    const saved = `From now on ${rule.text} is always allowed in ${rule.where}`;
    if (result.ok) return { ...result, message: [`${saved}.`, result.message].filter(Boolean).join(' ') };
    return { ...result, message: `${saved}, but this one request was not answered from here. ${result.message}` };
  }

  /** The terminal may have been quicker by a blink. Claude Code writes down who decided. */
  async function outcome(entry, word) {
    const known = (ok, message = '') => ({ ok, confirmed: ok, message, decided: true });
    if (entry.log) {
      for (let left = confirmLogMs; left > 0; left -= 50) {
        const what = entry.log.poll();
        const no = what === 'denied' || what === 'declined';
        if (word === 'allow' && what) return no ? known(false, 'This was already denied in the terminal.') : known(true);
        if (word === 'deny' && no) return known(true);
        if (word === 'deny' && (what === 'started' || what === 'allowed')) return known(false, 'This was already allowed in the terminal.');
        await wait(50);
      }
      if (word === 'deny' && entry.log.known()) return { ok: false, confirmed: false, message: 'Claude Code did not confirm that this was denied. Have a look at the terminal.' };
    }
    return { ok: true, confirmed: false, message: 'Sent, but Claude Code did not confirm it. Have a look at the terminal.' };
  }

  const status = () => {
    const problem = transport.problem();
    return Object.fromEntries(TOOLS.map((tool) => {
      const s = config.status(tool);
      return [tool, s.state === 'on' && problem ? { ...s, state: 'broken', message: problem } : s];
    }));
  };
  const tellStatus = (always = true) => {
    seen = `${config.signature()} ${transport.problem()}`;
    const next = status();
    const text = JSON.stringify(next);
    if (!always && text === told) return;
    told = text;
    try {
      onStatus(next);
    } catch (err) {
      log(`permission requests: ${err?.name ?? 'error'} in onStatus`);
    }
  };
  async function listenIfWanted() {
    if (running && config.wanted()) await transport.start();
    else transport.stop();
  }
  /** Somebody may have edited the settings. Whoever waits for an answer is not sent away for that. */
  async function look() {
    if (`${config.signature()} ${transport.problem()}` !== seen) {
      unsure = true;
      tellStatus(false);
    }
    if (!unsure || (open.size && !config.wanted())) return;
    unsure = false;
    await listenIfWanted();
    if (running) tellStatus(false);
  }
  async function change(tool, work) {
    if (!TOOLS.includes(tool)) throw new TypeError('tool');
    let ok = true;
    let message;
    try {
      message = work(tool);
    } catch (err) {
      ok = false;
      const known = err?.constructor?.name === 'Refusal';
      if (!known) log(`permission requests: settings of ${NAMES[tool]} (${err?.code ?? err?.name})`);
      message = known ? err.message : `That did not work. Nothing was changed in the settings of ${NAMES[tool]}.`;
    }
    await listenIfWanted();
    const all = status();
    tellStatus();
    return { ok, message, status: all };
  }

  return {
    /** Listens if a tool is connected. Rejects never; what is wrong shows in status(). */
    async start() {
      running = true;
      removeOldScript(config.dir);
      await listenIfWanted();
      tellStatus();
      watcher ??= setInterval(() => {
        look().catch((err) => log(`permission requests: ${err?.code ?? err?.name}`));
      }, watchMs);
      watcher.unref?.();
    },
    /** Synchronous; every waiting tool asks in the terminal. */
    stop() {
      running = false;
      clearInterval(watcher);
      watcher = null;
      for (const id of [...open.keys()]) drop(id, 'terminal');
      transport.stop();
    },
    list,
    answer,
    status,
    /** The rules that EdgeMeter has written: [{ id, tool, text, where, file, at }]. file is for display. */
    getRules: () => rules.list(),
    removeRule(id) {
      try {
        const message = rules.remove(id);
        return { ok: true, message, rules: rules.list() };
      } catch (err) {
        return { ok: false, message: failure(err, 'rule'), rules: rules.list() };
      }
    },
    connect: (tool) => change(tool, config.connect),
    disconnect: (tool) => change(tool, (t) => {
      const message = config.disconnect(t);
      for (const [id, e] of [...open]) if (e.request.tool === t) drop(id, 'terminal');
      return message;
    }),
  };
}
