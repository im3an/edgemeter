// The MCP client (Streamable HTTP) for the one server of Higgsfield, with a gate in front of the network.
//
// The sign-in may permit everything the account can do, including what costs credits. So `post` is the only place that
// sends anything to the server, and it reads the finished text of the message once more right before it goes out:
// three tools that only read, with the arguments they need, and nothing else.

import { MCP_URL } from './address.js';
import { readBalance, readItems } from './answers.js';
import { OFFLINE, Problem, SIGN_IN, UNCLEAR, ask, clockOffset, oneLine, pieces, retryAfter } from './http.js';
import { challenge } from './oauth.js';

export const TOOLS = Object.freeze(['balance', 'show_generations', 'jobs_wait']);
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MAX_ANSWER = 4 * 1024 * 1024;
const MAX_KNOWN = 5000;
export const WAIT_MAX = 12;
const JOB_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const only = (value, keys) => isObj(value) && Object.keys(value).every((k) => keys.includes(k));
const whole = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

const ARGUMENTS = {
  balance: (a) => only(a, []),
  show_generations: (a) => only(a, ['size']) && whole(a.size, 1, 100),
  jobs_wait: (a, known) => only(a, ['jobs', 'timeout_seconds']) && a.timeout_seconds === 0 && Array.isArray(a.jobs) && whole(a.jobs.length, 1, WAIT_MAX)
    && a.jobs.every((job) => only(job, ['index', 'job_id']) && whole(job.index, 0, WAIT_MAX) && known.has(job.job_id)),
};

/** Throws unless this text is one of the few messages EdgeMeter may send. known: ids that show_generations returned. */
export function checkMessage(text, known = new Set()) {
  const message = JSON.parse(text);
  const { method, params } = isObj(message) ? message : {};
  const ok = only(message, ['jsonrpc', 'id', 'method', 'params']) && (
    method === 'initialize' || method === 'notifications/initialized'
    || (method === 'tools/call' && only(params, ['name', 'arguments']) && TOOLS.includes(params.name) && ARGUMENTS[params.name](params.arguments, known)));
  if (!ok) throw new Error('EdgeMeter does not send this to Higgsfield');
}

/** Reads server-sent events until `take` returns something other than undefined. */
async function readEvents(response, take) {
  let rest = '';
  let data = [];
  for await (const piece of pieces(response, MAX_ANSWER)) {
    const lines = (rest + piece).split(/\r\n|\n|\r(?!$)/);
    rest = lines.pop();
    for (const line of lines) {
      if (line !== '') {
        const [, field, value] = /^([^:]*)(?:: ?(.*))?$/s.exec(line);
        if (field.replace(/^\uFEFF/, '') === 'data') data.push(value ?? '');
        continue;
      }
      const text = data.join('\n');
      data = [];
      if (!text) continue;
      const found = take(text);
      if (found !== undefined) return found;
    }
  }
  // Some servers forget the empty line at the end.
  if (/^data:/.test(rest)) data.push(rest.slice(5));
  return data.length ? take(data.join('\n')) : undefined;
}

export function createClient({ fetch, tokens, now, version }) {
  const known = new Set();
  let session = null; // { id, version }
  let opening = null;
  let lastId = 0;

  async function post(message, { token, signal, using = session } = {}) {
    const text = JSON.stringify(message);
    checkMessage(text, known);
    return ask(fetch, MCP_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', accept: 'application/json, text/event-stream',
        ...(token && { authorization: `Bearer ${token}` }),
        ...(using && { 'mcp-protocol-version': using.version }), ...(using?.id && { 'mcp-session-id': using.id }),
      },
      body: text,
    }, {
      signal,
      timeout: 30_000,
      read: async (response) => {
        const { status, headers } = response;
        const out = { status, headers, answer: undefined };
        if (status !== 200 || message.id === undefined) return out;
        const take = (raw) => {
          let json;
          try {
            json = JSON.parse(raw);
          } catch {
            return undefined;
          }
          return (Array.isArray(json) ? json : [json]).find((m) => isObj(m) && m.id === message.id && ('result' in m || 'error' in m));
        };
        if (/^text\/event-stream\b/i.test(headers.get('content-type') ?? '')) out.answer = await readEvents(response, take);
        else {
          let body = '';
          for await (const piece of pieces(response, MAX_ANSWER)) body += piece;
          out.answer = take(body);
        }
        return out;
      },
    });
  }

  /** Sends with the token, once more with a new one if the server turns it down, and sorts out what went wrong. */
  async function send(message, options) {
    let token = await tokens.access();
    let got = await post(message, { ...options, token });
    if (got.status === 401) {
      token = await tokens.access(token);
      got = await post(message, { ...options, token });
    }
    const { status, headers, answer } = got;
    if (status === 401 || status === 403) {
      const { error } = challenge(headers.get('www-authenticate'));
      if (error === 'insufficient_scope') throw new Problem(SIGN_IN, 'scope');
      if (status === 401) throw new Problem(SIGN_IN, 'signin');
      throw new Problem('Higgsfield refused to answer at the moment.', 'offline');
    }
    if (status === 429) throw new Problem('Higgsfield asked for a pause.', 'offline', { wait: retryAfter(headers, now()) });
    if (status === 404 || (status === 400 && session?.id)) throw new Problem(OFFLINE, 'session');
    if (status >= 400) throw new Problem(OFFLINE, 'offline', { wait: retryAfter(headers, now()) });
    if (message.id === undefined) return got;
    if (!answer) throw new Problem(OFFLINE, 'offline'); // the stream ended early
    if (answer.error || !isObj(answer.result)) throw new Problem(UNCLEAR, 'answer', { why: `error ${Number(answer.error?.code) || ''}` });
    return { ...got, result: answer.result };
  }

  const request = (method, params) => ({ jsonrpc: '2.0', id: (lastId += 1), method, params });

  async function open(signal) {
    session = null;
    const { result, headers } = await send(request('initialize', {
      protocolVersion: VERSIONS[0], capabilities: {}, clientInfo: { name: 'EdgeMeter', version },
    }), { signal });
    if (!VERSIONS.includes(result.protocolVersion)) throw new Problem('Higgsfield speaks a version of MCP that this EdgeMeter does not know. An update may help.', 'refused');
    const id = headers.get('mcp-session-id');
    const next = { id: id && /^[\x21-\x7e]{1,1024}$/.test(id) ? id : null, version: result.protocolVersion };
    await send({ jsonrpc: '2.0', method: 'notifications/initialized' }, { signal, using: next });
    session = next;
  }

  async function call(name, args, signal) {
    for (let attempt = 0; ; attempt += 1) {
      const before = session;
      try {
        if (!session) await (opening ??= open(signal).finally(() => { opening = null; }));
        const { result, headers } = await send(request('tools/call', { name, arguments: args }), { signal });
        if (result.isError === true) {
          const text = Array.isArray(result.content) ? result.content.find((c) => c?.type === 'text')?.text : '';
          throw new Problem(oneLine(text) ? `Higgsfield says: ${oneLine(text)}` : UNCLEAR, 'tool');
        }
        return { result, offset: clockOffset(headers, now()) };
      } catch (err) {
        // The session has ended: one new one, then it counts as out of reach. Reading twice does no harm.
        if (err.kind !== 'session' || attempt > 0 || !before) throw err;
        if (session === before) session = null;
      }
    }
  }

  /** The ids the server listed itself: the only ones jobs_wait may ask about. */
  function remember(items) {
    for (const { id } of items) {
      if (!JOB_ID.test(id)) continue;
      known.delete(id);
      known.add(id);
    }
    for (const id of known) {
      if (known.size <= MAX_KNOWN) break;
      known.delete(id);
    }
  }
  const understood = (value, name) => {
    if (!value) throw new Problem(UNCLEAR, 'answer', { why: `${name} not understood` });
    return value;
  };

  return {
    /** What an unknown caller gets to hear: the header that starts the sign-in. */
    async knock(signal) {
      const { status, headers } = await post(request('initialize', {
        protocolVersion: VERSIONS[0], capabilities: {}, clientInfo: { name: 'EdgeMeter', version },
      }), { signal, using: null });
      if (status === 429 || status >= 500) throw new Problem(OFFLINE, 'offline');
      return headers.get('www-authenticate');
    },
    /** { left, plan, offset }. offset: how far the server's clock is ahead. */
    async balance(signal) {
      const { result, offset } = await call('balance', {}, signal);
      return { ...understood(readBalance(result), 'balance'), offset };
    },
    /** { items, offset }, newest first. */
    async generations(size, signal) {
      const { result, offset } = await call('show_generations', { size }, signal);
      const items = understood(readItems(result), 'generations');
      remember(items);
      return { items, offset };
    },
    /** What became of up to 12 jobs. Ids that did not come from show_generations are left out. */
    async wait(ids, signal) {
      const mine = ids.filter((id) => known.has(id)).slice(0, WAIT_MAX);
      if (!mine.length) return [];
      const { result } = await call('jobs_wait', { jobs: mine.map((id, index) => ({ index, job_id: id })), timeout_seconds: 0 }, signal);
      return readItems(result) ?? [];
    },
    /** Another sign-in, another session. */
    reset() {
      session = null;
      known.clear();
    },
  };
}
