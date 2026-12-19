/**
 * Work that waits for the page's startup pull (AutoStorageSyncInit): a feature registers a hook
 * (Play: the one-time Cast → Places import, cast/place-import-client.ts), and the startup sync
 * calls each once with whether it pulled the server's copy. Shared code never imports the
 * features (docs/architecture-boundaries.md).
 */

export type StartupPullHook = (input: { pulled: boolean }) => void;

const hooks = new Map<string, StartupPullHook>();

export function registerStartupPullHook(id: string, hook: StartupPullHook): void {
  hooks.set(id, hook);
}

/** Each hook once; one that throws doesn't stop the rest. */
export function runStartupPullHooks(input: { pulled: boolean }): void {
  for (const hook of hooks.values()) {
    try {
      hook(input);
    } catch {
      // A hook's own failure is its own to report.
    }
  }
}

/**
 * The startup pull, then the hooks: told it pulled only when the pull finished, the server's copy
 * is in (`isPulled`) and nothing conflicts. A pull that throws still tells them it didn't pull
 * (so the work waiting for it says so), then throws as before.
 */
export async function pullThenRunHooks<R extends { conflicts: readonly unknown[] }>(
  pull: () => Promise<R>,
  isPulled: () => boolean
): Promise<R> {
  let result: R;
  try {
    result = await pull();
  } catch (error) {
    runStartupPullHooks({ pulled: false });
    throw error;
  }
  runStartupPullHooks({ pulled: isPulled() && result.conflicts.length === 0 });
  return result;
}
