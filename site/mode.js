// Light or dark. Follows the system until the visitor chooses the other one; the script in the page's head sets it before the first paint.
const root = document.documentElement;
const button = document.getElementById('mode');
const system = matchMedia('(prefers-color-scheme: light)');
const ofSystem = () => (system.matches ? 'light' : 'dark');
const stored = (change) => { try { return change(localStorage); } catch { return null; } }; // may be forbidden

function set(mode) {
  root.dataset.theme = mode;
  button.setAttribute('aria-label', mode === 'light' ? 'Dark mode' : 'Light mode');
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(root).getPropertyValue('--ground').trim();
}
button.addEventListener('click', () => {
  const mode = root.dataset.theme === 'light' ? 'dark' : 'light';
  // Back to what the system says: nothing to remember, and it is followed again.
  stored((s) => (mode === ofSystem() ? s.removeItem('theme') : s.setItem('theme', mode)));
  set(mode);
});
system.addEventListener('change', () => { if (!stored((s) => s.getItem('theme'))) set(ofSystem()); });
set(root.dataset.theme);
