/**
 * Where this server fetches its own paths (/api/…, /media/…) from (2026-12-08): PROMPT_API_URL
 * when set, else 127.0.0.1 on the port it listens on (PORT, which `next start` and the standalone
 * server set to the port they bound). Never the request's Host header: a route's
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
