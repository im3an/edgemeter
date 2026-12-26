// One way to ask, with a time limit, a size limit and no redirects, and one kind of error with a sentence for the user.

export const OFFLINE = 'Higgsfield cannot be reached at the moment.';
export const SIGN_IN = 'Higgsfield does not know this sign-in any more. Sign in again.';
export const UNCLEAR = 'Higgsfield gave an answer that EdgeMeter does not understand.';

/**
 * kind: 'offline' (try later) | 'signin' (sign in again) | 'scope' (the server wants more rights) | 'session' |
 * 'answer' (not understood) | 'tool' (the tool said no) | 'refused' | 'cancelled'
 */
export class Problem extends Error {
  constructor(message, kind, extra = {}) {
    super(message);
    this.kind = kind;
    Object.assign(this, extra);
  }
}

/** Text of others for one line on the screen. */
export function oneLine(value, max = 160) {
  if (typeof value !== 'string') return '';
  const text = value.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text;
}

/** Seconds or a date -> ms from now, at least 0; null if there is none. */
export function retryAfter(headers, now) {
  const text = headers.get('retry-after')?.trim();
  if (!text) return null;
  const ms = /^\d+(\.\d+)?$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
}

/** How far the clock of the server is ahead of ours. Its own times are only comparable with its own clock. */
export function clockOffset(headers, now) {
  const at = Date.parse(headers.get('date') ?? '');
  return Number.isFinite(at) ? at - now : 0;
}

/** Yields the decoded pieces of a body, up to `max` bytes. Leaving the loop early cancels the transfer. */
export async function* pieces(response, max) {
  if (!response.body) return;
  const decoder = new TextDecoder();
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > max) throw new Problem(UNCLEAR, 'answer');
    yield decoder.decode(chunk, { stream: true });
  }
  yield decoder.decode();
}

/**
 * Sends a request and hands the response to `read`. Everything thrown is a Problem.
 * The errors of the network stack are not passed on: they can contain the address, and an address can contain a secret.
 */
export async function ask(fetch, url, options, { signal, timeout = 20_000, read }) {
  const limit = AbortSignal.timeout(timeout);
  const both = signal ? AbortSignal.any([signal, limit]) : limit;
  let response;
  try {
    response = await fetch(String(url), { ...options, redirect: 'manual', signal: both });
    if (response.status >= 300 && response.status < 400) throw new Problem('Higgsfield wanted to send EdgeMeter to another address. It did not go there.', 'refused');
    return await read(response);
  } catch (err) {
    if (signal?.aborted) throw new Problem('Cancelled.', 'cancelled');
    throw err instanceof Problem ? err : new Problem(OFFLINE, 'offline');
  } finally {
    if (response?.body && !response.bodyUsed) response.body.cancel().catch(() => {});
  }
}

/** { status, headers, json }. json is null if the body is not JSON. */
export const askJson = (fetch, url, options, limits) => ask(fetch, url, options, {
  ...limits,
  read: async (response) => {
    let text = '';
    for await (const piece of pieces(response, 256 * 1024)) text += piece;
    let json = null;
    try {
      json = JSON.parse(text);
    } catch { /* an error page */ }
    return { status: response.status, headers: response.headers, json };
  },
});
