// The app's end of the hook: an HTTP server on a Unix socket in a folder that only the user can enter. No TCP port.
//
// It moves bytes and watches who is still there; what a request means is decided in index.js and request.js.
// Request contents are neither logged nor stored, here or anywhere else.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { BEAT, FOLDER, SOCKET, TOOLS } from './script.js';

export const MAX_BODY = 16 * 1024 * 1024;
const MAX_OPEN = 64;
const MAX_PATH = 103;           // sun_path on macOS: 104 bytes with the zero at the end
const CONFIRM_MS = 3000;
const TICK_MS = 1000;
const RETRY_MS = 10_000;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

/** What listens on a socket file: 'nobody' (left over after a crash), 'app', or 'busy' (somebody who does not answer). */
export function probe(file) {
  return new Promise((resolve) => {
    const req = http.get({ socketPath: file, path: '/v1/ping', agent: false, timeout: 1000 }, (res) => {
      res.resume();
      resolve('app');
    });
    req.on('timeout', () => {
      resolve('busy');
      req.destroy();
    });
    req.on('error', (err) => resolve(['ECONNREFUSED', 'ENOENT', 'ENOTSOCK'].includes(err.code) ? 'nobody' : 'busy'));
  });
}

/**
 * onAsk({ tool, body, attended, hidden }, ticket) is called with a complete request. ticket:
 *   answer('allow' | 'deny') -> Promise<boolean>   true: the hook has printed it; false: it has not said so
 *   release(how = 'terminal')                      ends the hook without a decision
 *   onGone(cb(how))                                'gone': the hook or its tool has gone away; otherwise as in release()
 *   alive()                                        are hook and tool still there?
 */
export function createServer({ dir, onAsk, log, tickMs = TICK_MS, retryMs = RETRY_MS, confirmMs = CONFIRM_MS }) {
  const folder = path.join(dir, FOLDER);
  const file = path.join(folder, SOCKET);
  const open = new Set();
  const tokens = new Map();     // waiting for step 3 or 4: 'confirm/<token>' | 'done/<token>'
  let server = null;
  let mine = null;              // identity of the socket file we made
  let wanted = false;
  let starting = null;
  let retry = null;
  let tick = null;
  let problem = null;

  function end(res, status, text = '') {
    if (res.writableEnded || res.destroyed) return;
    if (res.headersSent) {
      res.end(text);
      return;
    }
    res.writeHead(status, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(text), Connection: 'close' });
    res.end(text);
  }

  function watch() {
    if (open.size && !tick) {
      tick = setInterval(() => {
        // Killed without a chance to say goodbye: curl may go on, holding the line for a tool that is no more.
        for (const t of [...open]) if (t.alive()) t.beat();
        else t.release('gone');
      }, tickMs);
      tick.unref?.();
    } else if (!open.size && tick) {
      clearInterval(tick);
      tick = null;
    }
  }

  function ticketFor(res, pids) {
    let gone = null;            // how it ended
    let state = 'open';         // -> 'answering' -> 'closed'
    let listeners = [];
    let settle = null;
    const close = () => {
      if (state === 'closed') return;
      state = 'closed';
      open.delete(ticket);
      watch();
      settle?.(false);
      for (const cb of listeners) cb(gone);
      listeners = [];
    };
    const ticket = {
      alive: () => pids.every(alive),
      /** The reply grows: whoever waits for it can tell a user who thinks from an app that is frozen. */
      beat() {
        if (state !== 'open' || res.destroyed) return;
        if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/plain', Connection: 'close' });
        res.write(BEAT);
      },
      onGone(cb) {
        if (gone) cb(gone);
        else listeners.push(cb);
      },
      release(how = 'terminal') {
        gone ??= how;
        if (state !== 'answering') end(res, 204);
        close();
      },
      answer(word) {
        if (state !== 'open' || gone || res.destroyed || !ticket.alive()) return Promise.resolve(false);
        ticket.beat();
        state = 'answering';
        const token = crypto.randomBytes(16).toString('hex');
        return new Promise((resolve) => {
          const timer = setTimeout(() => settle(false), confirmMs);
          settle = (ok) => {
            settle = null;
            clearTimeout(timer);
            tokens.delete(`confirm/${token}`);
            tokens.delete(`done/${token}`);
            resolve(ok);
            gone ??= 'answered';
            close();
          };
          tokens.set(`confirm/${token}`, (confirm) => {
            tokens.delete(`confirm/${token}`);
            if (!ticket.alive()) {
              end(confirm, 410);
              settle(false);
              return;
            }
            tokens.set(`done/${token}`, (done) => {
              end(done, 204);
              settle(true);
            });
            end(confirm, 200, `${word} ${token} go`);
          });
          end(res, 200, `${word} ${token}`);
        });
      },
    };
    // Once an answer is on its way the first connection is meant to end; then only steps 3 and 4 count.
    res.on('close', () => {
      if (state !== 'open') return;
      gone = 'gone';
      close();
    });
    open.add(ticket);
    watch();
    return ticket;
  }

  function receive(req, res) {
    const refuse = (status) => {
      end(res, status);
      req.resume();
    };
    const tool = req.headers['x-edgemeter-tool'];
    const who = /^([1-9]\d{0,9}) (\d{1,10}) ([01]) ([01])$/.exec(req.headers['x-edgemeter-process'] ?? '');
    if (!TOOLS.includes(tool) || !who) return refuse(400);
    if (open.size >= MAX_OPEN) return refuse(503);
    if (Number(req.headers['content-length']) > MAX_BODY) return refuse(413);
    const parts = [];
    let size = 0;
    req.on('data', (part) => {
      size += part.length;
      if (size <= MAX_BODY) parts.push(part);
      else if (parts.length) {
        parts.length = 0;
        end(res, 413);
      }
    });
    req.on('end', () => {
      if (!req.complete || size > MAX_BODY || res.destroyed) return;
      // The parent is 1 when it has died already, and 0 where it cannot be seen.
      const pids = [Number(who[1]), Number(who[2])].filter((pid) => pid > 1);
      const ticket = ticketFor(res, pids);
      try {
        onAsk({ tool, body: Buffer.concat(parts), attended: who[3] === '1', hidden: who[4] === '1' }, ticket);
        ticket.beat();
      } catch (err) {
        log(`permission requests: ${err.name}`); // not the message: it may quote the request
        ticket.release();
      }
    });
    return undefined;
  }

  function handle(req, res) {
    res.on('error', () => {});
    req.on('error', () => {});
    if (req.method === 'GET' && req.url === '/v1/ping') {
      // The same connection carries the request itself.
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': 9 });
      return res.end('edgemeter');
    }
    if (req.method === 'POST' && req.url === '/v1/ask') return receive(req, res);
    const token = req.method === 'POST' && /^\/v1\/((?:confirm|done)\/[0-9a-f]{32})$/.exec(req.url)?.[1];
    req.resume();
    if (token && tokens.has(token)) return tokens.get(token)(res);
    return end(res, token ? 410 : 404);
  }

  const identity = () => {
    try {
      const s = fs.lstatSync(file);
      return s.isSocket() ? `${s.dev}:${s.ino}` : null;
    } catch {
      return null;
    }
  };

  function prepareFolder() {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const s = fs.lstatSync(folder);
    if (!s.isDirectory() || (process.getuid && s.uid !== process.getuid())) throw new Error(`${FOLDER} is not a folder of this user`);
    if (s.mode & 0o077) fs.chmodSync(folder, 0o700);
  }

  async function listen() {
    if (Buffer.byteLength(file) > MAX_PATH) {
      problem = 'The path of your home folder is too long for this.';
      return;
    }
    prepareFolder();
    let there = null;
    try {
      there = fs.lstatSync(file);
    } catch { /* nothing there */ }
    if (there) {
      if (!there.isSocket()) throw new Error(`${SOCKET} is not a socket`);
      if (await probe(file) !== 'nobody') {
        problem = 'Another EdgeMeter is running and answers the requests.';
        return;
      }
      if (!wanted) return;
      fs.rmSync(file, { force: true });
    }
    const next = http.createServer({ requestTimeout: 15_000, headersTimeout: 5000, keepAliveTimeout: 2000, maxHeaderSize: 8192 }, handle);
    next.on('clientError', (_err, socket) => socket.destroy());
    await new Promise((resolve, reject) => {
      next.once('error', reject);
      // The folder keeps others out in the moment before chmod.
      next.listen({ path: file, readableAll: false, writableAll: false }, resolve);
    });
    next.on('error', () => {});
    fs.chmodSync(file, 0o600);
    if (!wanted) {
      next.close();
      return;
    }
    server = next;
    mine = identity();
    problem = null;
  }

  /** Somebody cleaned up ~/.edgemeter, or the other instance has gone: try again now and then. */
  async function check() {
    if (server && identity() !== mine) {
      const old = server;
      server = null;
      if (open.size) {          // whoever is connected can still be answered over the old one, but not confirm
        for (const t of [...open]) t.release();
      }
      closeKeeping(old);
    }
    if (server) return;
    try {
      await listen();
    } catch (err) {
      const text = 'EdgeMeter could not open its connection for requests.';
      if (problem !== text) log(`permission requests: cannot listen (${err.code ?? err.message})`);
      problem = text;
    }
  }

  /** close() removes the file by name, which may be somebody else's by now. */
  function closeKeeping(old) {
    let aside = null;
    if (identity() !== null && identity() !== mine) {
      aside = `${file}.${process.pid}`;
      try {
        fs.renameSync(file, aside);
      } catch {
        aside = null;
      }
    }
    old.close();
    old.closeAllConnections?.();
    if (aside) fs.renameSync(aside, file);
  }

  const run = () => {
    starting ??= check().finally(() => {
      starting = null;
    });
    return starting;
  };

  return {
    file,
    /** Idempotent. Resolves when it listens or has found out why not (problem()). */
    async start() {
      wanted = true;
      retry ??= setInterval(run, retryMs);
      retry.unref?.();
      await run();
    },
    stop() {
      wanted = false;
      clearInterval(retry);
      retry = null;
      for (const t of [...open]) t.release();
      if (!server) return;
      const old = server;
      server = null;
      closeKeeping(old);
    },
    problem: () => (wanted && !server ? problem : null),
    listening: () => server !== null,
  };
}
