// What a coding tool is told about EdgeMeter: the three questions it can ask, and when they are worth asking.
// Every character here is paid for in somebody's context window, so: short.

export const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
/** The answer to a version we do not know, as the specification asks for. The new stateless one (2026-07-28) is not
 *  spoken; Claude Code and Codex ask for it first (`server/discover`) and go on with `initialize` when told so. */
export const FALLBACK = '2025-06-18';

export const INSTRUCTIONS = 'EdgeMeter knows how much of the user\'s AI plan limits and budgets is left. Ask `budget` once before large, long or parallel work, '
  + 'and when the user asks about usage or limits; not on every turn. If little is left, tell the user and suggest a smaller step or a cheaper model; the choice is theirs.';

const PERIODS = ['today', '7d', '30d'];
const hints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const TOOLS = [
  {
    name: 'budget',
    title: 'Budget',
    description: 'What is left of the user\'s plan limits (percent used, reset time, when used up at this pace) and budgets, for each AI tool on this Mac.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Budget', ...hints },
  },
  {
    name: 'usage',
    title: 'Usage by model',
    description: 'Tokens by model and what they cost, or would cost at API prices, over a period.',
    inputSchema: { type: 'object', properties: { period: { type: 'string', enum: PERIODS, default: 'today' } }, additionalProperties: false },
    annotations: { title: 'Usage by model', ...hints },
  },
  {
    name: 'cheaper_models',
    title: 'Cheaper models',
    description: 'Models with lower API list prices than the given one. Prices only, nothing about quality.',
    inputSchema: {
      type: 'object',
      properties: {
        model: { type: 'string', description: 'Model id, e.g. claude-opus-5-6' },
        all_makers: { type: 'boolean', default: false, description: 'Compare with Anthropic, OpenAI and Google, not only the same maker' },
      },
      required: ['model'],
      additionalProperties: false,
    },
    annotations: { title: 'Cheaper models', ...hints },
  },
];

/** The arguments of a call, checked: { args } or { problem }. Unknown members are ignored; they may be new fields of the protocol. */
export function checkArguments(name, given) {
  const a = given ?? {};
  if (typeof a !== 'object' || Array.isArray(a)) return { problem: 'The arguments have to be an object.' };
  if (name === 'usage') {
    const period = a.period ?? 'today';
    return PERIODS.includes(period) ? { args: { period } } : { problem: `period is one of ${PERIODS.join(', ')}.` };
  }
  if (name === 'cheaper_models') {
    if (typeof a.model !== 'string' || !a.model.trim() || a.model.length > 200) return { problem: 'model is missing: the id of the model to compare with.' };
    if (a.all_makers !== undefined && typeof a.all_makers !== 'boolean') return { problem: 'all_makers is true or false.' };
    return { args: { model: a.model.trim(), allMakers: a.all_makers === true } };
  }
  return { args: {} };
}
