// V8 remembers the time zone. Chromium tells its pages when the user travels or changes it, but nobody tells the main
// process: "today" would go on starting at the old midnight until the app is restarted.

const current = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Node drops the remembered zone whenever TZ is written or deleted, also if it was never set. */
const forget = () => { if (process.env.TZ === undefined) delete process.env.TZ; };

/** Returns a function that brings Date up to date if the zone has changed since the last call. */
export function createZoneWatch({ zone = current, reset = forget } = {}) {
  let last = zone();
  return () => {
    const next = zone();
    if (next === last) return false;
    last = next;
    reset();
    return true;
  };
}
