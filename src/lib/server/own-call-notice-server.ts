/**
 * Tell whoever runs the server that its own work didn't happen (#171: a resume after a restart
 * that failed, startup-resume-registry.ts). A danger notice: to the administrator with sign-in
 * on (it names the server's set-up, not a user's job), to the local user with sign-in off. With
 * sign-in on and no administrator there is no one to tell: the log line is all there is.
 * One notice per key per start (the process's boot id, sqlite/server-jobs.ts). Never throws.
 */

export type OwnCallNoticeDeps = {
  authEnabled: () => boolean;
  /** The install's administrator (comfyui/file-access-server.ts); null when there is none. */
  administratorId: () => string | null;
  add: (notice: {
    key: string;
    owner: string;
    tone: 'danger';
    title: string;
    body: string;
  }) => void;
  boot: () => string;
};

async function defaultDeps(): Promise<OwnCallNoticeDeps> {
  const [{ isAuthEnabled }, { installAdministratorId }, { addServerNotice }, { serverJobBoot }] =
    await Promise.all([
      import('../auth/store'),
      import('../comfyui/file-access-server'),
      import('../sqlite/server-notices'),
      import('../sqlite/server-jobs'),
    ]);
  return {
    authEnabled: isAuthEnabled,
    administratorId: installAdministratorId,
    add: addServerNotice,
    boot: serverJobBoot,
  };
}

export async function noticeOwnCallFailed(
  input: { key: string; title: string; reason: string },
  deps?: OwnCallNoticeDeps
): Promise<'admin' | 'local' | 'none'> {
  try {
    const use = deps ?? (await defaultDeps());
    let owner = '';
    if (use.authEnabled()) {
      const admin = use.administratorId();
      if (!admin) {
        console.warn(`[startup] No administrator account to tell: ${input.title}. ${input.reason}`);
        return 'none';
      }
      owner = admin;
    }
    use.add({
      key: `own-call:${input.key}:${use.boot()}`,
      owner,
      tone: 'danger',
      title: input.title,
      body: input.reason,
    });
    return owner ? 'admin' : 'local';
  } catch (error) {
    console.warn('[startup] could not write the notice:', error);
    return 'none';
  }
}

/** The jobs that still call the server's own routes (own-call.ts), as a notice names them. */
export const OWN_ROUTE_JOBS = {
  'scheduled-batch': 'The scheduled batch',
  maintenance: "The server's user maintenance",
} as const;
export type OwnRouteJob = keyof typeof OWN_ROUTE_JOBS;

/** Why a call to the server's own route failed, in words an administrator can act on. */
export function ownRouteFailureReason(
  error: unknown,
  input: { authEnabled: boolean; tokenSet: boolean }
): string {
  const failed = error as { status?: unknown; origin?: unknown; message?: unknown } | null;
  const status = typeof failed?.status === 'number' ? failed.status : null;
  const origin = typeof failed?.origin === 'string' ? failed.origin : 'its loopback address';
  const detail = error instanceof Error ? error.message : String(error);
  if (status === 401 || status === 403) {
    if (input.authEnabled && !input.tokenSet) {
      return 'Sign-in is on and no server token (PROMPT_API_TOKEN) is set, so the server’s call to its own route was refused. Set PROMPT_API_TOKEN to let it run.';
    }
    return `The server’s call to its own route was refused (HTTP ${status}). Check that the server was started with the PROMPT_API_TOKEN it has now.`;
  }
  if (status === null && /unreachable/.test(detail)) {
    return `The server couldn’t reach itself at ${origin}. It calls its own routes on 127.0.0.1 at its PORT, so a server bound only to a LAN address can’t run this. (${detail})`;
  }
  return detail;
}

/** Each job's failure is said once per start (globalThis: one per process). */
function saidOwnRouteJobs(): Set<string> {
  const scope = globalThis as { __castcutOwnRouteSaid?: Set<string> };
  return (scope.__castcutOwnRouteSaid ??= new Set());
}

/** Test hook: as a new start. */
export function resetOwnRouteNoticesForTest(): void {
  saidOwnRouteJobs().clear();
}

/**
 * The first failed call of `job` this start: said in a danger notice (noticeOwnCallFailed), naming
 * the job and why. Later failures of the same job are only logged by the caller. True when this
 * call said it.
 */
export async function noticeOwnRouteFailed(
  job: OwnRouteJob,
  error: unknown,
  deps?: OwnCallNoticeDeps
): Promise<boolean> {
  const said = saidOwnRouteJobs();
  if (said.has(job)) return false;
  said.add(job);
  let authEnabled = false;
  try {
    authEnabled = deps ? deps.authEnabled() : (await import('../auth/store')).isAuthEnabled();
  } catch {
    // Unknown: worded as without sign-in.
  }
  await noticeOwnCallFailed(
    {
      key: `own-route:${job}`,
      title: `${OWN_ROUTE_JOBS[job]} didn't run`,
      reason: ownRouteFailureReason(error, {
        authEnabled,
        tokenSet: Boolean(process.env.PROMPT_API_TOKEN?.trim()),
      }),
    },
    deps
  );
  return true;
}
