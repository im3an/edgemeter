// The one file with project data: which folder used how many tokens of which model on which day, and what the user has
// set for it. Nothing else: no titles, no prompts, no names of sessions. Only this user can read it (0600).
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeFileAtomic } from '../main/store.js';
import { isObj } from '../data/util.js';
import { COUNTED } from './counts.js';
import { usable } from './roots.js';

export const VERSION = 1;
const OURS = /^projects\.(?:json|json\.\d+\.[0-9a-f]+\.tmp|corrupt-\d+\.json)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const COUNTS = 6;
const isTool = (tool) => Object.hasOwn(COUNTED, tool);

const amount = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const time = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
const text = (v, max) => (typeof v === 'string' && v && v.length <= max ? v : null);

function daysOf(raw) {
  const days = new Map();
  for (const [day, tools] of Object.entries(isObj(raw) ? raw : {})) {
    if (!DAY.test(day) || !isObj(tools)) continue;
    const cells = new Map();
    for (const [tool, rows] of Object.entries(tools)) {
      if (!isTool(tool)) continue;
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!Array.isArray(r) || typeof r[0] !== 'string' || !Number.isInteger(r[1]) || !Number.isInteger(r[2])) continue;
        cells.set(`${tool}|${r[1]}|${r[2]}|${r[0]}`, Array.from({ length: COUNTS }, (_, i) => amount(r[i + 3])));
      }
    }
    if (cells.size) days.set(day, cells);
  }
  return days;
}

function projectOf(raw) {
  if (!isObj(raw) || !Number.isInteger(raw.key) || raw.key < 1 || !usable(raw.folder)) return null;
  const b = raw.budget;
  const told = isObj(raw.told) && typeof raw.told.month === 'string'
    ? { month: raw.told.month, warnAt: Number(raw.told.warnAt) || 0, warn: raw.told.warn === true, over: raw.told.over === true } : null;
  return {
    key: raw.key, folder: path.resolve(raw.folder), was: (Array.isArray(raw.was) ? raw.was : []).filter(usable).slice(-5), mark: text(raw.mark, 64),
    moved: (Array.isArray(raw.moved) ? raw.moved : []).filter(usable).slice(-5),
    name: text(raw.name, 200), color: /^#[0-9a-f]{6}$/.test(raw.color) ? raw.color : null, icon: /^[a-z]{1,16}$/.test(raw.icon) ? raw.icon : null,
    budget: isObj(b) && amount(b.amount) && /^[A-Z]{3}$/.test(b.currency) ? { amount: b.amount, currency: b.currency, rate: amount(b.rate) || null } : null,
    told, lastUsed: time(raw.lastUsed) ?? 0, days: daysOf(raw.days),
  };
}

/** What was counted lately: [{ tool, from, answers: [[project, day, [key, …]], …] }]; see counts.js. */
function latelyOf(raw) {
  return (Array.isArray(raw) ? raw : []).filter((l) => isObj(l) && isTool(l.tool) && time(l.from) !== null && Array.isArray(l.answers))
    .map(({ tool, from, answers }) => ({
      tool, from,
      answers: answers.filter((a) => Array.isArray(a) && Number.isInteger(a[0]) && DAY.test(a[1]) && Array.isArray(a[2])).map(([p, day, keys]) => [p, day, keys.filter(Number.isInteger)]),
    }));
}

export function createFile({ dir, log = () => {} }) {
  const file = path.join(dir, 'projects.json');
  let locked = false; // there is something that cannot be read: it must not be written over
  return {
    /** Is there anything of it, copies of a damaged file included? */
    exists() {
      try {
        return fs.readdirSync(dir).some((name) => OURS.test(name));
      } catch {
        return false;
      }
    },
    /** What was saved, or null. */
    load() {
      const { value, error, backup } = readJson(file);
      locked = Boolean(error) && !backup;
      if (error) log(`projects: the data could not be read (${error.code ?? error.name})`); // the message may quote it
      if (!value) return null;
      if (value.version !== VERSION) {
        locked = true; // of a newer EdgeMeter
        log('projects: the data was written by another version');
        return null;
      }
      const seen = new Set();
      return {
        since: time(value.since) ?? 0,
        zones: (Array.isArray(value.zones) ? value.zones : []).filter((z) => Array.isArray(z) && time(z[0]) !== null && text(z[1], 64)),
        read: Object.fromEntries(Object.entries(isObj(value.read) ? value.read : {}).filter(([tool, t]) => isTool(tool) && time(t) !== null)),
        lately: latelyOf(value.lately),
        vague: (Array.isArray(value.vague) ? value.vague : []).filter((d) => DAY.test(d)),
        places: (Array.isArray(value.places) ? value.places : []).filter((p) => Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string'
          && time(p[2]) !== null && Number.isInteger(p[3]) && time(p[4]) !== null),
        projects: (Array.isArray(value.projects) ? value.projects : []).map(projectOf).filter((p) => p && !seen.has(p.key) && seen.add(p.key)),
      };
    },
    /** Throws if it cannot be written. */
    save(data) {
      if (locked) throw Object.assign(new Error('locked'), { code: 'ELOCKED' });
      writeFileAtomic(file, `${JSON.stringify({ version: VERSION, ...data })}\n`);
    },
    /** Everything that was ever written, copies of damaged files included. Throws if something is left. */
    remove() {
      let names;
      try {
        names = fs.readdirSync(dir);
      } catch (err) {
        if (err.code === 'ENOENT') return;
        throw err;
      }
      for (const name of names) if (OURS.test(name)) fs.rmSync(path.join(dir, name), { force: true });
      locked = false;
    },
  };
}
