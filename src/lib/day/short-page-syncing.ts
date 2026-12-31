import type { DayToolCache } from '../play/settings';
import type { DayShortLink } from './scene-links';

/** The board into its script, as Short's own sync writes it: an error when it couldn't be. */
export type SaveBoard = (day: DayToolCache) => { error: string } | { link: DayShortLink };

/** Is Short's own sync on this page? Apart, so that Short needn't bring short-write-through.ts. */
const shortPages = new Set<{ save?: SaveBoard }>();

export const isShortPageSyncing = (): boolean => shortPages.size > 0;

/** The save of the Short page that is open (the newest), when one is. */
export const openShortSave = (): SaveBoard | undefined =>
  [...shortPages].reverse().find(page => page.save)?.save;

/** Short's own sync is on this page (from mount to unmount): the app's leaves the board to it. */
export function shortPageSyncing(save?: SaveBoard): () => void {
  const page = { save };
  shortPages.add(page);
  return () => void shortPages.delete(page);
}
