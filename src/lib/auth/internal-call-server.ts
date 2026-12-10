/**
 * The server's own calls to a few of its own routes (#171). After a restart the server picks its
 * work up again through Play's routes (instrumentation-node.ts: shared code may not import Play,
 * so it can't call them in-process), and the scheduled batch asks three prompt-writing routes for
 * its prompts. With sign-in on and no PROMPT_API_TOKEN those calls had no way in: each got 401,
 * was logged, and nothing resumed.
 *
 * The key: random, made once per process at start (beginInternalCalls, from instrumentation-node),
 * kept in memory only — on globalThis, because the proxy and instrumentation are separate bundles
 * in one process. Never written, logged or sent to a page. The proxy accepts it only:
 * - on the routes in INTERNAL_CALL_PATHS, by POST — no other route, whatever it is sent with;
 * - from this machine: the one address Next recorded for the connection (x-forwarded-for, set
 *   from the socket when the request has none) is a loopback address, and no proxy header names
 *   another. A caller on another machine can write those headers itself, so the key is the lock;
 *   the address check turns away anything relayed by a reverse proxy, which adds the visitor's.
 *
 * A call let in by the key carries no user: the routes it opens act on the work each saved job
 * records, as its own owner (each job keeps its owner; nothing runs as the administrator).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';

/** The header the server's own calls carry the key in. */
export const INTERNAL_CALL_HEADER = 'x-castcut-internal-call';

/** The only routes the key opens. */
export const INTERNAL_CALL_PATHS: ReadonlySet<string> = new Set([
  // Work picked up after a restart (instrumentation-node.ts). Each only resumes what was saved.
  '/api/scene-runs/server/resume',
  '/api/cut/renders/resume',
  '/api/script-episode/writer/resume',
  '/api/script-episode/autopilot/resume',
  '/api/film/read-lines/job/resume',
  '/api/film/ready-to-cut/resume',
  // The scheduled batch's prompts (server-scheduled-batch.ts): words from the LLM, no user data.
  '/api/topics/batch',
  '/api/random-scene',
  '/api/nsfw-generate',
]);

const SECRET_KEY = Symbol.for('castcut.internalCallSecret');
type Holder = { [SECRET_KEY]?: string };

/** Make this process's key, once. Only the server's start-up calls it (instrumentation-node.ts). */
export function beginInternalCalls(): void {
  const holder = globalThis as Holder;
  holder[SECRET_KEY] ??= randomBytes(32).toString('base64url');
}

/** This process's key, or null before start-up made one (then nothing is let in by it). */
export function internalCallSecret(): string | null {
  return (globalThis as Holder)[SECRET_KEY] ?? null;
}

/** Test hook: forget the key (a new process). */
export function resetInternalCallsForTest(): void {
  delete (globalThis as Holder)[SECRET_KEY];
}

/** An IP address of this machine's loopback (127.0.0.0/8, ::1, or IPv4 127.x mapped into IPv6). */
export function isLoopbackAddress(address: string | null | undefined): boolean {
  const value = (address ?? '').trim().toLowerCase();
  if (!value) return false;
  if (value === '::1' || value === '0:0:0:0:0:0:0:1') return true;
  const v4 = value.startsWith('::ffff:') ? value.slice(7) : value;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/** A host name that is this machine's loopback: localhost, or a loopback address. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return host === 'localhost' || isLoopbackAddress(host);
}

function sameSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The request came from this machine, as far as Next recorded it (see the file's note). */
function fromLoopback(headers: Headers): boolean {
  const forwarded = (headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map(part => part.trim())
    .filter(Boolean);
  if (forwarded.length !== 1 || !isLoopbackAddress(forwarded[0])) return false;
  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp && !isLoopbackAddress(realIp)) return false;
  return !headers.get('forwarded');
}

/**
 * One of the server's own calls: a POST to a route the key opens, carrying this process's key,
 * from this machine. Anything else is decided as before (the proxy's usual checks).
 */
export function isInternalCall(request: {
  method: string;
  pathname: string;
  headers: Headers;
}): boolean {
  if (request.method.toUpperCase() !== 'POST') return false;
  if (!INTERNAL_CALL_PATHS.has(request.pathname)) return false;
  const expected = internalCallSecret();
  const provided = request.headers.get(INTERNAL_CALL_HEADER)?.trim();
  if (!expected || !provided || !sameSecret(provided, expected)) return false;
  return fromLoopback(request.headers);
}

/**
 * The headers for one of the server's own calls to `url`: the operator's PROMPT_API_TOKEN when
 * set (as before), else this process's key — only for a route the key opens and only to a
 * loopback address, so the key never leaves the machine.
 */
export function internalCallHeaders(url: URL): Record<string, string> {
  const token = process.env.PROMPT_API_TOKEN?.trim();
  if (token) return { Authorization: `Bearer ${token}` };
  const secret = internalCallSecret();
  if (!secret || !INTERNAL_CALL_PATHS.has(url.pathname) || !isLoopbackHost(url.hostname)) return {};
  return { [INTERNAL_CALL_HEADER]: secret };
}
