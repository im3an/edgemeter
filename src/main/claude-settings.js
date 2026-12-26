// Safe changes to Claude Code's own settings file, shared by everything in EdgeMeter that needs an entry in it.
//
//   const was = settings.read();                     // throws a Refusal, worded for the user, if in doubt
//   const text = setPath(was.empty ? '{}\n' : was.text, ['hooks', …], value);   // json-edit.js keeps the rest as written
//   settings.verify(was, text, expectedValue);       // the edit did what was meant and nothing else
//   settings.backUp(was);
//   settings.write(was, text);                       // atomic; refuses if the file changed since it was read
//
// All of it is synchronous. Without an await between read and write no two parts of the app can overwrite each other.

import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './store.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A reason to leave everything as it is, in words for the user. */
export class Refusal extends Error {}

/** Equal as JSON, whatever the order of the keys. */
export function sameContent(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameContent(v, b[i]));
  }
  if (isObj(a) && isObj(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && sameContent(a[k], b[k]));
  }
  return Object.is(a, b);
}

/** env: only CLAUDE_CONFIG_DIR is read. Pass {} for another home than the real one. */
export function createClaudeSettings({ home, env = {}, now = Date.now }) {
  const dir = path.join(home, '.edgemeter');
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  const defaultFile = path.join(configured && path.isAbsolute(configured) ? configured : path.join(home, '.claude'), 'settings.json');
  const nice = (file) => (file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file);

  /** Reads a settings file: { file, target, text, mode, value, empty }. text is null if there is no file, empty if
   *  there is nothing in it. Throws a Refusal. */
  function read(file = defaultFile) {
    const name = nice(file);
    let folder;
    try {
      folder = fs.statSync(path.dirname(file));
    } catch { /* handled next */ }
    if (!folder?.isDirectory()) throw new Refusal(`There is no folder ${nice(path.dirname(file))}. Use Claude Code once on this Mac, then try again.`);
    let link = null;
    try {
      link = fs.lstatSync(file);
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Refusal(`${name} cannot be read.`);
    }
    if (!link) return { file, target: file, text: null, mode: 0o600, value: {}, empty: true };
    let target;
    let stat;
    let bytes;
    try {
      target = fs.realpathSync(file);
      stat = fs.statSync(target);
      if (stat.isFile()) bytes = fs.readFileSync(target);
    } catch (err) {
      throw new Refusal(link.isSymbolicLink() && err.code === 'ENOENT'
        ? `${name} is a link to a file that does not exist.` : `${name} cannot be read.`);
    }
    if (!bytes) throw new Refusal(`${name} is not a file.`);
    const text = bytes.toString('utf8');
    const base = { file, target, text, mode: stat.mode & 0o7777 };
    if (!text.replace(/^\uFEFF/, '').trim()) return { ...base, value: {}, empty: true };
    let value;
    try {
      if (!Buffer.from(text).equals(bytes)) throw new TypeError('not UTF-8');
      value = JSON.parse(text.replace(/^\uFEFF/, ''));
      if (!isObj(value)) throw new TypeError('not an object');
    } catch {
      throw new Refusal(`${name} is not valid JSON, so EdgeMeter left it alone. Comments and commas at the end are not allowed in it either. Correct it, then try again.`);
    }
    return { ...base, value, empty: false };
  }

  function write(was, text) {
    const name = nice(was.file);
    try {
      if (was.text !== null) {
        if (!(was.mode & 0o222)) throw Object.assign(new Error('write-protected'), { code: 'EACCES' });
        fs.accessSync(was.target, fs.constants.W_OK); // a rename would not ask
      }
      writeFileAtomic(was.target, text, {
        mode: was.mode,
        ready() {
          let present = null;
          try {
            present = fs.readFileSync(was.target, 'utf8');
          } catch (err) {
            if (err.code !== 'ENOENT') throw err;
          }
          if (present !== was.text) throw new Refusal(`${name} was changed by somebody else at the same moment. Try again.`);
        },
      });
    } catch (err) {
      if (err instanceof Refusal) throw err;
      throw new Refusal(['EACCES', 'EPERM', 'EROFS'].includes(err.code)
        ? `${name} is write-protected, so EdgeMeter left it alone.` : `${name} could not be written (${err.code ?? 'unknown error'}).`);
    }
  }

  /** ~/.edgemeter, private. */
  function prepareFolder() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch (err) {
      throw new Refusal(`The folder ${nice(dir)} could not be created (${err.code}).`);
    }
  }
  /** Keeps a copy of the file as it was read in ~/.edgemeter. */
  function backUp(was) {
    if (was.text === null) return;
    prepareFolder();
    const stamp = new Date(now()).toISOString().replace(/\.\d+Z$/, '').replace(/\D/g, '-');
    try {
      let file = path.join(dir, `claude-settings.backup-${stamp}.json`);
      for (let n = 2; fs.existsSync(file); n += 1) file = path.join(dir, `claude-settings.backup-${stamp}-${n}.json`);
      writeFileAtomic(file, was.text, { mode: 0o600 }); // settings may contain keys: private, whatever the original is
    } catch (err) {
      throw new Refusal(`A copy of ${nice(was.file)} could not be made (${err.code}), so nothing was changed.`);
    }
  }

  /** Nothing is written unless the new text means exactly what it should. */
  function verify(was, text, expected) {
    let value;
    try {
      value = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch { /* said below */ }
    if (!sameContent(value, expected)) throw new Refusal(`${nice(was.file)} could not be changed safely, so EdgeMeter left it alone.`);
  }

  return { dir, defaultFile, nice, read, write, backUp, verify, prepareFolder };
}
