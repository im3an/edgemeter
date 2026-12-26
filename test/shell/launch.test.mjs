// Quick prompt: from the logs of the tools to a project, and from a text to one argument of a tool.
// The terminal here is a shell that runs the file it is given, the tools are programs that write down what they got.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLauncher, promptFor, scriptFor } from '../../src/main/launch.js';
import { createProjects } from '../../src/main/projects.js';

const skip = process.platform === 'win32' ? 'no shell' : false;
const HOUR = 3600_000;

function sandbox(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-launch-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = (...parts) => {
    const full = path.join(home, ...parts);
    fs.mkdirSync(full, { recursive: true });
    return full;
  };
  const write = (rel, lines, at) => {
    const file = path.join(home, rel);
    dir(path.dirname(rel));
    fs.writeFileSync(file, typeof lines === 'string' ? lines : lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    if (at) fs.utimesSync(file, at / 1000, at / 1000);
    return file;
  };
  return { home, dir, write };
}

function logs({ dir, write }) {
  const now = Date.now();
  const shop = dir('dev', 'shop');
  const odd = dir('dev', "it's $(touch x) & `co`");
  const site = dir('Sites', 'site');
  write('.claude/projects/-dev-shop/a.jsonl', [{ type: 'summary', summary: 'no folder here' }, { type: 'user', message: { cwd: '/wrong' }, cwd: shop }], now - 5 * HOUR);
  write('.claude/projects/-dev-shop/b.jsonl', [{ type: 'user', cwd: shop }], now - 2 * HOUR);
  write('.claude/projects/-dev-odd/a.jsonl', [{ type: 'user', cwd: odd }], now - 3 * HOUR);
  write('.claude/projects/-gone/a.jsonl', [{ type: 'user', cwd: path.join(shop, 'gone') }], now);
  write('.claude/projects/-junk/a.jsonl', 'not json "cwd"\n{"cwd":5}\n{"cwd":"relative"}\n', now);
  write('.claude/projects/-tree/a.jsonl', [{ type: 'user', cwd: dir('dev', 'shop', '.claude', 'worktrees', 'x') }], now);
  write('.claude/projects/-tmp/a.jsonl', [{ type: 'user', cwd: os.tmpdir() }, { cwd: '/' }], now);
  write('.codex/sessions/2026/12/24/rollout-2026-12-24-x.jsonl', [{ type: 'session_meta', payload: { base_instructions: 'x'.repeat(200_000), cwd: shop } }], now - HOUR);
  write('.codex/sessions/2026/12/25/rollout-2026-12-25-y.jsonl', [{ type: 'session_meta', payload: { cwd: site } }], now - 4 * HOUR);
  write('.gemini/tmp/abc/.project_root', `${site}\n`);
  write('.gemini/tmp/abc/chats/session-1.jsonl', [{}], now - 0.5 * HOUR);
  return { shop, odd, site, now };
}

test('projects: from the logs of all three tools, newest first, only folders that are there, no paths', { skip }, async (t) => {
  const s = sandbox(t);
  const { shop, now } = logs(s);
  const projects = createProjects({ home: s.home });
  const list = await projects.list();
  assert.deepEqual(list.map((p) => [p.name, p.hint, p.tools]), [
    ['site', 'Sites', ['gemini-cli', 'codex']], ['shop', 'dev', ['codex', 'claude-code']], ["it's $(touch x) & `co`", 'dev', ['claude-code']],
  ]);
  assert.ok(Math.abs(list[1].lastUsed - (now - HOUR)) < 5000);
  assert.ok(!JSON.stringify(list).includes(s.home));
  assert.equal(projects.get(list[1].id).folder, shop);
  assert.deepEqual([projects.get('nope'), projects.get(shop), projects.get('__proto__')], [null, null, null]);
  assert.deepEqual((await projects.list()).map((p) => p.id), list.map((p) => p.id), 'ids stay');
  assert.deepEqual(await createProjects({ home: s.dir('empty') }).list(), []);
});

/** A launcher whose terminal is `shell`, and what the tools have written down. */
async function ready(t, { shell = '/bin/sh', tools = ['claude', 'codex', 'gemini'], open = true, ...options } = {}) {
  const s = sandbox(t);
  const places = logs(s);
  const out = path.join(s.home, 'got.json');
  const bin = s.dir('bin');
  for (const name of tools) {
    s.write(`bin/${name}`, `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ tool: ${JSON.stringify(name)}, args: process.argv.slice(2), cwd: process.cwd(), env: process.env }));\n`);
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  const temp = s.dir('temp');
  const logged = [];
  const ran = { scripts: [], output: '' };
  const env = { HOME: s.home, PATH: `${bin}:/usr/bin:/bin`, SHELL: '/bin/sh', ...options.env };
  const launcher = createLauncher({
    home: s.home, env: { PATH: bin }, temp, waitMs: 3000, log: (m) => logged.push(m), terminal: async () => ({ id: 'terminal', label: 'Terminal', file: '/x/Terminal.app' }),
    async openIn(_terminal, script) {
      ran.scripts.push(fs.readFileSync(script, 'utf8'));
      ran.modes = [path.dirname(script), script, path.join(path.dirname(script), 'prompt')].map((f) => (fs.statSync(f).mode & 0o777).toString(8));
      if (!open) return;
      const child = spawn(shell, [script], { cwd: s.home, env });
      child.stdout.on('data', (d) => { ran.output += d; });
      child.stderr.on('data', (d) => { ran.output += d; });
      ran.over = new Promise((resolve) => { child.on('close', resolve); });
    },
    ...options,
  });
  const { projects } = await launcher.targets();
  const start = async (tool, text, name = 'shop') => {
    fs.rmSync(out, { force: true });
    const result = await launcher.start({ tool, project: projects.find((p) => p.name === name)?.id, text });
    await ran.over;
    return { result, got: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null };
  };
  return { ...s, ...places, launcher, start, temp, logged, ran, projects };
}

const TEXTS = [
  'plain words', '  spaces around  ', 'two\nlines\n\n', '\n', "it's \"quoted\" \\ \\n %s %d", '$(touch pwned) `touch pwned` ${HOME} $HOME; touch pwned & | > pwned',
  '-p', '--dangerously-skip-permissions', '--', '-', '=x', '*', '~', '!ls', '#comment', 'mcp', 'exec', 'update', '/review', '@file', 'ü 漢字 👩‍💻 \u202e', '\u001b[31m\u0007\r\ttab',
  'end tell" & (do shell script "touch pwned")', 'x', `long ${'ä$(id) '.repeat(12_000)}end`,
];

for (const shell of ['/bin/sh', '/bin/bash', '/bin/zsh', '/usr/bin/zsh'].filter((f, i, all) => fs.existsSync(f) && !(i === 3 && fs.existsSync(all[2])))) {
  test(`every text arrives as one argument, byte for byte (${path.basename(shell)})`, { skip }, async (t) => {
    const r = await ready(t, { shell, env: { text: 'mine', folder: 'mine' } }); // exported by the user, passed on by a careless script
    const flags = { 'claude-code': ['--'], codex: ['--'] };
    for (const tool of ['claude-code', 'codex', 'gemini-cli']) {
      for (const text of TEXTS) {
        const { result, got } = await r.start(tool, text);
        assert.equal(result.ok, true, `${tool} ${text.slice(0, 40)}: ${result.message} ${r.ran.output}`);
        const prompt = promptFor(tool, text);
        const expected = text.trim() === '' ? [] : tool === 'gemini-cli' ? [`--prompt-interactive=${prompt}`] : [...flags[tool], prompt];
        assert.ok(got.args.length === expected.length && got.args.every((a, i) => a === expected[i]), `${tool} ${JSON.stringify(text.slice(0, 60))} -> ${JSON.stringify(got.args).slice(0, 200)}`);
        assert.equal(got.cwd, r.shop);
        assert.ok(!Object.keys(got.env).some((k) => /edgemeter|^text$|^folder$/i.test(k)));
        assert.deepEqual(fs.readdirSync(r.temp), [], 'nothing stays');
      }
    }
    assert.ok(!fs.existsSync(path.join(r.shop, 'pwned')) && !fs.existsSync(path.join(r.home, 'pwned')));
    assert.deepEqual(r.logged, []);
    assert.deepEqual(r.ran.modes, ['700', '700', '600']);
    for (const script of r.ran.scripts) assert.ok(!/plain words|touch|review|shop/.test(script));
  });
}

test('what differs from the text, and that no script skips a permission', () => {
  assert.deepEqual(['mcp', 'update now', '-p', '!x', 'mcp\n'].map((x) => promptFor('claude-code', x)), ['mcp\n', 'update now', '-p\n', '!x', 'mcp\n']);
  assert.deepEqual(['mcp', '!ls', ' !ls'].map((x) => promptFor('codex', x)), ['mcp', ' !ls', ' !ls']);
  assert.equal(promptFor('gemini-cli', '!ls'), '!ls');
  for (const tool of ['claude-code', 'codex', 'gemini-cli']) {
    for (const how of ['prompt', 'session', 'shell']) assert.doesNotMatch(scriptFor(tool, '/tmp/x', how), /skip|yolo|bypass|approval|trust|osascript|eval|fork/i);
  }
});

test('going on with a session: its id as one argument, in its folder, and nothing that is not an id', { skip }, async (t) => {
  const r = await ready(t, { env: { text: 'mine', folder: 'mine' } });
  const out = path.join(r.home, 'got.json');
  const session = 'aaaa1111-2222-4333-8444-555566667777';
  const expected = { 'claude-code': ['--resume', session], codex: ['resume', session], 'gemini-cli': ['--resume', session] };
  for (const [tool, args] of Object.entries(expected)) {
    fs.rmSync(out, { force: true });
    const result = await r.launcher.resume({ tool, folder: r.odd, name: 'Shop', session });
    await r.ran.over;
    assert.deepEqual([result.ok, /goes on in Shop\.$/.test(result.message)], [true, true], result.message + r.ran.output);
    const got = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual([got.args, got.cwd], [args, r.odd]);
    assert.ok(!Object.keys(got.env).some((k) => /edgemeter|^text$|^folder$/i.test(k)));
  }
  assert.ok(r.ran.scripts.every((s) => !s.includes(session)));
  const scripts = r.ran.scripts.length;
  for (const bad of ['', '--yolo', `${session}\n--yolo`, `${session} `, 'latest', '5', `../${session}`, null, 7]) {
    assert.equal((await r.launcher.resume({ tool: 'codex', folder: r.shop, name: 'x', session: bad })).ok, false, String(bad));
  }
  for (const folder of ['/nowhere/x', `${r.shop}\n/`, out]) assert.equal((await r.launcher.resume({ tool: 'codex', folder, name: 'x', session })).ok, false);
  assert.equal((await r.launcher.resume({ tool: 'sh', folder: r.shop, name: 'x', session })).ok, false);
  assert.equal(r.ran.scripts.length, scripts);
  assert.deepEqual([fs.readdirSync(r.temp), r.logged], [[], []]);
});

test('the shell of the user in a folder', { skip }, async (t) => {
  const r = await ready(t);
  r.write('bin/my-shell', `#!/bin/sh\necho "in $(pwd) with $*"\n`);
  fs.chmodSync(path.join(r.home, 'bin/my-shell'), 0o755);
  const l = createLauncher({
    home: r.home, temp: r.temp, waitMs: 3000, terminal: async (tool) => { assert.equal(tool, null); return { id: 'terminal', label: 'Terminal', file: '/x' }; },
    async openIn(_t, script) {
      const child = spawn('/bin/sh', [script], { cwd: r.home, env: { PATH: '/usr/bin:/bin', SHELL: path.join(r.home, 'bin/my-shell') } });
      child.stdout.on('data', (d) => { r.ran.output += d; });
      r.ran.over = new Promise((resolve) => { child.on('close', resolve); });
    },
  });
  assert.deepEqual(await l.shell({ folder: r.odd, name: 'odd' }), { ok: true, message: 'Opened odd in the terminal.' });
  await r.ran.over;
  assert.equal(r.ran.output, `in ${r.odd} with -l\n`);
  assert.deepEqual(fs.readdirSync(r.temp), []);
});

test('a folder with a name full of signs', { skip }, async (t) => {
  const r = await ready(t);
  const { result, got } = await r.start('claude-code', 'hello', "it's $(touch x) & `co`");
  assert.equal(result.ok, true);
  assert.equal(got.cwd, r.odd);
  assert.match(result.message, /^Claude Code starts in it's/);
});

test('a tool that only the login shell knows; one that nobody knows', { skip }, async (t) => {
  const r = await ready(t, { shell: '/bin/sh', env: { PATH: '/usr/bin:/bin' } });
  r.write('.profile', `export PATH="${r.home}/bin:$PATH"\n`);
  const { result, got } = await r.start('claude-code', 'two\nlines $(id)');
  assert.deepEqual([result.ok, got?.args], [true, ['--', 'two\nlines $(id)']], r.ran.output);
  assert.ok(!('EDGEMETER_AGAIN' in got.env));

  const none = await ready(t, { tools: [], env: { PATH: '/usr/bin:/bin' } });
  const { result: failed } = await none.start('codex', 'hello');
  assert.equal(failed.ok, false);
  assert.match(failed.message, /^Codex is not installed/);
  assert.match(none.ran.output, /codex was not found/);
  assert.deepEqual(fs.readdirSync(none.temp), []);
});

test('no half start: refusals come before anything is opened, and what nobody fetches is taken back', { skip }, async (t) => {
  const r = await ready(t, { open: false, waitMs: 300 });
  const id = r.projects.find((p) => p.name === 'shop').id;
  const refused = async (what, reason) => {
    const { ok, message } = await r.launcher.start({ tool: 'claude-code', project: id, text: 'hello', ...what });
    assert.equal(ok, false);
    assert.match(message, reason);
  };
  await refused({ text: 'a\0b' }, /character/);
  await refused({ text: 'x'.repeat(120_001) }, /too long/);
  await refused({ project: r.shop }, /no longer there/);
  await refused({ project: 'p-unknown' }, /no longer there/);
  await refused({ tool: 'sh' }, /cannot be started/);
  await refused({ tool: 'constructor' }, /cannot be started/);
  assert.equal(r.ran.scripts.length, 0);

  await refused({}, /Terminal did not start it/);
  assert.equal(r.ran.scripts.length, 1);
  assert.deepEqual(fs.readdirSync(r.temp), []);

  // Quitting in between
  const waiting = r.launcher.start({ tool: 'codex', project: id, text: 'hello' });
  while (r.ran.scripts.length < 2) await new Promise((resolve) => { setTimeout(resolve, 10); });
  r.launcher.stop();
  assert.deepEqual(fs.readdirSync(r.temp), []);
  assert.deepEqual(await waiting, { ok: false, message: 'Nothing was started.' });

  const broken = await ready(t, { openIn: async () => { throw Object.assign(new Error('secret text'), { code: 'EACCES' }); } });
  const { result } = await broken.start('codex', 'secret text');
  assert.deepEqual([result.ok, result.message], [false, 'Terminal could not be opened.']);
  assert.deepEqual(broken.logged, ['terminal: Terminal: EACCES']);
  const lost = await ready(t, { terminal: async () => ({ problem: 'Ghostty is not installed any more.' }) });
  assert.equal((await lost.start('codex', 'x')).result.message, 'Ghostty is not installed any more.');

  fs.rmSync(r.shop, { recursive: true });
  await refused({}, /no longer there/);
});

test('which tools can be started, and how a terminal is asked', { skip }, async (t) => {
  const r = await ready(t, { tools: ['gemini'] });
  assert.deepEqual((await r.launcher.targets()).tools, ['claude-code', 'codex', 'gemini-cli'], 'found, or known from their logs');
  assert.ok(!JSON.stringify(await r.launcher.targets()).includes(r.home));
  const s = sandbox(t);
  s.write('.local/bin/codex', '#!/bin/sh\n');
  fs.chmodSync(path.join(s.home, '.local/bin/codex'), 0o755);
  assert.ok((await createLauncher({ home: s.home }).targets()).tools.includes('codex'), 'without a PATH, in the usual places');

  const calls = [];
  for (const [id, expected] of [['ghostty', ['-a', '/A/x.app', 'S']], ['alacritty', ['-n', '-a', '/A/x.app', '--args', '-e', 'S']]]) {
    const l = createLauncher({
      home: r.home, temp: r.temp, waitMs: 1, terminal: async () => ({ id, label: 'X', file: '/A/x.app' }),
      execFile(file, args, options, cb) {
        if (file === '/usr/bin/open') { calls.push(args); cb(null); } else execFile(file, args, options, cb);
      },
    });
    const [{ id: project }] = await l.projects();
    await l.start({ tool: 'codex', project, text: 'hello there' });
    assert.deepEqual(calls.at(-1).map((a) => (a.startsWith(r.temp) ? 'S' : a)), expected);
    assert.match(calls.at(-1).at(-1), /^\/[\w./+-]+\/edgemeter-[\w-]+\/start\.command$/);
  }
});
