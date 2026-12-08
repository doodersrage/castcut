import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { assertSafeHttpUrl, isBlockedMetadataHost, isPrivateOrLocalHostname } from './url-safety';

type HostLookup = (hostname: string) => Promise<string[]>;

const systemLookup: HostLookup = async hostname =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map(entry => entry.address);
let hostLookup: HostLookup = systemLookup;

/** Tests only: answer host lookups without DNS (null restores the system resolver). */
export function setHostLookupForTests(lookup: HostLookup | null): void {
  hostLookup = lookup ?? systemLookup;
}

/**
 * A URL the server may fetch on a user's behalf: http(s), and every address its hostname resolves
 * to is public. assertSafeHttpUrl only reads the hostname as written, so a name that resolves to
 * 127.0.0.1 or 192.168.x.x passed and the server fetched the internal service (security audit,
 * 2026-10-11). `allowOrigins` (exact scheme://host:port, e.g. the configured ComfyUI) skip the
 * check — by origin, not hostname: allowing the host 127.0.0.1 opened every port on it.
 */
export async function assertPublicFetchUrl(
  raw: string,
  options: { allowOrigins?: string[] } = {}
): Promise<URL> {
  const url = assertSafeHttpUrl(raw, { allowPrivate: true });
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const allowed = (options.allowOrigins ?? []).flatMap(value => {
    try {
      return [new URL(value).origin];
    } catch {
      return [];
    }
  });
  if (allowed.includes(url.origin)) return url;
  const addresses = isIP(hostname) ? [hostname] : await hostLookup(hostname);
  if (!addresses.length) throw new Error('URL host does not resolve.');
  for (const address of addresses) {
    if (isBlockedMetadataHost(address) || isPrivateOrLocalHostname(address)) {
      throw new Error(
        `URL resolves to a private or local address (${address}), which is not allowed.`
      );
    }
  }
  return url;
}

export type PublicDownload = {
  bytes: Buffer;
  contentType: string;
  /** The address the bytes came from, after any redirects. */
  finalUrl: URL;
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Download a public address's bytes: every hop is checked with assertPublicFetchUrl (a redirect is
 * followed only to another public address, never to a private, loopback or link-local one), and
 * the body is read only up to `maxBytes` — a larger one is refused, not cut short.
 */
export async function downloadPublicUrl(
  raw: string,
  options: {
    maxBytes: number;
    maxRedirects?: number;
    headers?: Record<string, string>;
    timeoutMs?: number;
    /** What the refusal calls the download ("Plugin download"). */
    label?: string;
    /** Every hop must also pass this (a provider's host allowlist); the reason it gives when not. */
    allowUrl?: (url: URL) => boolean;
    refusedUrlText?: string;
    /** Exact origins allowed even when private (an e2e stand-in the server is configured with). */
    allowOrigins?: string[];
  }
): Promise<PublicDownload> {
  const label = options.label ?? 'Download';
  const maxRedirects = options.maxRedirects ?? 5;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 60_000);
  const check = async (address: string): Promise<URL> => {
    const url = await assertPublicFetchUrl(address, { allowOrigins: options.allowOrigins });
    if (options.allowUrl && !options.allowUrl(url)) {
      throw new Error(options.refusedUrlText ?? `${label} address is not an allowed host.`);
    }
    return url;
  };
  let current = await check(raw);
  for (let hop = 0; ; hop += 1) {
    const response = await fetch(current.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: options.headers,
      signal,
    });
    if (REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get('location');
      if (!location) {
        throw new Error(`${label} redirected without a Location (HTTP ${response.status}).`);
      }
      if (hop >= maxRedirects) {
        throw new Error(`${label} redirected more than ${maxRedirects} times.`);
      }
      current = await check(new URL(location, current).toString());
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`${label} failed: HTTP ${response.status}`);
    }
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`${label} exceeds ${options.maxBytes} byte limit.`);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > options.maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error(`${label} exceeds ${options.maxBytes} byte limit.`);
        }
        chunks.push(Buffer.from(value));
      }
    }
    return {
      bytes: Buffer.concat(chunks),
      contentType: response.headers.get('content-type')?.toLowerCase() ?? '',
      finalUrl: current,
    };
  }
}
