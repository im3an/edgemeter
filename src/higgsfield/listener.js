// Takes the one answer that the browser brings back after the sign-in: 127.0.0.1 only, a random port, one page.

import http from 'node:http';
import { Problem } from './http.js';

const page = (title, text) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>EdgeMeter</title>
<style>html{color-scheme:light dark;font:17px/1.5 system-ui,sans-serif}body{max-width:26em;margin:22vh auto;padding:0 1em;text-align:center}h1{font-size:1.4em}</style>
<h1>${title}</h1><p>${text}</p></html>`;
const BACK = page('Back to EdgeMeter', 'EdgeMeter finishes the sign-in now. You can close this tab.');
const NOT = page('Not signed in', 'Higgsfield did not allow the access. You can close this tab.');
const STRAY = page('This does not belong to a sign-in', 'EdgeMeter did not ask for this. Start again with “Connect” in EdgeMeter.');

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  connection: 'close',
};

/**
 * { redirectUri, answer, close() }. answer: { code, error, iss } once a request with our `state` came; rejects after
 * `timeout`. A request with another state is turned away and changes nothing, so no web page can end a sign-in.
 */
export async function listen({ state, timeout = 5 * 60_000 }) {
  let settle;
  const answer = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  answer.catch(() => {});
  let taken = false;
  const server = http.createServer((request, response) => {
    const reply = (status, body, done) => response.writeHead(status, HEADERS).end(request.method === 'HEAD' ? undefined : body, done);
    if (request.headers.host !== `127.0.0.1:${server.address()?.port}` || !/^\/callback(?:\?|$)/.test(request.url)) return reply(404, STRAY);
    const url = new URL(`http://127.0.0.1${request.url}`);
    if (request.method !== 'GET') return reply(405, STRAY);
    const one = (name) => {
      const all = url.searchParams.getAll(name);
      return all.length === 1 ? all[0] : null;
    };
    if (taken || one('state') !== state) return reply(400, STRAY);
    taken = true;
    const got = { code: one('code'), error: one('error'), iss: one('iss') };
    reply(200, got.code && !got.error ? BACK : NOT, () => settle.resolve(got));
  });
  await new Promise((resolve, reject) => {
    server.once('error', () => reject(new Problem('EdgeMeter could not wait for the answer of the browser.', 'refused')));
    server.listen(0, '127.0.0.1', resolve);
  });
  const timer = setTimeout(() => settle.reject(new Problem('The sign-in was not finished within 5 minutes. Try again.', 'cancelled')), timeout);
  return {
    redirectUri: `http://127.0.0.1:${server.address().port}/callback`,
    answer,
    close() {
      clearTimeout(timer);
      settle.reject(new Problem('Cancelled.', 'cancelled'));
      server.close();
      setTimeout(() => server.closeAllConnections(), 500).unref(); // the browser still gets its page
    },
  };
}
