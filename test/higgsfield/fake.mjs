// A stand-in for Higgsfield: authorization server, MCP server and CDN in one http server on 127.0.0.1. The client asks
// for https addresses as always; `fetch` here brings them to this server. Shapes follow the metadata of the real service.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

export const MCP = 'mcp.higgsfield.ai';
export const AS = 'higgsfield.ai';
export const CDN = 'media.example.com';
const ISSUER = `https://${AS}/_clerk`;

/** A real PNG of one colour. */
export function png(width = 8, height = 8) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 0, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.alloc((width + 1) * height))), chunk('IEND', Buffer.alloc(0))]);
}
export const mp4 = (size = 5000) => Buffer.concat([Buffer.from('0000001866747970', 'hex'), Buffer.from('isom'), Buffer.alloc(size)]);
export const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function table(items) {
  const names = ['id', 'type', 'status', 'model', 'url', 'file_name', 'createdAt'];
  const cell = (v) => (v === null || v === undefined ? 'null' : typeof v === 'string' && /[:,"]/.test(v) ? JSON.stringify(v) : String(v));
  return `items[${items.length}]{${names.join(',')}}:\n${items.map((i) => `  ${names.map((n) => cell(i[n])).join(',')}\n`).join('')}next_cursor: null`;
}

export async function startFake() {
  const fake = {
    calls: [], // [{ host, method, path, headers, body }]
    tools: [], // names of the tools called
    items: [], credits: 1840, files: {},
    lives: { access: 3600, refresh: true },
    clients: new Map(), codes: new Map(), access: new Set(), refreshTokens: new Set(), sessions: new Set(), revoked: [],
    demanded: 'openid email offline_access',
    resource: { resource: `https://${MCP}/mcp`, authorization_servers: [ISSUER], scopes_supported: ['openid', 'email', 'offline_access'] },
    meta: {
      issuer: ISSUER, authorization_endpoint: `${ISSUER}/oauth/authorize`, token_endpoint: `${ISSUER}/oauth/token`,
      revocation_endpoint: `${ISSUER}/oauth/token/revoke`, registration_endpoint: `${ISSUER}/oauth/register`,
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'none', 'client_secret_post'], code_challenge_methods_supported: ['S256'],
      scopes_supported: ['openid', 'profile', 'email', 'offline_access'], authorization_response_iss_parameter_supported: true,
    },
    metaPaths: ['/.well-known/oauth-authorization-server/_clerk'],
    resourcePaths: ['/.well-known/oauth-protected-resource/mcp'],
    challenge: `Bearer resource_metadata="https://${MCP}/.well-known/oauth-protected-resource/mcp", scope="openid email offline_access"`,
    sse: false, structured: false, skew: 0,
    intercept: null, // (request) => { status, headers, body } | undefined
    before: null, // async (request): holds it back
  };
  let count = 0;
  const next = (what) => `${what}_${(count += 1)}_${crypto.randomBytes(6).toString('hex')}`;

  const issue = () => {
    const access = next('SECRETaccess');
    const refresh = next('SECRETrefresh');
    fake.access.add(access);
    fake.refreshTokens.add(refresh);
    return { access_token: access, token_type: 'Bearer', expires_in: fake.lives.access, id_token: 'SECRETid.e30.x', ...(fake.lives.refresh && { refresh_token: refresh }) };
  };

  function authorize(query) {
    const q = Object.fromEntries(query);
    const client = fake.clients.get(q.client_id);
    if (!client?.redirect_uris.includes(q.redirect_uri)) return { status: 400, body: 'unknown client' };
    const back = new URL(q.redirect_uri);
    const params = { state: q.state, iss: fake.meta.issuer, ...fake.onAuthorize?.(q) };
    if (!params.error) {
      const code = next('SECRETcode');
      fake.codes.set(code, q);
      params.code ??= code;
    }
    for (const [k, v] of Object.entries(params)) if (v !== undefined) back.searchParams.set(k, v);
    return { status: 302, headers: { location: back.href } };
  }

  function token(form) {
    if (form.grant_type === 'authorization_code') {
      const q = fake.codes.get(form.code);
      fake.codes.delete(form.code);
      const right = q && q.client_id === form.client_id && q.redirect_uri === form.redirect_uri && q.resource === form.resource && q.code_challenge_method === 'S256'
        && crypto.createHash('sha256').update(form.code_verifier).digest('base64url') === q.code_challenge;
      return right ? { json: issue() } : { status: 400, json: { error: 'invalid_grant' } };
    }
    if (!fake.refreshTokens.delete(form.refresh_token)) return { status: 400, json: { error: 'invalid_grant' } };
    return { json: issue() };
  }

  function tool({ name, arguments: args }) {
    fake.tools.push(name);
    const answer = (value, text) => (fake.structured ? { structuredContent: value, content: [] } : { content: [{ type: 'text', text }] });
    if (name === 'balance') {
      const value = { free_trial: { status: 'pending', eligible: false }, credits: fake.credits, subscription_plan_type: 'ultra', free_gens: [] };
      return answer(value, JSON.stringify(value));
    }
    if (name === 'show_generations') {
      const items = [...fake.items].sort((a, b) => b.createdAt - a.createdAt).filter((i) => !i.hidden).slice(0, args.size);
      return answer({ items }, table(items));
    }
    if (name === 'jobs_wait') {
      const jobs = args.jobs.map(({ index, job_id }) => ({ index, job_id, status: fake.items.find((i) => i.id === job_id)?.status ?? 'not_found' }));
      return answer({ all_terminal: false, poll_after_seconds: 5, jobs }, JSON.stringify({ all_terminal: false, jobs }));
    }
    fake.forbidden = name;
    return { isError: true, content: [] };
  }

  function mcp(request) {
    const { headers } = request;
    if (!fake.access.has((headers.authorization ?? '').replace('Bearer ', ''))) return { status: 401, headers: { 'www-authenticate': fake.challenge }, json: { error: 'Unauthorized' } };
    const message = JSON.parse(request.body);
    if (message.method === 'initialize') {
      const id = next('session');
      fake.sessions.add(id);
      return { rpc: message.id, headers: { 'mcp-session-id': id }, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } };
    }
    if (!fake.sessions.has(headers['mcp-session-id'])) return { status: 404, json: { error: 'no session' } };
    if (headers['mcp-protocol-version'] !== '2025-11-25') return { status: 400, json: {} };
    if (message.id === undefined) return { status: 202 };
    return { rpc: message.id, result: fake.onTool?.(message.params) ?? tool(message.params) };
  }

  function route(request) {
    const { host, url, body } = request;
    if (host === MCP) {
      if (fake.resourcePaths.includes(url.pathname)) return { json: fake.resource };
      // The real service has this one, too. It is not the one its resource metadata names.
      if (url.pathname === '/.well-known/oauth-authorization-server') return { json: { ...fake.meta, issuer: `https://${MCP}`, token_endpoint: `https://${MCP}/oauth2/token` } };
      if (url.pathname === '/mcp' && request.method === 'POST') return mcp(request);
    }
    if (host === AS) {
      if (fake.metaPaths.includes(url.pathname)) return { json: fake.meta };
      if (url.pathname === '/_clerk/oauth/authorize') return authorize(url.searchParams);
      if (url.pathname === '/_clerk/oauth/register') {
        const wanted = JSON.parse(body);
        const id = next('client');
        fake.clients.set(id, wanted);
        return { status: 201, json: { ...wanted, client_id: id } };
      }
      const form = Object.fromEntries(new URLSearchParams(body));
      if (url.pathname === '/_clerk/oauth/token') return token(form);
      if (url.pathname === '/_clerk/oauth/token/revoke') {
        fake.revoked.push(form.token);
        fake.access.delete(form.token);
        fake.refreshTokens.delete(form.token);
        return { status: 200 };
      }
    }
    const file = fake.files[`${host}${url.pathname}`];
    if (file) return Buffer.isBuffer(file) ? { body: file } : file;
    return { status: 404, body: 'nothing here' };
  }

  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const host = req.headers['x-host'];
    const request = { host, method: req.method, url: new URL(req.url, `https://${host}`), headers: req.headers, body };
    fake.calls.push({ host, method: req.method, path: request.url.pathname, headers: req.headers, body });
    await fake.before?.(request);
    const out = fake.intercept?.(request) ?? route(request);
    const headers = { date: new Date(Date.now() + fake.skew).toUTCString(), ...out.headers };
    if (out.rpc !== undefined) {
      const text = JSON.stringify({ jsonrpc: '2.0', id: out.rpc, result: out.result });
      if (fake.sse) {
        res.writeHead(200, { 'content-type': 'text/event-stream', ...headers });
        res.write(': hello\r\n\r\nid: 1\ndata:\n\nevent: message\ndata: {"jsonrpc":"2.0","method":"notifications/message","params":{}}\n\n');
        const half = text.indexOf(',') + 1;
        res.write(`event: message\r\ndata: ${text.slice(0, half)}\r`);
        res.write(`\ndata: ${text.slice(half)}\r\n\r\n`);
        return; // stays open: the client has to leave by itself
      }
      res.writeHead(200, { 'content-type': 'application/json', ...headers }).end(text);
    } else if (out.json) res.writeHead(out.status ?? 200, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(out.json));
    else res.writeHead(out.status ?? 200, headers).end(out.body);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();

  fake.fetch = (address, options = {}) => {
    const url = new URL(address);
    if (url.protocol !== 'https:') throw new Error(`not encrypted: ${address}`);
    return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { ...options, headers: { ...options.headers, 'x-host': url.hostname } });
  };
  /** The user's browser: goes to the page, allows it, follows the way back. */
  fake.browse = async (address) => {
    const there = await fake.fetch(address, { redirect: 'manual' });
    const back = there.headers.get('location');
    fake.page = back ? await (await fetch(back)).text() : await there.text();
  };
  fake.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => { server.close(resolve); });
  };
  fake.made = (n, status, more = {}) => ({ id: uuid(n), type: 'image', status, model: 'nano_banana_3', url: null, file_name: null, createdAt: (Date.now() + fake.skew) / 1000, ...more });
  fake.finished = (n, more = {}, content = png()) => {
    fake.files[`${CDN}/user_X/hf_${n}.png`] = content;
    return fake.made(n, 'completed', { url: `https://${CDN}/user_X/hf_${n}.png`, file_name: `hf_${n}.png`, ...more });
  };
  return fake;
}

/** secrets.js without a keychain. */
export function memorySecrets(stored = null) {
  const s = {
    value: stored, writes: 0, broken: false,
    get: () => s.value, problems: () => ({}),
    async set(id, value) {
      if (id !== 'higgsfield') throw new Error('wrong id');
      if (s.broken) return { ok: false, message: 'no' };
      s.value = value;
      s.writes += 1;
      return { ok: true, message: '' };
    },
  };
  return s;
}

/** Stands in for Electron's nativeImage: "decodes" by copying. */
export const nativeImage = {
  createThumbnailFromPath: async (file) => ({ isEmpty: () => false, toPNG: () => (/\.(png|mp4)$/.test(file) ? png(2, 2) : Buffer.alloc(0)) }),
};

export const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-hf-'));
export async function until(check, what = 'condition', ms = 4000) {
  const end = performance.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (performance.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}
