import type { LossQuestionInput } from '@/lib/app/loss-question';

/**
 * The questions Short asks before a step that loses work (the owner's delete rule, 2026-12-11):
 * each names what goes and how many. Built here (pure, tested); the components ask them with
 * `confirmLoss`, or act at once with an Undo notice where the step can be put back
 * (`loseWithUndo`). Null: nothing would be lost, so the step acts at once.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Remove pack: the saved pose pack is deleted from My packs; the moments keep their poses. */
export function removePosePackQuestion(name: string): LossQuestionInput {
  return {
    what: 'Delete',
    lost: [`the pose pack “${name.trim() || 'Untitled'}” from My packs`],
    kept: 'The moments keep their poses.',
    confirmLabel: 'Delete pack',
    testId: 'day-pose-pack-remove-confirm',
  };
}

/** Forget them: the writer stops learning from your edits; they can't be brought back. */
export function forgetWriterEditsQuestion(count: number): LossQuestionInput | null {
  if (count <= 0) return null;
  return {
    what: 'Forget',
    lost: [`your last ${plural(count, 'edit')} the writer learns from`],
    kept: 'Your scripts stay as they are.',
    confirmLabel: 'Forget',
    testId: 'episode-forget-edits-confirm',
  };
}

/** A new outline replaces the scenes already written from the old one. */
export function newOutlineQuestion(writtenCount: number): LossQuestionInput | null {
  if (writtenCount <= 0) return null;
  return {
    what: 'Write a new outline and lose',
    lost: [`the ${plural(writtenCount, 'scene')} written so far`],
    confirmLabel: 'Write a new outline',
    testId: 'episode-new-outline-confirm',
  };
}

/**
 * ✕ on an outline scene: the scene goes, and every scene written from it on is written again
 * (the writer writes in order). `index` is 0-based.
 */
export function takeOutSceneQuestion(
  index: number,
  heading: string,
  writtenCount: number
): LossQuestionInput {
  const lostWritten = Math.max(0, writtenCount - index);
  const name = heading.trim() ? ` “${heading.trim()}”` : '';
  return {
    what: 'Take out',
    lost: [
      `scene ${index + 1}${name}`,
      ...(lostWritten > 0 ? [`the ${plural(lostWritten, 'scene')} written from it on`] : []),
    ],
    confirmLabel: 'Take it out',
    testId: 'episode-take-out-confirm',
  };
}

/** Animate dialog: Back to the beat replaces the direction typed (not saved yet). */
export function backToBeatQuestion(typed: string): LossQuestionInput | null {
  if (!typed.trim()) return null;
  return {
    what: 'Go back to the beat and lose',
    lost: ['the direction you typed'],
    confirmLabel: 'Back to the beat',
    testId: 'day-animate-reset-confirm',
  };
}

/** Keep this one: the short set aside (and its stills) is let go. Put back by Undo. */
export function letGoSetAsideQuestion(stillCount: number): LossQuestionInput {
  return {
    what: 'Let go of',
    lost: [`the short you had (${plural(stillCount, 'still')})`],
    confirmLabel: 'Let it go',
    testId: 'day-set-aside-dismiss-confirm',
  };
}

/** Sketch Clear: the strokes are wiped. Put back by Undo. */
export const CLEAR_SKETCH_QUESTION: LossQuestionInput = {
  what: 'Clear',
  lost: ['your drawing'],
  confirmLabel: 'Clear',
  testId: 'sketch-clear-confirm',
};
