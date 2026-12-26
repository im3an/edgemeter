// Rebuilds src/data/prices.json, the price table shipped with the app, from LiteLLM's public list.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PRICES_URL, compactFromLiteLLM, saneUpdate } from '../src/data/prices.js';

const file = fileURLToPath(new URL('../src/data/prices.json', import.meta.url));
let old = null;
try {
  old = JSON.parse(readFileSync(file, 'utf8'));
} catch { /* first run */ }

const res = await fetch(PRICES_URL, { signal: AbortSignal.timeout(60000) });
if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
const table = compactFromLiteLLM(await res.json(), new Date().toISOString().slice(0, 10));
if (!saneUpdate(table, old || table)) {
  throw new Error('The new table looks wrong (too small, or many prices moved more than tenfold). Nothing was written.');
}
const rows = Object.entries(table.models).map(([id, e]) => `    ${JSON.stringify(id)}: ${JSON.stringify(e)}`);
writeFileSync(file, `{\n  "asOf": ${JSON.stringify(table.asOf)},\n  "source": ${JSON.stringify(table.source)},\n  "models": {\n${rows.join(',\n')}\n  }\n}\n`);
const changed = old ? Object.keys(table.models).filter((k) => JSON.stringify(old.models[k]) !== JSON.stringify(table.models[k])).length : rows.length;
console.log(`${rows.length} models as of ${table.asOf}, ${changed} new or changed.`);
