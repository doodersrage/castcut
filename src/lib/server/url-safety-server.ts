import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { assertSafeHttpUrl, isBlockedMetadataHost, isPrivateOrLocalHostname } from './url-safety';

type HostLookup = (hostname: string) => Promise<string[]>;

const systemLookup: HostLookup = async hostname =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map(entry => entry.address);
let hostLookup: HostLookup = systemLookup;

/** Tests only: answer host lookups without DNS (null restores the system resolver). */
export function setHostLookupForTests(lookup: HostLookup | null): void {
  hostLookup = lookup ?? systemLookup;
}

function originsOf(values: readonly string[] | undefined): string[] {
  return (values ?? []).flatMap(value => {
    try {
      return [new URL(value).origin];
    } catch {
      return [];
    }
  });
}

/**
 * A URL the server may fetch on a user's behalf: http(s), and every address its hostname resolves
 * to is public. assertSafeHttpUrl only reads the hostname as written, so a name that resolves to
 * 127.0.0.1 or 192.168.x.x passed and the server fetched the internal service (security audit,
 * 2026-10-11). `allowOrigins` (exact scheme://host:port, e.g. the configured ComfyUI) skip the
 * check — by origin, not hostname: allowing the host 127.0.0.1 opened every port on it.
 *
 * A check only: a fetch made afterwards by name looks the name up again. To fetch what was
 * checked, use pinnedFetch (below).
 */
export async function assertPublicFetchUrl(
  raw: string,
  options: { allowOrigins?: string[] } = {}
): Promise<URL> {
  const url = assertSafeHttpUrl(raw, { allowPrivate: true });
  if (originsOf(options.allowOrigins).includes(url.origin)) return url;
  return (await resolveFetchTarget(raw, options)).url;
}

export type FetchTargetOptions = {
  /** Exact origins whose addresses may be private (the configured ComfyUI, the app itself). */
  allowOrigins?: string[];
  /** Any private address may be used (WEBHOOK_ALLOW_PRIVATE). Metadata addresses never. */
  allowPrivate?: boolean;
};

/** A URL and the addresses its host answered, every one checked; IPv4 first, then the rest. */
export type FetchTarget = { url: URL; address: string; addresses: string[] };

/**
 * Look a URL's host up once and check every address it answers: never a cloud metadata address,
 * and public unless the origin is allowed. Returns the checked addresses to connect to, so the
 * fetch goes where the check looked (pinnedFetch): the first, then the others in turn when one
 * can't be connected to.
 */
export async function resolveFetchTarget(
  raw: string,
  options: FetchTargetOptions = {}
): Promise<FetchTarget> {
  const url = assertSafeHttpUrl(raw, { allowPrivate: true });
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const privateAllowed =
    options.allowPrivate === true || originsOf(options.allowOrigins).includes(url.origin);
  const addresses = isIP(hostname) ? [hostname] : await hostLookup(hostname);
  if (!addresses.length) throw new Error('URL host does not resolve.');
  for (const address of addresses) {
    if (isBlockedMetadataHost(address)) {
      throw new Error(
        `URL resolves to a blocked metadata address (${address}), which is not allowed.`
      );
    }
    if (!privateAllowed && isPrivateOrLocalHostname(address)) {
      throw new Error(
        `URL resolves to a private or local address (${address}), which is not allowed.`
      );
    }
  }
  const ordered = [
    ...addresses.filter(address => isIP(address) === 4),
    ...addresses.filter(address => isIP(address) !== 4),
  ];
  return { url, address: ordered[0]!, addresses: ordered };
}

/** Errors that mean no connection was made to that address, so another may be tried safely. */
const CONNECT_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
  'ETIMEDOUT',
]);

/**
 * One request to a checked target: to its first address, then each other checked address in turn
 * while the connection itself fails (a request that reached a server is never sent again).
 */
async function sendToTarget(target: FetchTarget, init: PinnedRequest): Promise<Response> {
  const addresses = target.addresses?.length ? target.addresses : [target.address];
  let lastError: unknown = null;
  for (const address of addresses) {
    try {
      return await pinnedTransport(target.url, address, init);
    } catch (error) {
      lastError = error;
      const code = (error as { code?: unknown } | null)?.code;
      if (init.signal?.aborted || typeof code !== 'string' || !CONNECT_ERROR_CODES.has(code)) {
        throw error;
      }
    }
  }
  throw lastError;
}

export type PinnedRequest = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
};

/** Sends one request for `url` over a connection to `address`. */
export type PinnedTransport = (url: URL, address: string, init: PinnedRequest) => Promise<Response>;

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * node:http(s) with the socket's lookup answered by `address`: the URL, the Host header and TLS
 * (SNI and the certificate's name) still use the name, but no second DNS answer is asked for.
 * Bodies are not decompressed, so `Accept-Encoding: identity` is sent.
 */
/** Tests only: extra certificate authorities the socket transport trusts (null: the system's). */
let testTrustedCa: string | null = null;
export function setPinnedTlsCaForTests(ca: string | null): void {
  testTrustedCa = ca;
}

export const nodePinnedTransport: PinnedTransport = (url, address, init) => {
  const family = isIP(address) === 6 ? 6 : 4;
  const client = url.protocol === 'https:' ? https : http;
  const headers: Record<string, string> = { 'accept-encoding': 'identity', ...init.headers };
  return new Promise((resolve, reject) => {
    const request = client.request(
      url,
      {
        method: init.method ?? 'GET',
        headers,
        signal: init.signal,
        agent: false,
        ...(testTrustedCa ? { ca: testTrustedCa } : {}),
        lookup: ((
          _hostname: string,
          options: { all?: boolean },
          callback: (...args: unknown[]) => void
        ) => {
          if (options?.all) callback(null, [{ address, family }]);
          else callback(null, address, family);
        }) as unknown as http.RequestOptions['lookup'],
      },
      response => {
        const status = response.statusCode ?? 502;
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) {
            for (const entry of value) responseHeaders.append(name, entry);
          } else if (value != null) {
            responseHeaders.set(name, String(value));
          }
        }
        const empty = NULL_BODY_STATUSES.has(status) || init.method === 'HEAD';
        if (empty) response.resume();
        resolve(
          new Response(
            empty ? null : (Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>),
            { status, statusText: response.statusMessage, headers: responseHeaders }
          )
        );
      }
    );
    request.on('error', reject);
    request.end(init.body);
  });
};

let pinnedTransport: PinnedTransport = nodePinnedTransport;

/** Tests only: send pinned requests through `next` (null restores the socket transport). */
export function setPinnedTransportForTests(next: PinnedTransport | null): void {
  pinnedTransport = next ?? nodePinnedTransport;
}

/**
 * Fetch `raw` over a connection to an address that passed resolveFetchTarget's check (2026-12-08):
 * checking a name and then fetching it by name let a name answer a public address to the check
 * and a private one to the fetch (DNS rebinding). Redirects are never followed: a 3xx comes back
 * as it is, for the caller to check its Location like any other address.
 */
export async function pinnedFetch(
  raw: string,
  init: PinnedRequest & FetchTargetOptions = {}
): Promise<Response> {
  return fetchResolvedTarget(await resolveFetchTarget(raw, init), init);
}

/** Send one request to a target resolveFetchTarget checked, over a connection to its address. */
export function fetchResolvedTarget(
  target: FetchTarget,
  init: PinnedRequest = {}
): Promise<Response> {
  return sendToTarget(target, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  });
}

export type PublicDownload = {
  bytes: Buffer;
  contentType: string;
  /** The address the bytes came from, after any redirects. */
  finalUrl: URL;
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Download a public address's bytes: every hop is checked with resolveFetchTarget and fetched
 * from the address that was checked (a redirect is followed only to another public address, never
 * to a private, loopback or link-local one), and the body is read only up to `maxBytes` — a
 * larger one is refused, not cut short.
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
  const check = async (address: string): Promise<FetchTarget> => {
    const target = await resolveFetchTarget(address, { allowOrigins: options.allowOrigins });
    if (options.allowUrl && !options.allowUrl(target.url)) {
      throw new Error(options.refusedUrlText ?? `${label} address is not an allowed host.`);
    }
    return target;
  };
  let target = await check(raw);
  for (let hop = 0; ; hop += 1) {
    const current = target.url;
    const response = await sendToTarget(target, {
      method: 'GET',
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
      target = await check(new URL(location, current).toString());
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
