// Knows the log files of one tool without reading them: a full look once in a while, a quick one in between that only
// asks for folders and files that were in use lately, and hints from fs.watch.
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

const DAY = 86400000;
const LATELY = 40; // files a quick look asks for

export class Finder {
  /**
   * Both get the parts of the path below the root. accept: anything true for a log file; enter: is the folder worth a look.
   * quickDepth: folders up to here are always asked for.
   */
  constructor({ roots, accept, enter, quickDepth }) {
    Object.assign(this, { roots, accept, enter, quickDepth });
    this.real = new Map(); // root as given -> real path
    this.dirs = new Map(); // dir -> { mtime, depth, root }
    this.files = new Map(); // file -> { root, mtime, hit }
  }

  async mapped(list, fn) {
    for (let i = 0; i < list.length; i += 32) await Promise.all(list.slice(i, i + 32).map(fn));
  }

  /** @returns {Promise<Map<string, import('fs').Stats>>} files that are new or changed */
  async look(now, full) {
    const changed = new Map();
    for (const root of this.roots) {
      try {
        const real = await realpath(root);
        this.real.set(root, real);
        if (!this.dirs.has(real)) this.dirs.set(real, { mtime: -1, depth: 0, root: real });
      } catch {
        this.real.delete(root);
      }
    }
    let ask = [...this.dirs].filter(([, d]) => full || d.depth <= this.quickDepth || now - d.mtime < 2 * DAY).map(([dir]) => dir);
    const fresh = new Set();
    while (ask.length) {
      const next = [];
      await this.mapped(ask, async (dir) => {
        const d = this.dirs.get(dir);
        try {
          const s = await stat(dir);
          if (s.mtimeMs === d.mtime) return;
          for (const e of await readdir(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
              if (!this.dirs.has(full) && this.enter(path.relative(d.root, full).split(path.sep))) {
                this.dirs.set(full, { mtime: -1, depth: d.depth + 1, root: d.root });
                next.push(full);
              }
            } else if (e.isFile() && !this.files.has(full) && this.add(full, d.root)) fresh.add(full);
          }
          d.mtime = s.mtimeMs; // from before the listing: what came in between is found the next time
        } catch {
          this.dirs.delete(dir);
        }
      });
      ask = next;
    }
    const files = full ? [...this.files.keys()] : [...new Set([...fresh, ...this.recent(LATELY)])];
    await this.mapped(files, (file) => this.check(file, changed));
    return changed;
  }

  add(file, root) {
    const hit = this.accept(path.relative(root, file).split(path.sep));
    if (hit) this.files.set(file, { root, mtime: -1, size: -1, hit });
    return Boolean(hit);
  }

  recent(n) {
    return [...this.files].sort((a, b) => b[1].mtime - a[1].mtime).slice(0, n).map(([file]) => file);
  }

  /** Asks for one file. Tells about it in `changed` if there is news. */
  async check(file, changed) {
    let f = this.files.get(file);
    try {
      const s = await stat(file);
      if (!f) {
        const root = [...this.real.values()].find((r) => file.startsWith(r + path.sep));
        if (!root || !s.isFile() || !this.add(file, root)) return;
        f = this.files.get(file);
      }
      if (s.mtimeMs === f.mtime && s.size === f.size) return;
      f.mtime = s.mtimeMs;
      f.size = s.size;
      changed.set(file, s);
    } catch {
      if (f) {
        this.files.delete(file);
        changed.set(file, null); // gone
      }
    }
  }
}
