/**
 * The server's own calls to its resume routes after a restart (#171, instrumentation-node.ts).
 * Sent with the operator's token to the server's own origin (own-origin.ts), or without one with
 * this process's internal key (auth/internal-call-server.ts) to a loopback address. Never along a
 * redirect: the key or token would go wherever it pointed.
 *
 * A start-up call that fails is said: a log line and, with server storage, a notice for the
 * administrator naming what didn't resume and why — once per start for each call. Before, a 401
 * was only logged and nothing resumed.
 */
import { internalCallHeaders } from '../auth/internal-call-server';
import { serverLoopbackOrigin, serverOwnOrigin } from './own-origin';

/** The outcome of one of the server's own calls. */
export type OwnCallResult =
  { ok: true; response: Response } | { ok: false; status?: number; reason: string };

/** When this process started its calls: each failed start-up call is said once per start. */
const STARTED_AT = Date.now();

/**
 * POST `path` on this server, as the server itself. Never throws: a refusal or an unreachable
 * server comes back as `{ ok: false, reason }`, in words an administrator can act on.
 */
export async function postOwnRoute(
  path: string,
  body?: unknown,
  fetchImpl: typeof fetch = fetch
): Promise<OwnCallResult> {
  // With the operator's token: the server's own origin, as before. Without one: a loopback address,
  // the only place the internal key is sent.
  const token = process.env.PROMPT_API_TOKEN?.trim();
  const url = new URL(path, token ? serverOwnOrigin() : serverLoopbackOrigin());
  const headers = internalCallHeaders(url);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: 'POST',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      // A redirect is an error, not followed: neither the key nor the token goes elsewhere.
      redirect: 'error',
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: token
        ? `The server couldn't reach itself at ${url.origin} (${detail}). If it listens on another address, set PROMPT_API_URL to it.`
        : `The server couldn't reach itself at ${url.origin} (${detail}). Without PROMPT_API_TOKEN it calls itself on this machine's loopback address; if it listens only on another address (HOSTNAME), set PROMPT_API_TOKEN.`,
    };
  }
  if (response.ok) return { ok: true, response };
  const said = (await response.text().catch(() => '')).trim().slice(0, 300);
  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      status: response.status,
      reason: token
        ? `Sign-in refused the server's own call (HTTP ${response.status}${said ? `: ${said}` : ''}). Check that this server was started with the PROMPT_API_TOKEN it has now.`
        : `Sign-in refused the server's own call (HTTP ${response.status}${said ? `: ${said}` : ''}): its start-up key wasn't accepted. Setting PROMPT_API_TOKEN lets it sign in with that instead.`,
    };
  }
  return {
    ok: false,
    status: response.status,
    reason: `The server's own call failed (HTTP ${response.status}${said ? `: ${said}` : ''}).`,
  };
}

/** Tell the administrator (a notice; the log line is the caller's) that `what` didn't happen. */
export async function noticeOwnCallFailed(input: {
  /** One per start for each: a route path or a job's name. */
  key: string;
  title: string;
  reason: string;
}): Promise<void> {
  try {
    const { isAuthEnabled } = await import('../auth/store');
    const { installAdministratorId } = await import('../comfyui/file-access-server');
    // Sign-in on: the administrator's alone (it names the server's settings). No administrator to
    // tell: the log line is all there is.
    const owner = isAuthEnabled() ? installAdministratorId() : '';
    if (owner === null) return;
    const { addServerNotice } = await import('../sqlite/server-notices');
    addServerNotice({
      key: `own-call:${input.key}:${STARTED_AT}`,
      owner,
      tone: 'danger',
      title: input.title,
      body: input.reason,
    });
  } catch (error) {
    console.warn('[startup] could not write the notice:', error);
  }
}

/**
 * One start-up call: `path` POSTed once. A failure is logged and said to the administrator
 * (`what`: the work, as a notice's title names it — "Scene runs"). True when it went through.
 */
export async function startupCall(
  path: string,
  what: string,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const result = await postOwnRoute(path, undefined, fetchImpl);
  if (result.ok) return true;
  console.warn(`[startup] ${what} didn't resume (${path}): ${result.reason}`);
  await noticeOwnCallFailed({
    key: path,
    title: `${what} didn't resume after the restart`,
    reason: `${result.reason} Once that is fixed, restarting the app picks the work up again.`,
  });
  return false;
}
