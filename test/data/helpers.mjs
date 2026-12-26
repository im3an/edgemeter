import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEngine } from '../../src/data/engine.js';
import { defaultSettings } from '../../src/shared/defaults.js';

/** Round prices, so expected amounts can be worked out in one's head. USD per 1M tokens. */
const filler = {};
for (let i = 0; i < 40; i += 1) for (const f of ['claude-old', 'gpt-old', 'gemini-old']) filler[`${f}-${i}`] = { i: 1, o: 2 };
export const PRICES = {
  asOf: '2026-12-01',
  source: 'test',
  models: {
    ...filler,
    'claude-opus-5-6': { i: 4, o: 20, r: 0.4, w: 5, h: 8, s: 0.01, u: 1.1 },
    'claude-fable-5-2': { i: 10, o: 50, r: 1, w: 12.5, h: 20, s: 0.01, u: 1.1, f: 2 },
    'claude-haiku-5-5': { i: 1, o: 5, r: 0.1, w: 1.25, h: 2, t: { k: 100, i: 5, o: 25, r: 0.5, w: 6.25, h: 10 } },
    'claude-sonnet-4-5': { i: 3, o: 15, r: 0.3, w: 3.75, h: 6 },
    'claude-sonnet-4-5-20250929': { i: 3, o: 15, r: 0.3, w: 3.75, h: 6 },
    'gpt-5.5': { i: 5, o: 30, r: 0.5, t: { k: 272, i: 10, o: 45, r: 1 } },
    'gpt-5.5-mini': { i: 1, o: 4, r: 0.1 },
    'gpt-dated-2026-01-01': { i: 7, o: 7 },
    'gpt-dated-2026-05-01': { i: 8, o: 8 },
    'gemini-3.8-flash': { i: 1, o: 4, r: 0.1 },
    'gemini-2.5-pro': { i: 1.25, o: 10, r: 0.125, t: { k: 200, i: 2.5, o: 15, r: 0.25 } },
  },
};

export const ECB_XML = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01"><gesmes:subject>Reference rates</gesmes:subject>
<Cube><Cube time='2026-12-24'><Cube currency='USD' rate='1.2500'/><Cube currency='GBP' rate='0.8750'/><Cube currency='JPY' rate='175.00'/></Cube></Cube></gesmes:Envelope>`;

export function response(body, { status = 200, url } = {}) {
  const res = new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  if (url) Object.defineProperty(res, 'url', { value: url });
  return res;
}

export const offline = async () => { throw new TypeError('fetch failed'); };

export function sandbox(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'edgemeter-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (rel, content, append = false) => {
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    const text = typeof content === 'string' || Buffer.isBuffer(content) ? content : content.map((l) => `${JSON.stringify(l)}\n`).join('');
    (append ? appendFileSync : writeFileSync)(file, text);
    return file;
  };
  return { dir, write, append: (rel, content) => write(rel, content, true) };
}

/** Budgets per 30 days that most tests count on; the app itself starts without any. */
const BUDGETS = { codex: 100, 'claude-code': 100, 'gemini-cli': 50, 'anthropic-api': 100, 'openai-api': 100, openrouter: 50, higgsfield: null, feed: null };

export function settingsWith(changes = {}, kinds = null) {
  const s = { ...defaultSettings({ locale: 'en-US' }), ...changes };
  if (!changes.providers) s.providers = s.providers.map((p) => ({ ...p, budget: BUDGETS[p.kind] }));
  if (kinds) {
    s.providers = s.providers.map((p) => ({ ...p, enabled: kinds.includes(p.kind), ...(changes.provider || {}) }));
    delete s.provider;
  }
  return s;
}

/** Engine on a temp home with a clock and settings the test can turn. */
export function engineOn(home, settings, options = {}) {
  const ctl = { settings, time: options.time ?? Date.now(), logged: [] };
  ctl.engine = createEngine({
    home, cacheDir: null, getSettings: () => ctl.settings, now: () => ctl.time, fetch: offline, log: (m) => ctl.logged.push(m), bundledPrices: PRICES, env: {}, ...options,
  });
  return ctl;
}

let n = 0;
export function claudeLine({ id = `msg_${n += 1}`, req = `req_${id}`, ts = Date.now(), model = 'claude-opus-5-6', usage = {}, ...rest } = {}) {
  return {
    type: 'assistant', uuid: `u${n += 1}`, sessionId: 's1', timestamp: new Date(ts).toISOString(), ...(req ? { requestId: req } : {}),
    message: { id, model, role: 'assistant', type: 'message', content: [{ type: 'text', text: 'x' }], usage: { input_tokens: 0, output_tokens: 0, ...usage } },
    ...rest,
  };
}
export const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
