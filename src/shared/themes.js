// Colour themes. The body itself stays pure black in all of them: it has to melt into the screen edge and the notch.
//
// A theme replaces the eight stock colours (the ones a tool starts with and the swatches offer) by its own, one for
// one. A colour the user mixed is not a stock colour, so no theme touches it.

export const STOCK = ['#a78bfa', '#e8636f', '#4ff0b7', '#f0a35e', '#6cb6ff', '#c4c4cc', '#ffd166', '#d4f24a'];
const HEX = /^#[0-9a-f]{6}$/i;

const theme = (name, accent, colors, code, more = {}) => ({ name, accent, colors, allow: '#57e39b', deny: '#ff7b80', code, ...more });

/** code: command, flag, string, number, keyword, path, variable, operator, comment */
const code = (command, flag, string, number, keyword, path, variable, operator, comment) => ({ command, flag, string, number, keyword, path, variable, operator, comment });

export const THEMES = {
  original: theme('Original', '#8ab4ff', STOCK,
    code('#7ee7c1', '#8ab4ff', '#ffd08a', '#f5a97f', '#c3a6ff', '#dfe3ea', '#ff9aa2', '#a7adb8', '#8f95a1')),
  neon: theme('Neon', '#5ef1ff', ['#b18cff', '#ff4f8b', '#3dffa8', '#ff9a3d', '#3dc8ff', '#d5d9e6', '#f6ff52', '#b6ff2e'],
    code('#3dffa8', '#5ef1ff', '#f6ff52', '#ff9a3d', '#ff7ac6', '#e6e9f5', '#c39bff', '#a3a9bd', '#8d93a8'), { allow: '#3dffa8', deny: '#ff6b98' }),
  pastel: theme('Pastel', '#c8b6ff', ['#c8b6ff', '#ffb3ba', '#b5ead7', '#ffd6a5', '#a9d6ff', '#dcdce4', '#fdf3a7', '#cfe59a'],
    code('#b5ead7', '#a9d6ff', '#ffd6a5', '#ffc3a0', '#d9c9ff', '#e8e8ef', '#ffb3ba', '#b3b3be', '#9a9aa6'), { allow: '#b5ead7', deny: '#ffb3ba' }),
  ocean: theme('Ocean', '#4fc3f7', ['#7c9cff', '#ff8a80', '#4dd0c4', '#ffc27a', '#4fc3f7', '#b9c7d6', '#e6ee9c', '#a8e06c'],
    code('#5fe0d3', '#74cdfa', '#c5e99b', '#ffc27a', '#9db4ff', '#d8e4f0', '#ffa39b', '#97a9bb', '#8497aa'), { allow: '#4ddbb9', deny: '#ff8f86' }),
  sunset: theme('Sunset', '#ff9e64', ['#d18cff', '#ff5f6d', '#ffc371', '#ff9e64', '#ff8fb1', '#d9c7c0', '#ffe08a', '#c6d65f'],
    code('#ffc371', '#ff9ebc', '#ffe08a', '#ff9e64', '#dba4ff', '#f3e3dc', '#ff8f98', '#bba9a2', '#a3928c'), { allow: '#a5e07a', deny: '#ff6f7d' }),
  forest: theme('Forest', '#9bd770', ['#b4a0e5', '#e98074', '#66d19e', '#e0b15e', '#7fc8d8', '#c5cbb9', '#dbe06f', '#a9d64f'],
    code('#8ee3a8', '#8fd3e2', '#dbe06f', '#e8bd72', '#c5b4f0', '#e2e8d8', '#f0968b', '#a4ad98', '#8f9984'), { allow: '#7fdc95', deny: '#f08a7e' }),
  mono: theme('Mono', '#ffffff', ['#f2f2f5', '#d2d2d8', '#ffffff', '#b6b6be', '#e2e2e7', '#a2a2ab', '#c6c6cd', '#ececf0'],
    code('#ffffff', '#c9c9d0', '#dedee3', '#dedee3', '#ffffff', '#e8e8ec', '#c9c9d0', '#a2a2ab', '#97979f'), { allow: '#ffffff', deny: '#ffffff' }),
};

/** settings.theme: { name, accent: null | '#rrggbb' (own accent instead of the theme's), code: colour code and commands }. */
export const DEFAULT_THEME = { name: 'original', accent: null, code: true };

export function normalizeTheme(raw) {
  const t = raw && typeof raw === 'object' ? raw : {};
  return {
    name: Object.hasOwn(THEMES, String(t.name)) ? String(t.name) : DEFAULT_THEME.name,
    accent: typeof t.accent === 'string' && HEX.test(t.accent) ? t.accent.toLowerCase() : null,
    code: t.code !== false,
  };
}

/** The colour to draw a tool in. Anything that is not a stock colour is the user's own and comes back unchanged. */
export function themed(color, choice) {
  const i = STOCK.indexOf(String(color).toLowerCase());
  return i < 0 ? color : THEMES[normalizeTheme(choice).name].colors[i];
}

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** `hex` over black at `share` (0..1), as a solid colour: cheaper to draw than transparency and never lets the desktop through. */
export const shade = (hex, share) => `#${channels(hex).map((c) => Math.round(c * share).toString(16).padStart(2, '0')).join('')}`;
export function luminance(hex) {
  const [r, g, b] = channels(hex).map((c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

/** CSS variables of a theme. */
export function themeVars(choice) {
  const chosen = normalizeTheme(choice);
  const t = THEMES[chosen.name];
  let accent = chosen.accent ?? t.accent;
  // An own accent can be as dark as the user likes; it is lifted until it can be seen on black.
  for (let i = 0; i < 40 && contrast(accent, '#000000') < 4.5; i += 1) accent = `#${channels(accent).map((c) => Math.min(255, c + 8).toString(16).padStart(2, '0')).join('')}`;
  const vars = {
    '--accent': accent, '--accent-dim': shade(accent, 0.2), '--on-accent': contrast(accent, '#000000') >= 7 ? '#000000' : contrast(accent, '#ffffff') > contrast(accent, '#000000') ? '#ffffff' : '#000000',
    '--allow': t.allow, '--allow-dim': shade(t.allow, 0.17), '--deny': t.deny, '--deny-dim': shade(t.deny, 0.17),
  };
  for (const [part, color] of Object.entries(t.code)) vars[`--code-${part}`] = chosen.code ? color : '#ffffff';
  return vars;
}

/** Sets the variables on an element; everything inside inherits them. */
export function applyTheme(element, choice) {
  for (const [name, value] of Object.entries(themeVars(choice))) element.style.setProperty(name, value);
}
