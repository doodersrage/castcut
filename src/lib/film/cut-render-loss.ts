/**
 * What Cut's render queue asks before it deletes renders' files (the owner's delete rule,
 * 2026-12-11). A finished render's film (and stems) are deleted on the server for good; they are
 * temporary anyway (kept a week), and the cut itself stays and can be rendered again.
 *
 * Nothing is asked when nothing on disk is lost: a waiting render (not rendered yet) or a failed
 * one (it has no file) just leaves the queue.
 */

import { countOf, type LossQuestionInput } from '../app/loss-question';
import type { CutRender } from './cut-render-queue';

/** "412 MB", "1.2 GB"; empty when unknown. */
export function cutRenderBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  return bytes >= 1e9
    ? `${(bytes / 1e9).toFixed(1)} GB`
    : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

/** The download's name, as the page offers it ("rae-film-2026-12-02.mp4"). */
export function cutRenderFileName(entry: CutRender): string {
  return `${entry.filename}.${entry.extension ?? 'mp4'}`;
}

/** Only a finished render has files to lose. */
export function cutRenderHasFiles(entry: CutRender): boolean {
  return entry.status === 'done';
}

/** The question before Remove, or null when nothing on disk is lost. */
export function cutRenderRemoveQuestion(entry: CutRender): LossQuestionInput | null {
  if (!cutRenderHasFiles(entry)) return null;
  const size = cutRenderBytes(entry.byteLength);
  return {
    what: 'Remove this render and delete',
    lost: [
      `its file (${cutRenderFileName(entry)}${size ? `, ${size}` : ''})`,
      ...(entry.hasStems ? ['its stems'] : []),
    ],
    kept: 'Your cut stays; you can render it again as it is now.',
    confirmLabel: 'Delete',
    testId: 'cut-queue-remove-question',
  };
}

/** The question before Clear finished, or null when none of them has a file. */
export function cutRenderClearQuestion(queue: readonly CutRender[]): LossQuestionInput | null {
  const done = queue.filter(cutRenderHasFiles);
  const failed = queue.filter(entry => entry.status === 'error').length;
  if (done.length === 0) return null;
  const sizes = done.map(entry => entry.byteLength);
  const total = sizes.every(size => size !== undefined)
    ? cutRenderBytes(sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0))
    : '';
  const one = done.length === 1;
  const stems = done.some(entry => entry.hasStems);
  const files = `${one ? 'its file' : 'their files'}${total ? ` (${total})` : ''}`;
  const failedNote = failed
    ? failed === 1
      ? ' The failed render goes too; it has no file.'
      : ` The ${countOf(failed, 'failed render')} go too; they have no files.`
    : '';
  return {
    what: 'Delete',
    lost: [
      countOf(done.length, 'finished render'),
      files,
      ...(stems ? [one ? 'its stems' : 'stems'] : []),
    ],
    kept: `${one ? 'Your cut stays; you can render it again as it is now.' : 'Your cuts stay; you can render them again as they are now.'}${failedNote}`,
    confirmLabel: 'Delete',
    testId: 'cut-queue-clear-question',
  };
}
