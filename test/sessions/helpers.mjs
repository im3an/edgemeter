// A computer made of a temporary folder, a clock that only moves when told to, and invented processes.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSessions } from '../../src/sessions/index.js';

export const START = Date.UTC(2026, 11, 26, 9, 0, 0);

export function computer(t, options = {}) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'edgemeter-sessions-'));
  let time = START;
  const running = new Set(); // process numbers
  const c = {
    home, running,
    codex: null, gemini: null, // what the check says
    asked: 0,
    changes: [],
    now: () => time,
    iso: (offset = 0) => new Date(time + offset).toISOString(),
    pass(ms) { time += ms; },
    /** Appends lines (objects or raw text) and gives the file the time of the clock. */
    write(file, ...lines) {
      const full = path.join(home, file);
      mkdirSync(path.dirname(full), { recursive: true });
      appendFileSync(full, lines.map((l) => (typeof l === 'string' ? l : `${JSON.stringify(l)}\n`)).join(''));
      c.touch(file);
      return full;
    },
    replace(file, value) {
      const full = path.join(home, file);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, typeof value === 'string' ? value : JSON.stringify(value));
      c.touch(file);
    },
    touch(file, at = time) { utimesSync(path.join(home, file), at / 1000, at / 1000); },
    remove(file) { rmSync(path.join(home, file), { force: true }); },
    start(more = {}) {
      c.sessions = createSessions({
        home, env: {}, now: c.now, auto: false, platform: 'darwin', onChange: (l) => c.changes.push(l),
        processes: {
          alive: (pid) => running.has(pid),
          startedAt: async () => c.startedAt ?? null,
          codex: async () => { c.asked += 1; return c.codex; },
          gemini: async () => { c.asked += 1; return c.gemini; },
        },
        ...options, ...more,
      });
      return c.sessions;
    },
    /** Lets time pass in steps, looking each time as the app does. */
    async look(ms = 1000, step = Math.min(ms, 5000)) {
      for (let left = ms; left > 0; left -= step) {
        time += Math.min(step, left);
        await c.sessions.look();
      }
      return c.sessions.list();
    },
    /** "working", "waiting:question", … of the only session; '' for none */
    async state(ms) {
      const list = await c.look(ms);
      return list.map((s) => s.state + (s.detail ? `:${s.detail}` : '')).join(' ');
    },
  };
  t.after(async () => {
    await c.sessions?.stop();
    rmSync(home, { recursive: true, force: true });
  });
  return c;
}

/* ---- Claude Code */
export const ID = 'aaaa1111-2222-4333-8444-555566667777';
export const claudeFile = (id = ID, project = '-Users-me-edgemeter') => `.claude/projects/${project}/${id}.jsonl`;
let n = 0;
export function claude(c, id = ID, more = {}) {
  const base = (type) => ({ type, sessionId: id, cwd: '/Users/me/edgemeter', timestamp: c.iso(), uuid: `u${n += 1}`, isSidechain: false, ...more });
  const assistant = (stop, ...content) => ({ ...base('assistant'), message: { role: 'assistant', model: 'claude-opus-5-6', stop_reason: stop, content } });
  return {
    prompt: (text = 'please') => ({ ...base('user'), message: { role: 'user', content: text } }),
    call: (name = 'Bash', call = 't1', stop = 'tool_use') => assistant(stop, { type: 'tool_use', id: call, name, input: {} }),
    result: (call = 't1') => ({ ...base('user'), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: 'ok' }] } }),
    text: (stop = 'end_turn') => assistant(stop, { type: 'text', text: 'Done.' }),
    interrupted: () => ({ ...base('user'), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }),
    error: (kind) => ({ ...assistant('stop_sequence', { type: 'text', text: 'API Error' }), isApiErrorMessage: true, error: kind }),
    system: (subtype) => ({ ...base('system'), subtype }),
    base,
  };
}
/** The register entry of a running process. */
export function register(c, status, { id = ID, pid = 501, waitingFor, ...more } = {}) {
  c.running.add(pid);
  c.replace(`.claude/sessions/${pid}.json`, {
    pid, sessionId: id, cwd: '/Users/me/edgemeter', startedAt: START - 60000, kind: 'interactive', status, statusUpdatedAt: c.now(), waitingFor, ...more,
  });
}

/* ---- Codex */
export const THREAD = '019b5555-1111-7222-8333-444455556666';
export const codexFile = (id = THREAD) => `.codex/sessions/2026/12/26/rollout-2026-12-26T09-00-00-${id}.jsonl`;
export function codex(c, id = THREAD) {
  const line = (type, payload) => ({ timestamp: c.iso(), type, payload });
  return {
    meta: (more = {}) => line('session_meta', { id, session_id: id, cwd: '/Users/me/api', source: 'cli', ...more }),
    started: (turn = 'a') => line('event_msg', { type: 'task_started', turn_id: turn }),
    complete: (more = {}) => line('event_msg', { type: 'task_complete', turn_id: 'a', last_agent_message: 'Done.', ...more }),
    aborted: (reason = 'interrupted') => line('event_msg', { type: 'turn_aborted', turn_id: 'a', reason }),
    call: (name = 'exec_command', call = 'c1') => line('response_item', { type: 'function_call', name, call_id: call, arguments: '{}' }),
    output: (call = 'c1') => line('response_item', { type: 'function_call_output', call_id: call, output: 'ok' }),
    line,
  };
}

/* ---- Gemini CLI */
export const geminiFile = '.gemini/tmp/shop/chats/session-2026-12-26T09-00-abcd1234.jsonl';
export function gemini(c) {
  const msg = (type, content, more = {}) => ({ id: more.id ?? `m${n += 1}`, timestamp: c.iso(), type, content, ...more });
  return {
    meta: (more = {}) => ({ sessionId: 'abcd1234', projectHash: 'x', startTime: c.iso(), lastUpdated: c.iso(), kind: 'main', ...more }),
    user: () => msg('user', [{ text: 'please' }]),
    text: (text = 'Here you are.') => msg('gemini', text, { model: 'gemini-3-pro' }),
    calls: (status, name = 'run_shell_command', id = 'g1') => msg('gemini', '', { id, toolCalls: [{ id: 't', name, status, args: {} }] }),
    set: () => ({ $set: { lastUpdated: c.iso() } }),
    msg,
  };
}
