/** Is Short's own sync on this page? Apart, so that Short needn't bring short-write-through.ts. */
let shortPagesSyncing = 0;

export const isShortPageSyncing = (): boolean => shortPagesSyncing > 0;

/** Short's own sync is on this page (from mount to unmount): the app's leaves the board to it. */
export function shortPageSyncing(): () => void {
  shortPagesSyncing += 1;
  return () => {
    shortPagesSyncing = Math.max(0, shortPagesSyncing - 1);
  };
}
