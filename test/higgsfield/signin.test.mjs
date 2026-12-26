import test from 'node:test';
import assert from 'node:assert/strict';
import { AS, MCP, until } from './fake.mjs';
import { connected, on, setup } from './setup.mjs';
import { challenge, scopesFor } from '../../src/higgsfield/oauth.js';
import { listen } from '../../src/higgsfield/listener.js';
import net from 'node:net';

const paths = (fake, what) => fake.calls.filter((c) => c.path.endsWith(what));
const failing = async (t, change) => {
  const s = await setup(t);
  await change(s.fake, s);
  const h = s.make();
  h.configure(on());
  h.start();
  const result = await h.connect();
  assert.equal(result.ok, false);
  assert.equal(h.status().state, 'off');
  assert.equal(s.secrets.value, null);
  return { ...s, h, result };
};

test('nothing is asked before the click; the click signs in with as few rights as possible', async (t) => {
  const { fake, secrets, make, logs } = await setup(t);
  const h = make();
  h.configure(on());
  h.start();
  await h.refresh();
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(h.status(), { state: 'off', message: '', host: null });

  const states = [];
  fake.onAuthorize = (q) => { states.push([h.status().state, h.status().host, q.scope, q.resource, q.prompt]); return {}; };
  const result = await h.connect();
  assert.deepEqual(result, { ok: true, message: 'Connected.', status: { state: 'on', message: '', host: AS } });
  assert.deepEqual(states, [['connecting', AS, 'openid offline_access', `https://${MCP}/mcp`, 'consent']]);
  const [client] = fake.clients.values();
  assert.equal(client.token_endpoint_auth_method, 'none');
  assert.equal(client.application_type, 'native');
  assert.match(client.redirect_uris[0], /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.match(fake.page, /You can close this tab/);
  assert.equal(h.view().credits.left, 1840);
  assert.equal(h.view().credits.plan, 'ultra');

  assert.match(secrets.value, /SECRETrefresh/);
  assert.doesNotMatch(secrets.value, /SECRETid/, 'the id_token is not kept');
  assert.doesNotMatch(JSON.stringify([h.status(), h.view(), logs, fake.page]), /SECRET/);
  await assert.rejects(fetch(client.redirect_uris[0]), 'the listener is closed');
  assert.equal((await h.connect()).message, 'Already connected.');
});

test('finds the metadata without a header, and through OpenID paths', async (t) => {
  for (const [metaPath, resourcePath] of [
    ['/.well-known/openid-configuration/_clerk', '/.well-known/oauth-protected-resource'],
    ['/_clerk/.well-known/openid-configuration', '/.well-known/oauth-protected-resource/mcp'],
  ]) {
    const { fake, make } = await setup(t);
    fake.challenge = 'Bearer';
    fake.metaPaths = [metaPath];
    fake.resourcePaths = [resourcePath];
    assert.equal((await make().connect()).ok, true);
  }
});

test('a server without registration, without PKCE, with odd hosts or another issuer', async (t) => {
  const none = await failing(t, (f) => { delete f.meta.registration_endpoint; });
  assert.match(none.result.message, /does not let new apps sign in/);
  for (const change of [
    (f) => { delete f.meta.code_challenge_methods_supported; },
    (f) => { f.meta.issuer = 'https://higgsfield.ai/other'; },
    (f) => { f.meta.token_endpoint = 'https://tokens.example.com/token'; },
    (f) => { f.meta.token_endpoint = 'http://higgsfield.ai/_clerk/oauth/token'; },
    (f) => { f.meta.authorization_endpoint = 'https://higgsfield.ai.example.com/authorize'; },
    (f) => { f.resource.resource = 'https://other.example.com/mcp'; },
    (f) => { f.resource.authorization_servers = ['https://192.168.1.4/']; },
    (f) => { f.challenge = 'Bearer resource_metadata="https://evil.example.com/x"'; },
  ]) {
    const { result, fake } = await failing(t, change);
    assert.match(result.message, /works differently/);
    assert.equal(fake.clients.size, 0, 'nobody was registered');
  }
});

test('the answer of the browser: another issuer, no issuer, refused, an error', async (t) => {
  for (const [answer, message] of [
    [{ iss: 'https://evil.example.com' }, /works differently/], [{ iss: undefined }, /works differently/],
    [{ iss: 'https://evil.example.com', error: 'access_denied' }, /works differently/],
    [{ error: 'access_denied' }, /not allowed in the browser/], [{ error: 'server_error' }, /did not accept/],
  ]) {
    const { result, fake } = await failing(t, (f) => { f.onAuthorize = () => answer; });
    assert.match(result.message, message);
    assert.equal(paths(fake, '/oauth/token').length, 0, 'no code was handed over');
  }
});

test('an answer with another state is turned away and does not end the sign-in', async (t) => {
  const { fake, make } = await setup(t);
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const h = make({ openExternal: async (url) => open(url) });
  const done = h.connect();
  const url = await opened;
  const back = new URL(url).searchParams.get('redirect_uri');
  const status = async (address, options) => (await fetch(address, options)).status;
  assert.equal(await status(`${back}?code=x&state=wrong`), 400);
  assert.equal(await status(`${back}?code=x`), 400);
  const { state } = Object.fromEntries(new URL(url).searchParams);
  assert.equal(await status(`${back}?code=x&state=${state}&state=${state}`), 400);
  assert.equal(await status(`${back}?code=x&state=${state}`, { method: 'POST' }), 405);
  assert.equal(await status(new URL('/', back)), 404);
  assert.equal(h.status().state, 'connecting');
  await fake.browse(url);
  assert.equal((await done).ok, true);
});

test('a closed tab: connecting again shows the same page; cancelling and waiting too long', async (t) => {
  const { make } = await setup(t, { timing: { signIn: 150 } });
  const urls = [];
  const h = make({ openExternal: async (url) => { urls.push(url); } });
  const first = h.connect();
  await until(() => urls.length === 1);
  const second = h.connect();
  await until(() => urls.length === 2);
  assert.equal(urls[0], urls[1]);
  assert.match((await first).message, /not finished within 5 minutes/);
  assert.equal((await second).ok, false);
  const third = h.connect();
  await until(() => urls.length === 3);
  await h.disconnect();
  assert.deepEqual(await third.then(({ ok, message }) => [ok, message]), [false, 'Cancelled.']);
  assert.equal(h.status().state, 'off');
  const none = make({ openExternal: async () => { throw new Error('no browser'); } });
  assert.match((await none.connect()).message, /browser could not be opened/);
});

test('a server that insists on more rights gets one more question, and the user a sentence', async (t) => {
  const s = await setup(t);
  const asked = [];
  s.fake.onAuthorize = (q) => { asked.push(q.scope); return q.scope.includes('email') ? {} : { error: 'invalid_scope' }; };
  const result = await s.make().connect();
  assert.deepEqual(asked, ['openid offline_access', 'openid email offline_access']);
  assert.match(result.message, /e-mail address\. EdgeMeter does not read it/);

  const other = await setup(t); // accepted at first, but the MCP server does not take the token
  other.fake.onAuthorize = (q) => { other.scope = q.scope; return {}; };
  other.fake.intercept = ({ host, method, headers }) => (host === MCP && method === 'POST' && headers.authorization && !other.scope.includes('email')
    ? { status: 403, headers: { 'www-authenticate': 'Bearer error="insufficient_scope", scope="openid email"' } } : undefined);
  assert.equal((await other.make().connect()).ok, true);
  assert.equal(other.fake.revoked.length, 2, 'the first tokens were given back');
});

test('no place to keep the sign-in: not connected, and the tokens are given back', async (t) => {
  const { fake, result } = await failing(t, (_, s) => { s.secrets.broken = true; });
  assert.match(result.message, /no secure key storage/);
  assert.equal(fake.revoked.length, 2);
});

test('out of reach while signing in', async (t) => {
  const { result } = await failing(t, (f) => { f.intercept = () => ({ status: 503 }); });
  assert.match(result.message, /cannot be reached/);
});

test('disconnecting revokes, forgets and says so', async (t) => {
  const { h, fake, secrets } = await connected(t);
  const result = await h.disconnect();
  assert.equal(result.ok, true);
  assert.match(result.message, /^Disconnected\. /);
  assert.equal(secrets.value, null);
  assert.equal(fake.access.size + fake.refreshTokens.size, 0);
  assert.deepEqual(h.view(), { credits: null, making: [], results: [] });
  const { length } = fake.calls;
  await new Promise((resolve) => { setTimeout(resolve, 80); });
  assert.equal(fake.calls.length, length, 'silence');

  await h.connect();
  fake.intercept = ({ url }) => (url.pathname.endsWith('/revoke') ? { status: 500 } : undefined);
  assert.match((await h.disconnect()).message, /could not be told/);
  await h.connect();
  secrets.broken = true;
  assert.equal((await h.disconnect()).ok, false);
});

test('reads challenges and picks scopes', () => {
  assert.deepEqual(challenge('Basic realm="x", Bearer resource_metadata="https://a.b/c", scope="a b", error=x'), { metadata: 'https://a.b/c', scope: ['a', 'b'], error: 'x' });
  assert.deepEqual(challenge(null), { metadata: undefined, scope: [], error: undefined });
  assert.deepEqual(scopesFor(['openid', 'email'], ['offline_access']), ['openid offline_access', 'openid email offline_access']);
  assert.deepEqual(scopesFor(['media:read', 'media:write'], []), ['media:read', 'media:read media:write']);
  assert.deepEqual(scopesFor(['email'], []), ['email', 'email']);
  assert.deepEqual(scopesFor([], []), ['', '']);
});

test('odd requests to the waiting address are turned away and change nothing', async (t) => {
  const waiting = await listen({ state: 's1' });
  t.after(() => waiting.close());
  const { port } = new URL(waiting.redirectUri);
  const send = (line, host = `127.0.0.1:${port}`) => new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), '127.0.0.1', () => socket.end(`GET ${line} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
    let text = '';
    socket.on('data', (d) => { text += d; }).on('end', () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1]))).on('error', reject);
  });
  for (const line of ['//', 'http://', '//[', 'http://a:99999/', '/callbackx?state=s1', '/', '*', `http://127.0.0.1:${port}/callback?state=s1&code=x`]) assert.ok((await send(line)) >= 400, line);
  assert.equal(await send('/callback?state=s1&code=x', 'evil.example'), 404);
  assert.equal(await send('/callback?state=s2&code=x'), 400);
  assert.equal(await send('/callback?state=s1&code=right'), 200);
  assert.equal((await waiting.answer).code, 'right');
});
