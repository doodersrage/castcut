/**
 * May a run's account still have the server render for it? Asked when the server picks up a run
 * after a restart, before each step it takes (day/run-service-server.ts), and before the job
 * watcher queues a lost job again (server/run-watcher-server.ts). The features are the ones the
 * start routes check (api/scene-runs/server, the MCP start): one list, one rule.
 */
import { findUserById, isAuthEnabled, userCanAccessFeature } from './store';

/** What a server run renders with, so what its account needs: Play and the ComfyUI API. */
export const SERVER_RUN_FEATURES = ['play', 'comfyui-api'] as const;

/** A run's scope ("user:<id>", or "global" with sign-in off) as its account's id ('' for none). */
export const ownerOfRunScope = (scope: string) =>
  scope.startsWith('user:') ? scope.slice('user:'.length) : '';

/**
 * Why the run's account may no longer have it rendered, or null when it may. With sign-in off there
 * are no accounts: always null. With sign-in on the run's scope names its account; one gone,
 * disabled, or without a feature in SERVER_RUN_FEATURES may not (userCanAccessFeature, the start's
 * check). A "global" run under sign-in (started with it off) has no account and may not either.
 */
export function runOwnerRefusal(scope: string): string | null {
  if (!isAuthEnabled()) return null;
  const ownerId = ownerOfRunScope(scope);
  if (!ownerId) return 'sign-in is on and this run, started with it off, has no account';
  const owner = findUserById(ownerId);
  if (!owner) return "the run's account no longer exists";
  if (!owner.enabled) return "the run's account is disabled";
  for (const feature of SERVER_RUN_FEATURES) {
    if (!userCanAccessFeature(owner, feature)) {
      return `access to ${feature} is blocked for the run's account`;
    }
  }
  return null;
}

export const JOB_OWNER_RETRY_WAITS_MS = [500, 1000] as const;

export type JobOwnerCheck = { ok: true } | { ok: false; reason: string; transient: boolean };

/**
 * Single, non-retrying account check that distinguishes a lookup failure (`transient: true`) from
 * a real refusal (`transient: false`) by value rather than by matching message text.
 */
export function checkJobOwner(owner: string | null | undefined, did: string): JobOwnerCheck {
  try {
    if (!isAuthEnabled()) return { ok: true };
    const id = owner?.trim() ?? '';
    if (!id) {
      return {
        ok: false,
        reason:
          'sign-in is on and no account is recorded (as when it was asked for with sign-in off)',
        transient: false,
      };
    }
    const account = findUserById(id);
    if (!account) {
      return { ok: false, reason: `the account that ${did} no longer exists`, transient: false };
    }
    return account.enabled
      ? { ok: true }
      : { ok: false, reason: `the account that ${did} is disabled`, transient: false };
  } catch (error) {
    console.error('[run-owner] a job’s account could not be looked up:', error);
    return {
      ok: false,
      reason: `the account that ${did} could not be looked up`,
      transient: true,
    };
  }
}

/**
 * Why a job kept on the server (a queued render, a line read) may not go on for the account that
 * asked for it, or null when it may; `did`: what the account did ("lined it up"). Single try, no
 * wait. With sign-in off always null. With sign-in on the account must exist and be enabled,
 * nothing more; one that can't be told or looked up may not.
 */
export function jobOwnerRefusal(owner: string | null | undefined, did: string): string | null {
  const result = checkJobOwner(owner, did);
  return result.ok ? null : result.reason;
}

const defaultWait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Async account check for job runners: retries only when {@link checkJobOwner} reports a transient
 * lookup failure, waiting between tries ({@link JOB_OWNER_RETRY_WAITS_MS} by default: 500 ms, then
 * 1000 ms). Real refusals (gone, disabled, missing id) return immediately with no wait.
 */
export function jobOwnerRefusalWithRetry(
  owner: string | null | undefined,
  did: string,
  options?: {
    check?: (owner: string | null | undefined, did: string) => JobOwnerCheck;
    wait?: (ms: number) => Promise<void>;
    waitsMs?: readonly number[];
  }
): string | null | Promise<string | null> {
  const check = options?.check ?? checkJobOwner;
  const wait = options?.wait ?? defaultWait;
  const waitsMs = options?.waitsMs ?? JOB_OWNER_RETRY_WAITS_MS;
  const first = check(owner, did);
  if (first.ok) return null;
  if (!first.transient || waitsMs.length === 0) return first.reason;
  return (async () => {
    for (let attempt = 0; attempt < waitsMs.length; attempt += 1) {
      await wait(waitsMs[attempt]!);
      const result = check(owner, did);
      if (result.ok) return null;
      if (!result.transient || attempt + 1 >= waitsMs.length) return result.reason;
    }
    return first.reason;
  })();
}
