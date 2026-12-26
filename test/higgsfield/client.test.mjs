import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, checkMessage, createClient } from '../../src/higgsfield/client.js';
import { createTokens } from '../../src/higgsfield/tokens.js';
import { CDN, MCP, memorySecrets, startFake, uuid } from './fake.mjs';
import { connected } from './setup.mjs';

const call = (name, args) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const refused = (text, known) => assert.throws(() => checkMessage(text, known), /does not send this/, text);

test('the gate: three tools that read, and nothing else', () => {
  assert.deepEqual(TOOLS, ['balance', 'show_generations', 'jobs_wait']);
  assert.throws(() => TOOLS.push('generate_image'));
  const known = new Set([uuid(1)]);
  checkMessage(call('balance', {}));
  checkMessage(call('show_generations', { size: 100 }));
  checkMessage(call('jobs_wait', { jobs: [{ index: 0, job_id: uuid(1) }], timeout_seconds: 0 }), known);
  for (const name of ['generate_image', 'execute_preset', 'Balance', 'balance ', 'balance\0', '__proto__', 'constructor', 'toString', ['balance'], null, 0]) refused(call(name, {}));
  refused(call('balance', { x: 1 }));
  refused(call('balance', []));
  refused(call('balance'));
  for (const args of [{}, { size: 0 }, { size: 101 }, { size: '5' }, { size: 5, submitted_job_ids: [uuid(1)] }]) refused(call('show_generations', args));
  for (const args of [
    { jobs: [{ index: 0, job_id: uuid(2) }], timeout_seconds: 0 }, { jobs: [], timeout_seconds: 0 }, { jobs: [{ index: 0, job_id: uuid(1) }], timeout_seconds: 15 },
    { jobs: [{ index: 0, job_id: uuid(1), x: 1 }], timeout_seconds: 0 }, { jobs: Array(13).fill({ index: 0, job_id: uuid(1) }), timeout_seconds: 0 },
  ]) refused(call('jobs_wait', args), known);
  for (const method of ['tools/list', 'resources/read', 'TOOLS/CALL', undefined]) refused(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name: 'balance', arguments: {} } }));
  refused(`[${call('balance', {})}]`);
  refused(JSON.stringify({ ...JSON.parse(call('balance', {})), extra: 1 }));
  refused(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'balance', arguments: {}, task: {} } }));
});

async function bare(t) {
  const fake = await startFake();
  t.after(() => fake.close());
  const secrets = memorySecrets();
  let clock = Date.now();
  const tokens = createTokens({ secrets, fetch: fake.fetch, now: () => clock, log: () => {} });
  fake.access.add('A0');
  fake.refreshTokens.add('R0');
  const record = {
    v: 1, issuer: fake.meta.issuer, resource: fake.resource.resource, token: fake.meta.token_endpoint, revoke: fake.meta.revocation_endpoint,
    client: { id: 'c', secret: null, method: 'none' }, access: 'A0', refresh: 'R0', renewAt: clock + 1000,
  };
  await tokens.adopt(record);
  const client = createClient({ fetch: fake.fetch, tokens, now: () => clock, version: '1' });
  return { fake, secrets, tokens, client, record, pass: (ms) => { clock += ms; } };
}
const tokenCalls = (fake) => fake.calls.filter((c) => c.path.endsWith('/oauth/token')).length;

test('JSON and event-stream answers; the session id and version go along', async (t) => {
  for (const sse of [false, true]) {
    for (const structured of [false, true]) {
      const { fake, client } = await bare(t);
      Object.assign(fake, { sse, structured, credits: 12.5 });
      fake.items = [fake.finished(1), fake.made(2, 'in_progress')];
      assert.equal((await client.balance()).left, 12.5);
      assert.deepEqual((await client.generations(10)).items.map((i) => [i.id, i.status]).sort(), [[uuid(1), 'completed'], [uuid(2), 'in_progress']]);
      const [first, , ...rest] = fake.calls.filter((c) => c.host === MCP);
      assert.equal(first.headers['mcp-session-id'], undefined);
      assert.ok(rest.every((c) => /^session_/.test(c.headers['mcp-session-id']) && c.headers['mcp-protocol-version'] === '2025-11-25'));
      assert.equal(fake.sessions.size, 1);
    }
  }
});

test('the gate stands in front of the network', async (t) => {
  const { fake, client } = await bare(t);
  await client.balance();
  const { length } = fake.calls;
  for (const size of [0, 101, '5', { toJSON: () => 500 }]) await assert.rejects(client.generations(size), /does not send this/);
  assert.equal(fake.calls.length, length);
});

test('jobs_wait only ever gets ids that show_generations returned', async (t) => {
  const { fake, client } = await bare(t);
  assert.deepEqual(await client.wait([uuid(1)]), []);
  fake.items = [fake.made(1, 'queued')];
  await client.generations(10);
  assert.deepEqual((await client.wait([uuid(1), uuid(2)])).map((i) => [i.id, i.status]), [[uuid(1), 'queued']]);
  client.reset();
  assert.deepEqual(await client.wait([uuid(1)]), []);
});

test('many calls with an expired token renew it once; the old refresh token is replaced', async (t) => {
  const { fake, client, secrets, pass } = await bare(t);
  pass(2000);
  await Promise.all([client.balance(), client.balance(), client.generations(5)]);
  assert.equal(tokenCalls(fake), 1);
  assert.doesNotMatch(secrets.value, /R0|A0/);
  assert.match(secrets.value, /SECRETrefresh/);

  fake.access.clear(); // turned down although the clock says it is good
  await Promise.all([client.balance(), client.balance(), client.balance()]);
  assert.equal(tokenCalls(fake), 2);
});

test('a dead refresh token is not tried twice; trouble of the server does not kill it', async (t) => {
  const { fake, client, secrets, tokens, pass } = await bare(t);
  pass(2000);
  fake.intercept = ({ url }) => (url.pathname.endsWith('/token') ? { status: 503, body: 'x' } : undefined);
  await assert.rejects(client.balance(), { kind: 'offline' });
  assert.equal(tokens.has(), true);
  fake.intercept = null;
  fake.refreshTokens.clear();
  await assert.rejects(client.balance(), { kind: 'signin' });
  assert.equal(tokens.has(), false);
  assert.deepEqual(JSON.parse(secrets.value), { v: 1, dead: true });
  const { length } = fake.calls;
  await assert.rejects(client.balance(), { kind: 'signin' });
  assert.equal(fake.calls.length, length);
});

test('signing out while a token is being renewed: nothing comes back, the new one is revoked', async (t) => {
  const { fake, client, secrets, tokens, pass } = await bare(t);
  pass(2000);
  let release;
  let reached;
  const at = new Promise((resolve) => { reached = resolve; });
  fake.before = ({ url }) => (url.pathname.endsWith('/token') ? new Promise((resolve) => { release = resolve; reached(); }) : undefined);
  const asking = client.balance();
  asking.catch(() => {});
  await at;
  const gone = tokens.forget();
  release();
  await assert.rejects(asking, { kind: 'cancelled' });
  await gone;
  await new Promise((resolve) => { setTimeout(resolve, 30); });
  assert.equal(secrets.value, null);
  assert.equal(fake.access.size, 0);
  assert.equal(fake.refreshTokens.size, 0);
});

test('an expired session is opened once more, and only once', async (t) => {
  const { fake, client } = await bare(t);
  await client.balance();
  fake.sessions.clear();
  await Promise.all([client.balance(), client.balance()]);
  assert.equal(fake.sessions.size, 1);
  fake.intercept = ({ body }) => (/tools.call/.test(body) ? { status: 404 } : undefined);
  await assert.rejects(client.balance(), { kind: 'session' });
});

test('429, 5xx, redirects, junk, errors of a tool', async (t) => {
  const { fake, client } = await bare(t);
  await client.balance();
  const cases = [
    [{ status: 429, headers: { 'retry-after': '7' } }, { kind: 'offline', wait: 7000 }],
    [{ status: 502, body: '<html>' }, { kind: 'offline' }],
    [{ status: 403, body: '<html>' }, { kind: 'offline' }],
    [{ status: 307, headers: { location: `https://${CDN}/mcp` } }, { kind: 'refused' }],
    [{ status: 200, body: 'hello' }, { kind: 'offline' }],
    [{ status: 200, json: { jsonrpc: '2.0', id: 9999, result: {} } }, { kind: 'offline' }],
  ];
  for (const [answer, error] of cases) {
    fake.intercept = () => answer;
    await assert.rejects(client.balance(), error);
  }
  assert.ok(!fake.calls.some((c) => c.host === CDN), 'the token did not travel');
  fake.intercept = null;
  fake.onTool = () => ({ isError: true, content: [{ type: 'text', text: 'Workspace\n\u202esuspended' }] });
  await assert.rejects(client.balance(), { kind: 'tool', message: 'Higgsfield says: Workspace suspended' });
  fake.onTool = () => ({ content: [{ type: 'text', text: 'All good!' }] });
  await assert.rejects(client.balance(), { kind: 'answer' });
  await assert.rejects(client.generations(5), { kind: 'answer' });
  fake.onTool = () => ({ content: [{ type: 'text', text: 'x'.repeat(5 * 1024 * 1024) }] });
  await assert.rejects(client.balance(), { kind: 'answer' });
});

test('over a whole life, the server hears of three tools', async (t) => {
  const { fake, h } = await connected(t);
  fake.items = [fake.made(1, 'in_progress'), fake.finished(2)];
  await h.refresh();
  fake.items[0].hidden = true;
  await h.refresh();
  assert.deepEqual([...new Set(fake.tools)].sort(), ['balance', 'jobs_wait', 'show_generations']);
  assert.equal(fake.forbidden, undefined);
  assert.ok(fake.calls.filter((c) => c.host === CDN).every((c) => !c.headers.authorization && !c.headers['mcp-session-id']));
});
