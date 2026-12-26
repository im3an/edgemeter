import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { activityOf } from '../../src/sessions/index.js';
import { folderName } from '../../src/sessions/parsers.js';
import { createProcesses, elapsed } from '../../src/sessions/processes.js';
import { ID, START, THREAD, claude, claudeFile, codex, codexFile, computer, gemini, geminiFile, register } from './helpers.mjs';

const MIN = 60000;

test('Codex: a turn, a question, an error, an interruption', async (t) => {
  const c = computer(t);
  const l = codex(c);
  const F = codexFile();
  c.start();
  await c.look(1000);
  c.write(F, l.meta(), l.started(), l.call());
  const [s] = await c.look(3000);
  assert.deepEqual([s.id, s.providerId, s.project, s.state], [`codex:${THREAD}`, 'codex', 'api', 'working']);
  c.write(F, l.output(), l.call('request_user_input', 'q'));
  assert.equal(await c.state(1000), 'waiting:question');
  c.write(F, l.output('q'));
  assert.equal(await c.state(1000), 'working');
  c.write(F, l.complete());
  assert.equal(await c.state(1000), 'done');
  c.write(F, l.started(), l.complete({ last_agent_message: null, error: { message: 'x', codex_error_info: 'usage_limit_exceeded' } }));
  assert.equal(await c.state(1000), 'error:limit');
  c.write(F, l.started(), l.complete({ error: { message: 'x', codex_error_info: { active_turn_not_steerable: {} } } }));
  assert.equal(await c.state(1000), 'done');
  c.write(F, l.started());
  assert.equal(await c.state(1000), 'working');
  c.write(F, l.aborted());
  assert.equal(await c.state(1000), '');
  c.write(F, l.started(), l.complete({ last_agent_message: null }));
  assert.equal(await c.state(1000), '', 'no answer and no reason: older versions end a failed turn like this');
});

test('Codex: subagents, reviews and memory are not sessions of the user', async (t) => {
  const c = computer(t);
  const l = codex(c);
  c.start();
  await c.look(1000);
  c.write(codexFile(), l.meta({ source: { subagent: { thread_spawn: { depth: 1 } } } }), l.started());
  c.write(codexFile('019b6666-1111-7222-8333-444455556666'), l.meta({ id: 'x', thread_source: 'guardian_review' }), l.started());
  assert.equal(await c.state(3000), '');
});

test('Codex: the copied history of a fork is not its own', async (t) => {
  const c = computer(t);
  const l = codex(c);
  const F = codexFile();
  c.start();
  await c.look(1000);
  c.write(F, l.meta({ forked_from_id: 'older' }), l.meta({ id: 'older' }), l.started(), l.complete());
  assert.equal(await c.state(3000), '');
  c.write(F, l.started('b'));
  assert.equal(await c.state(1000), 'working');
});

test('Codex: a long tool lives as long as Codex holds the log; a closed terminal ends it', async (t) => {
  const c = computer(t);
  const l = codex(c);
  c.start();
  await c.look(1000);
  c.write(codexFile(), l.meta(), l.started(), l.call());
  c.codex = true;
  assert.equal(await c.state(60 * MIN), 'working');
  c.codex = false;
  assert.equal(await c.state(MIN), '');
});

test('Codex: found open at the start, it is checked before it is shown', async (t) => {
  const c = computer(t);
  const l = codex(c);
  c.write(codexFile(), l.meta(), l.started(), l.call());
  c.pass(5 * MIN);
  c.codex = false;
  c.start();
  assert.equal(await c.state(1000), '');
  const d = computer(t);
  d.write(codexFile(), codex(d).meta(), codex(d).started(), codex(d).call());
  d.pass(5 * MIN);
  d.codex = true;
  d.start();
  assert.equal(await d.state(1000), 'working');
});

test('Codex: a turn longer than what is read of the log', async (t) => {
  const c = computer(t);
  const l = codex(c);
  const pad = `${JSON.stringify({ ...l.output('z'), pad: 'x'.repeat(200000) })}\n`;
  c.write(codexFile(), l.meta(), l.started(), pad.repeat(60), l.call());
  c.start();
  const [s] = await c.look(1000);
  assert.deepEqual([s.state, s.project], ['working', 'api']);
});

test('Gemini CLI: a turn, a question, a cancelled one, an error', async (t) => {
  const c = computer(t);
  const l = gemini(c);
  c.replace('.gemini/tmp/shop/.project_root', '/Users/me/web shop\n');
  c.start();
  await c.look(1000);
  c.write(geminiFile, l.meta(), l.user(), l.set());
  const [s] = await c.look(3000);
  assert.deepEqual([s.project, s.state], ['web shop', 'working']);
  c.write(geminiFile, l.text(), l.set()); // text first, the tool calls of the same answer right after
  assert.equal(await c.state(1000), 'working');
  c.write(geminiFile, l.calls('scheduled'));
  assert.equal(await c.state(5000), 'working');
  c.write(geminiFile, l.calls('success'), l.user());
  assert.equal(await c.state(1000), 'working');
  c.write(geminiFile, l.calls('scheduled', 'ask_user', 'g2'));
  assert.equal(await c.state(1000), 'waiting:question');
  c.write(geminiFile, l.calls('success', 'ask_user', 'g2'), l.user(), l.text(), l.set());
  assert.equal(await c.state(1000), 'working');
  assert.equal(await c.state(1000), 'done');
  c.write(geminiFile, l.msg('error', '/help: no such command'));
  assert.equal(await c.state(1000), 'done', 'an error outside of a turn is not the session\'s');
  c.write(geminiFile, l.user(), l.msg('error', '[API Error: quota]'));
  assert.equal(await c.state(1000), 'error');
  c.write(geminiFile, l.user(), l.calls('scheduled', 'x', 'g3'), l.calls('cancelled', 'x', 'g3'));
  assert.equal(await c.state(1000), '');
  c.write(geminiFile, l.user(), l.msg('info', 'Request cancelled.'));
  assert.equal(await c.state(1000), '');
  c.write(geminiFile, l.user());
  assert.equal(await c.state(1000), 'working');
  c.gemini = false;
  assert.equal(await c.state(MIN), '');
});

test('permission requests: they mark their session, or stand for themselves', async (t) => {
  const c = computer(t);
  const l = codex(c);
  const s = c.start();
  c.write(codexFile(), l.meta(), l.started(), l.call());
  assert.equal(await c.state(1000), 'working');
  const request = { id: 'r1', tool: 'codex', project: 'api', session: THREAD.slice(0, 4), since: c.now(), kind: 'command' };
  s.setRequests([request]);
  assert.deepEqual(s.list().map((x) => [x.id, x.state, x.detail]), [[`codex:${THREAD}`, 'waiting', 'permission']]);
  s.setRequests([]);
  assert.equal(s.list()[0].state, 'working');
  // Handed back to the terminal: Codex logs nothing about its own prompt.
  s.setRequests([request]);
  s.requestEnded('r1', 'terminal');
  s.setRequests([]);
  assert.equal(await c.state(20000), 'waiting:permission');
  c.write(codexFile(), l.output());
  assert.equal(await c.state(1000), 'working');
  s.setRequests([{ id: 'r2', tool: 'gemini-cli', project: 'shop', session: 'zzzz', since: c.now(), kind: 'question' }]);
  assert.deepEqual(s.list()[0], { id: 'request:r2', providerId: 'gemini-cli', project: 'shop', state: 'waiting', since: c.now(), detail: 'question' });
  s.setRequests(null);
  assert.equal(s.list().length, 1);
});

test('for the projects: folders, and the request that waits; none of it in the list for pages', async (t) => {
  const c = computer(t);
  const l = codex(c);
  const s = c.start();
  c.write(codexFile(), l.meta(), l.started(), l.call());
  await c.look();
  const [one] = s.raw();
  assert.ok(path.isAbsolute(one.folder) && path.isAbsolute(one.start), JSON.stringify(one));
  assert.deepEqual([one.id, one.requestId, THREAD.startsWith(one.thread) && one.thread !== ''], [s.list()[0].id, null, true]);
  const request = (id, more) => ({ id, tool: 'codex', project: 'api', session: THREAD.slice(0, 4), since: c.now(), kind: 'command', ...more });
  s.setRequests([request('r1'), request('r2'), request('r3', { tool: 'gemini-cli', session: 'zzzz' })]);
  assert.deepEqual(s.raw().map((x) => [x.id, x.requestId, x.folder !== '', x.thread !== '']).sort(), [[`codex:${THREAD}`, 'r1', true, true], ['request:r3', 'r3', false, true]]);
  for (const x of s.list()) assert.deepEqual(Object.keys(x).sort(), ['detail', 'id', 'project', 'providerId', 'since', 'state']);
  const told = c.changes.length;
  s.setRequests([request('r2'), request('r3', { tool: 'gemini-cli', session: 'zzzz' })]);
  assert.equal(c.changes.length, told + 1, 'another request in the same session is news');
});

test('changes are told once, only the tools asked for are read, stop is final', async (t) => {
  const c = computer(t, { tools: ['codex'] });
  const l = codex(c);
  c.write(claudeFile(), claude(c).prompt());
  register(c, 'busy');
  const s = c.start();
  c.write(codexFile(), l.meta(), l.started());
  await c.look(5000, 1000);
  assert.equal(c.changes.length, 1);
  assert.equal(c.changes[0].length, 1);
  await s.stop();
  c.write(codexFile(), l.complete());
  await c.look(3000);
  assert.equal(c.changes.length, 1);
});

test('done and error do not stay for ever', async (t) => {
  const c = computer(t);
  const l = codex(c);
  c.start();
  await c.look(1000);
  c.write(codexFile(), l.meta(), l.started(), l.complete());
  assert.equal(await c.state(3000), 'done');
  assert.equal(await c.state(31 * MIN), '');
});

test('by itself: a change shows within two seconds', async (t) => {
  const c = computer(t);
  const l = claude(c);
  const { utimesSync } = await import('node:fs');
  const { createSessions } = await import('../../src/sessions/index.js');
  const now = () => { utimesSync(`${c.home}/${claudeFile()}`, new Date(), new Date()); };
  let news;
  const s = createSessions({ home: c.home, env: {}, onChange: (list) => news?.(list) });
  t.after(() => s.stop());
  const real = { timestamp: new Date().toISOString() };
  c.write(claudeFile(), { ...l.prompt(), ...real });
  now();
  const next = () => new Promise((resolve, reject) => {
    const timer = setTimeout(reject, 6000, new Error('no news')); // also keeps the test alive: the module does not
    news = (list) => { clearTimeout(timer); resolve(list); };
  });
  assert.equal((await next())[0].state, 'working');
  const t0 = Date.now();
  c.write(claudeFile(), { ...l.call('AskUserQuestion', 'q'), timestamp: new Date().toISOString() });
  now();
  assert.equal((await next())[0].state, 'waiting');
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
});

test('who is running: names from ps, files from lsof, no arguments', async () => {
  const calls = [];
  const answers = { ps: ' 11 /opt/homebrew/bin/codex\n 12 /usr/bin/vim\n 13 -zsh\n', lsof: `p11\nn/tmp/a\nn/x/rollout-${THREAD}.jsonl\n` };
  const p = (over = {}) => createProcesses({ platform: 'darwin', exec: async (file, args) => {
    calls.push([file, ...args]);
    return { ...answers, ...over }[file.split('/').at(-1)];
  } });
  assert.equal(await p().codex(`/x/rollout-${THREAD}.jsonl`, THREAD), true);
  assert.equal(await p().codex('/x/other.jsonl', 'another-thread'), false);
  assert.equal(await p({ lsof: null }).codex('/x/other.jsonl', 'another-thread'), null);
  assert.equal(await p({ ps: null }).codex('/x', ''), null);
  assert.equal(await p({ ps: '' }).codex('/x', ''), false);
  assert.equal(await p().gemini('/tmp'), false, 'no node at all');
  assert.equal(await p({ ps: '9 /usr/local/bin/node\n', lsof: 'p9\nn/nowhere/shop\n' }).gemini('/nowhere/shop'), true);
  for (const [file, ...args] of calls) {
    assert.ok(file === '/bin/ps' ? args.join(' ') === '-axo pid=,comm=' : args.includes('-p'), args.join(' '));
  }
  assert.equal(elapsed(' 2-03:04:05\n'), ((2 * 24 + 3) * 60 + 4) * 60000 + 5000);
  assert.equal(elapsed('04:05'), 245000);
  assert.equal(elapsed('x'), null);
});

test('files and folders per process, and the app around a program', async () => {
  const p = (out) => createProcesses({ platform: 'darwin', exec: async (file) => out[file.split('/').at(-1)] ?? null });
  const ps = ' 11 /opt/homebrew/bin/codex\n 12 node\n 14 /usr/local/bin/node\n';
  assert.deepEqual(await p({ ps, lsof: 'p12\nfcwd\nn/a b\np14\nfcwd\nn/c\n' }).foldersOf(/^node$/), [{ pid: 12, names: ['/a b'] }, { pid: 14, names: ['/c'] }]);
  assert.deepEqual(await p({ ps }).openFiles(/^bun$/), []);
  assert.equal(await p({ ps }).openFiles(/^node$/), null);
  assert.equal(await p({}).openFiles(/^node$/), null);
  const tree = { ps: '    1     0 /sbin/launchd\n  50     1 /Applications/My Term.app/Contents/MacOS/term\n  60    50 -zsh\n  70    60 node\n  80    1 node\n  90    90 loop\n 91 50 /Applications/A.app/Contents/Frameworks/B.app/Contents/MacOS/B\n' };
  assert.deepEqual(await p(tree).appOf(70), { file: '/Applications/My Term.app', name: 'My Term' });
  assert.deepEqual(await p(tree).appOf(91), { file: '/Applications/A.app', name: 'A' });
  for (const pid of [80, 90, 999, 'x']) assert.equal(await p(tree).appOf(pid), null);
  assert.equal(await p({}).appOf(70), null);
});

test('folders and urgency', () => {
  assert.equal(folderName('/Users/me/edge meter/', '/Users/me'), 'edge meter');
  assert.equal(folderName('/Users/me', '/Users/me'), 'Home');
  assert.equal(folderName('C:\\work\\shop', '/x'), 'shop');
  assert.equal(folderName('/a/b\u202e\u0007c', '/x'), 'bc');
  assert.equal(folderName(undefined, '/x'), '');
  assert.deepEqual(activityOf([]), { activity: null, count: 0 });
  const list = ['working', 'done', 'waiting', 'waiting', 'error'].map((state, id) => ({ state, id }));
  assert.deepEqual(activityOf(list), { activity: list[2], count: 2 });
  assert.equal(ID.length + (START > 0), 37);
});
