/**
 * Undo after a Gallery delete (M10 T2, #446). Recently deleted keeps {@link TRASH_LIMIT} items, so
 * a delete that takes it past that pushes the oldest out, and those can't come back: Undo restored
 * the rest and said nothing about the ones it couldn't. It now says how many came back, and why
 * the others didn't — gone from Recently deleted, or an error while restoring.
 */
import type { AppToastTone } from '@/lib/app/toast';
import { TRASH_LIMIT } from './trash';

/** A full Gallery trimmed the entry as it was put back: it stays in Recently deleted. */
export class GalleryFullError extends Error {
  constructor() {
    super(
      'That render could not be put back: the Gallery is full. Make room there first, then restore it.'
    );
    this.name = 'GalleryFullError';
  }
}

export type UndoOutcome = {
  asked: number;
  broughtBack: number;
  /** Restore answered null: no longer in Recently deleted (or nothing kept to restore). */
  gone: number;
  /** Restore threw. */
  failed: number;
  /** Of `failed`, those a full Gallery had no room for. */
  full?: number;
};

/** What Undo says when it couldn't bring every one back; null when it did. */
export function undoBroughtBackText(outcome: UndoOutcome): string | null {
  const { asked, broughtBack, gone, full = 0 } = outcome;
  const failed = outcome.failed - full;
  if (asked <= 0 || broughtBack >= asked) return null;
  let text = `Brought back ${broughtBack} of ${asked}.`;
  if (gone > 0) {
    text += ` ${gone} had already left Recently deleted, which keeps only the newest ${TRASH_LIMIT}, so they can't be restored.`;
  }
  if (full > 0) {
    text += ` ${full} couldn't be restored because the Gallery is full; make room there, then restore from Recently deleted.`;
  }
  if (failed > 0) {
    text += ` ${failed} couldn't be restored because of an error; look for them in Recently deleted.`;
  }
  return text;
}

/**
 * Restore each item, then say so when some didn't come back. `restore` answers null for an item
 * that is no longer there; one that throws is counted apart, and the errors are logged once.
 */
export async function undoGalleryDeletes(
  trashIds: readonly string[],
  deps: {
    restore: (trashId: string) => Promise<unknown>;
    toast: (input: { text: string; tone?: AppToastTone }) => unknown;
    warn?: (...args: unknown[]) => void;
  }
): Promise<UndoOutcome> {
  const settled = await Promise.allSettled(trashIds.map(id => deps.restore(id)));
  const errors = settled.flatMap(result => (result.status === 'rejected' ? [result.reason] : []));
  const broughtBack = settled.filter(
    result => result.status === 'fulfilled' && result.value != null
  ).length;
  const full = errors.filter(error => error instanceof GalleryFullError).length;
  const outcome: UndoOutcome = {
    asked: trashIds.length,
    broughtBack,
    gone: trashIds.length - broughtBack - errors.length,
    failed: errors.length,
    ...(full ? { full } : {}),
  };
  if (errors.length) {
    const first = errors[0] instanceof Error ? errors[0].message : String(errors[0]);
    (deps.warn ?? console.warn)(
      `[gallery undo] ${errors.length} restore(s) failed; first error: ${first}`
    );
  }
  const text = undoBroughtBackText(outcome);
  if (text) deps.toast({ text, tone: 'warning' });
  return outcome;
}
