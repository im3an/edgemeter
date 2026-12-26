// A home folder with projects and logs of all three tools, a clock, and everything src/projects is given by the app.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFx } from '../../src/data/fx.js';
import { createPrices } from '../../src/data/prices.js';
import { createIds, createProjects } from '../../src/main/projects.js';
import { createProjects18 } from '../../src/projects/index.js';
import { PRICES, claudeLine, engineOn, offline, settingsWith } from '../data/helpers.mjs';

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;
/** A Wednesday at noon, in the middle of a month: neither midnight nor the first of the month comes by accident. */
export const NOON = new Date(2026, 11, 16, 12).getTime();
let n = 0;
export const uuid = () => `${String(n += 1).padStart(8, '0')}-1111-4222-8333-444455556666`;

export function world(t, { time = NOON, settings = {} } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-projects-')));
  const dataDir = path.join(home, 'Library/EdgeMeter');
  const open = [];
  t.after(() => {
    for (const p of open) p.configure({ ...w.settings, projects: false });
    fs.rmSync(home, { recursive: true, force: true });
  });
  const w = {
    home, dataDir, time, logged: [], notes: [], told: [], sessions: [], opened: [],
    settings: settingsWith({ currency: 'USD', welcomed: true, projects: true, ...settings }),
    file: path.join(dataDir, 'projects.json'),
    dir(...parts) {
      const full = path.join(home, ...parts);
      fs.mkdirSync(full, { recursive: true });
      return full;
    },
    repo(...parts) {
      const full = w.dir(...parts);
      w.git(full, 'init', '-q', '-b', 'main');
      w.git(full, 'commit', '-q', '--allow-empty', '-m', 'x');
      return full;
    },
    git: (at, ...args) => execFileSync('git', ['-C', at, '-c', 'user.name=x', '-c', 'user.email=x@example.com', ...args], { env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'pipe' }),
    /** Appends lines to a log and gives it the time of the clock. */
    log(rel, lines, at = w.time) {
      const file = path.join(home, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
      fs.utimesSync(file, at / 1000, at / 1000);
      return file;
    },
    /** One answer of Claude Code that costs `usd` (output of Opus at 20 USD per million). */
    claude(cwd, usd = 1, { session = 'cccc1111-1111-4222-8333-444455556666', start = cwd, ts = w.time, ...more } = {}) {
      return w.log(`.claude/projects/${start.replace(/[^A-Za-z0-9]/g, '-')}/${session}.jsonl`, [claudeLine({ ts, cwd, usage: { output_tokens: usd * 50_000 }, ...more })], ts);
    },
    /** One answer of Codex that costs `usd` (output of GPT-5.5 at 30 USD per million). */
    codex(cwd, usd = 3, { session = uuid(), start = cwd, ts = w.time, head = true } = {}) {
      const at = new Date(ts).toISOString();
      const output = Math.round((usd / 30) * 1e6);
      return w.log(`.codex/sessions/2026/12/16/rollout-2026-12-16T10-00-00-${session}.jsonl`, [
        ...(head ? [{ timestamp: at, type: 'session_meta', payload: { id: session, cwd: start } }] : []),
        { timestamp: at, type: 'turn_context', payload: { cwd, model: 'gpt-5.5' } },
        { timestamp: at, type: 'token_usage_record', payload: { response_id: uuid(), thread_id: session, model: 'gpt-5.5', usage: { input_tokens: 0, output_tokens: output } } },
      ], ts);
    },
    gemini(folder, usd = 1, { ts = w.time, name = 'abc', session = uuid() } = {}) {
      fs.mkdirSync(path.join(home, '.gemini/tmp', name), { recursive: true });
      fs.writeFileSync(path.join(home, '.gemini/tmp', name, '.project_root'), folder);
      return w.log(`.gemini/tmp/${name}/chats/session-2026-12-16T10-00-${session.slice(0, 8)}.jsonl`, [
        { sessionId: session, startTime: new Date(ts).toISOString(), kind: 'main' },
        { id: uuid(), type: 'user', timestamp: new Date(ts).toISOString(), content: [{ text: 'Sort the notes' }] },
        { id: uuid(), type: 'gemini', timestamp: new Date(ts).toISOString(), model: 'gemini-3.8-flash', tokens: { input: 0, output: usd * 250_000, cached: 0 } },
      ], ts);
    },
    /** src/projects as the app makes it, started. */
    async start(options = {}) {
      const now = () => w.time;
      const prices = createPrices({ cacheDir: null, fetch: offline, now, log: () => {}, bundled: PRICES });
      const fx = createFx({ cacheDir: null, fetch: offline, now, log: () => {} });
      const idOf = createIds();
      const p = createProjects18({
        home, env: {}, dataDir, getSettings: () => w.settings, prices, fx, idOf, now, log: (m) => w.logged.push(m), every: 1e9,
        sessions: { list: () => w.sessions }, recent: createProjects({ home, env: {}, now, idOf }),
        notify: (m) => w.notes.push(m), onChange: (l) => w.told.push(l),
        processes: { alive: () => false, startedAt: async () => null, openFiles: async () => [], foldersOf: async () => [], appOf: async () => null },
        launcher: {
          resume: async (what) => { w.opened.push(['resume', what]); return { ok: true, message: 'x' }; },
          shell: async (what) => { w.opened.push(['shell', what]); return { ok: true, message: 'x' }; },
        },
        open: Object.fromEntries(['openFolder', 'openEditor'].map((k) => [k, async (what) => { w.opened.push([k, what]); return { ok: true, message: 'x' }; }])),
        ...options,
      });
      open.push(p);
      w.projects = p;
      p.configure(w.settings);
      p.start();
      await p.look();
      return p;
    },
    change(settings) {
      w.settings = { ...w.settings, ...settings };
      w.projects.configure(w.settings);
    },
    /** Lets the clock go on and looks at everything again, folders included. */
    async pass(ms = 0) {
      w.time += ms;
      w.thorough();
      await w.projects.look();
      await w.projects.look();
    },
    thorough: () => {},
    engine: () => engineOn(home, w.settings, { time: w.time }),
    /** name -> spent this month, rounded to cents */
    spent: (when = 'month') => Object.fromEntries(w.projects.list().projects.map((p) => [p.name, Math.round(p[when].spent * 100) / 100])),
    /** What belongs to no project, in tokens this month. */
    loose() {
      let tokens = 0;
      for (const [day, cells] of w.projects.counts().days(null)) if (day.slice(0, 7) === w.projects.counts().today().slice(0, 7)) for (const c of cells.values()) tokens += c.slice(0, 5).reduce((a, b) => a + b, 0);
      return Math.round(tokens);
    },
    saved: () => JSON.parse(fs.readFileSync(w.file, 'utf8')),
  };
  return w;
}
