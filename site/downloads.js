// How often the app was downloaded, straight from GitHub. The page itself counts nobody and stores nothing about its visitors.
const API = 'https://api.github.com/repos/im3an/edgemeter/releases?per_page=100';
const EVERY = 90_000; // GitHub answers 60 questions an hour for each address
const box = document.querySelector('[data-downloads]');
const number = new Intl.NumberFormat('en');
let shown = 0;
let asked = 0;

function paint(total) {
  box.querySelector('[data-total]').textContent = number.format(total);
  box.querySelector('[data-word]').textContent = total === 1 ? 'download' : 'downloads';
}

function count(total) {
  if (total < 1 || total === shown) return; // nothing to boast about yet
  const from = box.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches ? Math.max(0, total - 1) : shown;
  box.hidden = false;
  shown = total;
  const begin = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - begin) / 700);
    paint(Math.round(from + (total - from) * (1 - (1 - t) ** 3)));
    if (t < 1 && shown === total) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Every zip of every version. */
export const totalOf = (releases) => releases.flatMap((r) => r.assets ?? []).filter((a) => a.name.endsWith('.zip')).reduce((sum, a) => sum + (a.download_count || 0), 0);

/** The links are right when the page is built, but a release may be younger, or not be there yet. */
function link(releases) {
  const zip = (r, arch) => r.assets?.find((a) => a.name.endsWith(`-${arch}.zip`))?.browser_download_url;
  const newest = releases.find((r) => !r.draft && zip(r, 'arm64') && zip(r, 'x64'));
  if (!newest) return;
  for (const a of document.querySelectorAll('a[href$=".zip"]')) a.href = zip(newest, a.href.includes('x64') ? 'x64' : 'arm64');
}

async function ask() {
  if (document.hidden) return;
  asked = Date.now();
  try {
    const answer = await fetch(API, { headers: { accept: 'application/vnd.github+json' } });
    if (!answer.ok) return;
    const releases = await answer.json();
    count(totalOf(releases));
    link(releases);
  } catch { /* offline, or asked too often: the last number stays */ }
}

ask();
setInterval(ask, EVERY);
document.addEventListener('visibilitychange', () => { if (Date.now() - asked > EVERY) ask(); });
// The own download is counted a little later.
for (const a of document.querySelectorAll('a[href$=".zip"]')) a.addEventListener('click', () => setTimeout(ask, 20_000));
