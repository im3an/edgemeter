// Exchange rates from the European Central Bank, published on working days around 16:00 CET.
import path from 'node:path';
import { httpGet, isObj, readJson, writeAtomic } from './util.js';

export const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const DAY = 86400000;
const RETRY = 3600000;

// Used only until the ECB answers for the first time. Rounded, units per 1 USD, end of 2025.
export const FALLBACK = {
  asOf: '2025-12-31',
  perUsd: {
    USD: 1, EUR: 0.851, GBP: 0.743, CHF: 0.792, JPY: 156.6, CAD: 1.371, AUD: 1.498, NZD: 1.737, SEK: 9.21, NOK: 10.08,
    DKK: 6.36, PLN: 3.59, CZK: 20.6, HUF: 327, RON: 4.33, TRY: 42.9, BRL: 5.48, MXN: 18, INR: 89.9, CNY: 6.99,
    HKD: 7.78, SGD: 1.285, KRW: 1440, ZAR: 16.6, ILS: 3.19, IDR: 16690, MYR: 4.06, PHP: 58.9, THB: 31.5, ISK: 125.6,
  },
};

/** @returns {{asOf:string, perUsd:Record<string, number>}|null} */
export function parseEcb(xml) {
  const asOf = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  const perEur = { EUR: 1 };
  for (const tag of xml.match(/<Cube\s[^>]*>/g) || []) {
    const code = /currency=['"]([A-Z]{3})['"]/.exec(tag)?.[1];
    const rate = Number(/rate=['"]([\d.]+)['"]/.exec(tag)?.[1]);
    if (code && rate > 0 && Number.isFinite(rate)) perEur[code] = rate;
  }
  // The euro has never been near these limits; anything else is a broken document.
  if (!asOf || !(perEur.USD > 0.4 && perEur.USD < 3)) return null;
  const perUsd = {};
  for (const [code, rate] of Object.entries(perEur)) perUsd[code] = rate / perEur.USD;
  return { asOf, perUsd };
}

export function createFx({ cacheDir, fetch, now, log }) {
  const file = cacheDir ? path.join(cacheDir, 'fx.json') : null;
  let rates = null;
  let checkedAt = 0;
  let lastTry = 0;
  let loaded = false;

  async function refresh() {
    if (!loaded) {
      loaded = true;
      const c = file && await readJson(file);
      if (c && typeof c.asOf === 'string' && isObj(c.perUsd) && c.perUsd.USD === 1
        && Object.values(c.perUsd).every((n) => typeof n === 'number' && n > 0)) {
        rates = { asOf: c.asOf, perUsd: c.perUsd };
        checkedAt = Number(c.checkedAt) || 0;
      }
    }
    const t = now();
    if (Math.abs(t - checkedAt) < DAY || Math.abs(t - lastTry) < RETRY) return;
    lastTry = t;
    try {
      const res = await httpGet(fetch, ECB_URL, { timeout: 15000, maxBytes: 1e6, redirect: 'follow' });
      const next = res.status === 200 ? parseEcb(res.text) : null;
      if (!next) throw new Error(res.status === 200 ? 'unreadable answer' : `HTTP ${res.status}`);
      rates = next;
      checkedAt = t;
      if (file) await writeAtomic(file, JSON.stringify({ ...next, checkedAt: t }));
    } catch (err) {
      log(`fx: no new rates from the ECB (${err.message})`);
    }
  }

  /** Units of `code` per USD; null if unknown. */
  function perUsd(code) {
    return rates?.perUsd[code] ?? FALLBACK.perUsd[code] ?? null;
  }

  /**
   * What the snapshot is shown in. A currency nobody has a rate for is shown in USD instead of with a wrong amount.
   * @returns {{currency:string, rate:number, source:'ecb'|'override'|'fallback', asOf:string}}
   */
  function display(settings, t) {
    const { currency, fxOverride } = settings;
    if (fxOverride && currency !== 'USD') {
      return { currency, rate: fxOverride, source: 'override', asOf: new Date(t).toISOString().slice(0, 10) };
    }
    if (rates && rates.perUsd[currency]) return { currency, rate: rates.perUsd[currency], source: 'ecb', asOf: rates.asOf };
    if (currency === 'USD') return { currency, rate: 1, source: 'fallback', asOf: FALLBACK.asOf };
    if (FALLBACK.perUsd[currency]) return { currency, rate: FALLBACK.perUsd[currency], source: 'fallback', asOf: FALLBACK.asOf };
    return { currency: 'USD', rate: 1, source: 'fallback', asOf: FALLBACK.asOf };
  }

  return { refresh, perUsd, display };
}
