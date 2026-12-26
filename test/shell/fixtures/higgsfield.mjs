// The real part in front of the fake service of test/higgsfield, driven through globalThis.fakeHiggsfield.
import { app } from 'electron';
import * as real from '../../../src/higgsfield/index.js';
import { nativeImage, startFake } from '../../higgsfield/fake.mjs';

export const { TOOLS, WEB_URL } = real;
const fake = await startFake();
globalThis.fakeHiggsfield = fake;
app.on('will-quit', () => fake.close());

export function createRedirectFetch(network) {
  fake.network = network;
  return (...a) => fake.fetch(...a);
}
export function createHiggsfield(options) {
  fake.options = options;
  return real.createHiggsfield({
    ...options, nativeImage, openExternal: (url) => { fake.opened = url; return fake.hold ? null : fake.browse(url); },
    lookup: async () => [{ address: '203.0.113.7' }], timing: { idle: 100, making: 50, away: 100, balance: 100, longest: 300, signIn: 5000 }, media: { spare: 0, retry: 1 },
  });
}
