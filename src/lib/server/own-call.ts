/**
 * The calls the server still makes to its own routes (the scheduled batch's tick and steps, user
 * maintenance): POSTed to a loopback address (serverLoopbackOrigin), with PROMPT_API_TOKEN when
 * set, never along a redirect. Work resumed after a restart makes no such call
 * (startup-resume-registry.ts). No imports beyond own-origin: instrumentation.ts uses it, and Next
 * compiles that for the edge runtime too.
 */
import { serverLoopbackOrigin } from './own-origin';

/** A call to one of the server's own routes that failed: its HTTP status, or none (unreached). */
export class OwnRouteError extends Error {
  readonly path: string;
  readonly status: number | null;
  readonly origin: string;
  constructor(input: { path: string; status: number | null; origin: string; detail: string }) {
    super(
      input.status === null
        ? `${input.path} unreachable at ${input.origin}: ${input.detail}`
        : `${input.path} failed (${input.status}): ${input.detail}`
    );
    this.name = 'OwnRouteError';
    this.path = input.path;
    this.status = input.status;
    this.origin = input.origin;
  }
}

/** POST `path` on this server; the response when it is OK, else an OwnRouteError. */
export async function postOwnRoute(
  path: string,
  body?: unknown,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error(`Not one of this server's paths: ${path}`);
  }
  const url = new URL(path, serverLoopbackOrigin());
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = process.env.PROMPT_API_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: 'POST',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      // A redirect is an error, not followed.
      redirect: 'error',
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new OwnRouteError({ path, status: null, origin: url.origin, detail });
  }
  if (!response.ok) {
    const message = await response.text().catch(() => response.statusText);
    throw new OwnRouteError({ path, status: response.status, origin: url.origin, detail: message });
  }
  return response;
}
