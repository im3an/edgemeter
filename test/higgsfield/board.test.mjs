import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoard, median, stateOf } from '../../src/higgsfield/board.js';
import { oneLine } from '../../src/higgsfield/http.js';

const T = 1_798_000_000_000;
const board = () => createBoard({ oneLine });
const item = (id, status, created = T, more = {}) => ({ id, type: 'video', status, model: 'kling_3', url: '', fileName: '', created, title: '', error: '', ...more });

test('a new word means "making" for a while, a final one never', () => {
  assert.deepEqual(['completed', 'nsfw', 'ip_detected', 'failed', 'cancelled', 'canceled', 'queued', 'in_progress', 'upscaling', ''].map((s) => stateOf(s, '')),
    ['done', 'blocked', 'blocked', 'failed', 'failed', 'failed', 'queued', 'making', 'making', 'making']);
  const b = board();
  b.update([item('new', 'upscaling', T - 60_000), item('old', 'upscaling', T - 3 * 3_600_000), item('long', 'in_progress', T - 3 * 3_600_000), item('dead', 'in_progress', T - 2 * 86_400_000)], T);
  assert.deepEqual(b.making().map((j) => j.id), ['long', 'new']);
});

test('how long it takes is learned only from what was watched to its end', () => {
  const b = board();
  b.update([], T);
  const run = (id, start, end, last = end - 5000, status = 'completed') => {
    b.update([item(id, 'queued', start)], start + 1000);
    b.update([item(id, 'in_progress', start)], last);
    b.update([item(id, status, start)], end);
  };
  run('a', T, T + 62_500);
  b.update([item('x', 'queued', T + 70_000)], T + 71_000);
  assert.equal(b.making()[0].expect, 60_000);
  run('b', T + 80_000, T + 180_000, T + 100_000); // looked away for 80 s
  run('c', T + 200_000, T + 220_000, undefined, 'failed');
  assert.deepEqual(b.saved().durations, { 'video kling_3': [60] });
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1]), 2.5);
  assert.equal(median([]), null);
});

test('live is what finished under our eyes; the first list and a long pause are not', () => {
  const b = board();
  b.update([item('old', 'completed', T - 5000)], T);
  b.update([item('quick', 'completed', T + 2000)], T + 60_000);
  b.update([item('away', 'completed', T + 100_000)], T + 7_200_000);
  assert.deepEqual(b.results().map((r) => [r.id, r.live, r.at]), [['away', false, T + 100_000], ['quick', true, T + 60_000], ['old', false, T - 5000]].sort((x, y) => y[2] - x[2]));
});

test('a long film that ends behind many newer pictures still counts as the newest', () => {
  const b = board();
  b.update([item('film', 'in_progress', T - 600_000)], T);
  const pictures = Array.from({ length: 40 }, (_, i) => item(`p${i}`, 'completed', T - 1000 * i - 1, { type: 'image' }));
  assert.deepEqual(b.update(pictures, T + 5000), ['film']);
  b.settle(['film'], [item('film', 'completed', null)], T + 5000);
  assert.equal(b.results().length, 12);
  assert.ok(b.results().some((r) => r.id === 'film' && r.type === 'video' && r.live));
});

test('a job that nobody knows any more disappears', () => {
  const b = board();
  b.update([item('gone', 'queued')], T);
  for (let i = 1; i <= 3; i += 1) {
    assert.equal(b.making().length, 1);
    b.update([], T + i * 5000);
    b.settle(['gone'], i === 2 ? [item('gone', 'not_found')] : [], T + i * 5000);
  }
  assert.equal(b.making().length, 0);
});

test('100 at once, times in the future, no times at all', () => {
  const b = board();
  b.update(Array.from({ length: 100 }, (_, i) => item(`j${i}`, 'queued', i % 3 ? T + i * 1e6 : null)), T);
  assert.equal(b.making().length, 100);
  assert.ok(b.making().every((j) => j.created <= T));
  b.update(Array.from({ length: 100 }, (_, i) => item(`j${i}`, 'completed', i % 3 ? T + i * 1e6 : null)), T + 5000);
  assert.equal(b.making().length, 0);
  assert.equal(b.results().length, 12);
});

test('messages; what is saved; a damaged file', () => {
  const b = board();
  b.update([item('n', 'nsfw', T, { title: 'my secret prompt', url: 'https://media.example.com/x' }), item('f', 'failed', T, { error: 'Too\nlong for "a secret"' }), item('c', 'canceled'), item('g', 'failed')], T);
  assert.match(b.results().find((r) => r.id === 'n').message, /filter saw adult content/);
  assert.deepEqual(['f', 'c', 'g'].map((id) => b.results().find((r) => r.id === id).message), ['Too long for "a secret"', 'Cancelled.', 'Higgsfield could not make this one.']);
  const saved = JSON.stringify(b.saved());
  assert.doesNotMatch(saved, /secret|media\.example/);
  const again = board();
  again.open(JSON.parse(saved));
  assert.equal(again.results().length, 4);
  assert.ok(again.results().every((r) => !r.live));
  assert.equal(again.results().find((r) => r.id === 'f').message, 'Higgsfield could not make this one.');
  for (const bad of [null, {}, { results: 5, durations: 7 }, { results: [null, {}, { id: 'x', at: 1, created: 1, state: 'odd' }], durations: { a: ['x', -1], b: null } }]) board().open(bad);
});

test('cleared stays cleared, and what comes later appears', () => {
  const b = board();
  b.update([item('a', 'completed'), item('m', 'queued')], T + 1000);
  b.clear(T + 2000);
  b.update([item('a', 'completed'), item('m', 'completed'), item('z', 'completed', T + 3000)], T + 5000);
  assert.deepEqual(b.results().map((r) => r.id).sort(), ['m', 'z']);
});
