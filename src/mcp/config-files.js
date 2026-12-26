// What the three readers of configurations share. Everything that goes on to the page passes through here: names, the name of
// a program, a host. Never arguments, variables, headers, paths or queries of addresses, and no text of an error.

import fs from 'node:fs';
import path from 'node:path';
import { Refusal } from '../main/claude-settings.js';
import { writeFileAtomic } from '../main/store.js';

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const MAX = 64 * 1024 * 1024;
const COPIES = 3;                // they can hold keys, so no more than a few

/** The text of an ordinary file; null if there is none; throws if it cannot be read. Never waits for a pipe. */
export function readText(file, max = MAX) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw new Error('unreadable');
  }
  if (!stat.isFile() || stat.size > max) throw new Error('unreadable');
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}
/** A JSON object; {} if there is no file; null if it is not understood. comments: as Gemini CLI allows them. */
export function readJson(file, { comments = false } = {}) {
  try {
    let text = readText(file);
    if (!text?.trim()) return {};
    if (comments) text = text.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[^]*?\*\//g, (m) => (m[0] === '"' ? m : ' '));
    const value = JSON.parse(text);
    return isObj(value) ? value : null;
  } catch {
    return null;
  }
}
export const isFolder = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
export const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
export const own = (o, k) => (isObj(o) && Object.hasOwn(o, k) ? o[k] : undefined);

/** For the eye: no control or hidden characters, not endless. */
export const label = (text) => String(text).replace(/[\p{C}\p{Z}]+/gu, ' ').trim().slice(0, 60) || '?';

/** { kind, target }: the name of the program or the host, null if that cannot be told apart from what is private. */
export function whatIs(entry) {
  const address = [entry?.url, entry?.httpUrl].find((u) => typeof u === 'string');
  if (address !== undefined && typeof entry.command !== 'string') {
    let host = null;
    try {
      ({ host } = new URL(address));
    } catch { /* e.g. "${VARIABLE}" */ }
    return { kind: 'web', target: /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d+)?$/i.test(host ?? '') ? host : null };
  }
  // Some write the whole line into `command`. What follows the first space may be private.
  const program = typeof entry?.command === 'string' ? entry.command.trim().split(/\s/)[0] : '';
  const name = /[=$`'"]/.test(program) ? '' : path.posix.basename(program);
  return { kind: 'local', target: /^[\w.@+-]{1,40}$/.test(name) ? name : null };
}

/** Entries of `mcpServers` and the like -> [[name, entry]] */
export const serversIn = (value) => (isObj(value) ? Object.entries(value).filter(([, v]) => isObj(v)).slice(0, 200) : []);

/** A copy of the file as it was, in ~/.edgemeter; the newest three are kept. */
export function keepCopy({ dir, prepareFolder }, tool, text, now) {
  if (text === null) return;
  prepareFolder();
  const start = `mcp-${tool}.backup-`;
  try {
    const stamp = new Date(now).toISOString().replace(/Z$/, '').replace(/\D/g, '-');
    writeFileAtomic(path.join(dir, `${start}${stamp}`), text, { mode: 0o600 });
    for (const old of fs.readdirSync(dir).filter((f) => f.startsWith(start) && !f.endsWith('.tmp')).sort().slice(0, -COPIES)) fs.rmSync(path.join(dir, old), { force: true });
  } catch (err) {
    throw new Refusal(`A copy of the settings could not be made (${err.code}), so nothing was changed.`);
  }
}
