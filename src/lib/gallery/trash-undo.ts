/**
 * Undo after a Gallery delete (M10 T2, #446). Recently deleted keeps {@link TRASH_LIMIT} items, so
 * a delete that takes it past that pushes the oldest out, and those can't come back: Undo restored
 * the rest and said nothing about the ones it couldn't. It now says how many came back.
 */
import type { AppToastTone } from '@/lib/app/toast';
import { TRASH_LIMIT } from './trash';

/** What Undo says when it couldn't bring every one back; null when it did. */
export function undoBroughtBackText(broughtBack: number, asked: number): string | null {
  if (asked <= 0 || broughtBack >= asked) return null;
  return `Brought back ${broughtBack} of ${asked}. The other ${asked - broughtBack} had already left Trash, which keeps only the newest ${TRASH_LIMIT}, so they can't be restored.`;
}

/**
 * Restore each trash item, then say so when some didn't come back. `restore` answers null for an
 * item it couldn't bring back (gone from Recently deleted, or no entry kept).
 */
export async function undoGalleryDeletes(
  trashIds: readonly string[],
  deps: {
    restore: (trashId: string) => Promise<unknown>;
    toast: (input: { text: string; tone?: AppToastTone }) => unknown;
  }
): Promise<{ broughtBack: number; asked: number }> {
  const results = await Promise.all(trashIds.map(id => deps.restore(id).catch(() => null)));
  const broughtBack = results.filter(result => result != null).length;
  const text = undoBroughtBackText(broughtBack, trashIds.length);
  if (text) deps.toast({ text, tone: 'warning' });
  return { broughtBack, asked: trashIds.length };
}
