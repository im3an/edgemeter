// Claude Code keeps one small file per running process: ~/.claude/sessions/<pid>.json. It is what `claude agents --json`
// prints (documented: status busy | waiting | idle, waitingFor), so it knows more than the log: that a permission
// prompt is open, that the user pressed Esc. The file itself is not documented; without it, or if it says something
// unknown, the log has to do. Measured with 2.1.358: gone after a normal exit, left behind as "busy" by a crash.
// The .key files next to it are never opened.
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { isObj, toMs } from '../data/util.js';

export class Register {
  constructor(dirs, { alive, startedAt, platform = process.platform }) {
    Object.assign(this, { dirs, alive, startedAt, platform });
    this.files = new Map(); // path -> { stamp, entry }
    this.sessions = new Map(); // session id -> entry
  }

  /** Reads what changed; costs a listing and a stat per running session. */
  async update() {
    const seen = new Set();
    for (const dir of this.dirs) {
      let names;
      try {
        names = await readdir(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!/^\d+\.json$/.test(name)) continue;
        const file = path.join(dir, name);
        try {
          const s = await stat(file);
          seen.add(file);
          const old = this.files.get(file);
          const stamp = `${s.mtimeMs}|${s.size}|${s.ino}`;
          if (old?.stamp === stamp || s.size > 1 << 20) continue;
          const entry = await this.parse(file, old?.entry);
          if (entry) this.files.set(file, { stamp, entry });
        } catch { /* gone, or caught half written: next time */ }
      }
    }
    for (const file of this.files.keys()) if (!seen.has(file)) this.files.delete(file);
    this.sessions.clear();
    for (const { entry } of this.files.values()) {
      if (entry.stale || (!entry.foreign && !this.alive(entry.pid))) continue;
      const other = this.sessions.get(entry.id);
      if (!other || entry.at > other.at) this.sessions.set(entry.id, entry);
    }
  }

  async parse(file, old) {
    const v = JSON.parse(await readFile(file, 'utf8'));
    if (!isObj(v) || typeof v.sessionId !== 'string') return null;
    const pid = Number(path.basename(file, '.json'));
    // Written inside a container that shares the folder: its process numbers mean nothing here.
    const foreign = this.platform !== 'linux' && typeof v.pidDomain === 'string' && v.pidDomain.startsWith('linux:');
    const begun = toMs(v.startedAt);
    let stale = old?.begun === begun ? old.stale : false;
    if (!old && !foreign && begun !== null) {
      // After a crash the number may belong to another program, which then started later than this file says.
      const real = await this.startedAt(pid);
      stale = real !== null && real > begun + 60000;
    }
    return {
      pid, foreign, begun, stale, id: v.sessionId, cwd: typeof v.cwd === 'string' ? v.cwd : '',
      status: ['busy', 'waiting', 'idle'].includes(v.status) ? v.status : null,
      at: toMs(v.statusUpdatedAt) ?? toMs(v.updatedAt) ?? begun ?? 0,
      waitingFor: typeof v.waitingFor === 'string' ? v.waitingFor : '',
    };
  }
}
