/**
 * Loss questions, Trash-cap wording, and Undo helpers for Gallery's destructive actions
 * (UI2 item 2, 2026-12-16). Pure — no React, no browser storage.
 */

import { countOf, type LossQuestionInput } from '../app/loss-question';
import { TRASH_LIMIT } from './trash';

/**
 * Reviewer decision (2026-12-16): show whenever `trashCount + removingCount > TRASH_LIMIT`, not
 * only when `removingCount > TRASH_LIMIT`. `addToTrash` places newly removed items first and keeps
 * only `TRASH_LIMIT` total, so `overflow` new items never fit and `evicted` older items leave.
 * Returns `null` when everything fits.
 */
export function galleryTrashCapNote(
  trashCount: number,
  removingCount: number,
  limit = TRASH_LIMIT
): string | null {
  const trash = Math.max(0, Math.floor(trashCount));
  const adding = Math.max(0, Math.floor(removingCount));
  const cap = Math.max(1, Math.floor(limit));
  if (adding === 0 || trash + adding <= cap) return null;
  const overflow = Math.max(0, adding - cap);
  const keptNew = Math.min(adding, cap);
  const evicted = Math.max(0, trash - (cap - keptNew));
  const parts: string[] = [];
  if (overflow > 0) {
    parts.push(`${overflow} of these can't be brought back`);
  }
  if (evicted > 0) {
    parts.push(evicted === 1 ? '1 older item leaves Trash' : `${evicted} older items leave Trash`);
  }
  if (parts.length === 0) return null;
  return `Trash keeps ${cap} items, so ${parts.join(' and ')}.`;
}

/** Append the Trash-cap sentence to a plain confirmation body when it applies. */
export function withGalleryTrashCapNote(
  body: string,
  trashCount: number,
  removingCount: number
): string {
  const note = galleryTrashCapNote(trashCount, removingCount);
  return note ? `${body}\n\n${note}` : body;
}

/** Counted danger question before deleting a custom Gallery group label (G3). */
export function galleryDeleteGroupQuestion(name: string, itemCount: number): LossQuestionInput {
  const count = Math.max(0, Math.floor(itemCount));
  const kept =
    count > 0
      ? `The label comes off ${countOf(count, 'gallery item')}. The stills and clips stay.`
      : 'The label comes off every gallery item. The stills and clips stay.';
  return {
    what: 'Delete',
    lost: [`the group “${name}”`],
    kept,
    confirmLabel: 'Delete group',
    testId: 'gallery-group-delete-question',
  };
}

/** Counted danger question before finishing a pending server archive purge (G2). */
export function galleryFinishPurgeQuestion(
  remainingCount: number | null,
  trashCount: number
): LossQuestionInput {
  const count = remainingCount !== null ? Math.max(0, Math.floor(remainingCount)) : 0;
  const lost =
    count > 0
      ? [
          `the purge and remove ${countOf(count, 'entry', 'entries')} from the latest server archive`,
        ]
      : ['the purge for the latest server archive'];
  return {
    what: 'Finish',
    lost,
    kept: withGalleryTrashCapNote(
      'This uses the ZIP already on the server — it does not fetch the images again.',
      trashCount,
      count
    ),
    confirmLabel: 'Finish purge',
    testId: 'gallery-finish-purge-question',
  };
}

/** Undo notice text and notices-off fallback question for deleting a saved view (G4). */
export function gallerySavedViewDeleteLoss(name: string): {
  text: string;
  ask: LossQuestionInput;
} {
  const clean = name.trim() || 'saved view';
  return {
    text: `Deleted saved view “${clean}”`,
    ask: {
      what: 'Delete',
      lost: [`saved view “${clean}”`],
      confirmLabel: 'Delete view',
      testId: 'gallery-saved-view-delete-question',
    },
  };
}
