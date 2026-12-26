import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createMcpServer } from '../../src/mcp/server.js';
import { codexEntry } from '../../src/mcp/server-entries.js';
import { MAX_MESSAGE } from '../../src/mcp/server-script.js';

export const NOW = new Date(2026, 11, 26, 13, 30).getTime();
export const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** A home folder with a space in its name. */
export function makeHome(t, tools = ['.claude', '.codex', '.gemini']) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'em mcp '));
  for (const d of tools) fs.mkdirSync(path.join(home, d), { recursive: true });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

/** Stands in for the real `claude` and `codex`, as measured: what they write, refuse and overwrite. */
export function fakeClis(home, calls = []) {
  const claude = path.join(home, '.claude.json');
  const codex = path.join(home, '.codex/config.toml');
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  const done = (code, stdout = '', stderr = '') => ({ code, stdout, stderr });
  return async (command, args) => {
    calls.push([command, ...args]);
    if (command === 'claude') {
      const all = JSON.parse(read(claude) || '{}');
      all.mcpServers ??= {};
      if (args[1] === 'add') {
        const [, , , , name, , cmd, ...rest] = args;
        if (all.mcpServers[name]) return done(1, '', `MCP server ${name} already exists in user config`);
        all.mcpServers[name] = { type: 'stdio', command: cmd, args: rest, env: {} };
      } else {
        if (!all.mcpServers[args[4]]) return done(1, '', 'No MCP server');
        delete all.mcpServers[args[4]];
      }
      fs.writeFileSync(claude, JSON.stringify(all, null, 2));
      return done(0);
    }
    const text = read(codex);
    if (args[1] === 'get') {
      const e = codexEntry(text);
      if (!e) return done(1, '', "Error: No MCP server named 'edgemeter' found.");
      return done(0, JSON.stringify({ name: 'edgemeter', enabled: e.enabled, transport: { type: 'stdio', command: e.command ?? 'strange', args: e.args ?? [] } }));
    }
    const without = text.replace(/\n?\[mcp_servers\.edgemeter\]\n(?:[^[\n].*\n)*/, '');
    fs.writeFileSync(codex, args[1] === 'remove' ? without : `${without}\n[mcp_servers.edgemeter]\ncommand = ${JSON.stringify(args[4])}\nargs = ${JSON.stringify(args.slice(5)).replaceAll('","', '", "')}\n`);
    return done(0);
  };
}

export async function makeApp(t, { home = makeHome(t), connect = ['claude-code'], getAnswer = () => null, run, tuning = {}, ...rest } = {}) {
  const logs = [];
  const calls = [];
  const app = createMcpServer({ home, run: run ?? fakeClis(home, calls), getAnswer, log: (...x) => logs.push(x.join(' ')), now: () => NOW, tuning: { watchMs: 40, retryMs: 40, ...tuning }, ...rest });
  t.after(() => app.stop());
  await app.start();
  for (const tool of connect) {
    const r = await app.connect(tool);
    if (!r.ok) throw new Error(r.message);
  }
  return { app, home, logs, calls, script: path.join(home, '.edgemeter/mcp-server.sh'), socket: path.join(home, '.edgemeter/run/mcp.sock') };
}

/** Runs the script like a tool does. lines: text or objects. -> the messages it answered. */
export function talk(home, lines, { tool = 'claude-code', script = path.join(home, '.edgemeter/mcp-server.sh') } = {}) {
  const child = spawn('/bin/sh', [script, tool], { env: { HOME: home, PATH: '/nowhere' }, cwd: home });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.stdin.end(lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
  return new Promise((resolve) => { child.on('close', (code) => resolve({ code, err, raw: out, messages: out.split('\n').filter(Boolean).map((l) => JSON.parse(l)) })); });
}
export const call = (name, args = {}, id = 1) => ({ method: 'tools/call', params: { _meta: { id: 99, method: 'ping' }, name, arguments: args }, jsonrpc: '2.0', id });
export const textOf = (m) => m.result.content[0].text;

/** A plain request to the socket. */
export function request(socketPath, { method = 'POST', url = '/v1/call', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, method, path: url, agent: false, headers: { Host: 'edgemeter', 'Content-Type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    // The app hangs up as soon as a message is too long. macOS then reports the broken pipe before the answer.
    req.on('error', (error) => (body.length > MAX_MESSAGE && ['EPIPE', 'ECONNRESET'].includes(error.code) ? resolve({ status: 413, text: '' }) : reject(error)));
    req.end(body);
  });
}
