import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { codexEntry } from '../../src/mcp/server-entries.js';
import { MAX_MESSAGE, NO_ANSWER } from '../../src/mcp/server-script.js';
import { TOOLS } from '../../src/mcp/server-tools.js';
import { NOW, call, makeApp, makeHome, request, sleep, talk, textOf } from './server-helpers.mjs';

const KINDS = ['claude-code', 'codex', 'gemini-cli'];
const snapshot = { mode: 'live', period: 'today', currency: 'EUR', generatedAt: NOW, items: [{ kind: 'codex', status: 'ok', spent: 1, budget: 4, left: 3, pct: 25, windows: [] }] };
const init = (version, id = 0) => ({ method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'x', version: '1' } }, jsonrpc: '2.0', id });

test('a start is answered without the app', async (t) => {
  const { app, home } = await makeApp(t);
  app.stop();
  const { messages, code, err } = await talk(home, [
    { jsonrpc: '2.0', id: 'server-discover-probe-1', method: 'server/discover', params: { _meta: {} } }, // Claude Code and Codex begin with this
    init('2025-11-25'), { jsonrpc: '2.0', method: 'notifications/initialized' }, { method: 'tools/list', jsonrpc: '2.0', id: 1 }, call('budget', {}, 2),
  ]);
  assert.equal(code, 0);
  assert.equal(err, '');
  assert.equal(messages.length, 4);
  assert.deepEqual(messages[0], { jsonrpc: '2.0', id: 'server-discover-probe-1', error: { code: -32601, message: 'Method not found' } });
  assert.equal(messages[1].result.protocolVersion, '2025-11-25');
  assert.equal(messages[1].result.serverInfo.name, 'edgemeter');
  assert.match(messages[1].result.instructions, /not on every turn/);
  assert.deepEqual(messages[2].result.tools, TOOLS);
  assert.ok(messages[2].result.tools.every((x) => x.annotations.readOnlyHint === true && x.annotations.destructiveHint === false));
  assert.deepEqual(messages[3].result, { content: [{ type: 'text', text: NO_ANSWER }] }, 'a sentence, not an error');
});

test('versions of the protocol: known ones are kept, others get one we know', async (t) => {
  const { home } = await makeApp(t);
  const { messages } = await talk(home, [init('2024-11-05', 1), init('2026-07-28', 2), init('"; rm -rf /', 3), { jsonrpc: '2.0', id: 4, method: 'initialize' }]);
  assert.deepEqual(messages.map((m) => m.result.protocolVersion), ['2024-11-05', '2025-06-18', '2025-06-18', '2025-06-18']);
});

test('odd messages get what JSON-RPC asks for', async (t) => {
  const { home } = await makeApp(t);
  const ping = { jsonrpc: '2.0', method: 'ping' };
  const cases = [
    [{ ...ping, id: 'a"b\\c {}' }, { id: 'a"b\\c {}', result: {} }],
    ['{"jsonrpc":"2.0","id":12345678901234567890,"method":"ping"}', 'keeps the digits'],
    [' { "params": {"id":9,"method":"x","s":"}{\\"id\\":"}, "id" : 7 , "jsonrpc":"2.0", "method":"ping" } ', { id: 7, result: {} }],
    ['{"jsonrpc":"2.0","id":8,"method":"tools\\/list"}', 'tools'],
    [{ ...ping }, null],                                                     // a notification
    [{ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } }, null],
    [{ jsonrpc: '2.0', method: 'tools/call', params: { name: 'budget' } }, null],
    [{ jsonrpc: '2.0', id: 3, result: {} }, null],                            // an answer to nothing
    ['', null], ['   ', null],
    [{ jsonrpc: '2.0', id: 5, method: 'resources/list' }, { id: 5, error: -32601 }],
    [[{ ...ping, id: 1 }], { id: null, error: -32600 }],                      // batches are gone since 2025-06-18
    ['42', { id: null, error: -32600 }], ['"x"', { id: null, error: -32600 }],
    [{ ...ping, id: null }, { id: null, error: -32600 }], [{ ...ping, id: {} }, { id: null, error: -32600 }], [{ ...ping, id: [1] }, { id: null, error: -32600 }],
    [{ id: 1, method: 'ping' }, { id: null, error: -32600 }], [{ jsonrpc: '2.0', id: 1, method: 5 }, { id: null, error: -32600 }],
    ['{"jsonrpc":"2.0","id":1,"method":"ping"', { id: null, error: -32700 }], ['{"a":1,}', { id: null, error: -32700 }],
    ['{"jsonrpc":"2.0","id":1,"method":"ping"} x', { id: null, error: -32700 }], ['$(touch pwned) `touch pwned`', { id: null, error: -32700 }],
    [{ ...ping, id: 1, params: 'x'.repeat(MAX_MESSAGE) }, { id: null, error: -32600 }],
  ];
  // A mark after every message shows which answer belongs to it.
  const { raw } = await talk(home, cases.flatMap(([m], i) => [m, { ...ping, id: `mark ${i}` }]));
  const answers = raw.trim().split('\n');
  cases.forEach(([message, want], i) => {
    const at = answers.findIndex((l) => l.includes(`"mark ${i}"`));
    const got = answers.splice(0, at + 1).slice(0, -1);
    const label = JSON.stringify(message).slice(0, 80);
    assert.equal(got.length, want === null ? 0 : 1, label);
    if (want === null) return;
    if (want === 'keeps the digits') assert.match(got[0], /"id":12345678901234567890,/);
    else if (want === 'tools') assert.equal(JSON.parse(got[0]).result.tools.length, 3);
    else {
      const { id, result, error } = JSON.parse(got[0]);
      assert.deepEqual(error ? { id, error: error.code } : { id, result }, want, label);
    }
  });
  assert.equal(fs.existsSync(path.join(home, 'pwned')), false);
});

test('questions reach the app, and only checked arguments', async (t) => {
  const asked = [];
  const { app, home } = await makeApp(t, { getAnswer: (...a) => { asked.push(a); return a[0] === 'budget' ? { snapshot } : null; } });
  const { messages } = await talk(home, [
    call('budget', { surprise: 1 }, 1), call('usage', {}, 2), call('usage', { period: 'year' }, 3), call('cheaper_models', {}, 4),
    call('cheaper_models', { model: ' m ', all_makers: true }, 5), call('__proto__', {}, 6), call('usage', [1], 7), { jsonrpc: '2.0', id: 8, method: 'tools/call' },
  ], { tool: 'codex' });
  assert.match(textOf(messages[0]), /^Codex: Budget for today €4\.00: €1\.00 used \(25%\), €3\.00 left\./);
  assert.deepEqual(asked, [['budget', {}], ['usage', { period: 'today' }], ['cheaper_models', { model: 'm', allMakers: true }]]);
  for (const i of [2, 3, 6]) assert.equal(messages[i].result.isError, true);
  assert.equal(messages[5].error.code, -32602);
  assert.equal(messages[7].error.code, -32602);
  const status = app.status();
  assert.equal(status.codex.lastAsked, NOW);
  assert.equal(status['claude-code'].lastAsked, null);
});

test('no answer in time, an error in the app, an app that starts later', async (t) => {
  let how = () => new Promise(() => {});
  const { app, home, logs } = await makeApp(t, { getAnswer: () => how(), tuning: { answerMs: 60 } });
  assert.equal(textOf((await talk(home, [call('budget')])).messages[0]), NO_ANSWER);
  how = () => { throw new Error('secret text'); };
  assert.equal(textOf((await talk(home, [call('budget')])).messages[0]), NO_ANSWER);
  assert.ok(logs.length === 2 && !logs.join().includes('secret'));
  how = () => ({ snapshot });
  app.stop();
  assert.equal(textOf((await talk(home, [call('budget')])).messages[0]), NO_ANSWER);
  await app.start();
  assert.match(textOf((await talk(home, [call('budget')])).messages[0]), /^Codex/);
});

test('an app that hangs costs two seconds', async (t) => {
  const home = makeHome(t);
  const { app } = await makeApp(t, { home, getAnswer: () => new Promise(() => {}), tuning: { answerMs: 60_000 } });
  const from = Date.now();
  const { messages } = await talk(home, [call('budget'), { jsonrpc: '2.0', id: 2, method: 'ping' }]);
  assert.equal(textOf(messages[0]), NO_ANSWER);
  assert.equal(messages[1].id, 2);
  assert.ok(Date.now() - from < 4000);
  app.stop();
});

test('the socket: private, and closed to whatever a browser or a forwarder sends', async (t) => {
  const { home, socket } = await makeApp(t, { getAnswer: () => ({ snapshot }) });
  assert.equal(fs.statSync(socket).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(socket)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(home, '.edgemeter')).mode & 0o022, 0);
  const body = JSON.stringify(call('budget'));
  assert.equal((await request(socket, { body })).status, 200);
  const refused = async (status, options) => {
    const r = await request(socket, { body, ...options });
    assert.equal(r.status, status, JSON.stringify(options).slice(0, 80));
    assert.equal(r.text, '');
  };
  await refused(403, { headers: { Host: 'evil.example' } });
  await refused(403, { headers: { Host: 'localhost' } });
  await refused(403, { headers: { Origin: 'null' } });
  await refused(403, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  await refused(415, { headers: { 'Content-Type': 'text/plain' } });
  await refused(405, { method: 'GET', body: '' });
  await refused(404, { url: '/' });
  await refused(400, { body: '{' });
  await refused(400, { body: Buffer.from([0x22, 0xff, 0x22]) });
  await refused(413, { body: 'x'.repeat(MAX_MESSAGE + 1) });
  await refused(413, { body: 'x'.repeat(MAX_MESSAGE + 1), headers: { 'Transfer-Encoding': 'chunked' } });
  assert.match((await request(socket, { body: '[]' })).text, /-32600/);
  assert.match((await request(socket, { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) })).text, /-32600/);
});

test('listens only while somebody is connected, and recovers', async (t) => {
  const { app, socket, script } = await makeApp(t, { connect: [], getAnswer: () => ({ snapshot }) });
  assert.equal(fs.existsSync(socket), false);
  assert.equal(fs.existsSync(script), false);
  await app.connect('codex');
  assert.ok(fs.existsSync(socket));
  fs.rmSync(socket);
  fs.appendFileSync(script, '# changed');
  for (let i = 0; i < 100 && !fs.existsSync(socket); i += 1) await sleep(20);
  assert.ok(fs.existsSync(socket));
  assert.ok(!fs.readFileSync(script, 'utf8').includes('# changed'));
  await app.disconnect('codex');
  assert.equal(fs.existsSync(socket), false);
  assert.equal(fs.existsSync(script), false);
});

test('a socket left over after a crash is replaced, that of a living app is not', async (t) => {
  const { app, home, socket } = await makeApp(t, { getAnswer: () => ({ snapshot }) });
  const other = await makeApp(t, { home, connect: [], getAnswer: () => null });
  const ino = fs.statSync(socket).ino;
  other.app.stop();
  assert.equal(fs.statSync(socket).ino, ino);
  assert.match(textOf((await talk(home, [call('budget')])).messages[0]), /^Codex/);
  app.stop();
  assert.equal(fs.existsSync(socket), false);
});

for (const tool of KINDS) {
  test(`${tool}: connect and disconnect leave everything else as it was`, async (t) => {
    const home = makeHome(t);
    const { app, script } = await makeApp(t, { home, connect: [] });
    const file = path.join(home, { 'claude-code': '.claude.json', codex: '.codex/config.toml', 'gemini-cli': '.gemini/settings.json' }[tool]);
    const text = tool === 'codex' ? '# mine\nmodel   = "x"  # odd\n\n[mcp_servers.other]\ncommand = "y"\n'
      : tool === 'gemini-cli' ? '{\n    "a": 1.0,\n    "mcpServers": { "other": { "command": "y", "args": ["${TOKEN}", "$X"] } }\n}\n'
        : JSON.stringify({ a: 1, mcpServers: { other: { command: 'y' } } }, null, 2);
    fs.writeFileSync(file, text);
    assert.equal(app.status()[tool].state, 'off');
    const r = await app.connect(tool);
    assert.equal(r.ok, true, r.message);
    assert.equal(r.status[tool].state, 'on');
    const now = fs.readFileSync(file, 'utf8');
    if (tool === 'codex') assert.deepEqual(codexEntry(now), { command: '/bin/sh', args: [script, tool], enabled: true });
    else {
      const { command, args } = JSON.parse(now).mcpServers.edgemeter;
      assert.deepEqual([command, args], ['/bin/sh', [script, tool]]);
    }
    assert.ok(tool !== 'gemini-cli' || now.includes('"${TOKEN}"'), 'no values of variables in the file');
    await app.connect(tool);
    assert.equal(fs.readFileSync(file, 'utf8'), now, 'connected already');
    assert.equal((await app.disconnect(tool)).status[tool].state, 'off');
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  });

  test(`${tool}: an entry of that name that is not ours is left alone`, async (t) => {
    const home = makeHome(t);
    const { app, calls } = await makeApp(t, { home, connect: [] });
    const file = path.join(home, { 'claude-code': '.claude.json', codex: '.codex/config.toml', 'gemini-cli': '.gemini/settings.json' }[tool]);
    const text = tool === 'codex' ? '[mcp_servers.edgemeter]\ncommand = "/bin/sh"\nargs = ["-c", "x .edgemeter/mcp-server.sh"]\n'
      : JSON.stringify({ mcpServers: { edgemeter: { command: 'node', args: ['mine.js'] } } });
    fs.writeFileSync(file, text);
    assert.match(app.status()[tool].message, /not from EdgeMeter/);
    const r = await app.connect(tool);
    assert.equal(r.ok, false);
    assert.match(r.message, /nothing was changed/);
    assert.equal((await app.disconnect(tool)).ok, true);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.ok(calls.every((c) => c[2] === 'get'), 'nothing but looking');
  });
}

test('what the commands get: no shell, no secrets', async (t) => {
  const { calls, script } = await makeApp(t, { connect: ['claude-code', 'codex'] });
  assert.deepEqual(calls, [
    ['claude', 'mcp', 'add', '--scope', 'user', 'edgemeter', '--', '/bin/sh', script, 'claude-code'],
    ['codex', 'mcp', 'get', 'edgemeter', '--json'], ['codex', 'mcp', 'add', 'edgemeter', '--', '/bin/sh', script, 'codex'], ['codex', 'mcp', 'get', 'edgemeter', '--json'],
  ]);
});

test('a tool that is missing, does not answer or refuses', async (t) => {
  const home = makeHome(t, ['.claude', '.codex']);
  let answer = { code: null, stdout: '', stderr: '' };
  const { app, script } = await makeApp(t, { home, connect: [], run: async () => answer });
  assert.equal(app.status()['gemini-cli'].state, 'missing');
  assert.equal((await app.connect('gemini-cli')).ok, false);
  assert.equal((await app.connect('nonsense')).ok, false);
  assert.match((await app.connect('claude-code')).message, /"claude" was not found/);
  answer = { code: 0, stdout: 'done', stderr: '' };
  assert.match((await app.connect('claude-code')).message, /did not accept/); // the file decides, not the exit code
  answer = { code: 1, stdout: '', stderr: 'error loading config' };
  assert.match((await app.connect('codex')).message, /mistake in it/);
  assert.equal(fs.existsSync(script), false);
});

test('an entry of ours that was changed or switched off is shown and repaired', async (t) => {
  const home = makeHome(t);
  const { app } = await makeApp(t, { home, connect: ['gemini-cli', 'codex'] });
  const file = path.join(home, '.gemini/settings.json');
  fs.writeFileSync(file, '{"mcpServers":{"edgemeter":{"command":"/bin/sh","args":["/Users/old/.edgemeter/mcp-server.sh","gemini-cli"]}}}');
  const toml = path.join(home, '.codex/config.toml');
  fs.appendFileSync(toml, 'enabled = false\n');
  assert.equal(app.status()['gemini-cli'].state, 'broken');
  assert.equal(app.status().codex.state, 'broken');
  assert.equal((await app.connect('gemini-cli')).status['gemini-cli'].state, 'on');
  assert.equal((await app.connect('codex')).status.codex.state, 'on');
});

test('files that cannot be read stay as they are; a foreign script is not replaced', async (t) => {
  const home = makeHome(t);
  const { app } = await makeApp(t, { home, connect: [] });
  const file = path.join(home, '.gemini/settings.json');
  fs.writeFileSync(file, '{ // comment\n}');
  assert.equal((await app.connect('gemini-cli')).ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ // comment\n}');
  fs.rmSync(file);
  const script = path.join(home, '.edgemeter/mcp-server.sh');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, 'echo mine');
  assert.match((await app.connect('gemini-cli')).message, /not from EdgeMeter/);
  assert.equal(fs.readFileSync(script, 'utf8'), 'echo mine');
  fs.rmSync(script);
  fs.symlinkSync(path.join(home, 'elsewhere'), script);
  assert.equal((await app.connect('gemini-cli')).ok, false);
  assert.equal(fs.existsSync(path.join(home, 'elsewhere')), false);
});

test('CLAUDE_CONFIG_DIR, CODEX_HOME and GEMINI_CLI_HOME count', async (t) => {
  const home = makeHome(t, ['c', 'x', 'g/.gemini']);
  fs.writeFileSync(path.join(home, 'c/.claude.json'), JSON.stringify({ mcpServers: { edgemeter: { command: '/bin/sh', args: [path.join(home, '.edgemeter/mcp-server.sh'), 'claude-code'] } } }));
  const { app } = await makeApp(t, { home, connect: [], env: { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), GEMINI_CLI_HOME: path.join(home, 'g') } });
  assert.equal(app.status()['claude-code'].state, 'on');
  assert.equal(app.status().codex.state, 'off');
  assert.equal((await app.connect('gemini-cli')).ok, true);
  assert.ok(fs.existsSync(path.join(home, 'g/.gemini/settings.json')));
});

test('the entry in config.toml, however it is written', () => {
  const other = { command: undefined, args: undefined, enabled: true };
  assert.equal(codexEntry(''), null);
  assert.equal(codexEntry('[mcp_servers.other]\ncommand = "edgemeter"\n[x]\nedgemeter = 1'), null);
  for (const text of ['mcp_servers = { edgemeter = { command = "x" } }', '[mcp_servers]\nedgemeter = { command = "x" }', '[mcp_servers]\nedgemeter.command = "x"',
    'mcp_servers.edgemeter.command = "x"', '[mcp_servers.edgemeter.env]\nA = "1"']) assert.deepEqual(codexEntry(text), other, text);
  const text = '[ mcp_servers . "edgemeter" ] # c\r\n  command=\'/bin/sh\' # c\r\nargs = [\r\n  "/a [b]/\\"x\\"",\r\n  "codex",\r\n]\r\nenabled = false\r\n[mcp_servers.edgemeter.tools.budget]\r\napproval_mode = "approve"\r\n';
  assert.deepEqual(codexEntry(text), { command: '/bin/sh', args: ['/a [b]/"x"', 'codex'], enabled: false });
});
