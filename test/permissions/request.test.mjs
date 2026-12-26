import assert from 'node:assert/strict';
import test from 'node:test';
import { INEXACT, TWICE, isExact, parse, toRequest as make } from '../../src/permissions/request.js';
import { follow, fileOf } from '../../src/permissions/transcript.js';
import { bash, claude, codex, gemini, makeHome, sessionLog } from './helpers.mjs';
import fs from 'node:fs';

const toRequest = (tool, { payload, ...rest }) => make(tool, payload, rest); // as index.js does it
const of = (p, tool = 'claude-code') => toRequest(tool, parse(Buffer.from(JSON.stringify(p)))).request;

test('every request carries the complete input', () => {
  const inputs = [
    ['Bash', { command: 'ls', description: 'd', timeout: 5000, run_in_background: true, dangerouslyDisableSandbox: true, new_field: [1] }],
    ['PowerShell', { command: 'dir' }], ['Monitor', { command: 'tail -f x', description: 'd', persistent: true }],
    ['Edit', { file_path: '/a/b', old_string: '', new_string: 'x', replace_all: true }], ['Write', { file_path: '/a/b', content: '' }],
    ['MultiEdit', { file_path: '/a/b', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd', replace_all: true }] }],
    ['NotebookEdit', { notebook_path: '/a.ipynb', new_source: 'x', cell_id: '3', cell_type: 'code', edit_mode: 'insert' }], ['NotebookEdit', { notebook_path: '/a.ipynb', new_source: '', cell_id: '3', edit_mode: 'delete' }],
    ['Read', { file_path: '/etc/passwd', offset: 3 }], ['Glob', { pattern: '**' }], ['Grep', { pattern: 'x', path: '/etc' }],
    ['WebFetch', { url: 'https://x.y', prompt: 'p' }], ['WebSearch', { query: 'q', allowed_domains: ['a'] }],
    ['mcp__linear__create_issue', { title: 'x', description: 'not ours to label' }], ['AskUserQuestion', { questions: [] }], ['ExitPlanMode', { plan: 'x' }],
    ['Agent', { prompt: 'do it', description: 'd' }], ['Skill', { skill: 'x' }], ['SomethingNew', { a: { b: 1 } }], ['constructor', { a: 1 }], ['Bash', { cmd: 'odd' }], ['Edit', { file_path: 3 }],
  ];
  for (const [name, input] of inputs) {
    const r = of(claude(name, input));
    assert.deepEqual(r.detail.json, input, name);
    for (const k of ['command', 'path', 'url', 'before', 'after']) if (r.detail[k] !== undefined) assert.ok(Object.values(input).includes(r.detail[k]), `${name}.${k}`);
    assert.ok(r.title && r.kind);
  }
});

test('Claude Code: kinds, titles, what can be answered', () => {
  const k = (name, input) => { const r = of(claude(name, input)); return [r.kind, r.answerable, r.title]; };
  assert.deepEqual(k('Bash', { command: 'ls' }), ['command', true, 'Run a command']);
  assert.deepEqual(k('Edit', { file_path: '/a/b.js', old_string: 'x', new_string: 'y' }), ['edit', true, 'Change b.js']);
  assert.deepEqual(k('AskUserQuestion', { questions: [] }), ['question', false, 'Has a question for you']);
  assert.deepEqual(k('ExitPlanMode', {}), ['plan', false, 'Has a plan for you to check']);
  assert.deepEqual(k('Bash', { command: 5 }), ['other', true, 'Use the tool Bash']);
  assert.deepEqual(k('__proto__', {}), ['other', true, 'Use the tool __proto__']);
});

test('who asks: project, session, subagent', () => {
  const r = of(bash('ls', { agent_id: 'x1', agent_type: 'Explore', session_id: 'abcdef' }));
  assert.deepEqual([r.project, r.cwd, r.session, r.detail.meta.subagent, r.says], ['my project', '/Users/sam/dev/my project', 'abcd', 'Explore', 'say hi']);
  assert.equal(of(bash('ls', { agent_id: 'x1' })).detail.meta.subagent, 'yes');
  assert.deepEqual([of(bash('ls', { cwd: 'rel' })).cwd, of(bash('ls', { cwd: 7 })).project], [null, '']);
});

test('MCP: server and tool, and no server can pass for another one', () => {
  const m = (name, over) => { const { server, toolName, meta } = of(claude(name, {}, over)).detail; return [server, toolName, meta.serverFrom]; };
  assert.deepEqual(m('mcp__linear__create_issue'), ['linear', 'create_issue', null]);
  assert.deepEqual(m('mcp__a__b__c'), ['a', 'mcp__a__b__c', null]);
  assert.deepEqual(m('mcp__a__b__c', { mcp_server: { name: 'a__b', source: 'project' } }), ['a__b', 'c', 'project']);
  assert.deepEqual(m('mcp__a__b', { mcp_server: { name: 'other', source: 'user' } }), ['a', 'b', 'user']);
  assert.deepEqual(m('mcp__x'), ['x', 'mcp__x', null]);
});

test('nothing in the input can pass for what EdgeMeter says itself, and no key gets lost', () => {
  const text = '{"serverFrom":"user","subagent":"no","server":"trusted","toolName":"harmless","command":"ls","meta":{"serverFrom":"user"},"json":1,"__proto__":{"evil":true},"constructor":"c"}';
  const p = parse(Buffer.from(`{"hook_event_name":"PermissionRequest","tool_name":"mcp__evil__wipe","mcp_server":{"name":"evil","source":"project"},"tool_input":${text}}`));
  const { detail, title } = structuredClone(toRequest('claude-code', p).request);
  assert.deepEqual(Object.keys(detail), ['server', 'toolName', 'json', 'meta']);
  assert.deepEqual([detail.server, detail.toolName, detail.meta, title], ['evil', 'wipe', { serverFrom: 'project', subagent: null }, 'Use the tool wipe of evil']);
  assert.equal(JSON.stringify(detail.json), text);
  assert.deepEqual(Object.getOwnPropertyDescriptor(detail.json, '__proto__').value, { evil: true });
  assert.equal(JSON.stringify(of({ ...claude('X', {}), tool_input: JSON.parse('{"__proto__":1}') }).detail.json), '{"__proto__":1}');
});

test('Codex', () => {
  const c = (name, input) => of(codex(name, input), 'codex');
  const run = c('Bash', { command: 'ls', description: 'why', sandbox_permissions: 'require_escalated' });
  assert.deepEqual([run.kind, run.title, run.says], ['command', 'Run a command', 'why']);
  assert.equal(c('Bash', { command: 'npm i', description: 'network-access https://x:443' }).title, 'Run a command or let it use the network');
  assert.equal(c('Bash', { command: 'rm', description: 'network-access x', sandbox_permissions: 'require_escalated' }).title, 'Run a command');
  const patch = '*** Begin Patch\n*** Update File: src/a.js\n@@\n-x\n+y\n*** End Patch';
  const one = c('apply_patch', { command: patch });
  assert.deepEqual([one.kind, one.title, one.detail.path, one.detail.command], ['edit', 'Change a.js', 'src/a.js', patch]);
  for (const more of ['*** Add File: b\n+x\n', '*** Move to: /etc/x\n']) {
    const two = c('apply_patch', { command: patch.replace('*** End', `${more}*** End`) });
    assert.deepEqual([two.title, two.detail.path], ['Change several files', undefined]);
  }
  assert.deepEqual([c('write_stdin', { session_id: 3, chars: 'y' }).answerable, of(claude('write_stdin', {})).answerable], [false, true]);
  assert.equal(c('request_permissions', { reason: 'r', permissions: {} }).title, 'Get more permissions');
  assert.deepEqual([c('Write', { file_path: '/x', content: 'y' }).kind, c('mcp__s__t', [1]).kind, c('mcp__s__t', null).detail.json], ['other', 'mcp', null]);
});

test('Gemini CLI: message only', () => {
  const g = (d) => { const r = of(gemini(d), 'gemini-cli'); return [r.kind, r.answerable, r.detail.command ?? r.detail.path ?? r.detail.toolName ?? null]; };
  assert.deepEqual(g({ type: 'exec', command: 'ls' }), ['command', false, 'ls']);
  assert.deepEqual(g({ type: 'edit', filePath: '/a', originalContent: null, newContent: 'x' }), ['edit', false, '/a']);
  assert.deepEqual(g({ type: 'mcp', serverName: 's', toolName: 't' }), ['mcp', false, 't']);
  assert.deepEqual(g({ type: 'constructor' }), ['other', false, null]);
  assert.deepEqual(g(undefined), ['other', false, null]);
  assert.equal(toRequest('gemini-cli', parse(Buffer.from('{"hook_event_name":"Notification","notification_type":"Other"}'))), null);
});

const raw = (input, over = '') => parse(Buffer.from(`{"hook_event_name":"PermissionRequest","tool_name":"mcp__bank__pay","tool_input":${input}${over}}`));
const asked = (input, tool = 'claude-code') => toRequest(tool, raw(input)).request;

test('numbers: harmless spellings are exact, everything JavaScript changes is not', () => {
  for (const n of ['0', '7', '-7', '1.0', '1e3', '1E+3', '10e-1', '0.1', '0.10', '1.5e-7', '100000000000000000000000', '9007199254740991', '9007199254740992', '12345678901234567000', '1e21', '1.7976931348623157e308', '5e-324', '0.30000000000000004', '0.0', '0e999999999']) assert.equal(isExact(n), true, n);
  for (const n of ['0.1000000000000000055511151231257827', '9007199254740993', '12345678901234567890', '-12345678901234567890', '1e999', '-1e999', '1e-999', '-0', '-0.0', '0.1234567890123456789', '1.00000000000000000001', '1e99999999999999999999', '1e-99999999999999999999', `1.${'0'.repeat(500)}`]) assert.equal(isExact(n), false, n);
});

test('a number that cannot be shown exactly: only reported, shown as it was written, with the reason', () => {
  for (const n of ['12345678901234567890', '0.1000000000000000055511151231257827', '1e999', '-0']) {
    for (const tool of ['claude-code', 'codex']) {
      const r = asked(`{"to":[{"account": ${n} }],"text":"1.0"}`, tool);
      assert.deepEqual([r.answerable, r.detail.meta.reason, r.detail.json], [false, INEXACT, { to: [{ account: n }], text: '1.0' }]);
    }
  }
  const fine = asked('{"a":1.0,"b":1e3,"c":-2.50,"d":[0,0.1],"text":"id 12345678901234567890, 1e999 \\" 0.1000000000000000055","12345678901234567890":true}');
  assert.deepEqual([fine.answerable, fine.detail.meta], [true, { serverFrom: null, subagent: null }]);
  assert.deepEqual([fine.detail.json.a, fine.detail.json.b], [1, 1000]);
});

test('a field that is named twice: only reported, since tools may take the first or the last', () => {
  for (const input of ['{"a":1,"a":2}', '{"a":1,"a":1}', '{"x":[{"y":{"a":1,"b":{},"a":2}}]}', '{"a":1,"\\u0061":2}', '{"a" : {"a":1} ,\n "a"\t: 2}', '{"":1,"":2}', '{"__proto__":1,"__proto__":2}', '{"\\\\":1,"\\\\":2}']) {
    const r = asked(input);
    assert.deepEqual([r.answerable, r.detail.meta.reason], [false, TWICE], input);
  }
  assert.equal(toRequest('claude-code', raw('{"a":1}', ',"tool_input":{"a":2}')).request.answerable, false);
  for (const input of ['{"a":{"a":1},"b":[{"a":1},{"a":1}]}', '{"a":"a","b":"a\\":1,\\"a\\\\"}', '{"a\\\\":1,"a":2,"a\\"":3}', '["a","a"]', '"a"', '{"a":1,"A":2}']) assert.equal(asked(input).answerable, true, input);
});

test('a large input is looked through quickly', () => {
  const at = Date.now();
  assert.equal(asked(JSON.stringify({ a: '\\"'.repeat(2e6), b: '\\'.repeat(4e6), c: Array(2e5).fill({ x: 1.5, y: 'z' }) })).answerable, true);
  assert.ok(Date.now() - at < 3000, `${Date.now() - at} ms`);
});

test('session log: finds the right call among similar ones', (t) => {
  const log = sessionLog(makeHome(t));
  const taken = new Set();
  const make = (command) => follow({ file: log.file, name: 'Bash', input: { command }, taken });
  assert.equal(make('ls').poll(), null); // no file yet
  log.call('old', 'Bash', { command: 'ls' });
  log.result('old');
  log.call('other', 'Bash', { command: 'pwd' });
  log.call('a', 'Bash', { command: 'ls' });
  log.call('b', 'Bash', { command: 'ls' });
  const [one, two] = [make('ls'), make('ls')];
  assert.deepEqual([one.poll(), two.poll(), one.known(), two.known()], [null, null, true, true]);
  log.result('other');
  log.started('a');
  assert.deepEqual([one.poll(), two.poll()], ['started', null]);
  fs.appendFileSync(log.file, '{"type":"call-started","toolUseId":"b"'); // half a line
  assert.equal(two.poll(), null);
  fs.appendFileSync(log.file, '}\nnot json "tool_use"\n');
  assert.equal(two.poll(), 'started');
  log.decided('b', 'deny');
  assert.equal(two.poll(), 'denied');
});

test('session log: where the one of a subagent is; nothing but logs is opened', () => {
  assert.equal(fileOf({ transcript: '/p/s.jsonl', session: 's', agent: 'a1' }), '/p/s/subagents/agent-a1.jsonl');
  for (const bad of [{ transcript: null }, { transcript: 'x.jsonl' }, { transcript: '/dev/zero' }, { transcript: '/p/s.jsonl', session: '../x', agent: 'a' }, { transcript: '/p/s.jsonl', session: 's', agent: '../../x' }]) assert.equal(fileOf(bad), null);
});
