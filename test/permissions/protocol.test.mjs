import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { SOURCE } from '../../src/permissions/script.js';
import { COMMAND, bash, claude, codex, gemini, hook, makeApp, makeHome, nothing, quiet, sessionLog, sleep, until } from './helpers.mjs';

const ALLOW = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
const first = (app) => until(() => app.list()[0], 'a request');
const has = (cmd) => ['/bin', '/usr/bin'].some((d) => fs.existsSync(path.join(d, cmd)));

const post = (socket, url, body, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request({ socketPath: socket, path: url, method: 'POST', headers, agent: false }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; });
    res.on('end', () => resolve({ status: res.statusCode, text }));
  });
  req.on('error', reject);
  req.end(body);
});

for (const shell of ['sh', 'bash', 'dash', 'zsh', 'fish'].filter(has)) {
  test(`allow and deny print exactly the decision (${shell})`, async (t) => {
    const { app, home } = await makeApp(t);
    for (const [tool, payload] of [['claude-code', bash('ls')], ['codex', codex('Bash', { command: 'ls' })]]) {
      const yes = hook(home, tool, payload, { shell });
      assert.equal((await app.answer((await first(app)).id, 'allow')).ok, true);
      const a = await yes.done;
      assert.deepEqual(JSON.parse(a.stdout), ALLOW);
      assert.deepEqual([a.code, a.stderr], [0, '']);
      assert.deepEqual(app.list(), []);

      const no = hook(home, tool, payload, { shell });
      assert.equal((await app.answer((await first(app)).id, 'deny')).ok, true);
      const d = JSON.parse((await no.done).stdout).hookSpecificOutput;
      assert.deepEqual(Object.keys(d.decision), ['behavior', 'message']); // Codex refuses more than that
      assert.equal(d.decision.behavior, 'deny');
    }
  });
}

for (const sh of ['bash --posix', 'dash', 'zsh --emulate sh'].filter((x) => has(x.split(' ')[0]))) {
  test(`the script itself in ${sh}, in place of /bin/sh`, async (t) => {
    const { app, home } = await makeApp(t);
    for (const [word, pattern] of [['allow', /"behavior":"allow"}}}$/], ['deny', /"behavior":"deny"/], ['terminal', /^$/]]) {
      const h = hook(home, 'codex', codex('Bash', { command: 'ls' }), { command: COMMAND('codex').replace('/bin/sh', sh) });
      const { id } = await first(app);
      await sleep(120); // a few signs of life before the answer
      assert.equal((await app.answer(id, word)).ok, true);
      const r = await h.done;
      assert.match(r.stdout, pattern);
      assert.deepEqual([r.code, r.stderr], [0, '']);
    }
  });
}

test('"terminal" ends the hook at once without a word', async (t) => {
  const { app, home } = await makeApp(t);
  const h = hook(home, 'claude-code', bash('ls'));
  assert.equal((await app.answer((await first(app)).id, 'terminal')).ok, true);
  assert.deepEqual(quiet(await h.done), nothing);
});

test('without the app, with a left-over socket: silent, quick, 0; also for large inputs', async (t) => {
  const { app, home, socket } = await makeApp(t);
  const large = claude('Write', { file_path: '/x', content: 'x'.repeat(5_000_000) });
  const check = async (what) => {
    for (const payload of [bash('ls'), large]) {
      const r = await hook(home, 'codex', payload).done;
      assert.deepEqual(quiet(r), nothing, what);
      assert.ok(r.ms < 1500, `${what}: ${r.ms} ms`);
    }
  };
  app.stop();
  assert.equal(fs.existsSync(socket), false);
  await check('no socket');
  // A process that was killed leaves its socket behind.
  const dead = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(socket)}, () => process.kill(process.pid, 'SIGKILL'))`]);
  await once(dead, 'exit');
  assert.ok(fs.existsSync(socket));
  await check('left-over socket');
  fs.rmSync(socket);
  fs.writeFileSync(socket, '');
  await check('not a socket');
});

test('an app that hangs holds nobody up for longer than about a second', async (t) => {
  const { app, home, socket } = await makeApp(t);
  app.stop();
  const deaf = net.createServer(() => {});
  t.after(() => deaf.close());
  await new Promise((r) => { deaf.listen(socket, r); });
  const r = await hook(home, 'codex', bash('ls')).done;
  assert.deepEqual(quiet(r), nothing);
  assert.ok(r.ms < 2500, `${r.ms} ms`);
});

test('whatever a wrong server says, the hook prints nothing', async (t) => {
  const { app, home, socket } = await makeApp(t);
  app.stop();
  let reply;
  let confirm = (word, token) => `${word} ${token} go`;
  const server = http.createServer((req, res) => {
    req.resume();
    if (req.url === '/v1/ping') return res.end('edgemeter');
    if (req.url === '/v1/ask') return req.on('end', () => reply(res));
    const token = req.url.split('/').at(-1);
    return res.end(confirm('allow', token));
  });
  t.after(() => server.close());
  await new Promise((r) => { server.listen(socket, r); });
  const token = 'ab'.repeat(16);
  const cases = {
    empty: (r) => r.end(''), 'no content': (r) => r.writeHead(204).end(), error: (r) => r.writeHead(500).end(`allow ${token}`),
    'a decision as JSON': (r) => r.end(JSON.stringify(ALLOW)), 'the word alone': (r) => r.end('.allow'), 'no token': (r) => r.end('.allow '),
    'something behind it': (r) => r.end(`.allow ${token} x`), 'two lines': (r) => r.end(`.allow ${token}\n.allow ${token}`), 'a shell trick': (r) => r.end('.allow $(id)`id`;id'),
    'other word': (r) => r.end(`.allowed ${token}`), 'capital token': (r) => r.end('.allow ABCDEF'),
    'cut off': (r) => { r.writeHead(200, { 'Content-Length': 200 }); r.write(`.allow ${token}`); setTimeout(() => r.destroy(), 50); },
    'connection lost': (r) => r.destroy(),
    'no dots': (r) => r.end(`allow ${token}`), 'something before it': (r) => r.end(`x.allow ${token}`), 'dots alone': (r) => r.end('.....'),
  };
  for (const [name, fn] of Object.entries(cases)) {
    reply = fn;
    assert.deepEqual(quiet(await hook(home, 'claude-code', bash('ls')).done), nothing, name);
  }
  reply = (r) => r.end(`..allow ${token}`);
  for (const wrong of [() => '', () => 'go', (_w, k) => `deny ${k} go`, (w, k) => `${w} ${k}`]) {
    confirm = wrong;
    assert.deepEqual(quiet(await hook(home, 'claude-code', bash('ls')).done), nothing);
  }
  confirm = (w, k) => `${w} ${k} go`;
  assert.notEqual((await hook(home, 'claude-code', bash('ls')).done).stdout, ''); // the test itself can tell
});

test('the request vanishes at once when the hook is ended', async (t) => {
  const { app, home } = await makeApp(t);
  const h = hook(home, 'claude-code', bash('ls'));
  const { id } = await first(app);
  process.kill(-h.child.pid, 'SIGTERM'); // as Claude Code and Codex do: the whole group
  const at = Date.now();
  await until(() => !app.list().length, 'gone');
  assert.ok(Date.now() - at < 500);
  assert.equal((await app.answer(id, 'allow')).ok, false);
});

test('only the shell or only the tool killed: noticed as well', async (t) => {
  const { app, home } = await makeApp(t);
  const h = hook(home, 'claude-code', bash('ls'));
  await first(app);
  process.kill(h.child.pid, 'SIGKILL'); // curl lives on
  await until(() => !app.list().length, 'shell gone');

  // A tool that starts the hook and dies without ending it.
  const payload = path.join(home, 'p.json');
  fs.writeFileSync(payload, JSON.stringify(bash('ls')));
  const tool = spawn('sh', ['-c', `(${COMMAND('claude-code')}) < "$HOME/p.json" & wait`], { env: { HOME: home, PATH: '/usr/bin:/bin' } });
  await first(app);
  tool.kill('SIGKILL');
  await until(() => !app.list().length, 'tool gone');
});

test('one answer per request: the second one, a late one and an unknown one do nothing', async (t) => {
  const { app, home } = await makeApp(t);
  const h = hook(home, 'codex', codex('Bash', { command: 'ls' }));
  const { id } = await first(app);
  const [a, b] = await Promise.all([app.answer(id, 'deny'), app.answer(id, 'allow')]);
  assert.deepEqual([a.ok, b.ok], [true, false]);
  assert.match((await h.done).stdout, /"deny"/);
  for (const x of [id, 'nope', undefined, '__proto__']) assert.equal((await app.answer(x, 'allow')).ok, false);
});

test('two sessions at once: each gets its own answer', async (t) => {
  const { app, home } = await makeApp(t);
  const hooks = [];
  for (let i = 0; i < 6; i += 1) hooks.push(hook(home, i % 2 ? 'codex' : 'claude-code', i % 2 ? codex('Bash', { command: `c${i}` }) : bash(`c${i}`)));
  const list = await until(() => app.list().length === 6 && app.list(), 'all six');
  assert.equal(new Set(list.map((r) => r.id)).size, 6);
  await Promise.all(list.map((r) => app.answer(r.id, Number(r.detail.command[1]) < 3 ? 'allow' : 'deny')));
  for (const [i, h] of hooks.entries()) assert.match((await h.done).stdout, i < 3 ? /"allow"/ : /"deny"/, `c${i}`);
});

test('answer against disconnect: "ok" means printed, always; otherwise the user is told', async (t) => {
  const { app, home } = await makeApp(t, { tuning: { confirmMs: 400 } });
  const count = { given: 0, lost: 0, 'printed, but ended before it said so': 0 };
  for (let i = 0; i < 24; i += 1) {
    const h = hook(home, 'codex', codex('Bash', { command: `r${i}` }));
    const bystander = i % 4 ? null : hook(home, 'codex', codex('Bash', { command: 'other' }));
    const list = await until(() => app.list().length === (bystander ? 2 : 1) && app.list(), 'requests');
    const answer = app.answer(list.find((r) => r.detail.command === `r${i}`).id, 'allow');
    await sleep((i % 12) * 2);
    try {
      process.kill(-h.child.pid, 'SIGKILL');
    } catch { /* it was quicker */ }
    const [{ ok, message }, { stdout }] = await Promise.all([answer, h.done]);
    if (ok) assert.deepEqual(JSON.parse(stdout), ALLOW, 'reported as given, but never printed');
    else assert.match(message, /terminal/);
    count[ok ? 'given' : stdout ? 'printed, but ended before it said so' : 'lost'] += 1;
    if (bystander) {
      assert.deepEqual(app.list().map((r) => r.detail.command), ['other']); // untouched by the answer to its neighbour
      await app.answer(app.list()[0].id, 'terminal');
      assert.deepEqual(quiet(await bystander.done), nothing);
    }
    assert.deepEqual(app.list(), []);
  }
  t.diagnostic(JSON.stringify(count));
});

test('ended between "go" and printing: not reported as given', async (t) => {
  const { app, socket } = await makeApp(t, { tuning: { confirmMs: 150 } });
  const waiting = post(socket, '/v1/ask', JSON.stringify(codex('Bash', { command: 'ls' })), { 'X-EdgeMeter-Tool': 'codex', 'X-EdgeMeter-Process': `${process.pid} ${process.pid} 1 0` });
  const { id } = await first(app);
  const result = app.answer(id, 'allow');
  const { text } = await waiting;
  const token = text.split(' ').at(-1);
  assert.equal((await post(socket, `/v1/done/${token}`)).status, 410); // out of turn
  assert.equal((await post(socket, `/v1/confirm/${token}`)).text, `allow ${token} go`);
  assert.equal((await post(socket, `/v1/confirm/${token}`)).status, 410); // only once
  const { ok, message } = await result;
  assert.equal(ok, false);
  assert.match(message, /did not confirm/);
  assert.equal((await post(socket, `/v1/done/${token}`)).status, 410);
});

test('a hook that takes the answer but never confirms gets no decision, and later confirmation is refused', async (t) => {
  const { app, socket } = await makeApp(t, { tuning: { confirmMs: 100 } });
  const waiting = post(socket, '/v1/ask', JSON.stringify(codex('Bash', { command: 'ls' })), { 'X-EdgeMeter-Tool': 'codex', 'X-EdgeMeter-Process': `${process.pid} ${process.pid} 1 0` });
  const { id } = await first(app);
  const result = app.answer(id, 'allow');
  const { text } = await waiting;
  assert.equal((await result).ok, false);
  assert.equal((await post(socket, `/v1/confirm/${text.split(' ').at(-1)}`)).status, 410);
});

test('times: Codex goes back to the terminal, Claude Code waits, its subagents and claude -p do not', async (t) => {
  const { app, home } = await makeApp(t, { tuning: { waits: { 'claude-code': 600, subagent: 0.3, unattended: 0.3, codex: 0.3, 'gemini-cli': 0 } } });
  const short = [
    hook(home, 'codex', codex('Bash', { command: 'ls' })),
    hook(home, 'claude-code', bash('sub', { agent_id: 'a1', agent_type: 'Explore' })),
    hook(home, 'claude-code', bash('print'), { env: { CLAUDE_CODE_SESSION_ATTENDED: '0' } }),
    hook(home, 'claude-code', bash('print old'), { env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' } }),
  ];
  await until(() => app.list().length === 4, 'all');
  for (const r of app.list()) assert.equal(r.expiresAt, r.since + 300);
  const long = hook(home, 'claude-code', bash('main'), { env: { CLAUDE_CODE_SESSION_ATTENDED: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' } });
  for (const h of short) assert.deepEqual(quiet(await h.done), nothing);
  const [left] = await until(() => app.list().length === 1 && app.list(), 'one left');
  assert.deepEqual([left.detail.command, left.expiresAt], ['main', null]);
  app.stop();
  assert.deepEqual(quiet(await long.done), nothing);
});

test('after the Mac has slept, an expired request cannot be allowed any more', async (t) => {
  let skew = 0;
  const { app, home } = await makeApp(t, { now: () => Date.now() + skew, tuning: { pollMs: 100_000 } });
  const h = hook(home, 'codex', codex('Bash', { command: 'ls' }));
  const { id } = await first(app);
  skew = 3_600_000;
  assert.equal((await app.answer(id, 'allow')).ok, false);
  assert.deepEqual(quiet(await h.done), nothing);
});

test('questions, plans and Gemini are only reported and hold nobody up who asks later', async (t) => {
  const { app, home } = await makeApp(t);
  const g = hook(home, 'gemini-cli', gemini({ type: 'exec', title: 'x', command: 'ls', rootCommand: 'ls' }));
  assert.deepEqual(quiet(await g.done), nothing);
  const [r] = app.list();
  assert.deepEqual([r.answerable, r.detail.command, r.expiresAt], [false, 'ls', null]);
  assert.equal((await app.answer(r.id, 'allow')).ok, false);
  assert.equal(app.list().length, 1);
  assert.equal((await app.answer(r.id, 'terminal')).ok, true);
  assert.deepEqual(app.list(), []);

  const q = hook(home, 'claude-code', claude('AskUserQuestion', { questions: [] }));
  const { id } = await first(app);
  assert.equal((await app.answer(id, 'allow')).ok, false);
  assert.equal((await app.answer(id, 'terminal')).ok, true);
  assert.deepEqual(quiet(await q.done), nothing);

  const s = hook(home, 'claude-code', claude('AskUserQuestion', { questions: [] }, { agent_id: 'x' }));
  assert.deepEqual(quiet(await s.done), nothing); // not held: the terminal waits for the hook
});

test('messages of Gemini that nobody ends go away by themselves', async (t) => {
  const { app, home } = await makeApp(t, { tuning: { lingerMs: 150 } });
  await hook(home, 'gemini-cli', gemini({ type: 'info', title: 'x', prompt: 'p', urls: [] })).done;
  assert.equal(app.list().length, 1);
  await until(() => !app.list().length, 'gone');
});

test('hostile and broken input is refused without a trace of it in the log', async (t) => {
  const { app, home, logs } = await makeApp(t);
  const deep = `{"hook_event_name":"PermissionRequest","tool_name":"X","tool_input":${'['.repeat(5000)}${']'.repeat(5000)}}`;
  const bad = {
    empty: '', 'not JSON': 'SECRET', list: '[]', text: '"SECRET"', 'cut off': '{"tool_name":"SECRET', 'other event': { ...bash('SECRET'), hook_event_name: 'PreToolUse' },
    'no tool': { ...bash('SECRET'), tool_name: '' }, 'tool not text': { ...bash('SECRET'), tool_name: { a: 1 } }, 'no input': { ...bash('SECRET'), tool_input: undefined },
    'not UTF-8': Buffer.concat([Buffer.from('{"hook_event_name":"PermissionRequest","tool_name":"Bash","tool_input":{"command":"SECRET'), Buffer.from([0xff, 0xfe]), Buffer.from('"}}')]),
    'nested too deeply': deep, 'too large': claude('Write', { file_path: '/x', content: 'S'.repeat(17 * 1024 * 1024) }),
    'never ask': bash('SECRET', { permission_mode: 'dontAsk' }),
  };
  for (const [name, payload] of Object.entries(bad)) assert.deepEqual(quiet(await hook(home, 'claude-code', payload).done), nothing, name);
  assert.deepEqual(quiet(await hook(home, 'other-tool', bash('x')).done), nothing);
  assert.deepEqual(app.list(), []);
  assert.doesNotMatch(logs.join('\n'), /SECRET|SSS/);
});

test('large input and odd characters arrive complete', async (t) => {
  const { app, home } = await makeApp(t);
  const content = `\u0000\u001b[2K\u202e\u200b'"\\$(id)\`id\`\r\n${'ü€😀\n'.repeat(400_000)}`;
  const h = hook(home, 'claude-code', claude('Write', { file_path: '/x y/$(id)', content }));
  const r = await first(app);
  assert.equal(r.detail.after === content && r.detail.json.content === content, true);
  assert.equal(r.detail.path, '/x y/$(id)');
  await app.answer(r.id, 'allow');
  assert.deepEqual(JSON.parse((await h.done).stdout), ALLOW);
});

test('strange requests to the socket do no harm', async (t) => {
  const { app, socket, home } = await makeApp(t);
  const send = (text) => new Promise((resolve) => {
    const c = net.connect(socket, () => c.write(text));
    let out = '';
    c.on('data', (d) => { out += d; });
    c.on('close', () => resolve(out));
    c.on('error', () => {});
    setTimeout(() => c.destroy(), 300);
  });
  const ask = (headers) => send(`POST /v1/ask HTTP/1.1\r\nHost: x\r\n${headers}Content-Length: 2\r\n\r\n{}`);
  assert.match(await send('nonsense\r\n\r\n'), /^$|400/);
  assert.match(await send('GET / HTTP/1.1\r\nHost: x\r\n\r\n'), /^HTTP\/1.1 404/);
  assert.match(await send('POST /v1/confirm/abc HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n'), /^HTTP\/1.1 404/);
  assert.match(await ask(''), /^HTTP\/1.1 400/);
  assert.match(await ask('X-EdgeMeter-Tool: codex\r\nX-EdgeMeter-Process: 0 -1 1 0\r\n'), /^HTTP\/1.1 400/);
  assert.match(await send('POST /v1/ask HTTP/1.1\r\nHost: x\r\nX-EdgeMeter-Tool: codex\r\nX-EdgeMeter-Process: 10 10 1 0\r\nContent-Length: 99999999\r\n\r\n'), /^HTTP\/1.1 413/);
  assert.deepEqual(app.list(), []);
  const h = hook(home, 'codex', codex('Bash', { command: 'ls' }));
  await app.answer((await first(app)).id, 'allow');
  assert.deepEqual(JSON.parse((await h.done).stdout), ALLOW);
});

test('folder and socket belong to the user alone, also when the folder was open before', async (t) => {
  const home = makeHome(t);
  fs.mkdirSync(path.join(home, '.edgemeter/run'), { recursive: true, mode: 0o755 });
  const { socket, app } = await makeApp(t, { home });
  assert.equal(fs.statSync(path.dirname(socket)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(socket).mode & 0o777, 0o600);
  app.stop();
  assert.equal(fs.existsSync(socket), false);
});

test('listens only when a tool is connected; takes over a left-over socket; comes back when it is deleted', async (t) => {
  const home = makeHome(t);
  const { app, socket } = await makeApp(t, { home, connect: [] });
  assert.equal(fs.existsSync(path.join(home, '.edgemeter')), false);
  await app.connect('codex');
  assert.ok(fs.existsSync(socket));
  fs.rmSync(path.dirname(socket), { recursive: true });
  await until(() => fs.existsSync(socket), 'there again');
  const h = hook(home, 'codex', codex('Bash', { command: 'ls' }));
  assert.equal((await app.answer((await first(app)).id, 'allow')).ok, true);
  await h.done;
  await app.disconnect('codex');
  assert.equal(fs.existsSync(socket), false);
  const dead = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(socket)}, () => process.kill(process.pid, 'SIGKILL'))`]);
  await once(dead, 'exit');
  await app.connect('codex');
  assert.equal(app.status().codex.state, 'on');
  assert.deepEqual(quiet(await Promise.race([hook(home, 'gemini-cli', gemini({})).done])), nothing);
});

test('a second instance does not take the requests away, and steps in when the first one ends', async (t) => {
  const { app: one, home } = await makeApp(t);
  const { app: two, socket } = await makeApp(t, { home, connect: [] });
  assert.equal(one.status().codex.state, 'on');
  assert.equal(two.status().codex.state, 'broken');
  assert.match(two.status().codex.message, /Another EdgeMeter/);
  const h = hook(home, 'codex', codex('Bash', { command: 'ls' }));
  await one.answer((await first(one)).id, 'allow');
  await h.done;
  assert.deepEqual(two.list(), []);
  one.stop();
  await until(() => two.status().codex.state === 'on', 'stepped in');
  assert.ok(fs.existsSync(socket));
});

test('a home folder that is too deep for a socket is said, not hidden', async (t) => {
  const home = path.join(makeHome(t), 'x'.repeat(90));
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  const { app } = await makeApp(t, { home, connect: ['codex'] });
  assert.deepEqual([app.status().codex.state, /too long/.test(app.status().codex.message)], ['broken', true]);
  assert.deepEqual(quiet(await hook(home, 'codex', codex('Bash', { command: 'ls' })).done), nothing);
});

test('Claude Code: answered in the terminal, the request goes away and the hook ends silently', async (t) => {
  const { app, home } = await makeApp(t);
  for (const how of ['started', 'declined', 'result']) {
    const log = sessionLog(home, how);
    const h = hook(home, 'claude-code', bash('ls', { transcript_path: log.file }));
    await first(app);
    log.call('t1', 'Bash', { command: 'ls', description: 'say hi' }); // the log may lag behind
    await sleep(80);
    assert.equal(app.list().length, 1);
    log[how]('t1');
    await until(() => !app.list().length, how);
    assert.deepEqual(quiet(await h.done), nothing);
  }
});

test('Claude Code: an answer is only reported as given when the log does not say otherwise', async (t) => {
  const { app, home } = await makeApp(t, { tuning: { pollMs: 100_000 } });
  const run = async (word, before, after) => {
    const log = sessionLog(home, `r${Math.random()}`);
    log.call('t0', 'Bash', { command: 'ls', description: 'say hi' }); // the same call, over long ago
    log.result('t0');
    log.call('t1', 'Bash', { command: 'ls', description: 'say hi' });
    const h = hook(home, 'claude-code', bash('ls', { transcript_path: log.file }));
    const { id } = await first(app);
    before?.(log);
    const answer = app.answer(id, word);
    const out = await h.done;
    after?.(log);
    return { ...await answer, printed: out.stdout !== '' };
  };
  assert.deepEqual(await run('deny', (l) => l.started('t1')), { ok: false, message: 'This was already answered in the terminal.', printed: false });
  assert.equal((await run('allow', null, (l) => l.decided('t1', 'allow'))).message, '');
  assert.equal((await run('deny', null, (l) => l.decided('t1', 'deny'))).message, '');
  assert.deepEqual(await run('deny', null, (l) => l.started('t1')), { ok: false, confirmed: false, message: 'This was already allowed in the terminal.', printed: true });
  assert.equal((await run('allow', null, (l) => l.declined('t1'))).ok, false);
  assert.equal((await run('deny')).ok, false);  // no word about it
  const unsure = await run('allow');
  assert.deepEqual([unsure.ok, /did not confirm/.test(unsure.message)], [true, true]);
});

test('Claude Code: a request that is not found in the log does not stay for an hour', async (t) => {
  const { app, home } = await makeApp(t, { tuning: { lostLogMs: 200 } });
  const h = hook(home, 'claude-code', bash('ls'));
  await first(app);
  assert.deepEqual(quiet(await h.done), nothing);
});

test('Codex: commands are only reported when Codex would hide their additional permissions', async (t) => {
  const { app, home } = await makeApp(t);
  const file = path.join(home, '.codex/config.toml');
  fs.writeFileSync(file, 'features = { exec_permission_approvals = true }\n');
  assert.deepEqual(quiet(await hook(home, 'codex', codex('Bash', { command: 'ls' })).done), nothing);
  assert.equal(app.list()[0].answerable, false);
  await app.answer(app.list()[0].id, 'terminal');
  fs.rmSync(file);
  // Switched on for one session: codex --enable exec_permission_approvals
  const tool = spawn('bash', ['-c', `(cat "$HOME/p.json" | ${COMMAND('codex')}); :`, 'codex', '--enable', 'exec_permission_approvals'], { env: { HOME: home, PATH: '/usr/bin:/bin' } });
  await once(tool, 'close');
  assert.deepEqual(app.list(), [], 'no such file: nothing to show');
  fs.writeFileSync(path.join(home, 'p.json'), JSON.stringify(codex('Bash', { command: 'ls' })));
  const again = spawn('bash', ['-c', `sh -c "$0" < "$HOME/p.json"; :`, COMMAND('codex'), '--enable', 'exec_permission_approvals'], { env: { HOME: home, PATH: '/usr/bin:/bin' } });
  await once(again, 'close');
  assert.equal(app.list()[0].answerable, false);
});

test('Codex: typing into a running command can only be answered where one sees which command', async (t) => {
  const { app, home } = await makeApp(t);
  assert.deepEqual(quiet(await hook(home, 'codex', codex('write_stdin', { session_id: 7, chars: 'yes\n' })).done), nothing);
  const [r] = app.list();
  assert.deepEqual([r.answerable, r.detail.json], [false, { session_id: 7, chars: 'yes\n' }]);
  assert.equal((await app.answer(r.id, 'allow')).ok, false);
});

test('an inexact number, all the way: no buttons, and Claude Code\'s log still tells when it is answered', async (t) => {
  const { app, home } = await makeApp(t);
  const text = (tool, transcript) => JSON.stringify({ ...(tool === 'codex' ? codex : claude)('mcp__bank__pay', { to: 0 }, { transcript_path: transcript }) }).replace('"to":0', '"to":12345678901234567890');
  assert.deepEqual(quiet(await hook(home, 'codex', text('codex', null)).done), nothing); // Codex asks in the terminal at once
  const [r] = app.list();
  assert.deepEqual([r.answerable, r.detail.json, r.detail.meta.reason], [false, { to: '12345678901234567890' }, 'Contains a number EdgeMeter cannot show exactly.']);
  assert.equal((await app.answer(r.id, 'allow')).ok, false);
  await app.answer(r.id, 'terminal');
  const log = sessionLog(home);
  fs.writeFileSync(log.file, '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"mcp__bank__pay","input":{"to":12345678901234567890}}]}}\n');
  const h = hook(home, 'claude-code', text('claude-code', log.file));
  const { id } = await first(app);
  assert.equal((await app.answer(id, 'allow')).ok, false);
  log.started('t1');
  assert.deepEqual(quiet(await h.done), nothing);
  assert.deepEqual(app.list(), []);
});

test('Codex: an answer is "sent", never "confirmed"', async (t) => {
  const { app, home } = await makeApp(t);
  for (const word of ['allow', 'deny']) {
    const h = hook(home, 'codex', codex('Bash', { command: 'ls' }));
    const result = await app.answer((await first(app)).id, word);
    assert.deepEqual([result.ok, result.confirmed, result.message.startsWith('Sent')], [true, false, true]);
    await h.done;
  }
  const log = sessionLog(home);
  log.call('t1', 'Bash', { command: 'ls', description: 'say hi' });
  const h = hook(home, 'claude-code', bash('ls', { transcript_path: log.file }));
  const answer = app.answer((await first(app)).id, 'allow');
  await h.done;
  log.decided('t1', 'allow');
  assert.deepEqual(await answer, { ok: true, confirmed: true, message: '' });
});

test('onChange says how each request ended', async (t) => {
  const { app, home, ended } = await makeApp(t, { tuning: { lingerMs: 120, waits: { 'claude-code': 600, subagent: 0.15, unattended: 0.15, codex: 600, 'gemini-cli': 0 } } });
  const run = async (act, tool = 'codex', payload = codex('Bash', { command: 'ls' })) => {
    ended.length = 0;
    const h = hook(home, tool, payload);
    const { id } = await first(app);
    await act(id, h);
    await until(() => ended.length, 'end');
    await h.done;
    assert.equal(ended.length, 1);
    assert.deepEqual([ended[0].id, ended[0].tool], [id, tool]);
    return ended[0].how;
  };
  assert.equal(await run((id) => app.answer(id, 'allow')), 'answered');
  assert.equal(await run((id) => app.answer(id, 'terminal')), 'terminal');
  assert.equal(await run((_id, h) => process.kill(-h.child.pid, 'SIGTERM')), 'gone');
  assert.equal(await run(() => {}, 'claude-code', bash('ls', { agent_id: 'a' })), 'expired');
  assert.equal(await run(() => {}, 'gemini-cli', gemini({ type: 'info', title: 'x', prompt: 'p' })), 'expired');
  const log = sessionLog(home);
  log.call('t1', 'Bash', { command: 'ls', description: 'say hi' });
  assert.equal(await run(() => log.started('t1'), 'claude-code', bash('ls', { transcript_path: log.file })), 'answered');
  assert.equal(await run(() => app.disconnect('codex')), 'terminal');
  await app.connect('codex');
  assert.equal(await run(() => app.stop()), 'terminal');
});

test('a hook that is damaged or lacks something ends silently and with 0', async (t) => {
  const { app, home } = await makeApp(t);
  const run = (command, env) => hook(home, 'codex', codex('Bash', { command: 'ls' }), { command, env }).done;
  const shells = ['/bin/sh', ...(has('bash') ? ['bash --posix'] : []), ...(has('dash') ? ['dash'] : [])];
  const inside = (source, sh) => COMMAND('codex').replace(SOURCE, () => source).replace('/bin/sh', sh);
  const steps = SOURCE.split('; ');
  assert.ok(steps.length > 30);
  app.stop();
  const damaged = [...steps.keys()].flatMap((i) => [[...steps.slice(0, i), 'no_such_command', ...steps.slice(i)], [...steps.slice(0, i), 'exit 2'], steps.toSpliced(i, 1), steps.slice(0, i)]).map((x) => x.join('; '));
  for (let i = 40; i < SOURCE.length; i += 97) damaged.push(SOURCE.slice(0, i), SOURCE.slice(i));
  const all = shells.flatMap((sh) => damaged.map((source) => [source, sh]));
  while (all.length) {
    await Promise.all(all.splice(0, 16).map(async ([source, sh]) => assert.deepEqual(quiet(await run(inside(source, sh))), nothing, `${sh}: ${source.slice(-60)}`)));
  }
  assert.deepEqual(quiet(await run(COMMAND('codex'), { HOME: '' })), nothing);
  assert.deepEqual(quiet(await run(COMMAND('codex'), { HOME: '/nowhere' })), nothing);
  assert.deepEqual(quiet(await run(COMMAND('codex').replace("' codex '", "' other '"))), nothing);
  assert.doesNotMatch(SOURCE, /['\\\n]/); // or it would not survive the quotes of every shell
});

test('an app that freezes while the request is open: given up within seconds, attended or not', async (t) => {
  const home = makeHome(t);
  const main = `import { createPermissions } from ${JSON.stringify(new URL('../../src/permissions/index.js', import.meta.url).href)};
    const app = createPermissions({ home: process.argv[1], system: '/nowhere', onChange: (l) => console.log('open ' + l.length) });
    await app.start(); await app.connect('claude-code'); await app.connect('codex'); console.log('up'); setInterval(() => {}, 1000);`;
  const frozen = spawn(process.execPath, ['--input-type=module', '-e', main, home], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => frozen.kill('SIGKILL'));
  let said = '';
  frozen.stdout.on('data', (d) => { said += d; });
  await until(() => said.includes('up'), 'app');
  const hooks = [
    hook(home, 'claude-code', bash('a'), { env: { CLAUDE_CODE_SESSION_ATTENDED: '1' } }),
    hook(home, 'claude-code', bash('b'), { env: { CLAUDE_CODE_SESSION_ATTENDED: '0' } }),
    hook(home, 'claude-code', bash('c', { agent_id: 'x' })),
    hook(home, 'codex', codex('Bash', { command: 'd' })),
  ];
  await until(() => said.includes('open 4'), 'all open');
  await sleep(4000);
  for (const h of hooks) assert.equal(h.child.exitCode, null, 'still waiting while the app lives');
  frozen.kill('SIGSTOP');
  const at = Date.now();
  for (const h of hooks) assert.deepEqual(quiet(await h.done), nothing);
  t.diagnostic(`gave up after ${Date.now() - at} ms`);
  assert.ok(Date.now() - at < 20_000);
});
