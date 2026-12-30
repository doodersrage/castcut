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

/**
 * Why a job kept on the server (a queued render, a line read) may not go on for the account that
 * asked for it, or null when it may; `did`: what the account did ("lined it up"). Asked just before
 * the job starts, in its own words for whoever reads it. With sign-in off always null. With sign-in
 * on the account must exist and be enabled, nothing more; one that can't be told or looked up may
 * not.
 */
export function jobOwnerRefusal(owner: string | null | undefined, did: string): string | null {
  try {
    if (!isAuthEnabled()) return null;
    const id = owner?.trim() ?? '';
    if (!id)
      return 'sign-in is on and no account is recorded (as when it was asked for with sign-in off)';
    const account = findUserById(id);
    if (!account) return `the account that ${did} no longer exists`;
    return account.enabled ? null : `the account that ${did} is disabled`;
  } catch (error) {
    console.error('[run-owner] a job’s account could not be looked up:', error);
    return `the account that ${did} could not be looked up`;
  }
}
