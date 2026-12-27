/**
 * Takes about to leave the Gallery: what their rows alone say of their files is kept, so
 * those get the check they got before.
 */
import { keptGalleryFileIndexes } from '../gallery/kept-files';
import { keepNeedsOfGoing } from '../sqlite/adult-held';
import { entryMarkKey, keptFileMarkKey } from './kept-file-marks-server';
import { takesNeed } from './untraced-file-check-server';

/**
 * Asked right before the write that deletes these rows (nothing read in it is remembered: a
 * long list would take minutes). Call what it returns in that write: it throws AdultRegisterUnreadable
 * when it can't be written, and nothing is deleted then.
 */
export function needsOfGoing(owner: string, entryIds: readonly string[]): () => void {
  if (entryIds.length === 0) return () => {};
  const needs = [...takesNeed(entryIds)]
    .filter(([, need]) => need.full)
    .map(([entryId, { says, files }]) => {
      const kept = keptGalleryFileIndexes({ userId: owner || null, entryId });
      const marks = [
        entryMarkKey(entryId),
        ...kept.originals.map(at => keptFileMarkKey(owner, entryId, at, 'original')),
        ...kept.thumbs.map(at => keptFileMarkKey(owner, entryId, at, 'small')),
        // (A file whose own job asks for it still does.)
        ...(says ? files : []),
      ];
      return { entryId, files, marks };
    });
  return () => keepNeedsOfGoing(owner, needs);
}
