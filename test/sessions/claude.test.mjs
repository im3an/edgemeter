import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ID, START, claude, claudeFile, computer, register } from './helpers.mjs';

const F = claudeFile();
const MIN = 60000;

test('a turn with the register: working, permission, working, done, seen', async (t) => {
  const c = computer(t);
  const l = claude(c);
  register(c, 'idle');
  const s = c.start();
  assert.equal(await c.state(1000), '');
  register(c, 'busy');
  c.write(F, l.prompt());
  assert.equal(await c.state(3000), 'working');
  c.write(F, l.call());
  register(c, 'waiting', { waitingFor: 'permission prompt' });
  assert.equal(await c.state(1000), 'waiting:permission');
  register(c, 'busy');
  assert.equal(await c.state(1000), 'working');
  c.write(F, l.result(), l.text());
  register(c, 'idle');
  const [done] = await c.look(1000);
  assert.deepEqual(done, { id: `claude-code:${ID}`, providerId: 'claude-code', project: 'edgemeter', state: 'done', since: done.since, detail: null });
  assert.ok(c.now() - done.since <= 1000);
  s.seen(done.id);
  assert.deepEqual(s.list(), []);
  assert.equal(await c.state(30000), '');
});

test('a session is known before it has a log', async (t) => {
  const c = computer(t);
  c.start();
  register(c, 'busy');
  assert.equal(await c.state(1000), 'working');
});

test('Esc before the first word leaves no line: the register says idle, and that is not "done"', async (t) => {
  const c = computer(t);
  const l = claude(c);
  register(c, 'busy');
  c.start();
  c.write(F, l.prompt());
  assert.equal(await c.state(1000), 'working');
  register(c, 'idle');
  assert.equal(await c.state(1000), 'working', 'the last line may still be on its way');
  assert.equal(await c.state(1000), '');
  assert.equal(await c.state(60000), '');
});

test('interrupted inside a tool, declined, refused, cut off: over, but not done', async (t) => {
  const c = computer(t);
  const l = claude(c);
  register(c, 'idle');
  c.start();
  c.write(F, l.prompt(), l.call(), l.result(), l.interrupted());
  assert.equal(await c.state(3000), '');
  for (const stop of ['max_tokens', 'refusal']) {
    c.write(F, l.prompt(), l.text(stop));
    assert.equal(await c.state(1000), '');
  }
});

test('without a register the log has to do', async (t) => {
  const c = computer(t);
  const l = claude(c);
  c.start();
  await c.look(1000);
  c.write(F, l.prompt());
  assert.equal(await c.state(3000), 'working');
  c.write(F, l.call('AskUserQuestion', 'q'));
  assert.equal(await c.state(1000), 'waiting:question');
  c.write(F, l.result('q'));
  assert.equal(await c.state(1000), 'working');
  c.write(F, l.call('ExitPlanMode', 'p'));
  assert.equal(await c.state(1000), 'waiting:plan');
  c.write(F, l.result('p'), l.text());
  assert.equal(await c.state(1000), 'working', 'an answer may be followed by more: not at once');
  assert.equal(await c.state(2000), 'done');
  c.write(F, l.prompt(), l.error('rate_limit'));
  assert.equal(await c.state(1000), 'error:limit');
  c.write(F, l.prompt(), l.interrupted());
  assert.equal(await c.state(1000), '');
});

test('a long tool: silence for hours is still work while the process lives, and nothing once it is gone', async (t) => {
  const c = computer(t);
  const l = claude(c);
  register(c, 'busy');
  c.start();
  c.write(F, l.prompt(), l.call());
  assert.equal(await c.state(1000), 'working');
  assert.equal(await c.state(3 * 60 * MIN), 'working');
  c.running.clear(); // killed: the register file stays behind and says "busy" for ever
  assert.equal(await c.state(1000), '');
  assert.equal(await c.state(10 * MIN), '');
});

test('the number of a crashed process now belongs to another program', async (t) => {
  const c = computer(t);
  const l = claude(c);
  c.startedAt = START - 1000;
  register(c, 'busy', { startedAt: START - 60 * MIN });
  c.write(F, l.prompt(), l.call());
  c.touch(F, START - 50 * MIN);
  c.start();
  assert.equal(await c.state(1000), '');
});

test('silence without any sign of life: nothing is claimed after ten minutes, a new line brings it back', async (t) => {
  const c = computer(t);
  const l = claude(c);
  c.start();
  await c.look(1000);
  c.write(F, l.prompt(), l.call());
  assert.equal(await c.state(3000), 'working');
  assert.equal(await c.state(8 * MIN), 'working');
  assert.equal(await c.state(3 * MIN), '');
  c.write(F, l.result(), l.call('Bash', 't2'));
  assert.equal(await c.state(3000), 'working');
});

test('what ended before EdgeMeter came is no news; an open but silent log is not trusted', async (t) => {
  const c = computer(t);
  const l = claude(c);
  c.write(F, l.prompt(), l.text());
  c.write(claudeFile('bbbb1111-2222-4333-8444-555566667777'), claude(c, 'bbbb1111-2222-4333-8444-555566667777').prompt());
  c.pass(2 * MIN);
  c.start();
  assert.equal(await c.state(1000), '');
  assert.equal(await c.state(5 * MIN), '');
});

test('menus the user opened are no question, a dialog inside a turn is', async (t) => {
  const c = computer(t);
  const l = claude(c);
  register(c, 'waiting', { waitingFor: 'dialog open' });
  c.start();
  assert.equal(await c.state(1000), '');
  c.write(F, l.prompt(), l.text());
  assert.equal(await c.state(3000), 'done');
  c.write(F, l.prompt(), l.call());
  assert.equal(await c.state(1000), 'waiting');
});

test('compaction, slash commands, shell lines, hints to the model and copied lines start nothing', async (t) => {
  const c = computer(t);
  const l = claude(c);
  c.start();
  await c.look(1000);
  const old = claude(c, 'cccc1111-2222-4333-8444-555566667777');
  c.write(F, old.prompt(), l.prompt(), l.text());
  assert.equal(await c.state(6000), 'done');
  c.sessions.seen(`claude-code:${ID}`);
  c.write(F, l.system('compact_boundary'), { ...l.prompt('This session is being continued'), isCompactSummary: true }, { ...l.prompt('caveat'), isMeta: true },
    l.prompt('<command-name>/compact</command-name>'), l.prompt('<local-command-stdout>ok</local-command-stdout>'), l.prompt('<bash-input>ls</bash-input>'),
    old.prompt(), { ...l.prompt('inside'), isSidechain: true }, { type: 'mode', sessionId: ID });
  assert.equal(await c.state(1000), '');
  // In the middle of a turn a compaction ends nothing.
  c.write(F, l.prompt(), l.call(), l.result(), l.system('compact_boundary'), { ...l.prompt('This session …'), isCompactSummary: true });
  assert.equal(await c.state(1000), 'working');
});

test('agents in the background: the session is not done before they are', async (t) => {
  const c = computer(t);
  const l = claude(c);
  const agent = claude(c, ID, { isSidechain: true });
  const A = `.claude/projects/-Users-me-edgemeter/${ID}/subagents/agent-a1.jsonl`;
  register(c, 'busy');
  c.start();
  c.write(F, l.prompt(), l.call('Agent', 'a'), l.result('a'));
  c.write(A, agent.prompt(), agent.call('Bash', 'x'));
  assert.equal(await c.state(3000), 'working');
  c.write(F, l.text());
  register(c, 'idle');
  assert.equal(await c.state(1000), 'working:agents');
  assert.equal(await c.state(5 * MIN), 'working:agents', 'in the middle of a tool call');
  c.write(A, agent.result('x'), agent.text());
  assert.equal(await c.state(1000), 'working:agents', 'the session usually goes on');
  assert.equal(await c.state(4000), 'done');
  // One that was stopped never writes an end.
  c.write(F, l.prompt(), l.text());
  c.write(A, agent.call('Bash', 'y'));
  assert.equal(await c.state(3000), 'working:agents');
  assert.equal(await c.state(17 * MIN), 'done');
});

test('older versions: no final mark on the last line', async (t) => {
  const c = computer(t);
  const l = claude(c);
  c.start();
  await c.look(1000);
  c.write(F, l.prompt(), l.text(null));
  assert.equal(await c.state(3000), 'working');
  assert.equal(await c.state(30000), '', 'an answer that may or may not be the last one');
  c.write(F, l.prompt(), l.call('Bash', 't', null));
  assert.equal(await c.state(1 * MIN), 'working', 'a tool call is work');
  c.write(F, l.result('t'), l.text(null), l.system('turn_duration'));
  await c.look(1000);
  assert.equal(await c.state(1000), 'done');
});

test('several sessions in one folder, a resumed and a forked one', async (t) => {
  const c = computer(t);
  const l = claude(c);
  register(c, 'busy');
  c.write(F, l.prompt());
  c.start();
  await c.look(1000);
  const two = 'bbbb1111-2222-4333-8444-555566667777';
  register(c, 'waiting', { id: two, pid: 502, waitingFor: 'input needed' });
  c.write(claudeFile(two), l.prompt(), l.text()); // copied history of the first
  assert.deepEqual((await c.look(3000)).map((s) => [s.id.slice(12, 16), s.state, s.project]), [['bbbb', 'waiting', 'edgemeter'], ['aaaa', 'working', 'edgemeter']]);
  // Closed and taken up again under a new process.
  c.remove('.claude/sessions/501.json');
  assert.equal((await c.look(1000)).length, 1);
  register(c, 'busy', { pid: 503 });
  assert.equal((await c.look(1000)).length, 2);
});

test('closed while done: gone; a run without a terminal ends right after its answer and stays', async (t) => {
  const c = computer(t);
  const l = claude(c);
  register(c, 'idle');
  c.start();
  await c.look(1000);
  c.write(F, l.prompt(), l.text());
  assert.equal(await c.state(3000), 'done');
  await c.look(10000);
  c.remove('.claude/sessions/501.json');
  assert.equal(await c.state(1000), '');
  register(c, 'busy');
  c.write(F, l.prompt());
  await c.look(1000);
  c.write(F, l.text());
  c.remove('.claude/sessions/501.json');
  assert.equal(await c.state(1000), 'done');
  assert.equal(await c.state(20000), 'done');
});

test('damaged and half written lines and registers', async (t) => {
  const c = computer(t);
  const l = claude(c);
  register(c, 'busy');
  c.replace('.claude/sessions/777.json', '{"pid": 777, "sess');
  c.replace('.claude/sessions/778.json', 'null');
  c.write(F, 'not json\n', '[]\n', 'null\n', '\n', { type: 'assistant' }, { type: 'user', message: 7 }, l.prompt());
  c.start();
  assert.equal(await c.state(1000), 'working');
  const end = JSON.stringify(l.text());
  c.write(F, end.slice(0, 50));
  register(c, 'idle');
  assert.equal(await c.state(1000), 'working');
  c.write(F, `${end.slice(50)}\n`);
  assert.equal(await c.state(1000), 'done');
});

test('clocks that disagree: never a time in the future, never an age of years', async (t) => {
  const c = computer(t);
  const l = claude(c);
  register(c, 'busy');
  c.start();
  await c.look(1000);
  const at = (ms) => ({ timestamp: new Date(c.now() + ms).toISOString() });
  c.write(F, { ...l.prompt(), ...at(3600e3) });
  let [s] = await c.look(3000);
  assert.ok(s.state === 'working' && s.since <= c.now());
  c.write(F, { ...l.text(), ...at(-86400e3) });
  register(c, 'idle');
  [s] = await c.look(1000);
  assert.ok(s.state === 'done' && c.now() - s.since < 5000);
});

test('only the end of a huge log is read, and then only what is new', async (t) => {
  const c = computer(t);
  const l = claude(c);
  const line = `${JSON.stringify({ ...l.result(), pad: 'x'.repeat(100000) })}\n`;
  c.write(F, l.prompt(), line.repeat(300), l.call()); // 30 MB
  register(c, 'busy');
  const reads = [];
  const { Tail } = await import('../../src/sessions/tail.js');
  const update = Tail.prototype.update;
  Tail.prototype.update = async function counted(...a) { const r = await update.apply(this, a); reads.push(this.read); return r; };
  t.after(() => { Tail.prototype.update = update; });
  c.start();
  assert.equal(await c.state(1000), 'working');
  assert.ok(reads.at(-1) < 300000, `${reads.at(-1)} bytes`);
  const before = reads.at(-1);
  c.write(F, l.result());
  await c.look(1000);
  assert.ok(reads.at(-1) - before < 1000);
});

test('thousands of old logs are neither opened nor asked for again and again', async (t) => {
  const c = computer(t);
  const l = claude(c);
  for (let i = 0; i < 2000; i += 1) {
    const f = claudeFile(`${String(i).padStart(8, '0')}-2222-4333-8444-555566667777`, `p${i % 50}`);
    c.write(f, l.prompt());
    c.touch(f, START - 30 * 86400e3);
  }
  c.start();
  const t0 = performance.now();
  await c.look(1000);
  const first = performance.now() - t0;
  const t1 = performance.now();
  for (let i = 0; i < 20; i += 1) await c.look(1000);
  const later = (performance.now() - t1) / 20;
  t.diagnostic(`first look ${first.toFixed(0)} ms, later ones ${later.toFixed(1)} ms each`);
  assert.ok(first < 3000 && later < 60);
  assert.deepEqual(c.sessions.list(), []);
});

test('nothing of the conversation, no path and no name of the user leaves the module or stays in it', async (t) => {
  const c = computer(t);
  const l = claude(c);
  register(c, 'busy');
  c.start();
  await c.look(1000);
  c.write(F, l.prompt('SECRET prompt'), { ...l.error('unknown'), message: { role: 'assistant', content: [{ type: 'text', text: 'SECRET error' }] } });
  register(c, 'idle');
  await c.look(3000);
  assert.equal(c.sessions.list()[0].state, 'error');
  assert.ok(!/SECRET|Users|\/me/.test(JSON.stringify(c.changes)));
  for (const f of ['index.js', 'tail.js', 'finder.js', 'register.js', 'processes.js', 'parsers.js']) {
    const code = readFileSync(path.join(import.meta.dirname, '../../src/sessions', f), 'utf8');
    assert.ok(!/writeFile|appendFile|createWriteStream|console\.|fetch\(|https?:\/\//.test(code), f);
  }
});
