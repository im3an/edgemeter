// Follows one append-only log. Reads its end first, then only what was added, and hands over whole lines.
import { open } from 'node:fs/promises';

const FIRST = 128 << 10; // where reading starts, seen from the end
const WIDEST = 8 << 20; // how far back it goes when the end says nothing
const JUMP = 16 << 20; // more than this at once: start again at the end
const LONGEST = 16 << 20; // a longer line is skipped
const HEAD = 1 << 20;
const NL = 10;

export class Tail {
  /** fresh() -> parser { line(record), known } ; what it knows is kept in `parser` */
  constructor(file, fresh, { first = FIRST, widest = WIDEST } = {}) {
    Object.assign(this, { file, fresh, first, widest });
    this.parser = null;
    this.offset = 0; // everything before it has been read; always the start of a line
    this.size = -1;
    this.mtime = 0;
    this.ino = 0;
    this.read = 0; // bytes, for the tests
  }

  /** @returns {Promise<'first'|'more'|null>} what kind of news there was */
  async update(stats) {
    const { size, mtimeMs, ino } = stats;
    if (size === this.size && mtimeMs === this.mtime && ino === this.ino) return null;
    const again = this.parser && (ino !== this.ino || size < this.offset || size - this.offset > JUMP);
    const handle = await open(this.file, 'r');
    try {
      const first = !this.parser || again;
      const lines = first ? await this.end(handle, size) : await this.lines(handle, this.offset, size);
      this.size = size;
      this.mtime = mtimeMs;
      this.ino = ino;
      return first ? 'first' : lines ? 'more' : null;
    } finally {
      await handle.close();
    }
  }

  async end(handle, size) {
    let head = null;
    for (let back = this.first; ; back *= 4) {
      const parser = this.fresh();
      const from = Math.max(0, size - back);
      if (from > 0 && parser.head) {
        head ??= await this.firstLine(handle);
        if (head) parser.head(head);
      }
      this.parser = parser;
      const lines = await this.lines(handle, from, size, from > 0);
      if (from === 0 || parser.known || back >= this.widest) return lines;
    }
  }

  async firstLine(handle) {
    for (let len = 16 << 10; len <= HEAD; len *= 8) {
      const buf = await this.bytes(handle, 0, len);
      const nl = buf.indexOf(NL);
      if (nl >= 0) return parse(buf.subarray(0, nl));
      if (buf.length < len) return null;
    }
    return null;
  }

  async bytes(handle, from, length) {
    const buf = Buffer.allocUnsafe(length);
    let got = 0;
    while (got < length) {
      const { bytesRead } = await handle.read(buf, got, length - got, from + got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    this.read += got;
    return buf.subarray(0, got);
  }

  /** An unfinished last line stays unread until its end has arrived. */
  async lines(handle, from, to, cut = false) {
    const buf = await this.bytes(handle, from, Math.max(0, to - from));
    let at = 0;
    let n = 0;
    if (cut) {
      // Most likely the middle of a line.
      at = buf.indexOf(NL) + 1;
      if (!at) at = buf.length;
    }
    for (;;) {
      const nl = buf.indexOf(NL, at);
      if (nl < 0) break;
      if (nl > at && nl - at <= LONGEST) {
        const rec = parse(buf.subarray(at, nl));
        if (rec) this.parser.line(rec);
        n += 1;
      }
      at = nl + 1;
    }
    this.offset = from + at;
    return n;
  }
}

function parse(buf) {
  try {
    const rec = JSON.parse(buf.toString('utf8'));
    return rec !== null && typeof rec === 'object' && !Array.isArray(rec) ? rec : null;
  } catch {
    return null; // damaged
  }
}
