import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cells, decodeTable, readBalance, readItems, time } from '../../src/higgsfield/answers.js';

const say = (text) => ({ content: [{ type: 'text', text }] });
const sample = fs.readFileSync(new URL('./fixtures/generations.txt', import.meta.url), 'utf8');

test('the compact table', () => {
  const items = readItems(say(sample));
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    id: '1a2b3c4d-0000-4000-8000-000000000001', type: 'image', status: 'completed', model: 'nano_banana_3',
    url: 'https://media.example.com/user_X/hf_20260102_030405_1a2b3c4d.png', fileName: 'hf_20260102_030405_1a2b3c4d.png', created: 1798022859500, title: '', error: '',
  });
  assert.deepEqual([items[1].type, items[1].status, items[1].url], ['video', 'in_progress', '']);
});

test('the same as a list, when the rows do not have the same fields', () => {
  const items = readItems(say(`items[2]:
  - id: a-1
    type: video
    status: queued
    params:
      prompt: "a cat, running"
      tags[2]: x,y
  - id: a-2
    status: completed
    results[1]{url,w}:
      "https://media.example.com/a.png",3
next_cursor: null`));
  assert.deepEqual(items.map((i) => [i.id, i.status, i.title, i.url]), [['a-1', 'queued', 'a cat, running', ''], ['a-2', 'completed', '', 'https://media.example.com/a.png']]);
});

test('structured, JSON, fenced; empty is not the same as not understood', () => {
  const item = { id: 'x', status: 'completed', type: 'image_generation', created_at: '2026-12-23T10:00:00Z', brand_new: [{}] };
  for (const result of [{ structuredContent: { items: [item] } }, { structuredContent: { result: { jobs: [item] } } }, say(JSON.stringify([item])), say(`\`\`\`json\n${JSON.stringify({ items: [item] })}\n\`\`\``)]) {
    assert.deepEqual(readItems(result).map((i) => [i.id, i.type, i.created]), [['x', 'image', Date.UTC(2026, 11, 23, 10)]]);
  }
  for (const text of ['items[0]:\nnext_cursor: null', 'items[0]{id,type}:', 'items: []', '{"items":[]}']) assert.deepEqual(readItems(say(text)), [], text);
  for (const result of [say('Nothing to see'), say(''), {}, { content: 'x' }, { content: [null, { type: 'image' }] }, say('{"items":[1,2]}'), say('null')]) assert.equal(readItems(result), null);
});

test('damaged tables cost rows, never more', () => {
  const items = readItems(say('items[4]{id,status}:\n  a,completed\n  b,c,d\n  "unclosed,completed\n  e,"done"\nid: 3'));
  assert.deepEqual(items.map((i) => i.id), ['a', 'e']);
  assert.deepEqual(readItems(say('items[1]{id,__proto__,status}:\n  a,x,done'))[0].status, 'done');
  for (let n = 0; n < sample.length; n += 7) readItems(say(sample.slice(0, n)));
  const start = performance.now();
  decodeTable('a'.repeat(200_000));
  decodeTable(`${'[1'.repeat(50_000)}\n${'"'.repeat(100_000)}`);
  decodeTable('- a: 1\n'.repeat(20_000));
  assert.ok(performance.now() - start < 1500);
});

test('cells and times', () => {
  assert.deepEqual(cells('a, "b,""c""\\n\\"" ,,null,1.50,true,01,""'), ['a', 'b,"c"\n"', null, null, 1.5, true, '01', '']);
  assert.deepEqual([time(1798022859.69), time(1798022859690), time('1798022859'), time('x'), time(null), time(-1)], [1798022859690, 1798022859690, 1798022859000, null, null, null]);
});

test('the balance', () => {
  assert.deepEqual(readBalance(say('{"credits":1840,"subscription_plan_type":"ultra"}')), { left: 1840, plan: 'ultra' });
  assert.deepEqual(readBalance(say('credits: 12.5\nsubscription_plan_type: free')), { left: 12.5, plan: 'free' });
  assert.deepEqual(readBalance({ structuredContent: { credits: 0 } }), { left: 0, plan: '' });
  for (const text of ['{}', '{"credits":null}', '{"credits":"lots"}', 'credits: many', '[]']) assert.equal(readBalance(say(text)), null);
});
