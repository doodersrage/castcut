/**
 * Keeps asking ComfyUI's inventory while a page still lacks what it needs from it (issue #116: a
 * fresh install's Scene run panel didn't offer Fibo; the panel read the inventory once, so an
 * answer without Fibo, or no answer, stayed until a reload).
 *
 * The first ask reads the shared cache. While the answer is unreadable (ComfyUI offline, a failed
 * request) or lacks what is needed (`needs` false), it asks again after 15 s, 30 s and 60 s, and
 * at once on `recheck` (the window regaining focus, a Retry button), past both caches (the
 * server's too: a copy younger than 5 minutes would repeat the answer). After that it asks every
 * 5 minutes, and on focus, past the page's cache only (Retry still goes past both): the server's
 * own check (object_info.ts, the Castcut pack's fingerprint) tells whether ComfyUI's files
 * changed, so the ~8 MB inventory isn't read again for nothing. The 5-minute asks wait while the tab is hidden (`isHidden`); the hook's
 * visibility recheck covers the return. It stops once `needs` is met, and on `stop`. Each ask
 * goes through readComfyInventory, whose requests are shared: a recheck joins a request already
 * under way.
 *
 * No React here: the hook (useComfyInventoryWatch) wires it to a component and the window.
 */
import type { ComfyInventoryRead } from './object-info-cache';
import type { ComfyUiModelLists } from './object-info';

/** Delays before the 2nd, 3rd and 4th ask; then {@link INVENTORY_RECHECK_STEADY_MS}. */
export const INVENTORY_RECHECK_DELAYS_MS: readonly number[] = [15_000, 30_000, 60_000];
export const INVENTORY_RECHECK_STEADY_MS = 5 * 60_000;
/** A focus recheck closer than this to the last ask is skipped (alt-tabbing back and forth). */
export const INVENTORY_FOCUS_MIN_GAP_MS = 10_000;

/** The delay before ask number `asked + 1`, after `asked` asks (1-based count). */
export function inventoryRecheckDelayMs(asked: number): number {
  return INVENTORY_RECHECK_DELAYS_MS[Math.max(0, asked - 1)] ?? INVENTORY_RECHECK_STEADY_MS;
}

export type InventoryWatchState =
  | { kind: 'checking' }
  /** Read: `has` says whether it holds what the page needs. */
  | { kind: 'ready'; has: boolean; refusedAddress?: string }
  /** Not read: ComfyUI offline, or the request failed. */
  | { kind: 'unreadable'; reason: 'offline' | 'error'; detail?: string; refusedAddress?: string };

export type InventoryWatchOptions = {
  /** `fresh`: past the page's cache; `forceServer`: past the server's cache too. */
  read: (input: { fresh: boolean; forceServer: boolean }) => Promise<ComfyInventoryRead>;
  needs: (models: ComfyUiModelLists) => boolean;
  onState: (state: InventoryWatchState) => void;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  /** The page is hidden: the 5-minute asks wait for it to show again. */
  isHidden?: () => boolean;
};

export type InventoryWatch = {
  start: () => void;
  /** Ask again now (focus: skipped within {@link INVENTORY_FOCUS_MIN_GAP_MS} of the last ask). */
  recheck: (reason: 'focus' | 'retry') => void;
  stop: () => void;
};

export function createInventoryWatch(options: InventoryWatchOptions): InventoryWatch {
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer =
    options.clearTimer ?? (timer => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const isHidden = options.isHidden ?? (() => false);
  let stopped = false;
  let satisfied = false;
  let asking = false;
  let asked = 0;
  let lastAskAt = 0;
  let timer: unknown = null;

  const cancelTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  const schedule = () => {
    cancelTimer();
    if (stopped || satisfied) return;
    const steady = asked > INVENTORY_RECHECK_DELAYS_MS.length;
    if (steady && isHidden()) return;
    timer = setTimer(() => {
      timer = null;
      void ask(true, !steady);
    }, inventoryRecheckDelayMs(asked));
  };

  const ask = async (fresh: boolean, forceServer: boolean) => {
    if (stopped || satisfied || asking) return;
    asking = true;
    asked += 1;
    lastAskAt = now();
    let read: ComfyInventoryRead;
    try {
      read = await options.read({ fresh, forceServer });
    } catch (error) {
      read = { state: 'error', detail: error instanceof Error ? error.message : String(error) };
    }
    asking = false;
    if (stopped) return;
    if (read.state === 'ok') {
      const has = options.needs(read.models);
      satisfied = has;
      options.onState({
        kind: 'ready',
        has,
        ...(read.refusedAddress ? { refusedAddress: read.refusedAddress } : {}),
      });
    } else {
      options.onState({
        kind: 'unreadable',
        reason: read.state,
        ...(read.detail ? { detail: read.detail } : {}),
        ...(read.refusedAddress ? { refusedAddress: read.refusedAddress } : {}),
      });
    }
    schedule();
  };

  return {
    start: () => {
      if (stopped || asked > 0) return;
      options.onState({ kind: 'checking' });
      void ask(false, false);
    },
    recheck: reason => {
      if (stopped || satisfied || asking) return;
      if (reason === 'focus' && now() - lastAskAt < INVENTORY_FOCUS_MIN_GAP_MS) {
        // Skipped, but a 5-minute ask held back while the tab was hidden is due again.
        if (timer === null) schedule();
        return;
      }
      cancelTimer();
      if (reason === 'retry') options.onState({ kind: 'checking' });
      // Past the server's cache on Retry and in the first minute; a later focus uses the
      // server's own change check (switching windows often mustn't re-read ~8 MB each time).
      const steady = asked > INVENTORY_RECHECK_DELAYS_MS.length;
      void ask(true, reason === 'retry' || !steady);
    },
    stop: () => {
      stopped = true;
      cancelTimer();
    },
  };
}
