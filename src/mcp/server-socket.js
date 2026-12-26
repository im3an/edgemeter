// The app's end of mcp-server.sh: an HTTP server on a Unix socket in a folder that only the user can enter.
//
// There is no TCP port, so there is nothing that a web page, another user of this Mac or the network could reach, and
// no token that could show up in a process list. Host and Origin are checked all the same, in case somebody forwards
// the socket to a port. A question carries at most a model name and a period; nothing of it is stored or logged.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { probe } from '../permissions/server.js';
import { FOLDER, MAX_MESSAGE, SOCKET } from './server-script.js';

const MAX_OPEN = 16;
const MAX_PATH = 103;           // sun_path on macOS: 104 bytes with the zero at the end
const RETRY_MS = 10_000;

/** onCall(message, tool) -> Promise<string>: the member to put into the JSON-RPC answer, '"result":{…}' or '"error":{…}'. */
export function createSocket({ dir, tools, onCall, log, retryMs = RETRY_MS }) {
  const folder = path.join(dir, FOLDER);
  const file = path.join(folder, SOCKET);
  let server = null;
  let mine = null;              // identity of the socket file we made
  let wanted = false;
  let starting = null;
  let retry = null;
  let said = null;              // the last problem that was logged
  let open = 0;

  function end(res, status, text = '', type = 'text/plain') {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(text), Connection: 'close' });
    res.end(text);
  }

  function handle(req, res) {
    res.on('error', () => {});
    req.on('error', () => {});
    const refuse = (status) => {
      end(res, status);
      req.resume();
    };
    if (req.headers.host !== 'edgemeter' || 'origin' in req.headers || 'sec-fetch-site' in req.headers) return refuse(403);
    if (req.method === 'GET' && req.url === '/v1/ping') return refuse(200);
    if (req.url !== '/v1/call') return refuse(404);
    if (req.method !== 'POST') return refuse(405);
    if (req.headers['content-type'] !== 'application/json') return refuse(415);
    if (Number(req.headers['content-length']) > MAX_MESSAGE) return refuse(413);
    if (open >= MAX_OPEN) return refuse(503);
    open += 1;
    res.on('close', () => { open -= 1; });
    const tool = tools.includes(req.headers['x-edgemeter-tool']) ? req.headers['x-edgemeter-tool'] : null;
    const parts = [];
    let size = 0;
    req.on('data', (part) => {
      size += part.length;
      if (size <= MAX_MESSAGE) parts.push(part);
      else {
        parts.length = 0;
        end(res, 413);
      }
    });
    req.on('end', async () => {
      if (!req.complete || size > MAX_MESSAGE) return;
      let message;
      try {
        message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
      } catch {
        end(res, 400);
        return;
      }
      try {
        end(res, 200, await onCall(message, tool), 'application/json');
      } catch (err) {
        log(`mcp server: ${err?.name}`); // not the message: it may quote the question
        end(res, 500);
      }
    });
    return undefined;
  }

  const identity = () => {
    try {
      const s = fs.lstatSync(file);
      return s.isSocket() ? `${s.dev}:${s.ino}` : null;
    } catch {
      return null;
    }
  };

  async function listen() {
    if (Buffer.byteLength(file) > MAX_PATH) throw new Error('the path of the home folder is too long');
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const f = fs.lstatSync(folder);
    if (!f.isDirectory() || (process.getuid && f.uid !== process.getuid())) throw new Error(`${FOLDER} is not a folder of this user`);
    if (f.mode & 0o077) fs.chmodSync(folder, 0o700);
    let there = null;
    try {
      there = fs.lstatSync(file);
    } catch { /* nothing there */ }
    if (there) {
      if (!there.isSocket()) throw new Error(`${SOCKET} is not a socket`);
      if (await probe(file) !== 'nobody') return; // another EdgeMeter answers the questions
      if (!wanted) return;
      fs.rmSync(file, { force: true });
    }
    const next = http.createServer({ requestTimeout: 5000, headersTimeout: 5000, keepAliveTimeout: 1000, maxHeaderSize: 8192 }, handle);
    next.on('clientError', (_err, socket) => socket.destroy());
    await new Promise((resolve, reject) => {
      next.once('error', reject);
      next.listen({ path: file, readableAll: false, writableAll: false }, resolve); // the folder keeps others out until chmod
    });
    next.on('error', () => {});
    fs.chmodSync(file, 0o600);
    server = next;
    mine = identity();
    said = null;
    if (!wanted) shut();
  }

  /** close() removes the file by name, which may be somebody else's by now. */
  function shut() {
    if (!server) return;
    const old = server;
    server = null;
    let aside = null;
    const now = identity();
    if (now !== null && now !== mine) {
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

  async function check() {
    if (server && identity() !== mine) shut(); // somebody cleaned up ~/.edgemeter
    if (server || !wanted) return;
    try {
      await listen();
    } catch (err) {
      const text = err.code ?? err.message;
      if (said !== text) log(`mcp server: cannot listen (${text})`);
      said = text;
    }
  }
  const run = () => {
    starting ??= check().finally(() => { starting = null; });
    return starting;
  };

  return {
    file,
    /** Idempotent. Never rejects; tries again by itself now and then. */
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
      shut();
    },
    listening: () => server !== null,
  };
}
