// The sign-in of the MCP authorization specification: from the 401 of the server to tokens, and what comes after.
//
// 401 -> protected resource metadata (RFC 9728) -> authorization server metadata (RFC 8414 or OpenID Connect) ->
// client registration (RFC 7591) -> authorization code with PKCE, `state`, `resource` and a checked `iss` (RFC 9207).

import crypto from 'node:crypto';
import { MCP_URL, isHiggsfield, publicUrl, signInUrl } from './address.js';
import { OFFLINE, Problem, SIGN_IN, askJson } from './http.js';
import { listen } from './listener.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const words = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(' ') : []).filter((s) => typeof s === 'string' && /^[\x21\x23-\x5b\x5d-\x7e]{1,100}$/.test(s)).slice(0, 20);
/** What may go into a header or a form as it is. */
const opaque = (v) => (typeof v === 'string' && /^[\x21-\x7e]{1,16384}$/.test(v) ? v : null);
const secret = () => crypto.randomBytes(32).toString('base64url');
const CHANGED = 'The sign-in of Higgsfield works differently from what EdgeMeter expects, so it stopped.';
const refuse = (why) => new Problem(CHANGED, 'refused', { why });

/** The parameters of the Bearer challenge in a WWW-Authenticate header. */
export function challenge(header) {
  const text = /(?:^|,\s*)bearer\s+(.*)$/is.exec(header ?? '')?.[1] ?? '';
  const out = {};
  for (const [, name, quoted, plain] of text.matchAll(/([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]+))/g)) {
    out[name.toLowerCase()] ??= quoted === undefined ? plain : quoted.replace(/\\(.)/g, '$1');
  }
  return { metadata: out.resource_metadata, scope: words(out.scope), error: out.error };
}

/** Who the user is does not matter here, and nothing is made or changed. */
const NOT_NEEDED = /^(email|profile|phone|address|groups|public_metadata|private_metadata)$|write|create|delete|manage|admin|generat|edit|upload|pay|buy/i;

/** [narrow, full]: what to ask for first, and what the server demands. */
export function scopesFor(demanded, supported) {
  const extra = supported.includes('offline_access') ? ['offline_access'] : [];
  const full = [...new Set([...demanded, ...extra])];
  const narrow = full.filter((s) => !NOT_NEEDED.test(s));
  return [(narrow.length ? narrow : full).join(' '), full.join(' ')];
}

const wellKnown = (base, name) => {
  const { origin, pathname } = new URL(base);
  const path = pathname.replace(/\/$/, '');
  return { inserted: `${origin}/.well-known/${name}${path}`, appended: `${origin}${path}/.well-known/${name}`, root: `${origin}/.well-known/${name}` };
};
const sameIssuer = (a, b) => typeof a === 'string' && a.replace(/\/$/, '') === b.replace(/\/$/, '');

async function firstMetadata(fetch, urls, signal, accept) {
  let why = 'no metadata';
  for (const url of new Set(urls)) {
    const { status, json } = await askJson(fetch, url, { headers: { accept: 'application/json' } }, { signal });
    if (status === 429 || status >= 500) throw new Problem(OFFLINE, 'offline');
    if (status !== 200 || !isObj(json)) continue;
    const found = accept(json);
    if (typeof found !== 'string') return found;
    why = found;
  }
  throw refuse(why);
}

/** header: the WWW-Authenticate of the 401. Everything the sign-in needs to know about the servers. */
export async function discover({ fetch, header, signal }) {
  const asked = challenge(header);
  const named = asked.metadata === undefined ? null : publicUrl(asked.metadata);
  if (asked.metadata !== undefined && !(named && isHiggsfield(named.hostname))) throw refuse('metadata on another host');
  const own = wellKnown(MCP_URL, 'oauth-protected-resource');
  const resource = await firstMetadata(fetch, [...(named ? [named.href] : []), own.inserted, own.root], signal, (json) => {
    if (typeof json.resource !== 'string') return 'no resource';
    const url = publicUrl(json.resource);
    const covers = url && url.origin === new URL(MCP_URL).origin && `${new URL(MCP_URL).pathname}/`.startsWith(`${url.pathname.replace(/\/$/, '')}/`);
    return covers ? json : 'metadata of another resource';
  });

  const servers = (Array.isArray(resource.authorization_servers) ? resource.authorization_servers : []).filter((s) => typeof s === 'string' && publicUrl(s));
  const issuer = servers.find((s) => isHiggsfield(new URL(s).hostname)) ?? servers[0];
  if (!issuer) throw refuse('no authorization server');
  const oauth = wellKnown(issuer, 'oauth-authorization-server');
  const openid = wellKnown(issuer, 'openid-configuration');
  const meta = await firstMetadata(fetch, [oauth.inserted, openid.inserted, openid.appended], signal, (json) => (sameIssuer(json.issuer, issuer) ? json : 'another issuer'));

  const endpoint = (name) => {
    if (meta[name] === undefined) return null;
    const url = signInUrl(meta[name], issuer);
    if (!url) throw refuse(`${name} on another host`);
    return url.href;
  };
  const server = {
    resource: resource.resource, issuer: meta.issuer, host: new URL(issuer).hostname,
    authorize: endpoint('authorization_endpoint'), token: endpoint('token_endpoint'),
    register: endpoint('registration_endpoint'), revoke: endpoint('revocation_endpoint'),
    namesItself: meta.authorization_response_iss_parameter_supported === true,
    methods: words(meta.token_endpoint_auth_methods_supported),
  };
  if (!server.authorize || !server.token) throw refuse('no endpoints');
  if (!words(meta.code_challenge_methods_supported).includes('S256')) throw refuse('no PKCE');
  if (!server.register) throw new Problem('Higgsfield does not let new apps sign in at the moment, so EdgeMeter cannot connect.', 'refused');
  const demanded = asked.scope.length ? asked.scope : words(resource.scopes_supported);
  server.scopes = scopesFor(demanded, [...words(meta.scopes_supported), ...words(resource.scopes_supported)]);
  return server;
}

const errorCode = (json) => (isObj(json) && typeof json.error === 'string' && /^[\w-]{1,60}$/.test(json.error) ? json.error : '');

async function register(fetch, server, redirectUri, scope, signal) {
  const method = !server.methods.length || server.methods.includes('none') ? 'none' : server.methods.find((m) => /^client_secret_(basic|post)$/.test(m));
  if (!method) throw refuse('no way to identify the client');
  const { status, json } = await askJson(fetch, server.register, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'EdgeMeter', application_type: 'native', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'], token_endpoint_auth_method: method, ...(scope && { scope }),
    }),
  }, { signal });
  if (status === 429 || status >= 500) throw new Problem(OFFLINE, 'offline');
  if (/^invalid_(scope|client_metadata)$/.test(errorCode(json))) throw new Problem('Higgsfield did not accept EdgeMeter as an app.', 'scope');
  const id = isObj(json) ? opaque(json.client_id) : null;
  if (status >= 300 || !id) throw new Problem('Higgsfield did not accept EdgeMeter as an app.', 'refused', { why: `registration ${status} ${errorCode(json)}` });
  const key = opaque(json.client_secret);
  return { id, secret: key, method: key ? (json.token_endpoint_auth_method ?? method) : 'none' };
}

async function tokenRequest(fetch, url, client, form, signal) {
  const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  const body = new URLSearchParams(form);
  if (client.secret && client.method === 'client_secret_basic') {
    const pair = [client.id, client.secret].map((v) => new URLSearchParams([['', v]]).toString().slice(1)).join(':');
    headers.authorization = `Basic ${Buffer.from(pair).toString('base64')}`;
  } else {
    body.set('client_id', client.id);
    if (client.secret && client.method === 'client_secret_post') body.set('client_secret', client.secret);
  }
  return askJson(fetch, url, { method: 'POST', headers, body: body.toString() }, { signal });
}

/** Only what is needed is taken over. An id_token (name, e-mail, picture) is not looked at. */
function readTokens({ status, json }, now) {
  const access = isObj(json) ? opaque(json.access_token) : null;
  if (status !== 200 || !access || !/^bearer$/i.test(json.token_type ?? 'bearer')) return null;
  const seconds = Number(json.expires_in);
  const life = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
  return { access, refresh: opaque(json.refresh_token), renewAt: life && now + life - Math.min(60_000, life / 2) };
}

/** Runs the sign-in in the user's browser. Resolves to the record that tokens.js keeps. */
export async function signIn({ fetch, server, scope, openExternal, onUrl = () => {}, signal, now, timeout }) {
  const state = secret();
  const verifier = secret();
  const waiting = await listen({ state, timeout });
  const stop = () => waiting.close();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    if (signal?.aborted) throw new Problem('Cancelled.', 'cancelled');
    const client = await register(fetch, server, waiting.redirectUri, scope, signal);
    const url = new URL(server.authorize);
    const params = {
      response_type: 'code', client_id: client.id, redirect_uri: waiting.redirectUri, state, resource: server.resource,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      ...(scope && { scope }), ...(words(scope).includes('offline_access') && { prompt: 'consent' }),
    };
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    onUrl(url.href);
    try {
      await openExternal(url.href);
    } catch {
      throw new Problem('The browser could not be opened.', 'refused');
    }
    const answer = await waiting.answer;
    if (answer.iss === null ? server.namesItself : answer.iss !== server.issuer) throw refuse('answer of another issuer');
    if (answer.error === 'access_denied') throw new Problem('Not connected: the access was not allowed in the browser.', 'cancelled');
    if (answer.error === 'invalid_scope') throw new Problem('Higgsfield did not accept the sign-in.', 'scope');
    if (answer.error !== null || !answer.code) throw new Problem('Higgsfield did not accept the sign-in.', 'refused', { why: 'error in the redirect' });
    const got = await tokenRequest(fetch, server.token, client, {
      grant_type: 'authorization_code', code: answer.code, code_verifier: verifier, redirect_uri: waiting.redirectUri, resource: server.resource,
    }, signal);
    const tokens = readTokens(got, now());
    if (!tokens) {
      if (got.status === 429 || got.status >= 500) throw new Problem(OFFLINE, 'offline');
      if (errorCode(got.json) === 'invalid_scope') throw new Problem('Higgsfield did not accept the sign-in.', 'scope');
      throw new Problem('Higgsfield did not accept the sign-in.', 'refused', { why: `token ${got.status} ${errorCode(got.json)}` });
    }
    return { v: 1, issuer: server.issuer, resource: server.resource, token: server.token, revoke: server.revoke, client, ...tokens };
  } finally {
    signal?.removeEventListener('abort', stop);
    waiting.close();
  }
}

/** New tokens for old. A Problem of the kind 'signin' means that the refresh token is dead. */
export async function refresh({ fetch, record, now }) {
  const got = await tokenRequest(fetch, record.token, record.client, { grant_type: 'refresh_token', refresh_token: record.refresh, resource: record.resource });
  const tokens = readTokens(got, now());
  if (tokens) return { ...record, ...tokens, refresh: tokens.refresh ?? record.refresh };
  if (/^(invalid_grant|invalid_client|unauthorized_client)$/.test(errorCode(got.json))) throw new Problem(SIGN_IN, 'signin');
  throw new Problem(OFFLINE, 'offline', { why: `refresh ${got.status} ${errorCode(got.json)}` });
}

/** Tells the server to forget the tokens. True if it did. */
export async function revoke({ fetch, record }) {
  if (!record.revoke) return false;
  const tell = async (token, hint) => {
    const { status } = await tokenRequest(fetch, record.revoke, record.client, { token, token_type_hint: hint }, AbortSignal.timeout(6000));
    return status === 200;
  };
  const done = await Promise.allSettled([
    ...(record.refresh ? [tell(record.refresh, 'refresh_token')] : []),
    tell(record.access, 'access_token'),
  ]);
  return done.every((r) => r.value === true);
}

/** A stored record, checked as if somebody else had written it, or null. */
export function checkRecord(raw) {
  if (!isObj(raw) || raw.v !== 1 || !isObj(raw.client) || typeof raw.issuer !== 'string' || !publicUrl(raw.issuer)) return null;
  const { issuer, resource, client } = raw;
  const token = signInUrl(raw.token, issuer);
  const access = opaque(raw.access);
  const id = opaque(client.id);
  if (!token || !access || !id || typeof resource !== 'string') return null;
  return {
    v: 1, issuer, resource, token: token.href, revoke: signInUrl(raw.revoke, issuer)?.href ?? null,
    client: { id, secret: opaque(client.secret), method: String(client.method) },
    access, refresh: opaque(raw.refresh), renewAt: Number.isFinite(raw.renewAt) ? raw.renewAt : null,
  };
}
