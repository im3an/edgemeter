// EdgeMeter as an MCP server: Claude Code, Codex and Gemini CLI can ask what is left of limits and budgets.
//
// Transport: stdio, by a small sh script that hands questions to the app over a Unix socket. Why not HTTP on
// localhost, measured with Claude Code 2.1.358, Codex 0.180.0 and Gemini CLI 0.74.1 while the app was not running:
//   - Claude Code marks the server as failed (red in /mcp, "Failed to connect" in `claude mcp list`) and tells the
//     model so; Gemini CLI greets every start with "MCP issues detected". None of the three came back by itself when
//     the server was started 45 seconds later: no tools until the user restarts or reconnects.
//   - `codex mcp add` cannot set a header, only the name of an environment variable for a token.
//   - `claude mcp add --header …` shows the token to every user of the Mac in the process list, and a port on 127.0.0.1
//     can be reached by all of them and by web pages.
// The script always answers the start itself, so all of that disappears: connected, with tools, app or no app; the
// first question after the app has started gets an answer. The socket is in a 0700 folder: no port, no token.
//
//   server-tools.js    the three questions, their descriptions, checking of arguments
//   server-script.js   ~/.edgemeter/mcp-server.sh, started by the tools
//   server-socket.js   the app's end of it
//   server-answers.js  data -> words
//   server-entries.js  the entry "edgemeter" in the settings of the tools

import path from 'node:path';
import { Refusal } from '../main/claude-settings.js';
import { answerText } from './server-answers.js';
import { NAMES, createEntries } from './server-entries.js';
import { NO_ANSWER, SCRIPT, removeScript, writeScript } from './server-script.js';
import { createSocket } from './server-socket.js';
import { TOOLS, checkArguments } from './server-tools.js';

export const KINDS = Object.keys(NAMES);
const ANSWER_MS = 1500;         // less than the two seconds that the script waits
const WATCH_MS = 10_000;

const result = (text, isError = false) => `"result":${JSON.stringify({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) })}`;
const failure = (code, message) => `"error":${JSON.stringify({ code, message })}`;

/**
 * getAnswer(tool, args) -> data or a promise of it, see server-answers.js for what each tool needs. args:
 *   'budget' {} | 'usage' { period: 'today'|'7d'|'30d' } | 'cheaper_models' { model, allMakers }
 * run: see server-entries.js. dir: ~/.edgemeter. version: shown by the tools, optional.
 */
export function createMcpServer({
  home, env = {}, dir = path.join(home, '.edgemeter'), getAnswer, run, log = () => {}, now = Date.now, version = '1', tuning = {},
}) {
  const { answerMs = ANSWER_MS, watchMs = WATCH_MS, retryMs } = tuning;
  const entries = createEntries({ home, env, dir, run, now });
  const lastAsked = Object.fromEntries(KINDS.map((k) => [k, null]));
  const socket = createSocket({ dir, tools: KINDS, onCall, log, retryMs });
  let running = false;
  let watcher = null;
  let lane = Promise.resolve();
  let scriptProblem = null;

  /** The answer to a tools/call, as the member that belongs into the message. The script has read id and method already. */
  async function onCall(message, tool) {
    if (message === null || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || message.method !== 'tools/call') {
      return failure(-32600, 'Invalid request');
    }
    const name = message.params?.name;
    if (!TOOLS.some((t) => t.name === name)) return failure(-32602, 'Unknown tool');
    const { args, problem } = checkArguments(name, message.params.arguments);
    if (problem) return result(problem, true);
    if (tool) lastAsked[tool] = now();
    let timer;
    try {
      const late = new Promise((_, reject) => { timer = setTimeout(reject, answerMs, new RangeError('late')); });
      timer.unref?.();
      const data = await Promise.race([Promise.resolve().then(() => getAnswer(name, args)), late]);
      return result(answerText(name, args, data, now()));
    } catch (err) {
      log(`mcp server: no answer for ${name} (${err?.name})`); // not the message: it may quote something
      return result(NO_ANSWER);
    } finally {
      clearTimeout(timer);
    }
  }

  const connected = (kind) => ['ours', 'off', 'damaged'].includes(kind);
  /** Listens exactly while somebody may ask, and keeps the script as it should be. */
  async function adjust() {
    if (!running) return;
    if (!KINDS.some((k) => connected(entries.look(k)))) {
      socket.stop();
      return;
    }
    try {
      writeScript(dir, { version });
      scriptProblem = null;
    } catch (err) {
      const text = err instanceof Refusal ? err.message : 'The program for it could not be written.';
      if (scriptProblem !== text) log(`mcp server: ${text}`);
      scriptProblem = text;
    }
    await socket.start();
    if (!running) socket.stop();
  }

  function statusOf(tool) {
    const name = NAMES[tool];
    const state = (s, message) => ({ state: s, message, lastAsked: lastAsked[tool] });
    if (!entries.installed(tool)) return state('missing', `${name} was not found on this Mac.`);
    switch (entries.look(tool)) {
      case 'ours': return scriptProblem ? state('broken', scriptProblem) : state('on', `${name} can ask EdgeMeter.`);
      case 'off': return state('broken', `The MCP server "edgemeter" is switched off in ${name}.`);
      case 'damaged': return state('broken', `The entry in ${name} was changed or is from another Mac. Connect again to repair it.`);
      case 'other': return state('off', `${name} has an MCP server called "edgemeter" that is not from EdgeMeter.`);
      case 'unreadable': return state('off', `The settings of ${name} cannot be read.`);
      default: return state('off', `${name} does not ask EdgeMeter.`);
    }
  }
  const status = () => Object.fromEntries(KINDS.map((k) => [k, statusOf(k)]));

  /** One change at a time; never rejects. */
  function attempt(tool, work) {
    const next = lane.then(async () => {
      try {
        if (!KINDS.includes(tool)) throw new Refusal('EdgeMeter does not know this tool.');
        const message = await work();
        return { ok: true, message, status: status() };
      } catch (err) {
        if (!(err instanceof Refusal)) log(`mcp server: ${err?.name} ${err?.code ?? ''}`);
        return { ok: false, message: err instanceof Refusal ? err.message : 'That did not work.', status: status() };
      }
    });
    lane = next;
    return next;
  }

  return {
    /** Listens if a tool is connected. Idempotent; resolves when that is settled. */
    async start() {
      running = true;
      watcher ??= setInterval(() => { adjust().catch((err) => log(`mcp server: ${err?.name}`)); }, watchMs);
      watcher.unref?.();
      await adjust();
    },
    stop() {
      running = false;
      clearInterval(watcher);
      watcher = null;
      socket.stop();
    },
    status,
    connect: (tool) => attempt(tool, async () => {
      if (entries.installed(tool)) writeScript(dir, { version }); // before the entry: a tool may start it at once
      try {
        await entries.connect(tool);
      } finally {
        if (KINDS.some((k) => connected(entries.look(k)))) await adjust();
        else removeScript(dir);
      }
      return `${NAMES[tool]} can ask EdgeMeter now, from its next start on.`;
    }),
    disconnect: (tool) => attempt(tool, async () => {
      const done = await entries.disconnect(tool);
      // What is still running keeps the text it started with, and says that there is no answer.
      if (!KINDS.some((k) => connected(entries.look(k)))) removeScript(dir);
      await adjust();
      return done ? `${NAMES[tool]} does not ask EdgeMeter any more.` : `${NAMES[tool]} was not connected.`;
    }),
  };
}

export { SCRIPT };
