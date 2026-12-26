// The real engine without the internet: no test may ask the ECB for rates or GitHub for prices. globalThis.offline: what it wanted.
import { createEngine as real } from '../../../src/data/engine.js';

export function createEngine(options) {
  globalThis.offline = [];
  return real({
    ...options,
    async fetch(url) {
      globalThis.offline.push(String(url));
      throw new TypeError('fetch failed');
    },
  });
}
