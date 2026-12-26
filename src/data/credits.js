// The snapshot item of a kind that has credits instead of money (Higgsfield). No amount, no currency, no tokens.

const NOTHING = { state: 'off', message: '', host: null };

/** part: { status, view } as in src/higgsfield/index.js, or null while that part is not there. */
export function creditsItem(p, part, { warnAt = 80 } = {}) {
  const { state, message: why } = part?.status ?? NOTHING;
  const { credits = null, making = [], results = [] } = (state === 'on' && part?.view) || {};
  const known = credits && Number.isFinite(credits.left) ? { ...credits } : null;
  const of = known && known.of > 0 ? known.of : null;
  const pct = of ? Math.min(100, Math.max(0, ((of - known.left) / of) * 100)) : null;
  let status = 'ok';
  let message = '';
  if (state === 'connecting') [status, message] = ['setup', 'Finish signing in in the browser.'];
  else if (state === 'broken') [status, message] = ['error', why || 'Sign in again in the settings.'];
  else if (state !== 'on') [status, message] = ['setup', 'Sign in to Higgsfield in the settings.'];
  else if (!known) [status, message] = ['empty', why || 'Asking for the credits…'];
  else {
    message = why || '';
    const seen = pct === null ? 0 : Math.round(pct);
    if (known.left <= 0) [status, message] = ['over', 'All credits are used.'];
    else if (seen >= warnAt) [status, message] = ['warn', `${Math.min(99, seen)}% of the credits are used.`];
  }
  return {
    id: p.id, kind: p.kind, name: p.name, icon: p.icon, color: p.color, title: p.name,
    status, message, pct, spent: null, budget: null, left: null,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, tokensLeft: null,
    estimated: false, flat: false, plan: null, forecast: null, history: [], windows: [], breakdown: [],
    credits: known, making: making.map((m) => ({ ...m })), results: results.map((r) => ({ ...r })),
  };
}
