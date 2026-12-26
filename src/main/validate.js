// Checks on everything that crosses from the renderer into the main process.

import { ORIGIN } from './protocol.js';
import { isProviderId } from './secrets.js';

const MAX_SETTINGS_BYTES = 512 * 1024;
const fail = (what) => { throw new TypeError(`Invalid ${what}`); };

/** Only the top frame of our own page may talk to us. senderFrame is null once the frame is gone. */
export function isTrustedSender(event, webContents) {
  const frame = event.senderFrame;
  return Boolean(webContents && event.sender === webContents && frame && frame.parent === null
    && typeof frame.url === 'string' && frame.url.startsWith(`${ORIGIN}/`));
}

export const check = {
  bool: (v) => (typeof v === 'boolean' ? v : fail('flag')),
  providerId: (v) => (isProviderId(v) ? v : fail('provider id')),
  settings(v) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) fail('settings');
    let text;
    try {
      text = JSON.stringify(v);
    } catch {
      fail('settings');
    }
    if (text.length > MAX_SETTINGS_BYTES) fail('settings');
    return JSON.parse(text);
  },
  secret(v) {
    if (v === null) return null;
    if (typeof v !== 'string') fail('key');
    const s = v.trim();
    // Keys travel in HTTP headers: printable ASCII only.
    if (s.length > 4096 || !/^[\x21-\x7e]*$/.test(s)) fail('key');
    return s;
  },
  oneOf: (v, list, what) => (list.includes(v) ? v : fail(what)),
  /** Ids of permission requests are random; anything else was not made by us. */
  requestId: (v) => (typeof v === 'string' && /^[\w-]{8,128}$/.test(v) ? v : fail('request')),
  /** Results of Higgsfield, projects, MCP servers, rules: whatever main has given out as an id. No path has this form. */
  itemId: (v, what = 'id') => (typeof v === 'string' && /^[\w-][\w.-]{0,127}$/.test(v) ? v : fail(what)),
  // eslint-disable-next-line no-control-regex
  sessionId: (v) => (typeof v === 'string' && v.length > 0 && v.length <= 300 && !/[\u0000-\u001f\u007f]/.test(v) ? v : fail('session')),
  text: (v) => (typeof v === 'string' && v.length <= 200_000 ? v : fail('text')),
  plainObject: (v, what) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : fail(what)),
  dragPhase: (v) => (v === 'start' || v === 'move' || v === 'end' ? v : fail('drag phase')),
  coordinate: (v) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e6 ? v : fail('coordinate')),
  httpsUrl(v) {
    if (typeof v !== 'string' || v.length > 2048) fail('link');
    let url;
    try {
      url = new URL(v);
    } catch {
      fail('link');
    }
    if (url.protocol !== 'https:' || url.username || url.password) fail('link');
    return url.href;
  },
};
