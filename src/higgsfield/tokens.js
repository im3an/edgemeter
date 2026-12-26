// Keeps the sign-in: in memory and, through secrets.js, in the keychain-encrypted file. Values never leave this folder.

import { Problem, SIGN_IN } from './http.js';
import { checkRecord, refresh, revoke } from './oauth.js';

const ID = 'higgsfield';
const DEAD = { v: 1, dead: true };

export function createTokens({ secrets, fetch, now, log }) {
  let record = null;
  let flight = null;
  let round = 0; // counts sign-ins and sign-outs, so that a late answer cannot bring an old sign-in back

  const save = async (value) => {
    try {
      const { ok } = await secrets.set(ID, value && JSON.stringify(value));
      return ok;
    } catch {
      return false;
    }
  };
  const drop = (old) => revoke({ fetch, record: old }).catch(() => false);

  async function renew() {
    const mine = round;
    const old = record;
    if (!old.refresh) throw new Problem(SIGN_IN, 'signin');
    let next;
    try {
      next = await refresh({ fetch, record: old, now });
    } catch (err) {
      if (err.kind === 'signin' && mine === round) {
        record = null;
        await save(DEAD);
      }
      if (err.why) log(`higgsfield: ${err.why}`);
      throw err;
    }
    if (mine !== round) {
      drop(next);
      throw new Problem('Cancelled.', 'cancelled');
    }
    record = next;
    // The old refresh token may be worth nothing now. If this fails, the sign-in lasts until EdgeMeter quits.
    if (!(await save(next)) && mine === round) log('higgsfield: the renewed sign-in could not be saved');
  }

  return {
    /** 'on' | 'off' | 'dead' | 'later' (stored, but secrets.load() is not done) | a sentence that says why the stored sign-in cannot be read */
    load() {
      const problem = secrets.problems?.()[ID];
      if (problem) return 'The saved sign-in cannot be read. Sign in again, or restart EdgeMeter and allow access to the keychain.';
      const text = secrets.get(ID);
      if (!text) return secrets.flags?.()[ID] ? 'later' : 'off';
      try {
        record = checkRecord(JSON.parse(text));
      } catch {
        record = null;
      }
      return record ? 'on' : 'dead';
    },
    has: () => record !== null,
    /** The access token. `rejected`: the one the server just turned down. */
    async access(rejected) {
      if (!record) throw new Problem(SIGN_IN, 'signin');
      const stale = rejected === undefined ? record.renewAt !== null && now() >= record.renewAt : record.access === rejected;
      if (flight || stale) await (flight ??= renew().finally(() => { flight = null; }));
      if (!record) throw new Problem(SIGN_IN, 'signin');
      return record.access;
    },
    /** For tokens that are not going to be used. */
    giveBack: drop,
    /** True if it could be stored. If not, nothing is kept. */
    async adopt(next) {
      round += 1;
      const mine = round;
      record = next;
      if (await save(next)) return true;
      if (mine === round) record = null;
      await drop(next);
      return false;
    },
    /** { removed, told }: gone from this computer; the server knows. Only the first counts as signed out. */
    async forget() {
      round += 1;
      const old = record;
      record = null;
      const removed = await save(null);
      return { removed, told: old ? await drop(old) : true };
    },
    /** Resolves when no renewal is under way: its result would be lost if the app quit now. */
    settled: async () => { await flight?.catch(() => {}); },
  };
}
