// Keeps macOS from suspending the app (App Nap) while a coding tool waits for an answer: a frozen app holds up the tool.
// It also keeps the Mac from going to sleep, so not for longer than LIMIT_MS after the newest request. If the app is then
// suspended, the tool gives up and asks in the terminal. The screen may go dark at any time.

export const LIMIT_MS = 10 * 60_000;

export function createAwake({ powerSaveBlocker, log = () => {}, now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  let id = null;
  let timer = null;
  let arrived = new Map(); // id -> when it came; only requests that can be answered here

  function hold(wanted) {
    if (wanted === (id !== null)) return;
    try {
      if (wanted) id = powerSaveBlocker.start('prevent-app-suspension');
      else {
        const old = id;
        id = null;
        powerSaveBlocker.stop(old);
      }
    } catch (err) {
      log('power save blocker:', err);
    }
  }
  function look() {
    clearTimer(timer);
    timer = null;
    const left = Math.max(-Infinity, ...arrived.values()) + LIMIT_MS - now();
    hold(left > 0);
    if (left > 0) timer = setTimer(look, left);
  }

  return {
    /** The open requests of src/permissions, whenever they change. Those that are only announced hold up no tool. */
    requests(list) {
      arrived = new Map(list.filter((r) => r.answerable).map((r) => [r.id, arrived.get(r.id) ?? now()]));
      look();
    },
    stop() {
      arrived.clear();
      look();
    },
  };
}
