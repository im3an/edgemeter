// Light or dark. The page follows the system until somebody presses the button. Whoever presses it back to what the system
// says follows the system again. The script in the head of index.html has already set the first one.
const KEY = 'edgemeter-theme';
const root = document.documentElement;
const button = document.getElementById('night');
const system = matchMedia('(prefers-color-scheme: dark)');
const wanted = () => (system.matches ? 'dark' : 'light');
const other = () => (root.dataset.theme === 'dark' ? 'light' : 'dark');

function stored(value) {
  try {
    if (value === undefined) return localStorage.getItem(KEY);
    if (value) localStorage.setItem(KEY, value); else localStorage.removeItem(KEY);
  } catch { /* storage is switched off: the choice lasts as long as the page */ }
  return null;
}

function set(theme) {
  root.dataset.theme = theme;
  button.setAttribute('aria-pressed', String(theme === 'dark'));
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(root).getPropertyValue('--mist').trim();
}

/** The picture of the other theme is only loaded once somebody is about to press the button. */
let picture = null;
function load() {
  picture ??= Object.assign(new Image(), { src: other() === 'dark' ? 'wall-dark.jpg' : 'wall.jpg' });
  return picture.decode().catch(() => {});
}
for (const type of ['pointerenter', 'pointerdown', 'focus']) button.addEventListener(type, load);

button.addEventListener('click', async () => {
  const theme = other();
  await Promise.race([load(), new Promise((done) => { setTimeout(done, 400); })]); // a slow connection does not hold it up
  stored(theme === wanted() ? null : theme);
  if (document.startViewTransition) document.startViewTransition(() => set(theme)); else set(theme);
});
system.addEventListener('change', () => { if (!stored()) set(wanted()); });
set(root.dataset.theme);
