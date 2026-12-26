// Updates without an Apple certificate: looks at the releases on GitHub once a day, and on a click downloads the zip for this
// Mac, checks it and lets the install script inside do what it does for people. Nothing is installed without that click.
//
// What is checked: the address, the SHA-256 that GitHub states for the file, the bundle id, the version, and that the
// signature is whole. A file the app downloads itself gets no download mark, so macOS does not block the new version.

import { spawn as nodeSpawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const REPO = 'im3an/edgemeter';
const LIST = `https://api.github.com/repos/${REPO}/releases?per_page=20`;
export const PAGE = `https://github.com/${REPO}/releases`;
const MOST = 400 * 1024 * 1024;
const EVERY = 24 * 60 * 60_000;
const VERSION = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:-([0-9a-z]+(?:\.[0-9a-z]+)*))?$/i;

/** < 0: a is older than b. 1.9.0-beta.2 < 1.9.0-beta.10 < 1.9.0 < 1.9.1. null: one of them is no version. */
export function compareVersions(a, b) {
  const [x, y] = [VERSION.exec(a), VERSION.exec(b)];
  if (!x || !y) return null;
  for (const i of [1, 2, 3]) if (x[i] !== y[i]) return x[i] - y[i];
  if (!x[4] || !y[4]) return (x[4] ? 0 : 1) - (y[4] ? 0 : 1);
  const [p, q] = [x[4].split('.'), y[4].split('.')];
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === q[i]) continue;
    if (p[i] === undefined || q[i] === undefined) return p[i] === undefined ? -1 : 1;
    const numbers = [p[i], q[i]].map((s) => (/^\d+$/.test(s) ? Number(s) : null));
    if (numbers[0] !== null && numbers[1] !== null) return numbers[0] - numbers[1];
    if ((numbers[0] === null) !== (numbers[1] === null)) return numbers[0] === null ? 1 : -1;
    return p[i] < q[i] ? -1 : 1;
  }
  return 0;
}

/** The newest release that is newer than `version` and has a file for this Mac, or null. Betas are offered only to betas. */
export function pickUpdate(releases, { version, arch }) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const name = typeof r?.tag_name === 'string' ? r.tag_name.replace(/^v/, '') : '';
    if (r?.draft || !(compareVersions(name, best?.version ?? version) > 0)) continue;
    if ((r.prerelease || name.includes('-')) && !version.includes('-')) continue;
    const file = `EdgeMeter-${name}-${arch}.zip`;
    const asset = (r.assets ?? []).find((a) => a?.name === file);
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? '')?.[1];
    const url = `${PAGE}/download/v${name}/${file}`;
    if (!sha256 || asset.browser_download_url !== url || !(asset.size > 0 && asset.size <= MOST)) continue;
    best = { version: name, url, sha256, size: asset.size, page: `${PAGE}/tag/v${name}` };
  }
  return best;
}

/** Where this copy of the app lies, if it can be replaced there. exe: …/EdgeMeter.app/Contents/MacOS/EdgeMeter */
export function placeOf(exe) {
  const app = path.resolve(exe, '../../..');
  if (path.basename(app) !== 'EdgeMeter.app' || /\/AppTranslocation\/|^\/Volumes\//.test(app)) return null;
  try {
    fs.accessSync(path.dirname(app), fs.constants.W_OK);
    return app;
  } catch {
    return null;
  }
}

/**
 * run: (command, args) -> { code, stdout }. app: from placeOf(), null: the download page is offered instead.
 * state(): { state: 'none'|'available'|'loading'|'installing'|'failed', version, page, percent, message, self }
 */
export function createUpdates({ version, arch, dir, app, fetch, run, onChange = () => {}, onFound = () => {}, log = () => {}, spawn = nodeSpawn, now = Date.now, installMs = 60_000 }) {
  let found = null;
  let phase = 'none';
  let percent = 0;
  let message = '';
  let looked = -Infinity;
  let on = false;
  let timer = null;

  const set = (next, more = {}) => {
    phase = next;
    percent = more.percent ?? 0;
    message = more.message ?? '';
    onChange();
  };
  // Remembers over the restart which version was tried. If it runs now, everything can go; if not, it is not tried a second time.
  const note = path.join(dir, 'tried');
  const tried = readNote();
  function readNote() {
    try {
      const v = fs.readFileSync(note, 'utf8');
      if (v === version) fs.rmSync(dir, { recursive: true, force: true });
      return v;
    } catch {
      return null;
    }
  }
  const self = () => Boolean(app) && tried !== found.version;
  const state = () => (found && on ? { state: phase, version: found.version, page: found.page, percent, message, self: self() } : { state: 'none' });

  async function check() {
    if (phase === 'loading' || phase === 'installing') return state();
    looked = now();
    const answer = await fetch(LIST, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000) });
    if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
    const next = pickUpdate(await answer.json(), { version, arch });
    if (next?.version === found?.version) return state();
    found = next;
    set(found ? 'available' : 'none');
    if (found && on) onFound(state());
    return state();
  }

  async function download(file) {
    const answer = await fetch(found.url, { signal: AbortSignal.timeout(20 * 60_000) });
    if (!answer.ok || !answer.body) throw new Error(`GitHub answered ${answer.status}`);
    const hash = createHash('sha256');
    const out = fs.openSync(file, 'wx', 0o600);
    let got = 0;
    try {
      for await (const chunk of answer.body) {
        got += chunk.length;
        if (got > found.size) throw new Error('the file is longer than announced');
        hash.update(chunk);
        fs.writeSync(out, chunk);
        const p = Math.floor((got / found.size) * 100);
        if (p > percent) set('loading', { percent: p });
      }
    } finally {
      fs.closeSync(out);
    }
    if (hash.digest('hex') !== found.sha256) throw new Error('the checksum is wrong');
  }

  const must = async (command, args) => {
    const r = await run(command, args);
    if (r.code !== 0) throw new Error(`${path.basename(command)} failed`);
    return r.stdout.trim();
  };

  async function verify(fresh) {
    const id = await must('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(fresh, 'Contents/Info.plist')]);
    if (id !== 'com.edgemeter.app') throw new Error('this is another app');
    const pkg = JSON.parse(fs.readFileSync(path.join(fresh, 'Contents/Resources/app/package.json'), 'utf8'));
    if (pkg.version !== found.version) throw new Error('this is another version');
    await must('/usr/bin/codesign', ['--verify', '--deep', '--strict', fresh]);
  }

  /** Ends with this app being closed by the script and the new one opened. If anything fails, the old one stays. */
  async function install() {
    if (!found || !self() || phase === 'loading' || phase === 'installing') return state();
    set('loading');
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const zip = path.join(dir, 'update.zip');
      await download(zip);
      set('installing', { percent: 100 });
      await must('/usr/bin/ditto', ['-x', '-k', zip, dir]);
      fs.rmSync(zip);
      const folder = path.join(dir, 'EdgeMeter');
      await verify(path.join(folder, 'EdgeMeter.app'));
      fs.writeFileSync(note, found.version);
      // The script puts the old version back if the new one does not get into place. Then it is opened again.
      const child = spawn('/bin/sh', ['-c', '/bin/bash "$1" "$2" > "$4" 2>&1 || /usr/bin/open "$3"', 'update',
        path.join(folder, 'install.command'), path.dirname(app), app, path.join(dir, 'install.log')], { detached: true, stdio: 'ignore', cwd: '/' });
      child.on('error', (error) => fail(error));
      child.unref();
      setTimeout(() => { if (phase === 'installing') fail(new Error('the script did not finish')); }, installMs).unref();
    } catch (error) {
      fail(error);
    }
    return state();
  }
  function fail(error) {
    log('update:', error.message);
    set('failed', { message: 'The update did not work. Your version stays as it is.' });
  }

  const look = () => check().catch((error) => log('update check:', error.message));
  return {
    state, install, check,
    configure(wanted) {
      if (wanted === on) return;
      on = wanted;
      clearInterval(timer);
      timer = null;
      if (!on) return;
      // Asked every hour whether a day has passed: a Mac that slept does not start counting again.
      timer = setInterval(() => { if (now() - looked >= EVERY) look(); }, 60 * 60_000);
      timer.unref();
      if (now() - looked >= EVERY) setTimeout(() => { if (on) look(); }, 15_000).unref();
    },
    stop: () => clearInterval(timer),
  };
}
