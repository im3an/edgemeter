/** Smallest suggestion: nobody plans a budget of 0.35. */
const LEAST = 5;

/** Budget per 30 days for a spending: rounded up to half a step of its size (612 -> 650, 23 -> 25). null without spending. */
export function friendlyBudget(spent) {
  if (!Number.isFinite(spent) || spent <= 0) return null;
  if (spent <= LEAST) return LEAST;
  const step = 10 ** Math.floor(Math.log10(spent)) / 2;
  return Math.ceil(spent / step - 1e-9) * step;
}
