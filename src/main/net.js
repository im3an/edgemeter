// Network access for the data engine: Chromium's stack (system proxy and certificates) in a session of its own that
// lives in memory, so there are no cookies and no cache on disk.

import { net, session } from 'electron';

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

/** Encrypted connections only, except to this very computer. */
export function isAllowedRequest(url) {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' || (protocol === 'http:' && LOOPBACK.test(hostname));
  } catch {
    return false;
  }
}

/** { fetch, request }: request(options) is net.request in the same session, under the same rule. */
export function createNetwork(version) {
  const ses = session.fromPartition('edgemeter-data', { cache: false });
  ses.setUserAgent(`EdgeMeter/${version}`);
  ses.setSpellCheckerLanguages([]); // see lockDown in overlay.js
  ses.setSpellCheckerEnabled(false);
  // Response.url is always empty here, so a redirect to an unencrypted address can only be caught on its way.
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isAllowedRequest(details.url) }));
  return {
    fetch: (url, options) => ses.fetch(String(url), { ...options, credentials: 'omit' }),
    request: (options) => net.request({ ...options, session: ses, credentials: 'omit', useSessionCookies: false }),
  };
}
