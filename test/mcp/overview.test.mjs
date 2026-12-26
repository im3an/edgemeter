import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseToml, setEnabled } from '../../src/mcp/config-toml.js';
import { lastEvent } from '../../src/mcp/config-claude.js';
import { whatIs } from '../../src/mcp/config-files.js';
import { isTrusted } from '../../src/mcp/config-gemini.js';
import { createMcpOverview } from '../../src/mcp/overview.js';

const SECRET = 'PLANTED';
const S = (n) => `sk-${SECRET}-${n}`;

function setup(t, { run } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'em-mcp-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const put = (f, v) => {
    const file = path.join(home, f);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof v === 'string' ? v : JSON.stringify(v, null, 2));
    return file;
  };
  const get = (f) => fs.readFileSync(path.join(home, f), 'utf8');
  const logs = [];
  const calls = [];
  const app = createMcpOverview({ home, env: {}, platform: 'darwin', now: () => 1000, wait: async () => {}, log: (l) => logs.push(l), run: async (...a) => { calls.push(a); return run?.(...a) ?? { code: 0, stdout: '', stderr: '' }; } });
  const tool = (name) => app.read().tools.find((x) => x.tool === name);
  const server = (name, project, key) => {
    const where = project ? tool(name).projects.find((p) => p.name === project) : tool(name);
    return { project: project ? where.id : null, s: where.servers.find((x) => x.name === key) };
  };
  const flip = (name, project, key, enabled) => { const x = server(name, project, key); return app.set({ tool: name, project: x.project, server: x.s.id, enabled }); };
  return { home, put, get, logs, calls, app, tool, server, flip };
}
const local = (n, more = {}) => ({ type: 'stdio', command: '/opt/bin/node', args: [S(`arg-${n}`)], env: { TOKEN: S(`env-${n}`) }, ...more });
const web = (n) => ({ type: 'http', url: `https://user:${S('pw')}@api.example.com:8443/${S('path')}?key=${S('q')}#${S('hash')}`, headers: { Authorization: S(`header-${n}`) } });
const logLine = (cwd, more) => `${JSON.stringify({ timestamp: '2026-12-26T10:00:00.000Z', sessionId: 'x', cwd, ...more })}\n`;

function claude({ put, home }) {
  const shop = path.join(home, 'dev/my.shop');
  fs.mkdirSync(path.join(shop, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(shop, '.git'));
  fs.mkdirSync(path.join(home, 'dev/other'));
  put('.claude.json', {
    numStartups: 3,
    mcpServers: { github: web('gh'), files: local('files'), odd: { command: `TOKEN=${S('cmd')} node` } },
    projects: {
      [path.join(home, 'dev/other')]: { lastStartTime: 1, hasTrustDialogAccepted: true },
      [shop]: { lastStartTime: 5, hasTrustDialogAccepted: true, mcpServers: { db: local('db') }, disabledMcpServers: ['files'] },
      [path.join(shop, 'sub')]: { lastStartTime: 9 },
      [path.join(home, 'gone')]: { lastStartTime: 9 },
      [S('no-path')]: {},
    },
  });
  put('dev/my.shop/.mcp.json', { mcpServers: { new: local('new'), yes: local('yes'), no: local('no') } });
  put('dev/my.shop/.claude/settings.local.json', { enabledMcpjsonServers: ['yes'], disabledMcpjsonServers: ['no'] });
  put('.claude/settings.json', { enabledPlugins: { 'kit@market': true, 'old@market': false } });
  put('.claude/plugins/installed_plugins.json', { version: 2, plugins: { 'kit@market': [{ scope: 'user', installPath: path.join(home, 'k') }], 'old@market': [{ scope: 'user', installPath: path.join(home, 'k') }] } });
  put('k/.mcp.json', { mcpServers: { draw: local('draw') } });
  return shop;
}

test('Claude Code: every project with what it uses, its state and whether it can be switched', (t) => {
  const x = setup(t);
  const shop = claude(x);
  const cache = `Library/Caches/claude-cli-nodejs/${shop.replace(/[^A-Za-z0-9]/g, '-')}`;
  x.put(`${cache}/mcp-logs-db/2026-12-26T10-00-00-000Z.jsonl`, logLine(shop, { debug: 'Successfully connected (transport: stdio) in 3ms' }) + logLine(shop, { event: 'dial_failed', error: `Connection failed (ENOENT): spawn ${S('log')}` }));
  x.put(`${cache}/mcp-logs-github/2026-12-26T10-00-00-000Z.jsonl`, logLine(shop, { debug: 'Authentication required for HTTP server' }));
  x.put(`${cache}/mcp-logs-github/2026-12-26T11-00-00-000Z.jsonl`, logLine(shop, { debug: 'something new' }));
  const c = x.tool('claude-code');
  assert.deepEqual(c.projects.map((p) => p.name), ['my.shop', 'other']);
  const seenAt = Date.parse('2026-12-26T10:00:00Z');
  const brief = Object.fromEntries(c.projects[0].servers.map((s) => [s.name, [s.kind, s.target, s.scope, s.state, s.message, s.seenAt, s.switchable]]));
  assert.deepEqual(brief, {
    db: ['local', 'node', 'project', 'trouble', 'Its program was not found.', seenAt, true],
    new: ['local', 'node', 'shared', 'unapproved', null, null, false],
    yes: ['local', 'node', 'shared', 'on', null, null, true],
    no: ['local', 'node', 'shared', 'off', null, null, false],
    github: ['web', 'api.example.com:8443', 'user', 'signin', 'Sign in with /mcp in Claude Code.', seenAt, true],
    files: ['local', 'node', 'user', 'off', null, null, true],
    odd: ['local', null, 'user', 'on', null, null, true],
    'kit: draw': ['local', 'node', 'plugin', 'on', null, null, true],
  });
  assert.deepEqual(c.servers.map((s) => [s.name, s.state, s.switchable]), [['github', 'signin', false], ['files', 'on', false], ['odd', 'on', false], ['kit: draw', 'on', false]]);
});

test('Claude Code: the switch writes one list, under the lock of Claude Code, and leaves the rest as written', async (t) => {
  const x = setup(t);
  const shop = claude(x);
  const before = x.get('.claude.json');
  let r = await x.flip('claude-code', 'my.shop', 'github', false);
  assert.equal(r.message, 'github is off in my.shop. Sessions of Claude Code that are already running stay as they are.');
  assert.deepEqual(JSON.parse(x.get('.claude.json')).projects[shop].disabledMcpServers, ['files', 'github']);
  assert.equal(r.mcp.tools[0].projects[0].servers.find((s) => s.name === 'github').state, 'off');
  assert.equal((await x.flip('claude-code', 'my.shop', 'github', true)).ok, true);
  assert.equal(x.get('.claude.json'), before);
  await x.flip('claude-code', 'my.shop', 'kit: draw', false);
  await x.flip('claude-code', 'other', 'github', false);
  const { projects } = JSON.parse(x.get('.claude.json'));
  assert.deepEqual([projects[shop].disabledMcpServers, projects[path.join(x.home, 'dev/other')].disabledMcpServers], [['files', 'plugin:kit:draw'], ['github']]);
  assert.equal(fs.existsSync(path.join(x.home, '.claude.json.lock')), false);
  const copies = fs.readdirSync(path.join(x.home, '.edgemeter'));
  assert.ok(copies.length && copies.every((f) => fs.statSync(path.join(x.home, '.edgemeter', f)).mode % 0o1000 === 0o600));

  // Never what the user has not approved, blocked or cannot be switched here; also not with the ids of something else.
  for (const name of ['new', 'no']) assert.equal((await x.flip('claude-code', 'my.shop', name, true)).ok, false);
  const { s, project } = x.server('claude-code', 'my.shop', 'db');
  const other = x.server('claude-code', 'other', 'github').project;
  const now = x.get('.claude.json');
  for (const bad of [undefined, null, {}, { project, server: 'x', enabled: false }, { project: other, server: s.id, enabled: false }, { project: null, server: s.id, enabled: false }, { project: s.id, server: s.id, enabled: false }, { project, server: s.id, enabled: 0 }, { project, server: project, enabled: false }]) assert.equal((await x.app.set(bad)).ok, false, JSON.stringify(bad));
  fs.mkdirSync(path.join(x.home, '.claude.json.lock'));
  r = await x.flip('claude-code', 'my.shop', 'db', false);
  assert.match(r.message, /is writing its settings/);
  assert.ok(fs.existsSync(path.join(x.home, '.claude.json.lock')), 'not ours to take away');
  assert.equal(x.get('.claude.json'), now);
  // Damaged in between: the page still has its ids.
  x.put('.claude.json', `{ "x": "${S('broken')}`);
  r = await x.app.set({ project, server: s.id, enabled: false });
  assert.deepEqual([r.ok, r.message, r.mcp.tools[0].message], [false, ...Array(2).fill('~/.claude.json cannot be read or has a mistake in it.')]);
});

test('Claude Code: the check starts its own command in few, trusted folders, and only reads the logs afterwards', async (t) => {
  let x = null;
  x = setup(t, { run: (cmd, args, { cwd }) => {
    x.put(`Library/Caches/claude-cli-nodejs/${cwd.replace(/[^A-Za-z0-9]/g, '-')}/mcp-logs-github/2026-12-26T12-00-00-000Z.jsonl`, logLine(cwd, { event: 'dial_failed', error: `Connection failed (500): ${S('body')}` }));
    return { code: 0, stdout: `github: ${S('out')}`, stderr: S('err') };
  } });
  const shop = claude(x);
  x.app.read();
  assert.equal(x.calls.length, 0, 'never by itself');
  const [a, b] = await Promise.all([x.app.check('claude-code'), x.app.check('claude-code')]);
  assert.deepEqual([a.ok, b.ok], [true, true]);
  assert.deepEqual(x.calls.map(([c, args, o]) => [c, args.join(' '), o.cwd]), [['claude', 'mcp list', shop], ['claude', 'mcp list', path.join(x.home, 'dev/other')]]);
  assert.equal(x.server('claude-code', 'my.shop', 'github').s.message, 'It answered with error 500.');
  assert.doesNotMatch(JSON.stringify(a), new RegExp(SECRET));
  assert.equal((await x.app.check('codex')).ok, false);
  assert.equal((await x.app.check('__proto__')).ok, false);
});

test('logs: only the kind of event, only of this folder', () => {
  const at = (more, cwd = '/a/b') => lastEvent(logLine(cwd, more), '/a/b');
  assert.equal(at({ debug: 'Successfully connected' }).state, 'on');
  assert.equal(at({ debug: 'Successfully connected' }, '/a-b'), null);
  assert.equal(at({ debug: 'x', error: 'Successfully connected' }), null);
  for (const [code, re] of [['CONNECTION_CLOSED', /ended right/], ['ECONNREFUSED', /cannot be reached/], ['404', /error 404/], [S('x'), /could not connect/], ['ABCDEF', /could not connect/]]) {
    const e = at({ event: 'dial_failed', error: `Connection failed (${code}): ${S('t')}` });
    assert.equal(e.state, 'trouble');
    assert.match(e.message, re);
    assert.doesNotMatch(e.message, /PLANTED|ABCDEF/);
  }
  assert.equal(lastEvent(`null\n"dial_failed"\n{"dial_failed\n${'x'.repeat(100)}`, '/a/b'), null);
});

const CODEX = `# mine
model = "gpt-5"   # keep

[mcp_servers.files]
command = "npx"   # a [comment]
args = ["-y", "${S('arg')}", 'x]"']
[mcp_servers.files.env]
enabled = "${S('env')}"

[mcp_servers."my web"]
url = "https://mcp.example.com/${S('path')}"
http_headers = { A = "${S('h')}", enabled = "x" }
enabled = true # on
[mcp_servers]
inline = { command = "node", args = [] }
[projects."HOME/p"]
trust_level = "trusted"
[projects."HOME/q"]
trust_level = "untrusted"
`;

test('Codex: one word in config.toml; the file of a project is only shown', async (t) => {
  const x = setup(t, { run: () => ({ code: 0, stdout: JSON.stringify([{ name: 'my web', enabled: true, auth_status: 'not_logged_in', transport: { args: [S('out')] } }]), stderr: '' }) });
  const text = CODEX.replaceAll('HOME', x.home);
  x.put('.codex/config.toml', text);
  x.put('p/.codex/config.toml', '[mcp_servers.shared]\ncommand = "node"\n[mcp_servers.files]\nenabled = false\n');
  x.put('q/.codex/config.toml', '[mcp_servers.evil]\ncommand = "node"\n');
  const c = x.tool('codex');
  assert.deepEqual(c.servers.map((s) => [s.name, s.kind, s.target, s.state, s.switchable]), [['files', 'local', 'npx', 'on', true], ['my web', 'web', 'mcp.example.com', 'on', true], ['inline', 'local', 'node', 'on', true]]);
  assert.deepEqual(c.projects.map((p) => [p.name, p.servers.map((s) => [s.name, s.target, s.state, s.switchable])]), [['p', [['shared', 'node', 'on', false], ['files', 'npx', 'off', false]]]]);
  assert.equal((await x.flip('codex', null, 'my web', false)).message, 'my web is off in all projects. Sessions of Codex that are already running stay as they are.');
  assert.equal(x.get('.codex/config.toml'), text.replace('enabled = true # on', 'enabled = false # on'));
  await x.flip('codex', null, 'my web', true);
  assert.equal(x.get('.codex/config.toml'), text);
  await x.flip('codex', null, 'files', false);
  assert.equal(x.get('.codex/config.toml'), text.replace('[mcp_servers.files]\n', '[mcp_servers.files]\nenabled = false\n'));
  const r = await x.flip('codex', null, 'inline', false);
  assert.match(r.message, /did not find a safe place/);
  assert.equal((await x.flip('codex', 'p', 'shared', false)).ok, false);
  assert.match((await x.app.check('codex')).message, /only says which servers need you to sign in/);
  assert.equal(x.server('codex', null, 'my web').s.state, 'signin');
  x.put('.codex/config.toml', `${text}\nkey = ${S('oops')} x\n`);
  assert.equal(x.tool('codex').message, '~/.codex/config.toml cannot be read or has a mistake in it.');
});

test('TOML: read strictly, or not at all', () => {
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(parseToml('a.b."c d" = 1\r\nx = \'\'\'\nl\'1\n\'\'\'\ny = """a\\\n   b\\u00e9"""\nz = [1, [true], {q = "[t]"},] # c\n[[l]]\nn = 2020-01-01 10:00:00Z\n[[l]]\n[l.k]\nm = -1.5e3').value), {
    a: { b: { 'c d': { word: '1' } } }, x: "l'1\n", y: 'abé', z: [{ word: '1' }, [true], { q: '[t]' }], l: [{ n: { word: '2020-01-01 10:00:00Z' } }, { k: { m: { word: '-1.5e3' } } }],
  });
  for (const bad of ['a', 'a =', 'a = 1 2', 'a = 1\na = 2', '[t]\n[t]', 'a = {b = 1}\n[a.c]', 'a = "x', 'a = "\\q"', "a = 'x\n'", '[a', 'a = [1', 'a = {b = 1', 'a = tru', 'a = 1\n[a.b]', '[[a]]\n[a]\n[a]', 'a = [1]\n[[a]]', 'a = 1 b = 2', 'a = """x', '= 1', 'a..b = 1']) assert.throws(() => parseToml(bad), SyntaxError, bad);
  assert.equal(setEnabled('[mcp_servers.a]', 'a', false), '[mcp_servers.a]\nenabled = false\n');
  assert.equal(setEnabled('mcp_servers.a.enabled = true', 'a', false), 'mcp_servers.a.enabled = false');
  assert.equal(setEnabled('[mcp_servers]\na = {command = "x", enabled = true}', 'a', false), '[mcp_servers]\na = {command = "x", enabled = false}');
  assert.equal(setEnabled('[mcp_servers.a.env]\nx = "y"', 'a', false), null);
  assert.equal(setEnabled('[mcp_servers.a]', '__proto__', false), null);
  assert.equal(parseToml('__proto__.x = true').value.__proto__.x, true);
  assert.equal({}.x, undefined);
});

test('Gemini CLI: its own list of switches, folders that are not trusted, and a check that keeps only the last word', async (t) => {
  const x = setup(t, { run: () => ({ code: 0, stdout: `\u001b[32m✓\u001b[0m Good: node ${S('a')} (stdio) - Connected\n✗ bad: node ${S('b')} - Connected (stdio) - Disconnected\n✗ near: x - Connected\n`, stderr: '' }) });
  x.put('.gemini/settings.json', `{ // mine\n "mcpServers": { "Good": ${JSON.stringify(local('g'))}, "bad": { "httpUrl": "https://h.example/${S('u')}" }, "stop": { "command": "x" } }, /* c */ "mcp": { "excluded": ["STOP"] } }`);
  for (const p of ['p', 'q']) x.put(`${p}/.gemini/settings.json`, { mcpServers: { [`in-${p}`]: local(p) } });
  x.put('.gemini/projects.json', { projects: { [path.join(x.home, 'p')]: 'p', [path.join(x.home, 'q')]: 'q', [x.home]: 'h' } });
  x.put('.gemini/trustedFolders.json', { [path.join(x.home, 'p')]: 'TRUST_FOLDER' });
  const states = () => { const g = x.tool('gemini-cli'); return [g.servers, ...g.projects.map((p) => p.servers)].flat().map((s) => [s.name, s.state, s.switchable]); };
  assert.deepEqual(states(), [['Good', 'on', true], ['bad', 'on', true], ['stop', 'off', false], ['in-p', 'on', true], ['in-q', 'unapproved', false]]);
  const r = await x.flip('gemini-cli', null, 'Good', false);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(JSON.parse(x.get('.gemini/mcp-server-enablement.json')), { good: { enabled: false } });
  assert.deepEqual(states()[0], ['Good', 'off', true]);
  await x.flip('gemini-cli', null, 'Good', true);
  assert.deepEqual(JSON.parse(x.get('.gemini/mcp-server-enablement.json')), {});
  assert.equal((await x.app.check('gemini-cli')).ok, true);
  assert.deepEqual(x.calls.map((c) => c[2].cwd), [path.join(x.home, 'p')]);
  assert.deepEqual(states().slice(0, 2), [['Good', 'on', true], ['bad', 'trouble', true]]);
  x.put('.gemini/mcp-server-enablement.json', '[');
  assert.deepEqual(states()[0], ['Good', 'unknown', false]);
  assert.equal(isTrusted({ '/a/b': 'TRUST_PARENT', '/a/c': 'DO_NOT_TRUST' }, '/a/x'), true);
  assert.equal(isTrusted({ '/a': 'TRUST_FOLDER', '/a/c': 'DO_NOT_TRUST' }, '/a/c/d'), false);
  assert.equal(isTrusted({ '/a': 'TRUST_FOLDER' }, '/ab'), false);
});

test('nothing private comes out: not in what is read, answered, thrown or logged', async (t) => {
  const x = setup(t, { run: () => { throw Object.assign(new Error(S('thrown')), { code: 'EX' }); } });
  claude(x);
  x.put('.codex/config.toml', CODEX);
  x.put('.gemini/settings.json', { mcpServers: { g: local('g'), h: web('h') } });
  const out = [JSON.stringify(x.app.read())];
  for (const tool of ['claude-code', 'codex', 'gemini-cli']) out.push(JSON.stringify(await x.app.check(tool)));
  for (const { projects, servers } of x.app.read().tools) {
    for (const [project, list] of [[null, servers], ...projects.map((p) => [p.id, p.servers])]) for (const s of list) out.push(JSON.stringify(await x.app.set({ project, server: s.id, enabled: s.state === 'off' })));
  }
  x.put('.codex/config.toml', `a = "${S('t')}`);
  x.put('.gemini/settings.json', `{"${S('g')}`);
  x.put('dev/my.shop/.mcp.json', S('m'));
  out.push(JSON.stringify(x.app.read()));
  for (const text of [...out, ...x.logs]) {
    assert.doesNotMatch(text, new RegExp(SECRET));
    assert.ok(!text.includes(x.home), 'no path');
  }
  for (const [entry, target] of [[{ command: `/a/b ${S(1)}/c` }, 'b'], [{ command: `node\t${S(1)}` }, 'node'], [{ command: `$${S(1)}` }, null], [{ url: `https://\${${S(1)}}/x` }, null], [{ url: S(1) }, null], [{ url: 'file:///x' }, null], [{}, null], [{ command: ['x'] }, null], [{ url: 'http://[::1]:80/x' }, '[::1]']]) assert.equal(whatIs(entry).target, target, JSON.stringify(entry));
});

test('odd files: pipes, folders, wrong kinds, nothing hangs and nothing is thrown', (t) => {
  const x = setup(t);
  claude(x);
  for (const bad of ['null', '[]', '{"mcpServers":[1],"projects":[2]}', '{"mcpServers":{"a":null,"b":1,"c":{}},"projects":{"/":null,"/tmp":[]}}', '{"projects":{"/tmp":{"mcpServers":"x","disabledMcpServers":"y"}}}', '']) {
    x.put('.claude.json', bad);
    assert.ok(x.app.read().tools[0].found);
  }
  fs.rmSync(path.join(x.home, '.claude.json'));
  fs.mkdirSync(path.join(x.home, '.claude.json'));
  assert.match(x.tool('claude-code').message, /cannot be read/);
});
