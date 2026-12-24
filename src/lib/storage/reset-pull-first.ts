import { clearHeldEdits, startHeldEdits } from './held-edits';

/**
 * "Reset local data" (local-data-reset.ts) leaves a mark for the next start: until a startup sync
 * has pulled the server's copy, this browser's copies are the reset's defaults, not edits. The
 * startup sync (auto-storage-sync.ts) then takes the "nothing here yet" path — the server's
 * settings, Film progress and libraries win — instead of merging with this browser's copies and
 * pushing them back, which put the server's copy back to defaults.
 *
 *
 * The startup sync sets the same mark itself as it starts pulling into an empty browser (#402):
 * that pull writes the server's history and Gallery here first, so a page that leaves before the
 * rest arrives leaves a browser that no longer looks empty — and the next start must still take
 * the server's copy first. It is cleared when a pull completes.
 * The history and the Gallery are merged by that start, not replaced: here they hold only what the
 * server gave and what was made since.
 *
 * Raw localStorage (listed in browser-storage's RAW_LOCALSTORAGE_KEYS): it must be there on the
 * very next load, before IndexedDB has hydrated.
 */
export const RESET_PULL_FIRST_KEY = 'castcut-local-reset-pull-first-v1';

export function markLocalResetPullFirst(options: { reset?: boolean } = {}): void {
  // What this browser writes from now on is held (held-edits.ts); after a reset, nothing from
  // before it is.
  startHeldEdits({ fresh: options.reset });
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
  clearHeldEdits();
  try {
    window.localStorage.removeItem(RESET_PULL_FIRST_KEY);
  } catch {
    // ignore
  }
}
