// What a page shows of a project: a name, a short hint, a colour. And the titles of sessions, made fit to be shown.
import path from 'node:path';
import { hash53 } from '../data/util.js';
import { STOCK } from '../shared/themes.js';

/** Characters nobody sees, which can turn a line around or make two different names look the same. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}\u115f\u1160\u3164\uffa0]/gu;
/** Joins emoji (a family, a flag, a colour of skin); between letters it hides something. */
const JOINER = /(?<=\p{Extended_Pictographic}[\ufe0f\u{1f3fb}-\u{1f3ff}]?)\u200d(?=\p{Extended_Pictographic})/gu;

const LONGEST = 10_000; // of what is looked at; the first prompt of a session can be a whole book

/** One line without hidden characters, at most `max` characters long. */
export function clean(text, max) {
  const line = String(text).slice(0, LONGEST).toWellFormed().replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, ' ').replace(JOINER, '\ue000')
    .replace(HIDDEN, (c) => (c === '\ue000' ? '\u200d' : '')).replace(/\s+/gu, ' ').trim();
  const letters = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(line.slice(0, max * 8))].map((s) => s.segment);
  return letters.length > max ? `${letters.slice(0, max - 1).join('').trimEnd()}…` : letters.join('');
}

export const automaticName = (folder, home) => (folder === home ? 'Home folder' : clean(path.basename(folder), 80) || 'Folder without a name');
/** Always the same one for a project, and still the same after it was renamed. */
export const automaticColor = (p) => STOCK[hash53(p.was[0] ?? p.folder) % STOCK.length];

/** key -> hint: the folder above; two or three of them where the same name would stand there twice. Never the whole path. */
export function hintsFor(projects, home) {
  const hint = (folder, depth) => {
    if (folder === home) return '';
    const above = path.dirname(folder);
    if (above === home) return '~';
    const parts = above.split(path.sep).filter(Boolean);
    return parts.slice(-depth).map((p) => clean(p, 40)).join('/') || path.sep;
  };
  const hints = new Map(projects.map((p) => [p.key, hint(p.folder, 1)]));
  for (const depth of [2, 3]) {
    const same = new Map();
    for (const p of projects) {
      const both = `${p.shown.toLowerCase()}\n${hints.get(p.key)}`;
      same.set(both, [...same.get(both) ?? [], p]);
    }
    for (const list of same.values()) if (list.length > 1) for (const p of list) hints.set(p.key, hint(p.folder, depth));
  }
  return hints;
}
