// edge://app/renderer/…, edge://app/shared/… and edge://app/media/<token>: the only things the overlay page can load.

import fs from 'node:fs/promises';
import path from 'node:path';

export const SCHEME = 'edge';
export const ORIGIN = 'edge://app';
export const PAGE_URL = `${ORIGIN}/renderer/index.html`;

export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'", // style="" attributes only; no inline <style> or script
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const isInside = (root, file) => file.startsWith(root + path.sep);

/** Maps a URL to { file, root, type } or null. roots: { renderer: '/abs', shared: '/abs' }. */
export function resolveRequest(url, roots) {
  let parsed;
  let pathname;
  try {
    parsed = new URL(url);
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${SCHEME}:` || parsed.host !== 'app' || parsed.username || parsed.password) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f%:]/.test(pathname)) return null;
  const parts = pathname.split('/');
  if (parts.shift() !== '' || parts.some((p) => p === '' || p.startsWith('.'))) return null;
  const name = parts.shift();
  if (!Object.hasOwn(roots, name) || !parts.length) return null;
  const root = path.resolve(roots[name]);
  const file = path.resolve(root, ...parts);
  const type = TYPES[path.extname(file).toLowerCase()];
  return type && isInside(root, file) ? { file, root, type } : null;
}

const TOKEN = /^edge:\/\/app\/media\/([\w-]{16,128})$/;
/** Kinds of pictures a page may show. No svg: it could contain more than a picture. */
const PICTURES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** media(token) -> { file, type } | null: small pictures of results, known only by a random name. */
export function createHandler(roots, { media = () => null } = {}) {
  const headers = {
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-cache',
  };
  const refuse = (status) => new Response('', { status, headers });
  return async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(405);
    const token = TOKEN.exec(request.url)?.[1];
    if (token) {
      const picture = media(token);
      if (!picture || !PICTURES.has(picture.type)) return refuse(404);
      try {
        const body = await fs.readFile(picture.file);
        return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: { ...headers, 'content-type': picture.type } });
      } catch {
        return refuse(404);
      }
    }
    const hit = resolveRequest(request.url, roots);
    if (!hit) return refuse(404);
    try {
      // A symlink must not lead out of the folder either.
      const [real, realRoot] = await Promise.all([fs.realpath(hit.file), fs.realpath(hit.root)]);
      if (!isInside(realRoot, real)) return refuse(404);
      const body = await fs.readFile(real);
      return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: { ...headers, 'content-type': hit.type } });
    } catch {
      return refuse(404);
    }
  };
}
