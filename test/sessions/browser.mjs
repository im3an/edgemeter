// A small server for the page of the marks, with the rules of the app's own protocol for everything under /renderer.
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const HERE = import.meta.dirname;
const SRC = path.resolve(HERE, '../../src');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript' };

export function loadPlaywright() {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    return null;
  }
}

export async function serve() {
  const server = http.createServer(async (req, res) => {
    const name = path.normalize(new URL(req.url, 'http://x').pathname);
    const file = name.startsWith('/renderer/') ? path.join(SRC, name) : path.join(HERE, path.basename(name));
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'text/plain', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'" });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  return { url: `http://127.0.0.1:${server.address().port}/page.html`, close: () => server.close() };
}
