/**
 * Where this server fetches its own paths (/api/…, /media/…) from (2026-12-08): PROMPT_API_URL
 * when set, else 127.0.0.1 on the port it listens on. PORT is that port: Next 16
 * (next/dist/server/lib/start-server.js, on 'listening') sets process.env.PORT to the bound port
 * for `next start -p N`, `next dev -p N` and the standalone server.js alike. A server bound to one
 * non-loopback address (HOSTNAME=192.168.1.5) is not reachable at 127.0.0.1: set PROMPT_API_URL. Never the request's Host header: a route's
 * `new URL(request.url).origin` is built from it, so a request sent with `Host: 10.0.0.5` made the
 * server fetch "its own" path from 10.0.0.5.
 */
export function serverOwnOrigin(): string {
  const configured = process.env.PROMPT_API_URL?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
    } catch {
      // Not an address: the loopback default below.
    }
  }
  const port = Number(process.env.PORT?.trim());
  return `http://127.0.0.1:${Number.isInteger(port) && port > 0 && port < 65536 ? port : 47832}`;
}

/**
 * `raw` as a URL on this server's own origin when it names one of the app's paths: a relative
 * path (`/media/…`), or an absolute URL on the origin the page was opened at (`pageOrigin`, from
 * the request: trusted for its path only, never as the host to contact). Null otherwise.
 */
export function ownPathUrl(raw: string, pageOrigin?: string | null): URL | null {
  const own = serverOwnOrigin();
  const trimmed = raw.trim();
  if (trimmed.startsWith('/')) {
    // `//host/x` and `/\host/x` resolve to another host: not an own path.
    if (trimmed[1] === '/' || trimmed.includes('\\')) return null;
    return new URL(trimmed, own);
  }
  if (!pageOrigin) return null;
  try {
    const url = new URL(trimmed);
    if (url.origin !== new URL(pageOrigin).origin) return null;
    return new URL(`${url.pathname}${url.search}`, own);
  } catch {
    return null;
  }
}

/**
 * This server at a loopback address, for its own calls that carry its internal key
 * (auth/internal-call-server.ts, #171), which never leave the machine: serverOwnOrigin() when that
 * is loopback, else 127.0.0.1 on the port it listens on. PROMPT_API_URL is often the public
 * address (emails link to it), reached through a reverse proxy: not where the key may go.
 */
export function serverLoopbackOrigin(): string {
  const own = serverOwnOrigin();
  const host = new URL(own).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) {
    return own;
  }
  const port = Number(process.env.PORT?.trim());
  return `http://127.0.0.1:${Number.isInteger(port) && port > 0 && port < 65536 ? port : 47832}`;
}
