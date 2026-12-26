// Incremental reader for the append-only usage logs of local tools. Keeps the few numbers it needs per answer,
// remembers how far each file was read, and can store that in the cache folder so a restart does not read
// gigabytes again.
import { mkdir, open, readdir, realpath, rename, stat, unlink } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createYielder, hash53 } from './util.js';

const CHUNK = 1 << 20;
const MAX_LINE = 64 << 20;
const MAX_WHOLE = 128 << 20;
const MARGIN = 2 * 86400000; // keep a little more than the longest period, for time zone changes
export const SLOT = 900000; // 15 minutes: every time zone's hours and days start on such a boundary
const INDEX_VERSION = 1;
const SAVE_EVERY = 300000;
const NL = 10;

/** Collects bytes into lines without ever joining a line that is unreasonably long. */
class LineSplitter {
  constructor(onLine) {
    this.onLine = onLine;
    this.parts = [];
    this.size = 0;
    this.done = 0; // bytes up to and including the last newline
  }

  async push(chunk, pause) {
    let from = 0;
    for (;;) {
      const nl = chunk.indexOf(NL, from);
      if (nl < 0) break;
      const piece = chunk.subarray(from, nl);
      const size = this.size + piece.length;
      if (size > 0 && size <= MAX_LINE) this.onLine(this.parts.length ? Buffer.concat([...this.parts, piece]) : piece);
      this.done += size + 1;
      this.parts = [];
      this.size = 0;
      from = nl + 1;
      const wait = pause();
      if (wait) await wait;
    }
    if (from < chunk.length) {
      this.size += chunk.length - from;
      if (this.size <= MAX_LINE) this.parts.push(Buffer.from(chunk.subarray(from)));
      else this.parts = [];
    }
  }
}

const packRec = (r) => [r.key, r.ts, r.model, r.input, r.output, r.cacheRead, r.write5m, r.write1h, r.searches, r.prompt,
  (r.fast ? 1 : 0) + (r.us ? 2 : 0)];
const unpackRec = (a) => ({
  key: a[0], ts: a[1], model: a[2], input: a[3], output: a[4], cacheRead: a[5], write5m: a[6], write1h: a[7], searches: a[8],
  prompt: a[9], fast: (a[10] & 1) === 1, us: (a[10] & 2) === 2,
});

/** One tool's log folders. */
export class LogSource {
  constructor({ parser, roots, log = () => {} }) {
    this.parser = parser;
    this.roots = roots;
    this.log = log;
    this.files = new Map(); // key -> { path, size, mtime, ino, offset, tail, st, recs }
    this.buckets = [];
    this.dirty = true;
    this.found = false; // any of the folders exists
    this.unreadable = 0; // files and folders the last scan could not read
    this.failures = 0; // the same, counting in the present scan
    this.stats = { read: 0, bytes: 0 };
  }

  keyOf(file) {
    return this.parser.fileKey ? this.parser.fileKey(file) : file;
  }

  async list(since) {
    const { parser } = this;
    const files = [];
    const seen = new Set();
    let found = false;
    const pending = [];
    for (const root of this.roots) {
      let real;
      try {
        real = await realpath(root);
        if (!(await stat(real)).isDirectory()) continue;
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') this.fail(err);
        continue;
      }
      found = true;
      if (!seen.has(real)) {
        seen.add(real);
        pending.push([real, 0]);
      }
    }
    const names = [];
    while (pending.length) {
      const batch = pending.splice(0, 16);
      await Promise.all(batch.map(async ([dir, depth]) => {
        let entries;
        try {
          entries = await readdir(dir, { withFileTypes: true });
        } catch (err) {
          if (err.code !== 'ENOENT') this.fail(err);
          return;
        }
        for (const e of entries) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            if (depth < 10) pending.push([full, depth + 1]);
          } else if (parser.exts.some((x) => e.name.endsWith(x)) && (!parser.accept || parser.accept(full))) {
            names.push(full);
          }
        }
      }));
    }
    for (let i = 0; i < names.length; i += 32) {
      await Promise.all(names.slice(i, i + 32).map(async (file) => {
        try {
          const s = await stat(file);
          if (s.isFile() && s.mtimeMs >= since) files.push({ path: file, size: s.size, mtime: s.mtimeMs, ino: s.ino });
        } catch { /* gone or unreadable: noticed when it matters */ }
      }));
    }
    this.found = found;
    // Oldest first, so that the newest copy of anything duplicated is read last.
    return files.sort((a, b) => a.mtime - b.mtime || (a.path < b.path ? -1 : 1));
  }

  fail(err) {
    this.failures += 1;
    const text = `${this.parser.kind}: a log file or folder cannot be read (${err.code || err.message})`;
    if (text !== this.lastProblem) this.log(text);
    this.lastProblem = text;
  }

  /** Reads what was added since the last call. @returns {Promise<boolean>} whether anything changed */
  async scan(windowStart, pause = createYielder()) {
    const since = windowStart - MARGIN;
    this.failures = 0;
    const files = await this.list(since);
    const byKey = new Map();
    for (const f of files) {
      const key = this.keyOf(f.path);
      const other = byKey.get(key);
      // While a rollout is being compressed or moved both copies exist for a moment: the plain one counts.
      if (!other || (other.path.endsWith('.zst') && !f.path.endsWith('.zst'))) byKey.set(key, f);
    }
    let changed = false;
    if (this.prunedFor !== since) {
      this.prunedFor = since;
      for (const f of this.files.values()) for (const r of f.recs.values()) if (r.ts < since) f.recs.delete(r.key);
    }
    for (const [key, f] of byKey) {
      const old = this.files.get(key);
      if (old && old.path === f.path && old.size === f.size && old.mtime === f.mtime && old.ino === f.ino) continue;
      try {
        if (await this.readFile(key, f, old, since, pause)) changed = true;
      } catch (err) {
        this.fail(err);
      }
      const wait = pause();
      if (wait) await wait;
    }
    for (const [key, f] of this.files) {
      if (byKey.has(key)) continue;
      // A deleted or outdated file: what was used stays used until it leaves the window.
      if (!f.recs.size && !(f.st.limits && Object.keys(f.st.limits).length && f.mtime >= since)) {
        this.files.delete(key);
        changed = true;
      }
    }
    // Published at the end: a snapshot may be built while a scan is running.
    this.unreadable = this.failures;
    if (changed) {
      this.dirty = true;
      this.unsaved = true;
    }
    return changed;
  }

  async readFile(key, f, old, since, pause) {
    const { parser } = this;
    const packed = f.path.endsWith('.zst');
    const whole = parser.whole?.(f.path);
    let entry = null;
    const handle = packed ? null : await open(f.path, 'r');
    try {
      if (!packed && !whole && old && !old.packed && old.offset <= f.size && (old.path !== f.path || old.ino === f.ino)
        && await this.sameTail(handle, old)) {
        // The state is copied: if reading fails half way, the old one is still right.
        entry = { ...old, ...f, st: structuredClone(old.st) };
      }
      const fresh = !entry;
      entry ||= { ...f, offset: 0, tail: '', st: parser.init(), recs: new Map(), packed };
      const { recs } = entry;
      let touched = fresh && Boolean(old?.recs.size);
      const emit = (r) => {
        if (r.ts < since) return;
        recs.set(r.key, r);
        touched = true;
      };
      const onLine = (buf) => {
        if (!parser.want(buf, entry.st)) return;
        let rec;
        try {
          rec = JSON.parse(buf.toString('utf8'));
        } catch {
          return; // damaged line
        }
        const seen = entry.st.last;
        parser.line(rec, entry.st, emit, key);
        if (entry.st.last !== seen) touched = true;
      };
      this.stats.read += 1;
      if (whole) {
        if (f.size > MAX_WHOLE) throw new Error('file too large');
        const text = await handle.readFile();
        this.stats.bytes += text.length;
        let data;
        try {
          data = JSON.parse(text.toString('utf8'));
        } catch {
          // Caught while being rewritten: keep what we knew, the file will change again.
          this.files.set(key, { ...(old || entry), ...f });
          return false;
        }
        parser.line(data, entry.st, emit, key);
        entry.offset = text.length;
      } else if (packed) {
        if (typeof zlib.createZstdDecompress !== 'function') return false;
        const lines = new LineSplitter(onLine);
        const input = createReadStream(f.path);
        const unzip = zlib.createZstdDecompress();
        input.on('error', (err) => unzip.destroy(err));
        input.pipe(unzip);
        for await (const chunk of unzip) {
          this.stats.bytes += chunk.length;
          await lines.push(chunk, pause);
        }
      } else {
        const lines = new LineSplitter(onLine);
        const buf = Buffer.allocUnsafe(Math.max(1, Math.min(CHUNK, f.size - entry.offset)));
        let pos = entry.offset;
        while (pos < f.size) {
          const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, f.size - pos), pos);
          if (!bytesRead) break;
          pos += bytesRead;
          this.stats.bytes += bytesRead;
          await lines.push(buf.subarray(0, bytesRead), pause);
        }
        // An unfinished last line is read again when its rest has arrived.
        entry.offset += lines.done;
        entry.tail = await this.readTail(handle, entry.offset);
      }
      this.files.set(key, entry);
      return touched;
    } finally {
      await handle?.close();
    }
  }

  async readTail(handle, offset) {
    const len = Math.min(64, offset);
    if (!len) return '';
    const buf = Buffer.alloc(len);
    await handle.read(buf, 0, len, offset - len);
    return buf.toString('base64');
  }

  /** The bytes before our offset are still the ones we read: the file was appended to, not rewritten. */
  async sameTail(handle, old) {
    return old.tail === await this.readTail(handle, old.offset);
  }

  /** Dedupes across files and sums into 15-minute slots. Published in one step, so readers never see a half. */
  async aggregate(prices, pause = createYielder()) {
    if (!this.dirty && this.priceVersion === prices.version()) return;
    this.dirty = false;
    const version = prices.version();
    const best = new Map();
    let n = 0;
    for (const f of this.files.values()) {
      for (const r of f.recs.values()) {
        const b = best.get(r.key);
        // Copies in other files may be older, unfinished states of the same answer.
        if (!b || r.output > b.output || (r.output === b.output && r.ts < b.ts)) best.set(r.key, r);
        if ((n += 1) % 5000 === 0) {
          const wait = pause();
          if (wait) await wait;
        }
      }
    }
    const buckets = new Map();
    for (const r of best.values()) {
      const { id, price } = prices.resolve(r.model);
      const above = r.prompt > prices.threshold(price);
      const slot = Math.floor(r.ts / SLOT) * SLOT;
      const key = `${slot}|${id}|${above ? 1 : 0}${r.fast ? 1 : 0}${r.us ? 1 : 0}`;
      let b = buckets.get(key);
      if (!b) {
        b = { t: slot, model: id, above, fast: r.fast, us: r.us, input: 0, output: 0, cacheRead: 0, write5m: 0, write1h: 0, searches: 0 };
        buckets.set(key, b);
      }
      b.input += r.input;
      b.output += r.output;
      b.cacheRead += r.cacheRead;
      b.write5m += r.write5m;
      b.write1h += r.write1h;
      b.searches += r.searches;
      if ((n += 1) % 5000 === 0) {
        const wait = pause();
        if (wait) await wait;
      }
    }
    this.buckets = [...buckets.values()].sort((a, b) => a.t - b.t);
    this.priceVersion = version;
  }

  windows(now) {
    return this.parser.windows ? this.parser.windows([...this.files.values()].map((f) => f.st), now) : [];
  }

  // --- cache ---------------------------------------------------------------------------------------------------

  indexFile(cacheDir) {
    return path.join(cacheDir, `usage-${this.parser.kind}.jsonl`);
  }

  async load(cacheDir) {
    const file = this.indexFile(cacheDir);
    const loaded = new Map();
    let handle;
    try {
      handle = await open(file, 'r');
      let head = true;
      for await (const line of handle.readLines()) {
        const v = JSON.parse(line);
        if (head) {
          if (v.version !== INDEX_VERSION || v.id !== this.indexId()) return;
          head = false;
          continue;
        }
        const recs = new Map();
        for (const a of v.recs) recs.set(a[0], unpackRec(a));
        loaded.set(v.key, { ...v.f, recs });
      }
    } catch {
      return; // none yet, or damaged: read the logs from the start
    } finally {
      await handle?.close().catch(() => {});
    }
    this.files = loaded;
    this.dirty = true;
  }

  indexId() {
    return hash53(this.roots.join('\n'));
  }

  async save(cacheDir, now, pause = createYielder()) {
    if (!this.unsaved || (this.savedAt && Math.abs(now - this.savedAt) < SAVE_EVERY)) return;
    this.savedAt = now;
    this.unsaved = false;
    const file = this.indexFile(cacheDir);
    const tmp = `${file}.${process.pid}.tmp`;
    let out;
    try {
      await mkdir(cacheDir, { recursive: true });
      out = await open(tmp, 'w', 0o600);
      let text = `${JSON.stringify({ version: INDEX_VERSION, id: this.indexId() })}\n`;
      for (const [key, { recs, ...f }] of [...this.files]) {
        text += `${JSON.stringify({ key, f, recs: [...recs.values()].map(packRec) })}\n`;
        if (text.length > CHUNK) {
          await out.write(text);
          text = '';
        }
        const wait = pause();
        if (wait) await wait;
      }
      await out.write(text);
      await out.close();
      out = null;
      await rename(tmp, file);
    } catch (err) {
      await out?.close().catch(() => {});
      await unlink(tmp).catch(() => {});
      this.log(`${this.parser.kind}: could not save the cache (${err.code || err.message})`);
    }
  }
}
