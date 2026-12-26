import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandFor } from '../../src/permissions/script.js';
import { createPermissions } from '../../src/permissions/index.js';

export const COMMAND = commandFor;
export const OLD_COMMAND = (tool) => `test -r ~/.edgemeter/permission.sh && exec sh ~/.edgemeter/permission.sh ${tool} || true`;
export const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
export async function until(check, what = 'condition', ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await check();
    if (v) return v;
    await sleep(10);
  }
  throw new Error(`timed out: ${what}`);
}

/** A home folder with spaces in its name; everything in it is thrown away after the test. */
export function makeHome(t, tools = ['.claude', '.codex', '.gemini']) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'em home '));
  for (const d of tools) fs.mkdirSync(path.join(home, d));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

export async function makeApp(t, { home = makeHome(t), connect = ['claude-code', 'codex', 'gemini-cli'], tuning = {}, ...rest } = {}) {
  const logs = [];
  const changes = [];
  const ended = [];
  const states = [];
  const app = createPermissions({ home, log: (...x) => logs.push(x.join(' ')), onChange: (l, e) => { changes.push(l); ended.push(...e); }, onStatus: (x) => states.push(x), system: path.join(home, 'no-system'), tuning: { pollMs: 30, tickMs: 50, confirmLogMs: 200, retryMs: 100, watchMs: 40, ...tuning }, ...rest });
  t.after(() => app.stop());
  await app.start();
  for (const tool of connect) {
    const r = await app.connect(tool);
    if (!r.ok) throw new Error(r.message);
  }
  return { app, home, logs, changes, ended, states, socket: path.join(home, '.edgemeter/run/ask.sock') };
}

/** Runs the hook the way the tools do: a shell gets the command line, the payload comes on stdin. */
export function hook(home, tool, payload, { shell = 'sh', env = {}, group = true, command = COMMAND(tool) } = {}) {
  const child = spawn(shell, ['-c', command], { env: { HOME: home, PATH: '/usr/bin:/bin', ...env }, detached: group, cwd: home });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (d) => { out.stdout += d; });
  child.stderr.on('data', (d) => { out.stderr += d; });
  child.stdin.on('error', (err) => { out.stdinError = err.code; });
  const started = Date.now();
  const done = new Promise((resolve) => { child.on('close', (code, signal) => resolve({ ...out, code, signal, ms: Date.now() - started })); });
  child.stdin.end(typeof payload === 'string' || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload));
  return { child, done };
}

let n = 0;
export const claude = (tool_name, tool_input, over = {}) => ({
  session_id: `a1b2c3d4-0000-4000-8000-${String(n += 1).padStart(12, '0')}`, transcript_path: '/nowhere/x.jsonl', cwd: '/Users/sam/dev/my project', permission_mode: 'default',
  hook_event_name: 'PermissionRequest', tool_name, tool_input, ...over,
});
export const bash = (command, over) => claude('Bash', { command, description: 'say hi' }, over);
export const codex = (tool_name, tool_input, over = {}) => ({
  session_id: '0199-abcd', turn_id: 't', transcript_path: null, cwd: '/work/site', hook_event_name: 'PermissionRequest', model: 'gpt', permission_mode: 'default', tool_name, tool_input, ...over,
});
export const gemini = (details, over = {}) => ({
  session_id: 'gggg', transcript_path: '/x', cwd: '/work/notes', hook_event_name: 'Notification', timestamp: 'x', notification_type: 'ToolPermission', message: 'Tool x requires execution', details, ...over,
});
export const nothing = { stdout: '', stderr: '', code: 0 };
export const quiet = ({ stdout, stderr, code }) => ({ stdout, stderr, code });

/** A session log like the one of Claude Code. */
export function sessionLog(home, name = 'log') {
  const file = path.join(home, `${name}.jsonl`);
  const add = (row) => fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  return {
    file, add,
    call: (id, tool, input) => add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: tool, input }] } }),
    started: (id) => add({ type: 'call-started', toolUseId: id }),
    declined: (id) => add({ type: 'declined-call', call: { id } }),
    decided: (id, decision) => add({ type: 'attachment', attachment: { type: 'hook_permission_decision', decision, toolUseID: id, hookEvent: 'PermissionRequest' } }),
    result: (id) => add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'x' }] } }),
  };
}
