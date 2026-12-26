// Small JSON files that survive a crash in the middle of a write.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Write to a temporary file in the same folder, flush, rename over the target. `ready` may still stop it by throwing. */
export function writeFileAtomic(file, data, { mode = 0o600, ready = () => {} } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', mode);
    fs.writeFileSync(fd, data);
    fs.fchmodSync(fd, mode); // the umask does not decide
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    ready();
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

export function writeJson(file, value, options) {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, options);
}

/**
 * { value, missing, backup }. A file that is not a JSON object is moved aside to `<name>.corrupt-<time>.json`, never deleted.
 * A file that cannot be read (permissions, I/O) is left alone and reported in `error`.
 */
export function readJson(file, { now = Date.now } = {}) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return err.code === 'ENOENT' ? { value: null, missing: true } : { value: null, missing: false, error: err };
  }
  try {
    const value = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('not an object');
    return { value, missing: false };
  } catch (error) {
    const backup = path.join(path.dirname(file), `${path.basename(file, '.json')}.corrupt-${now()}.json`);
    try {
      fs.renameSync(file, backup);
    } catch {
      return { value: null, missing: false, error };
    }
    return { value: null, missing: false, error, backup };
  }
}
