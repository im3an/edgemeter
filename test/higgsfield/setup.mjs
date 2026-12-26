import fs from 'node:fs';
import path from 'node:path';
import { createHiggsfield } from '../../src/higgsfield/index.js';
import { memorySecrets, nativeImage, startFake, tempDir } from './fake.mjs';

export const on = (options = {}) => ({ providers: [{ kind: 'claude-code', enabled: true, options: {} }, { kind: 'higgsfield', enabled: true, options }] });

/** A fake service and an EdgeMeter in front of it. Everything is cleaned up after the test. */
export async function setup(t, more = {}) {
  const fake = await startFake();
  const secrets = memorySecrets();
  const cacheDir = path.join(tempDir(), 'higgsfield');
  const logs = [];
  const all = [];
  const make = (extra = {}) => {
    const h = createHiggsfield({
      secrets, fetch: (...a) => fake.fetch(...a), openExternal: (url) => fake.browse(url), cacheDir, nativeImage, log: (...a) => logs.push(a.join(' ')),
      lookup: async () => [{ address: '203.0.113.7' }], timing: { idle: 40, making: 15, away: 15, balance: 30, longest: 300, signIn: 2000 }, media: { spare: 0, retry: 1 }, ...more, ...extra,
    });
    all.push(h);
    return h;
  };
  t.after(async () => {
    await Promise.all(all.map((h) => h.stop()));
    await fake.close();
    fs.rmSync(path.dirname(cacheDir), { recursive: true, force: true });
  });
  return { fake, secrets, cacheDir, logs, make };
}

/** Signed in, ring on. */
export async function connected(t, more) {
  const s = await setup(t, more);
  const h = s.make();
  h.configure(on());
  h.start();
  const result = await h.connect();
  if (!result.ok) throw new Error(`${result.message}\n${s.logs.join('\n')}`);
  return { ...s, h };
}
