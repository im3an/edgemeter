// Small helpers shared by the data layer.
import { readFile, writeFile, rename, mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Non-negative finite number or 0. */
export function count(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}

/** Finite number from a number or numeric string, else null. */
export function toNum(v) {
  if (typeof v === 'string' && v.trim() !== '') v = Number(v);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Epoch ms from ISO text, epoch seconds or epoch ms; null if it is none of them. */
export function toMs(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e11 ? v * 1000 : v;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** 53-bit string hash (cyrb53). Keeps the dedupe keys of 100k+ messages small. */
export function hash53(str) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Gives the event loop a turn whenever more than `budget` ms were spent since the last pause. */
export function createYielder(budget = 8) {
  let last = performance.now();
  return () => {
    if (performance.now() - last < budget) return null;
    return new Promise((resolve) => {
      setImmediate(() => {
        last = performance.now();
        resolve();
      });
    });
  };
}

export async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Atomic, private (0600) write. Failure is reported as false: a cache is never essential. */
export async function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(tmp, text, { mode: 0o600 });
    await rename(tmp, file);
    return true;
  } catch {
    await unlink(tmp).catch(() => {});
    return false;
  }
}

export class DataError extends Error {
  /** @param {string} message shown to the user as is  @param {string} [code] */
  constructor(message, code = 'error', status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Reads a response body, giving up as soon as it is larger than maxBytes. */
async function readBody(res, maxBytes) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (declared > maxBytes) throw new DataError('The answer is too large.', 'size');
  if (!res.body?.getReader) {
    const text = await res.text();
    if (text.length > maxBytes) throw new DataError('The answer is too large.', 'size');
    return text;
  }
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      reader.cancel().catch(() => {});
      throw new DataError('The answer is too large.', 'size');
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

/**
 * GET with timeout and size cap. Throws DataError with a message that never contains request headers or the URL.
 * @returns {Promise<{status:number, text:string, url:string}>}
 */
export async function httpGet(fetchFn, url, { headers = {}, timeout = 15000, maxBytes = 4e6, redirect = 'error' } = {}) {
  const ctl = new AbortController();
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new DataError('No answer in time.', 'timeout'));
      ctl.abort();
    }, timeout);
  });
  try {
    const work = (async () => {
      const res = await fetchFn(url, { method: 'GET', headers, signal: ctl.signal, redirect });
      return { status: res.status, text: await readBody(res, maxBytes), url: res.url || String(url) };
    })();
    work.catch(() => {});
    return await Promise.race([work, expired]);
  } catch (err) {
    if (err instanceof DataError) throw err;
    throw new DataError('Could not connect.', 'network');
  } finally {
    clearTimeout(timer);
  }
}
