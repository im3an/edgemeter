import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRedirectFetch } from '../../src/higgsfield/redirects.js';

/** net.request as Electron has it, with one thing that happens after end(). */
function fakeRequest(event, ...args) {
  const made = [];
  const request = (options) => {
    const r = Object.assign(new EventEmitter(), { options, headers: {}, aborted: false, setHeader(n, v) { r.headers[n] = v; }, abort() { r.aborted = true; }, end() { if (event) setImmediate(() => r.emit(event, ...args)); } });
    made.push(r);
    return r;
  };
  return { request, made };
}
const cancelled = async () => { throw new Error('Redirect was cancelled'); };
const manual = { redirect: 'manual', headers: { accept: '*/*' } };

test('a redirect becomes an ordinary 3xx answer', async () => {
  const { request, made } = fakeRequest('redirect', 302, 'GET', 'https://b.example.com/x', {});
  const answer = await createRedirectFetch({ fetch: cancelled, request })('https://a.example.com/', manual);
  assert.deepEqual([answer.status, answer.headers.get('location')], [302, 'https://b.example.com/x']);
  assert.deepEqual([made[0].options, made[0].headers, made[0].aborted], [{ url: 'https://a.example.com/', redirect: 'manual', credentials: 'omit' }, { accept: '*/*' }, true]);
});

test('everything else is left as it is; a POST is never sent twice', async () => {
  const { request, made } = fakeRequest('response');
  const other = async () => { throw new Error('offline'); };
  await assert.rejects(createRedirectFetch({ fetch: other, request })('https://a.example.com/', manual), /offline/);
  assert.equal((await createRedirectFetch({ fetch: async () => new Response('x'), request })('https://a.example.com/', manual)).status, 200);
  const post = await createRedirectFetch({ fetch: cancelled, request })('https://a.example.com/', { ...manual, method: 'POST', body: 'secret' });
  assert.deepEqual([post.status, post.headers.get('location'), made.length], [307, null, 0]);
  await assert.rejects(createRedirectFetch({ fetch: cancelled, request })('https://a.example.com/', manual), /no redirect any more/);
});

test('can be ended', async (t) => {
  const awake = setTimeout(() => {}, 5000); // the timer of AbortSignal does not keep the process alive
  t.after(() => clearTimeout(awake));
  const { request, made } = fakeRequest(null);
  await assert.rejects(createRedirectFetch({ fetch: cancelled, request })('https://a.example.com/', { ...manual, signal: AbortSignal.timeout(10) }), { name: 'TimeoutError' });
  assert.equal(made[0].aborted, true);
});
