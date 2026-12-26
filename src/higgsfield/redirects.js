// Electron's fetch cannot show where a redirect leads: with redirect 'manual' it only fails. The download has to know,
// because it checks every address before it goes there. So in that one case the address is asked for once more through
// net.request, which reports it, and handed back as an ordinary 3xx response.

const CANCELLED = 'Redirect was cancelled';

/** fetch: the app's own; request(options): net.request of the same session. */
export function createRedirectFetch({ fetch, request }) {
  const locate = (url, { headers, signal }) => new Promise((resolve, reject) => {
    const ask = request({ url, redirect: 'manual', credentials: 'omit' });
    const stop = () => {
      ask.abort();
      reject(signal.reason);
    };
    const end = (settle, value) => {
      signal?.removeEventListener('abort', stop);
      settle(value);
      ask.abort();
    };
    for (const [name, value] of Object.entries(headers ?? {})) ask.setHeader(name, value);
    ask.on('redirect', (status, _method, location) => end(resolve, new Response(null, { status, headers: { location } })));
    ask.on('response', () => end(reject, new Error('no redirect any more')));
    ask.on('error', (err) => end(reject, err));
    signal?.addEventListener('abort', stop, { once: true });
    ask.end();
  });
  return async (url, options = {}) => {
    try {
      return await fetch(url, options);
    } catch (err) {
      const plainGet = !options.method || options.method === 'GET';
      if (options.redirect !== 'manual' || err?.message !== CANCELLED) throw err;
      return plainGet ? locate(String(url), options) : new Response(null, { status: 307 });
    }
  };
}
