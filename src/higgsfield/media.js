// Fetches finished results into a folder of our own, so that there is a real file to drag, open or copy.
//
// <dir>/files   the newest results (0600), at most 1 GB together
// <dir>/thumbs  small pictures of them, the only thing a page gets to see, under a random name per run
// <dir>/drag    a copy per drag: Finder may move what it is given instead of copying it
// Nothing outside these three folders is ever deleted.

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';
import { checkResolved, publicUrl } from './address.js';
import { Problem } from './http.js';
import { LIMITS, cleanName, isCleanName, pixels, sniff } from './files.js';

const GB = 1024 ** 3;
const FOLDERS = ['files', 'thumbs', 'drag'];
const HOPS = 5;
const TRIES = 4;
const THUMB = { width: 512, height: 512 };
const MAX_PIXELS = 80e6;
/** A file that was handed out may still be read by the app it went to. */
const IN_USE = 60 * 60_000;
const random = () => crypto.randomBytes(18).toString('base64url');
export const TEXTS = {
  large: 'The file is too large to keep here. Open it on Higgsfield.',
  unknown: 'This kind of file cannot be kept here. Open it on Higgsfield.',
  failed: 'The file could not be downloaded. Open it on Higgsfield.',
  full: 'There is too little space on this Mac to keep the file.',
  evicted: 'Removed from this Mac to save space. Open it on Higgsfield.',
};

export function createMedia({ dir, fetch, nativeImage, now, log, onChange, lookup = dns.lookup, cap = GB, limits = LIMITS, spare = GB, parallel = 2, retry = 20_000 }) {
  const entries = new Map(); // id -> { id, name, ext, bytes, thumb, token, used, problem, tries, next, job }
  let wanted = []; // [{ id, url, type, fileName }], newest first
  let round = new AbortController();
  let running = 0;
  const parts = new Set(); // names of unfinished files
  const at = (folder, name) => path.join(dir, folder, name);

  function prepare() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const folder of [dir, ...FOLDERS.map((f) => path.join(dir, f))]) {
      if (folder !== dir) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (!fs.lstatSync(folder).isDirectory()) throw new Error('not a folder');
      fs.chmodSync(folder, 0o700);
    }
  }
  /** Size of a regular file, or null. A link is never followed. */
  function sizeOf(file) {
    try {
      const stat = fs.lstatSync(file);
      return stat.isFile() ? stat.size : null;
    } catch {
      return null;
    }
  }
  const remove = (folder, name) => name && fs.rmSync(at(folder, name), { force: true, recursive: folder === 'drag' });
  const isInUse = (e) => e.used !== null && Math.abs(now() - e.used) < IN_USE;
  const setThumb = (e, name) => {
    e.thumb = name;
    e.token = name && random();
  };
  function forget(e) {
    e.job?.abort();
    remove('files', e.name);
    remove('thumbs', e.thumb);
    entries.delete(e.id);
  }

  function freeName(name) {
    const taken = new Set([...entries.values()].map((e) => e.name?.toLowerCase()));
    const { name: base, ext } = path.parse(name);
    let candidate = name;
    for (let n = 2; taken.has(candidate.toLowerCase()) || fs.existsSync(at('files', candidate)); n += 1) candidate = `${base} ${n}${ext}`;
    return candidate;
  }

  /** GET with every hop checked. Never carries the sign-in. */
  async function follow(address, signal, read) {
    let url = publicUrl(address);
    for (let hop = 0; hop <= HOPS; hop += 1) {
      if (!url) throw new Problem(TEXTS.failed, 'refused', { why: 'address not allowed' });
      try {
        await checkResolved(url.hostname, lookup);
      } catch {
        throw new Problem(TEXTS.failed, 'refused', { why: 'address in the local network' });
      }
      const limit = AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]);
      const response = await fetch(url.href, { redirect: 'manual', signal: limit, headers: { accept: '*/*' } });
      if (response.status < 300 || response.status >= 400) return read(response);
      response.body?.cancel().catch(() => {});
      const to = response.headers.get('location');
      url = to && publicUrl(to, url);
    }
    throw new Problem(TEXTS.failed, 'refused', { why: 'too many redirects' });
  }

  async function save(response, tmp) {
    if (response.status !== 200 || !response.body) throw new Error(`status ${response.status}`);
    const file = await fs.promises.open(tmp, 'wx', 0o600);
    try {
      let head = Buffer.alloc(0);
      let found = null;
      let size = 0;
      const recognise = () => {
        found = sniff(head);
        if (!found) throw new Problem(TEXTS.unknown, 'refused');
        if (Number(response.headers.get('content-length')) > limits[found.kind]) throw new Problem(TEXTS.large, 'refused');
      };
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (!found) {
          head = Buffer.concat([head, chunk]);
          if (head.length >= 4096) recognise();
        }
        if (found && size > limits[found.kind]) throw new Problem(TEXTS.large, 'refused');
        await file.writeFile(chunk);
      }
      if (!found) recognise();
      if (size > limits[found.kind]) throw new Problem(TEXTS.large, 'refused');
      const length = Number(response.headers.get('content-length'));
      if (length && size < length && !response.headers.get('content-encoding')) throw new Error('ended early');
      return { ...found, size };
    } finally {
      await file.close();
    }
  }

  async function picture(file, { kind, ext }) {
    if (kind === 'audio' || !nativeImage) return null;
    let image = null;
    if (nativeImage.createThumbnailFromPath) {
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(resolve, 15_000, null); });
      try {
        image = await Promise.race([nativeImage.createThumbnailFromPath(file, THUMB), late]);
      } catch { /* the system has no picture for it */ } finally {
        clearTimeout(timer);
      }
    }
    if ((!image || image.isEmpty()) && (ext === 'png' || ext === 'jpg')) {
      // Decoded in this process, so not without a look at how large it gets.
      const data = await fs.promises.readFile(file);
      const [width, height] = pixels(data, ext) ?? [Infinity, Infinity];
      if (width * height > MAX_PIXELS || !width || !height) return null;
      image = nativeImage.createFromPath(file);
      if (!image.isEmpty()) image = image.resize(width > height ? { width: Math.min(width, THUMB.width) } : { height: Math.min(height, THUMB.height) });
    }
    return image && !image.isEmpty() ? image.toPNG() : null;
  }

  async function download(item, e, signal) {
    const part = `.${random()}.part`;
    const tmp = at('files', part);
    parts.add(part);
    try {
      prepare();
      const { bavail, bsize } = await fs.promises.statfs(dir);
      if (bavail * bsize < spare) throw new Problem(TEXTS.full, 'refused');
      const got = await follow(item.url, signal, (response) => save(response, tmp));
      signal.throwIfAborted();
      const name = freeName(cleanName(item.fileName, got.ext, `higgsfield ${got.kind}`));
      fs.renameSync(tmp, at('files', name));
      Object.assign(e, { name, ext: got.ext, bytes: got.size, problem: null, tries: 0 });
      let thumb = null;
      try {
        const png = await picture(at('files', name), got);
        signal.throwIfAborted();
        if (png?.length) {
          thumb = `${random()}.png`;
          fs.writeFileSync(at('thumbs', thumb), png, { mode: 0o600, flag: 'wx' });
        }
      } catch (err) {
        if (signal.aborted) throw err;
        thumb = null;
        log('higgsfield: no small picture for a result');
      }
      remove('thumbs', e.thumb);
      setThumb(e, thumb);
      e.done = true;
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      if (signal.aborted) return;
      e.tries += 1;
      const final = err instanceof Problem && err.kind === 'refused' && err.message !== TEXTS.full;
      if (final) e.tries = TRIES;
      e.next = performance.now() + retry * 2 ** e.tries;
      if (err instanceof Problem) e.problem = err.message;
      else if (e.tries >= TRIES) e.problem = TEXTS.failed;
      log(`higgsfield: a result was not downloaded (${err.why ?? (err instanceof Problem ? 'refused' : err.code ?? 'connection')})`);
    } finally {
      parts.delete(part);
    }
  }

  function trim() {
    const rank = new Map(wanted.map(({ id }, i) => [id, i]));
    const kept = [...entries.values()].filter((e) => e.done && e.name).sort((a, b) => (rank.get(b.id) ?? Infinity) - (rank.get(a.id) ?? Infinity));
    let total = kept.reduce((sum, e) => sum + e.bytes, 0);
    for (const e of kept) {
      if (total <= cap) break;
      if (isInUse(e)) continue;
      total -= e.bytes;
      remove('files', e.name);
      Object.assign(e, { name: null, evicted: true, problem: TEXTS.evicted });
    }
  }

  /** Older than what fits: not fetched only to be thrown away again. */
  function isBeyondCap(item) {
    let total = 0;
    for (const { id } of wanted) {
      const e = entries.get(id);
      if (id === item.id) return total >= cap;
      if (e.evicted) return true;
      total += e.bytes;
    }
    return false;
  }

  function next() {
    while (running < parallel) {
      const item = wanted.find(({ id, url }) => {
        const e = entries.get(id);
        return url && !e.job && !e.done && e.tries < TRIES && !(performance.now() < e.next);
      });
      if (!item) return;
      const e = entries.get(item.id);
      if (isBeyondCap(item)) {
        Object.assign(e, { done: true, evicted: true, problem: TEXTS.evicted });
        continue;
      }
      const job = new AbortController();
      const signal = AbortSignal.any([job.signal, round.signal]);
      e.job = job;
      running += 1;
      download(item, e, signal).finally(() => {
        running -= 1;
        e.job = null;
        // Not wanted any more while it was on its way; the name may belong to another one by now.
        if (entries.get(e.id) !== e) {
          if (![...entries.values()].some(({ name }) => name === e.name)) remove('files', e.name);
        } else if (!signal.aborted) trim();
        onChange();
        next();
      });
    }
  }

  function sweep({ all = false } = {}) {
    const known = { files: new Set(), thumbs: new Set() };
    for (const e of entries.values()) {
      known.files.add(e.name);
      known.thumbs.add(e.thumb);
    }
    for (const folder of FOLDERS) {
      let names;
      try {
        if (!fs.lstatSync(path.join(dir, folder)).isDirectory()) continue;
        names = fs.readdirSync(path.join(dir, folder));
      } catch {
        continue;
      }
      for (const name of names) {
        if (!all && (known[folder]?.has(name) || parts.has(name))) continue;
        if (!all && folder === 'drag') {
          const stat = fs.statSync(at(folder, name), { throwIfNoEntry: false });
          if (stat && Math.abs(now() - stat.mtimeMs) < IN_USE) continue;
        }
        remove(folder, name);
      }
    }
  }

  return {
    /** Files of the last run. saved: what saved() returned then; checked, because it comes from the disk. */
    open(saved) {
      for (const raw of Array.isArray(saved) ? saved : []) {
        if (typeof raw?.id !== 'string' || entries.has(raw.id)) continue;
        const name = isCleanName(raw.name) ? raw.name : null;
        const bytes = name && sizeOf(at('files', name));
        const evicted = raw.evicted === true;
        if (!bytes && !evicted) continue;
        const thumb = typeof raw.thumb === 'string' && /^[\w-]{8,40}\.png$/.test(raw.thumb) && sizeOf(at('thumbs', raw.thumb)) ? raw.thumb : null;
        const e = { id: raw.id, name: bytes ? name : null, bytes: bytes || 0, used: Number.isFinite(raw.used) ? raw.used : null, problem: evicted ? TEXTS.evicted : null, evicted, done: true, tries: 0, next: 0, job: null };
        setThumb(e, thumb);
        entries.set(raw.id, e);
      }
      sweep();
    },
    saved: () => [...entries.values()].filter((e) => e.done).map(({ id, name, thumb, used, evicted }) => ({ id, name, thumb, used, ...(evicted && { evicted }) })),
    /** The results to have here, newest first. What is not among them goes, unless it is in use. */
    want(items) {
      wanted = items;
      const ids = new Set(items.map(({ id }) => id));
      for (const e of entries.values()) if (!ids.has(e.id) && !isInUse(e)) forget(e);
      for (const { id } of items) {
        const e = entries.get(id);
        if (!e) entries.set(id, { id, name: null, bytes: 0, used: null, problem: null, evicted: false, done: false, tries: 0, next: 0, job: null, thumb: null, token: null });
        // Moved or deleted by the user or by the app it was given to.
        else if (e.name && sizeOf(at('files', e.name)) === null) Object.assign(e, { name: null, done: false, bytes: 0 });
      }
      sweep();
      next();
    },
    info(id) {
      const e = entries.get(id);
      return { ready: Boolean(e?.done && e.name), bytes: e?.bytes ?? 0, thumb: e?.token ?? null, message: e?.problem ?? '' };
    },
    /** copy: a copy of its own for a drag, or null. */
    file(id, { copy = false } = {}) {
      const e = entries.get(id);
      const file = e?.done && e.name ? at('files', e.name) : null;
      if (!file || sizeOf(file) === null) return null;
      e.used = now();
      if (!copy) return file;
      const folder = at('drag', random());
      try {
        prepare();
        fs.mkdirSync(folder, { mode: 0o700 });
        fs.copyFileSync(file, path.join(folder, e.name), fs.constants.COPYFILE_FICLONE); // on APFS: at once, without space
        return path.join(folder, e.name);
      } catch {
        fs.rmSync(folder, { recursive: true, force: true });
        return null; // no drag: Finder might move the only file away
      }
    },
    thumb(id) {
      const e = entries.get(id);
      return e?.thumb && sizeOf(at('thumbs', e.thumb)) !== null ? at('thumbs', e.thumb) : null;
    },
    byToken(token) {
      if (typeof token !== 'string') return null;
      for (const e of entries.values()) if (e.token && e.token === token) return sizeOf(at('thumbs', e.thumb)) === null ? null : { file: at('thumbs', e.thumb), type: 'image/png' };
      return null;
    },
    /** Everything goes, and whatever is on its way does not arrive. */
    wipe() {
      round.abort();
      round = new AbortController();
      wanted = [];
      entries.clear();
      sweep({ all: true });
      for (const folder of FOLDERS) fs.rmdir(path.join(dir, folder), () => {});
    },
    /** Ends the transfers. The next want() starts them again. */
    stop() {
      round.abort();
      round = new AbortController();
      wanted = [];
    },
  };
}
