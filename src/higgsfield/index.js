// The Higgsfield ring: credits, what is being made, and the finished files.
//
// Signed in by the user in the browser, asked through three tools that only read (client.js has the list and the gate),
// results fetched into a folder of our own (media.js). Tokens stay in tokens.js; a page gets view() and status().

import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../main/store.js';
import { createBoard, stateOf } from './board.js';
import { WAIT_MAX, createClient } from './client.js';
import { OFFLINE, Problem, SIGN_IN, oneLine } from './http.js';
import { createMedia } from './media.js';
import { discover, signIn } from './oauth.js';
import { createTokens } from './tokens.js';

export { TOOLS } from './client.js';
export { createRedirectFetch } from './redirects.js';
/** Where `Open on Higgsfield` leads. There is no known address for a single result. */
export const WEB_URL = 'https://higgsfield.ai/';

const TIMING = { idle: 60_000, making: 5000, away: 15_000, balance: 55_000, longest: 10 * 60_000, signIn: 5 * 60_000 };
const PAGE = 30;
const LARGE_PAGE = 100;
/** A rise by this share of the full amount is a top-up; less is a refund for something that failed. */
const TOP_UP = 0.25;

/** Kind and place of an error of our own. Its message may quote what was being worked on. */
const whereOf = (err) => `${err?.name} ${String(err?.stack).split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 3).map((l) => l.trim()).join(' ')}`;
const plainError = (err) => (err instanceof Problem ? err : new Problem('Something went wrong in EdgeMeter.', 'refused', { why: whereOf(err) }));

export function createHiggsfield({
  secrets, fetch, openExternal, cacheDir, nativeImage, isAway = () => false, onChange = () => {}, log = () => {}, now = Date.now,
  version = '1.7.0', lookup, timing, media: mediaOptions,
}) {
  const wait = { ...TIMING, ...timing };
  const stateFile = path.join(cacheDir, 'state.json');
  const tokens = createTokens({ secrets, fetch, now, log });
  const client = createClient({ fetch, tokens, now, version });
  const board = createBoard({ oneLine });
  const media = createMedia({ dir: cacheDir, fetch, nativeImage, now, log, onChange: () => changed(), ...(lookup && { lookup }), ...mediaOptions });

  let state = 'off';
  let message = '';
  let host = null;
  let enabled = false;
  let fullAmount = null; // set by the user
  let credits = null; // { left, of, plan, asOf }
  let offset = 0; // clock of the server minus ours
  let running = false;
  let opened = false;
  let strange = false; // signed in anew: nobody says whether it is the same account
  let connecting = null; // { promise, cancel, url }
  let account = new AbortController(); // ends with the sign-in
  let polling = null;
  let timer = null;
  let failures = 0;
  let notBefore = 0; // performance.now() until which the server wants to be left alone
  let balanceAt = -Infinity;
  let written = '';
  let told = '';

  const status = () => ({ state, message, host: state === 'off' ? null : host });
  const local = (t) => Math.round(t - offset);
  /** The server tells whole seconds, some time ago. A small difference is that, not another clock. */
  const setOffset = (ahead) => {
    if (Math.abs(ahead - offset) > 2500) offset = ahead;
  };

  function view() {
    return {
      credits: credits && { left: credits.left, of: fullAmount ?? credits.of, plan: credits.plan, asOf: credits.asOf },
      making: board.making().map(({ id, type, model, title, created, state: s, expect }) => ({ id, type, model, title, since: Math.min(local(created), now()), state: s, expect })),
      results: board.results().map((r) => {
        const file = media.info(r.id);
        return {
          id: r.id, type: r.type, model: r.model, title: r.title, at: Math.min(local(r.at), now()), state: r.state, message: r.message || file.message,
          thumb: file.thumb && `edge://app/media/${file.thumb}`, ready: file.ready, bytes: file.bytes, live: r.live,
        };
      }),
    };
  }

  function changed() {
    if (state === 'on' && opened) persist();
    // `since` and `at` move by milliseconds with every answer; that alone is no news.
    const seen = JSON.stringify([status(), view()], (key, v) => (key === 'since' || key === 'at' ? Math.round(v / 5000) : v));
    if (seen === told) return;
    told = seen;
    onChange();
  }

  function persist() {
    const value = { version: 1, credits, ...board.saved(), files: media.saved() };
    const text = JSON.stringify(value);
    if (text === written) return;
    try {
      fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
      writeJson(stateFile, value);
      written = text;
    } catch (err) {
      log(`higgsfield: the state could not be saved (${err.code})`);
    }
  }

  /** What was here last time. */
  function openCache() {
    if (opened) return;
    opened = true;
    if (!fs.existsSync(stateFile)) return;
    const { value } = readJson(stateFile, { now });
    board.open(value);
    const c = value?.credits;
    if (Number.isFinite(c?.left) && Number.isFinite(c.asOf)) credits = { left: c.left, of: Number.isFinite(c.of) ? c.of : c.left, plan: oneLine(c.plan, 40), asOf: c.asOf };
    media.open(value?.files);
  }

  function wipe() {
    board.reset();
    media.wipe();
    credits = null;
    offset = 0;
    balanceAt = -Infinity;
    written = '';
    try {
      fs.rmSync(stateFile, { force: true });
      for (const name of fs.readdirSync(cacheDir)) if (/^state\.(corrupt-\d+\.json|json\..*\.tmp)$/.test(name)) fs.rmSync(path.join(cacheDir, name), { force: true });
    } catch { /* there is no folder */ }
  }

  function takeBalance({ left, plan: name, offset: ahead }) {
    setOffset(ahead);
    const topUp = !credits || left > credits.of || left - credits.left > credits.of * TOP_UP;
    credits = { left, of: topUp ? left : credits.of, plan: oneLine(name, 40), asOf: now() };
    balanceAt = performance.now();
  }

  async function look(signal) {
    const before = board.making().length;
    const doneBefore = new Set(board.results().map(({ id }) => id));
    let size = before > PAGE / 2 ? LARGE_PAGE : PAGE;
    let answer;
    for (;;) {
      answer = await client.generations(size, signal);
      const open = answer.items.filter(({ status: s, url }) => /queued|making/.test(stateOf(s, url))).length;
      if (size === LARGE_PAGE || open <= PAGE / 2) break;
      size = LARGE_PAGE;
    }
    signal.throwIfAborted();
    setOffset(answer.offset);
    const missing = board.update(answer.items, now() + offset, { strange });
    strange = false;
    if (missing.length) {
      const seen = new Map(board.making().map((job) => [job.id, job.seen]));
      const ids = missing.sort((a, b) => seen.get(a) - seen.get(b)).slice(0, WAIT_MAX);
      const waited = await client.wait(ids, signal).catch((err) => {
        if (err.kind === 'tool' || err.kind === 'answer') return []; // counts as: nobody knows them
        throw err;
      });
      signal.throwIfAborted();
      board.settle(ids, waited, now() + offset);
    }
    media.want(board.results().filter((r) => r.state === 'done'));
    const moved = board.making().length !== before || board.results().some(({ id }) => !doneBefore.has(id));
    if (moved || performance.now() - balanceAt >= wait.balance) {
      const balance = await client.balance(signal);
      signal.throwIfAborted();
      takeBalance(balance);
    }
  }

  function poll() {
    polling ??= (async () => {
      const { signal } = account;
      try {
        await look(signal);
        if (signal.aborted) return;
        failures = 0;
        notBefore = 0;
        message = '';
      } catch (error) {
        if (signal.aborted) return;
        let err = plainError(error);
        if (err.why) log(`higgsfield: ${err.why}`);
        failures += 1;
        // Turned down although the tokens are fresh: that can be trouble over there, so not at the first time.
        if (err.kind === 'signin' && tokens.has() && failures < 3) err = new Problem(OFFLINE, 'offline');
        message = err.message;
        if (err.wait) notBefore = performance.now() + Math.min(err.wait, 60 * 60_000);
        if (err.kind === 'signin' || err.kind === 'scope') {
          state = 'broken';
          message = SIGN_IN;
        }
      }
    })().finally(() => {
      polling = null;
      changed();
      plan();
    });
    return polling;
  }

  const active = () => running && enabled && state === 'on' && !connecting;

  function plan(delay) {
    clearTimeout(timer);
    timer = null;
    if (!active()) return;
    const usual = board.making().length ? wait.making : wait.idle;
    const slower = failures ? Math.min(wait.longest, Math.max(usual, wait.making * 2) * 2 ** Math.min(failures - 1, 10)) : usual;
    timer = setTimeout(() => {
      if (isAway()) plan(wait.away);
      else poll();
    }, Math.max(delay ?? slower, notBefore - performance.now()));
    timer.unref?.();
  }

  /** Reads the stored sign-in, if there is one that is not in use yet. */
  function load() {
    if (tokens.has() || connecting) return;
    const found = tokens.load();
    if (found === 'later') return;
    if (found === 'off') {
      state = 'off';
      message = '';
      if (fs.existsSync(stateFile)) wipe(); // signed out, and the app ended before it was done
      return;
    }
    openCache();
    state = found === 'on' ? 'on' : 'broken';
    message = found === 'on' ? '' : found === 'dead' ? SIGN_IN : found;
    host = 'higgsfield.ai';
  }

  async function runSignIn(job) {
    const { signal } = job;
    const server = await discover({ fetch, header: await client.knock(signal), signal });
    host = server.host;
    changed();
    const [narrow, full] = server.scopes;
    let extra = '';
    for (const scope of narrow === full ? [full] : [narrow, full]) {
      let kept = false;
      try {
        const record = await signIn({ fetch, server, scope, openExternal, signal, now, timeout: wait.signIn, onUrl: (url) => { job.url = url; } });
        if (signal.aborted) {
          // Cancelled in the last moment: what the server just handed out is given back.
          await tokens.giveBack(record);
          signal.throwIfAborted();
        }
        if (!(await tokens.adopt(record))) {
          throw new Problem('The sign-in was not saved: this computer has no secure key storage available. EdgeMeter is not connected.', 'refused');
        }
        kept = true;
        client.reset();
        credits = null;
        strange = true;
        takeBalance(await client.balance(signal));
        return extra;
      } catch (err) {
        const known = plainError(err);
        const moreRights = known.kind === 'scope' || (kept && known.kind === 'signin');
        if (scope === narrow && narrow !== full && moreRights && !signal.aborted) {
          if (kept) await tokens.forget();
          extra = ' Higgsfield insisted on more rights than EdgeMeter needs, such as your e-mail address. EdgeMeter does not read it.';
          message = 'Higgsfield asks for more rights than EdgeMeter wanted. Please confirm once more in the browser.';
          changed();
          continue;
        }
        // Signed in, but the first question failed for now: polling tries again.
        if (kept && !['signin', 'scope', 'cancelled'].includes(known.kind)) return extra;
        if (kept) await tokens.forget();
        throw err;
      }
    }
    throw new Problem('Higgsfield did not accept the sign-in.', 'refused');
  }

  function connect() {
    if (connecting) {
      // The tab may have been closed: show it again.
      if (connecting.url) Promise.resolve().then(() => openExternal(connecting?.url)).catch(() => {});
      return connecting.promise;
    }
    if (state === 'on' && tokens.has()) return Promise.resolve({ ok: true, message: 'Already connected.', status: status() });
    const cancel = new AbortController();
    const job = { cancel, url: null, signal: cancel.signal, promise: null };
    connecting = job;
    account.abort();
    account = new AbortController();
    const before = { state, message };
    openCache();
    state = 'connecting';
    message = 'Waiting for you to allow the access in the browser.';
    host = 'higgsfield.ai';
    changed();
    job.promise = (async () => {
      let out;
      try {
        const extra = await runSignIn(job);
        state = 'on';
        message = '';
        failures = 0;
        notBefore = 0;
        out = { ok: true, message: `${enabled ? 'Connected.' : 'Connected. Switch the ring on to see it.'}${extra}` };
      } catch (error) {
        const err = plainError(error);
        if (err.why) log(`higgsfield: sign-in: ${err.why}`);
        const same = before.state === 'broken';
        state = same ? 'broken' : 'off';
        message = same ? before.message : '';
        out = { ok: false, message: cancel.signal.aborted ? 'Cancelled.' : err.message };
      }
      connecting = null;
      changed();
      plan(0);
      return { ...out, status: status() };
    })();
    return job.promise;
  }

  async function disconnect() {
    const pending = connecting;
    if (pending) {
      pending.cancel.abort();
      await pending.promise;
    }
    account.abort();
    account = new AbortController();
    clearTimeout(timer);
    const had = tokens.has() || state !== 'off';
    state = 'off';
    message = '';
    host = null;
    client.reset();
    wipe();
    changed();
    const { removed, told: heard } = await tokens.forget();
    await polling?.catch(() => {});
    if (state === 'off') wipe(); // nothing that was under way is left behind
    changed();
    const text = !removed ? 'EdgeMeter does not use Higgsfield any more, but the saved sign-in could not be removed from this Mac. Try again.'
      : !had ? 'Not connected.'
        : heard ? 'Disconnected. The saved sign-in and the files of EdgeMeter are gone.'
          : 'Disconnected on this Mac. Higgsfield could not be told; you can also end the access in your Higgsfield account.';
    return { ok: removed, message: text, status: status() };
  }

  return {
    /** After secrets.load(). */
    start() {
      running = true;
      load();
      changed();
      plan(0);
    },
    /** Resolves when nothing is under way that must not be lost (a renewed sign-in). */
    async stop() {
      running = false;
      clearTimeout(timer);
      connecting?.cancel.abort();
      media.stop();
      if (state === 'on' && opened) persist();
      await tokens.settled();
    },
    configure(settings) {
      const own = settings?.providers?.find((p) => p?.kind === 'higgsfield');
      const was = enabled;
      enabled = own?.enabled === true;
      const amount = Number(own?.options?.credits);
      fullAmount = amount > 0 && Number.isFinite(amount) ? amount : null;
      if (running && !connecting && state !== 'on') load();
      changed();
      if (enabled !== was || !enabled) plan(0);
    },
    connect,
    disconnect,
    status,
    view,
    /** Looks now, unless the server asked for a pause. Also after waking up. */
    async refresh() {
      if (running && !connecting && state !== 'on') load();
      if (active() && performance.now() >= notBefore) await poll();
      return view();
    },
    media: (token) => media.byToken(token),
    file: (id, options) => media.file(id, options),
    /** The small picture as a file: the icon of a drag. */
    thumb: (id) => media.thumb(id),
    /** Removes the files; they are not fetched again. The sign-in stays. */
    clear() {
      board.clear(now() + offset);
      media.wipe();
      changed();
      return { ok: true, message: 'The files of EdgeMeter are gone. On Higgsfield nothing changes.' };
    },
  };
}
