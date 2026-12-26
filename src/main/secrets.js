// API keys, encrypted by the OS (Keychain on macOS), in a file of their own. Values stay in the main process.

import fs from 'node:fs';
import { readJson, writeJson } from './store.js';

export const PROVIDER_ID = /^[\w.-]{1,64}$/;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const UNREADABLE = 'The saved key cannot be read. Enter it again, or restart EdgeMeter and allow access to the keychain.';
const NO_STORAGE = 'The saved key cannot be read: this computer has no secure key storage available at the moment.';
export const isProviderId = (v) => typeof v === 'string' && PROVIDER_ID.test(v) && !RESERVED.has(v);

/** A value, and if it is JSON (a sign-in) every longer text in it. */
function partsOf(value) {
  const found = value.length >= 4 ? [value] : [];
  if (!value.startsWith('{')) return found;
  try {
    JSON.parse(value, (_key, v) => {
      if (typeof v === 'string' && v.length >= 12) found.push(v);
      return v;
    });
  } catch { /* a key that begins like this */ }
  return found;
}

/**
 * crypto: { available(): Promise<boolean>, encrypt(text): Promise<Buffer>, decrypt(buffer): Promise<string> }
 * The keychain is not touched until there is something to read or write, because the first access may prompt the user.
 */
export function createSecrets({ file, crypto, log = () => {} }) {
  const stored = new Map(); // id -> base64
  const plain = new Map(); // id -> value
  const problems = new Map(); // id -> why a stored key cannot be used
  const { value } = readJson(file);
  if (value && value.secrets && typeof value.secrets === 'object') {
    for (const [id, data] of Object.entries(value.secrets)) {
      if (isProviderId(id) && typeof data === 'string' && data) stored.set(id, data);
    }
  }
  if (stored.size) {
    try {
      fs.chmodSync(file, 0o600);
    } catch { /* read-only volume: nothing to tighten */ }
  }
  const persist = (map) => writeJson(file, { version: 1, secrets: Object.fromEntries(map) }, { mode: 0o600 });

  let queue = Promise.resolve();
  const serial = (fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };

  return {
    /** Decrypts what is on disk. Resolves to the number of keys that are usable now. */
    load: () => serial(async () => {
      if (!stored.size) return 0;
      if (!(await crypto.available())) {
        log('stored keys cannot be read: encryption is not available');
        for (const id of stored.keys()) problems.set(id, NO_STORAGE);
        return 0;
      }
      for (const [id, data] of stored) {
        if (plain.has(id)) continue;
        try {
          plain.set(id, await crypto.decrypt(Buffer.from(data, 'base64')));
          problems.delete(id);
        } catch {
          problems.set(id, UNREADABLE); // the key stays on disk: another start may be allowed to read it
          log(`the stored key for ${id} cannot be decrypted`);
        }
      }
      return plain.size;
    }),
    get: (id) => plain.get(id) ?? null,
    /** { [id]: message } for keys that are stored but cannot be read, once load() has tried. */
    problems: () => Object.fromEntries(problems),
    /** { [id]: true } for every key on disk. Never values. */
    flags: () => Object.fromEntries([...stored.keys()].map((id) => [id, true])),
    set: (id, value) => serial(async () => {
      if (!isProviderId(id)) return { ok: false, message: 'Unknown provider.' };
      if (value === null || value === '') {
        if (stored.has(id)) {
          const next = new Map(stored);
          next.delete(id);
          persist(next);
        }
        stored.delete(id);
        plain.delete(id);
        problems.delete(id);
        return { ok: true, message: 'Key removed.' };
      }
      if (!(await crypto.available())) {
        return { ok: false, message: 'The key was not saved: this computer has no secure key storage available.' };
      }
      const data = (await crypto.encrypt(value)).toString('base64');
      persist(new Map(stored).set(id, data));
      stored.set(id, data);
      plain.set(id, value);
      problems.delete(id);
      return { ok: true, message: 'Key saved.' };
    }),
    /** Replaces any known key in a text that is about to be logged or shown. */
    redact(text) {
      let out = String(text);
      for (const v of plain.values()) for (const part of partsOf(v)) out = out.split(part).join('[key]');
      return out;
    },
  };
}
