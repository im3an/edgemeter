// The sessions on the items, and what becomes of a permission request, with the real src/sessions on a temporary home.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodeStates } from '../../src/main/code-states.js';
import { THREAD, claude, claudeFile, codex, codexFile, computer } from '../sessions/helpers.mjs';

const providers = ['claude-code', 'codex', 'gemini-cli', 'openai'].map((kind) => ({ id: kind, kind, enabled: true }));
const LIVE = { codeStates: true, mode: 'live', providers };
const snapshot = { mode: 'live', items: [{ id: 'a', kind: 'claude-code' }, { id: 'b', kind: 'codex' }, { id: 'c', kind: 'openai' }] };

function setup(t, settings = LIVE) {
  const c = computer(t);
  const created = [];
  let changes = 0;
  const states = createCodeStates({
    home: c.home, env: {}, now: c.now, onChange: () => { changes += 1; },
    create(options) {
      created.push(options.tools.join());
      return c.start(options);
    },
  });
  states.configure(settings);
  const ring = (n) => {
    const { activity } = states.decorate(snapshot).items[n];
    return activity && activity.state + (activity.detail ? `:${activity.detail}` : '');
  };
  return { c, states, created, ring, changes: () => changes };
}

/** A Codex session in the middle of a command that asks for permission. */
async function asking(t) {
  const s = setup(t);
  const { c, states } = s;
  const x = codex(c);
  c.write(codexFile(), x.meta(), x.started(), x.call());
  await c.look();
  assert.equal(s.ring(1), 'working');
  const request = { id: 'request-1', tool: 'codex', session: THREAD.slice(0, 4), project: 'api', kind: 'command', answerable: true, since: c.now(), expiresAt: c.now() + 60_000 };
  states.setRequests([request]);
  assert.equal(s.ring(1), 'waiting:permission');
  return { ...s, x, request, ends: (how) => states.setRequests([], [{ id: request.id, tool: 'codex', how }]) };
}

test('sessions and the most urgent one land on the item of their tool', async (t) => {
  const { c, states, ring, changes } = setup(t);
  const l = claude(c);
  c.write(claudeFile(), l.prompt(), l.call());
  await c.look();
  assert.equal(ring(0), 'working');
  const before = changes();
  assert.ok(before > 0);
  const { items } = states.decorate(snapshot);
  assert.deepEqual([items[0].sessions.length, items[0].activityCount, items[0].activity.project], [1, 1, 'edgemeter']);
  assert.deepEqual([items[1].sessions, items[1].activity, items[2].sessions, items[2].activity], [[], null, [], null]);
  assert.equal('sessions' in snapshot.items[0], false, 'the snapshot of the engine stays as it is');
  c.write(claudeFile(), l.result(), l.text());
  await c.look(3000);
  assert.equal(ring(0), 'done');
  assert.ok(changes() > before);
  states.seen(items[0].activity.id);
  assert.equal(ring(0), null);
});

test('off, or nobody to follow: nothing is created; changed tools: created again', (t) => {
  const { states, created } = setup(t, { ...LIVE, codeStates: false });
  states.configure({ ...LIVE, mode: 'demo' });
  states.configure({ ...LIVE, providers: providers.map((p) => ({ ...p, enabled: p.kind === 'openai' })) });
  states.setRequests([]);
  assert.deepEqual(created, []);
  states.configure(LIVE);
  states.configure({ ...LIVE, theme: 1 });
  assert.deepEqual(created, ['claude-code,codex,gemini-cli']);
  states.configure({ ...LIVE, providers: providers.slice(0, 1) });
  assert.deepEqual(created.slice(1), ['claude-code']);
});

test('switched off: the states go, and a late word of the old reader is ignored', async (t) => {
  const { c, states, ring } = setup(t);
  const l = claude(c);
  c.write(claudeFile(), l.prompt(), l.call());
  await c.look();
  const old = c.sessions;
  states.configure({ ...LIVE, codeStates: false });
  assert.equal(ring(0), null);
  await old.look();
  assert.deepEqual([old.list(), ring(0)], [[], null]);
});

test('demo: sample sessions for the sample tools only, and none when switched off', (t) => {
  const { states, created } = setup(t, { ...LIVE, mode: 'demo' });
  const demo = { mode: 'demo', items: [{ id: 'demo-sonnet', kind: 'claude-code' }, { id: 'demo-astra', kind: 'codex' }, { id: 'demo-decider', kind: 'feed' }] };
  const [a, b, c] = states.decorate(demo).items;
  assert.deepEqual([a.activity.state, a.sessions.length, b.activity.state, c.activity], ['waiting', 2, 'working', null]);
  assert.deepEqual(created, []);
  assert.deepEqual(states.decorate(snapshot).items[0].sessions, [], 'a live snapshot still on its way gets no samples');
  states.configure({ ...LIVE, mode: 'demo', codeStates: false });
  assert.equal(states.decorate(demo).items[0].activity, null);
});

for (const how of ['terminal', 'expired']) {
  test(`a request that ends as "${how}": Codex goes on waiting, until its log goes on`, async (t) => {
    const { c, x, ring, ends } = await asking(t);
    ends(how);
    assert.equal(ring(1), 'waiting:permission');
    await c.look(5000);
    assert.equal(ring(1), 'waiting:permission');
    c.write(codexFile(), x.output());
    await c.look();
    assert.equal(ring(1), 'working');
  });
}

test('the list for the projects: sessions with their folders, or only the open requests when code states are off', async (t) => {
  const { states } = await asking(t);
  const [session] = states.list();
  assert.deepEqual([session.requestId, session.state, session.folder !== ''], ['request-1', 'waiting', true]);
  states.configure({ ...LIVE, codeStates: false });
  states.setRequests([{ id: 'r', tool: 'codex', kind: 'question', since: 5, project: 'api', session: 'abcd' }]);
  assert.deepEqual(states.list(), [{ id: 'request:r', providerId: 'codex', project: 'api', state: 'waiting', since: 5, detail: 'question', folder: '', start: '', requestId: 'r', thread: 'abcd' }]);
  states.configure({ ...LIVE, mode: 'demo' });
  assert.ok(states.list().length && states.list().every((s) => s.folder === '' && s.requestId === null));
});

test('answered: working again; the next request is a new one', async (t) => {
  const { states, ring, ends, request } = await asking(t);
  ends('answered');
  assert.equal(ring(1), 'working');
  states.setRequests([{ ...request, id: 'request-2' }]);
  assert.equal(ring(1), 'waiting:permission');
});

test('every end is passed on as it is, before the list; a reader made later gets the open requests', (t) => {
  const c = computer(t);
  const calls = [];
  const states = createCodeStates({
    home: c.home, env: {}, now: c.now, onChange() {},
    create: () => ({ stop() {}, setRequests: (l) => calls.push(l.map((r) => r.id).join()), requestEnded: (id, how) => calls.push(`${id} ${how}`) }),
  });
  states.setRequests([{ id: 'a' }, { id: 'b' }]);
  states.configure(LIVE);
  states.setRequests([{ id: 'b' }], [{ id: 'a', tool: 'codex', how: 'gone' }]);
  states.setRequests([], [{ id: 'b', tool: 'codex', how: 'answered' }]);
  assert.deepEqual(calls, ['a,b', 'a gone', 'b', 'b answered', '']);
});
