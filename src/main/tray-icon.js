// The menu bar ring, drawn as a raw bitmap. Without a colour it is made for a macOS template image, which uses only the
// alpha channel. With one, the arc has that colour and the track is a grey that shows on light and dark.
import { MONEYLESS_KINDS } from '../shared/defaults.js';
import { contrast, themed } from '../shared/themes.js';

export const ICON_SIZE = 18;

const coverage = (distance) => Math.min(1, Math.max(0, 0.5 - distance)); // distance to the shape's edge, in pixels

const TRACK = 140;
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** `color` moved towards black or white until it can be told from the menu bar. */
export function readable(color, dark) {
  const bar = dark ? '#262626' : '#ffffff';
  let c = channels(color);
  const hex = () => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  for (let i = 0; i < 60 && contrast(hex(), bar) < 3; i += 1) c = c.map((v) => Math.round(dark ? Math.min(255, v + 6) : v * 0.95));
  return hex();
}

/**
 * The colour of the ring: that of the tool closest to its limit. null: a plain one that follows the menu bar, when
 * nothing is measured and in the theme without colours.
 */
export function ringColor(items, theme, dark) {
  if (theme?.name === 'mono') return null;
  const top = (items ?? []).filter((i) => Number.isFinite(i.pct) && !MONEYLESS_KINDS.includes(i.kind)).reduce((a, i) => (a && a.pct >= i.pct ? a : i), null);
  return top && /^#[0-9a-f]{6}$/i.test(top.color) ? readable(themed(top.color, theme), dark) : null;
}

/**
 * percent: 0..∞ or null (unknown: only the faint track). color: '#rrggbb' or null. rgba: the byte order of the
 * platform's bitmaps, true for RGBA and false for BGRA. Colours are multiplied by alpha, as those bitmaps want it.
 * Returns { width, height, buffer }.
 */
export function ringBitmap(percent, scale = 1, { color = null, rgba = false } = {}) {
  const paint = color && channels(color);
  const size = ICON_SIZE * scale;
  const buffer = Buffer.alloc(size * size * 4);
  const c = size / 2;
  const radius = 6.25 * scale;
  const half = 1.25 * scale;
  const part = typeof percent === 'number' && Number.isFinite(percent) ? Math.min(1, Math.max(0, percent / 100)) : 0;
  const sweep = part * 2 * Math.PI;
  const end = { x: c + radius * Math.sin(sweep), y: c - radius * Math.cos(sweep) };

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = x + 0.5 - c;
      const dy = y + 0.5 - c;
      const r = Math.hypot(dx, dy);
      const ring = coverage(Math.abs(r - radius) - half);
      let drawn = 0; // how much of the pixel the value covers
      if (part >= 1) {
        drawn = Math.max(ring, coverage(r - 2.4 * scale)); // full: closed ring with a dot
      } else if (part > 0) {
        const angle = (Math.atan2(dx, -dy) + 2 * Math.PI) % (2 * Math.PI);
        const arc = angle <= sweep ? ring : 0;
        const caps = Math.max(
          coverage(Math.hypot(dx, dy + radius) - half),
          coverage(Math.hypot(x + 0.5 - end.x, y + 0.5 - end.y) - half),
        );
        drawn = Math.max(arc, caps);
      }
      const at = (y * size + x) * 4;
      if (!paint) {
        buffer[at + 3] = Math.round(Math.max(ring * 0.3, drawn) * 255);
        continue;
      }
      const track = ring * 0.5 * (1 - drawn);
      buffer[at + 3] = Math.round((drawn + track) * 255);
      for (let i = 0; i < 3; i += 1) buffer[at + (rgba ? i : 2 - i)] = Math.round(paint[i] * drawn + TRACK * track);
    }
  }
  return { width: size, height: size, buffer };
}

/** Redraw only when the picture would change. */
export const ringStep = (percent) => (typeof percent === 'number' && Number.isFinite(percent)
  ? Math.min(100, Math.max(0, Math.round(percent))) : -1);
