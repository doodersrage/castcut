/**
 * Loss questions, Trash-cap wording, and Undo helpers for Gallery's destructive actions
 * (UI2 item 2, 2026-12-16). Pure — no React, no browser storage.
 */

import { countOf, type LossQuestionInput } from '../app/loss-question';
import { TRASH_DAYS, TRASH_LIMIT } from './trash';

/** Of `adding` new items, how many don't fit, and how many older ones they push out. */
function trashOverflow(
  trashCount: number,
  addingCount: number,
  cap: number
): { overflow: number; evicted: number } {
  const trash = Math.max(0, Math.floor(trashCount));
  const adding = Math.max(0, Math.floor(addingCount));
  if (adding === 0) return { overflow: 0, evicted: 0 };
  const keptNew = Math.min(adding, cap);
  return { overflow: adding - keptNew, evicted: Math.max(0, trash - (cap - keptNew)) };
}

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
  const cap = Math.max(1, Math.floor(limit));
  const { overflow, evicted } = trashOverflow(trashCount, removingCount, cap);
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

/**
 * What a notice says of the items that putting `addingCount` more in Recently deleted loses
 * (#446); null when everything fits. `trashCount`: how many were there before.
 */
export function trashOverflowText(trashCount: number, addingCount: number): string | null {
  const { overflow, evicted } = trashOverflow(trashCount, addingCount, TRASH_LIMIT);
  const lost = [
    ...(overflow > 0 ? [`${overflow} of these`] : []),
    ...(evicted > 0 ? [countOf(evicted, 'older item')] : []),
  ];
  if (!lost.length) return null;
  return `Recently deleted keeps only the newest ${TRASH_LIMIT} items, so ${lost.join(' and ')} can't be restored.`;
}

/** The notice after a Gallery delete: what is kept, and what no longer is (#446). */
export function galleryDeletedText(deletedCount: number, trashCount: number): string {
  const deleted = deletedCount === 1 ? 'a render' : `${deletedCount} renders`;
  const some = deletedCount > TRASH_LIMIT ? `${TRASH_LIMIT} of them ` : '';
  const text = `Deleted ${deleted} — ${some}kept in Recently deleted for ${TRASH_DAYS} days.`;
  const lost = trashOverflowText(trashCount, deletedCount);
  return lost ? `${text} ${lost}` : text;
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
