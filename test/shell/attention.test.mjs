import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOLD, createAttention } from '../../src/main/attention.js';

function setup(settings = {}) {
  const at = { now: 1000, sessions: [], timers: [], said: [] };
  const attention = createAttention({
    list: () => at.sessions, now: () => at.now, notify: (m) => at.said.push(m),
    getSettings: () => ({ notifications: true, welcomed: true, codeStates: true, mode: 'live', ...settings }),
    later: (fn, ms) => { const t = { fn, ms }; at.timers.push(t); return t; },
    cancel: (t) => { at.timers = at.timers.filter((x) => x !== t); },
  });
  at.set = (...sessions) => { at.sessions = sessions; attention.changed(); };
  at.pass = () => { const due = at.timers; at.timers = []; for (const t of due) { assert.equal(t.ms, HOLD); t.fn(); } };
  return at;
}
const session = (id, state, more) => ({ id, state, providerId: 'claude-code', project: 'shop', since: 2000, detail: null, requestId: null, ...more });

test('attention: a session that begins to wait is announced once', () => {
  const at = setup();
  at.set(session('a', 'working'));
  at.set(session('a', 'waiting', { detail: 'question' }));
  at.pass();
  at.set(session('a', 'waiting', { detail: 'question' }), session('b', 'working'));
  at.pass();
  assert.deepEqual(at.said, [{ title: 'Claude Code needs you in shop', body: 'It has a question.' }]);
});

test('attention: it waits again after it went on, and is announced again', () => {
  const at = setup();
  for (const since of [2000, 9000]) { at.set(session('a', 'waiting', { since })); at.pass(); at.set(session('a', 'working')); }
  assert.equal(at.said.length, 2);
});

test('attention: quiet when it was answered at once, is old news, has a panel of its own, or is not wanted', () => {
  const quick = setup();
  quick.set(session('a', 'waiting'));
  quick.set(session('a', 'working'));
  quick.pass();
  const old = setup();
  old.set(session('a', 'waiting', { since: 500 }));
  old.pass();
  const panel = setup();
  panel.set(session('a', 'waiting', { requestId: 'r1' }));
  panel.pass();
  const off = [{ notifications: false }, { welcomed: false }, { codeStates: false }, { mode: 'demo' }].map((s) => {
    const at = setup(s);
    at.set(session('a', 'waiting'));
    at.pass();
    return at;
  });
  for (const at of [quick, old, panel, ...off]) assert.deepEqual(at.said, []);
});

test('attention: without a folder or a reason it still says which tool', () => {
  const at = setup();
  at.set(session('a', 'waiting', { providerId: 'codex', project: '' }));
  at.pass();
  assert.deepEqual(at.said, [{ title: 'Codex needs you', body: 'It is waiting for you.' }]);
});
