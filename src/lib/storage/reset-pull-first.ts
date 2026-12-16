/**
 * "Reset local data" (local-data-reset.ts) leaves a mark for the next start: until a startup sync
 * has pulled the server's copy, this browser's copies are the reset's defaults, not edits. The
 * startup sync (auto-storage-sync.ts) then takes the "nothing here yet" path — the server's
 * settings, Film progress and libraries win — instead of merging with this browser's copies and
 * pushing them back, which put the server's copy back to defaults.
 *
 * Raw localStorage (listed in browser-storage's RAW_LOCALSTORAGE_KEYS): it must be there on the
 * very next load, before IndexedDB has hydrated.
 */
export const RESET_PULL_FIRST_KEY = 'castcut-local-reset-pull-first-v1';

export function markLocalResetPullFirst(): void {
  try {
    window.localStorage.setItem(RESET_PULL_FIRST_KEY, String(Date.now()));
  } catch {
    // private mode / quota: the page itself still pushes nothing until it pulls (push-flush.ts)
  }
}

export function isLocalResetPullFirst(): boolean {
  try {
    return (
      typeof window !== 'undefined' && window.localStorage.getItem(RESET_PULL_FIRST_KEY) != null
    );
  } catch {
    return false;
  }
}

export function clearLocalResetPullFirst(): void {
  try {
    window.localStorage.removeItem(RESET_PULL_FIRST_KEY);
  } catch {
    // ignore
  }
}
