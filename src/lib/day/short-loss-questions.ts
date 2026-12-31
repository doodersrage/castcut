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

/** Update a pack, asked only while notices (and so its Undo) are off. */
export function updatePosePackQuestion(name: string): LossQuestionInput {
  return {
    what: 'Replace',
    lost: [`the poses in “${name}” with this short’s poses`],
    confirmLabel: 'Update pack',
    testId: 'day-pose-pack-update-confirm',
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
 * ✕ on an outline scene: the scene goes, and the writing of every scene from it on is lost (the
 * writer writes in order). `index` is 0-based; `writtenCount` scenes are written so far.
 */
export function takeOutSceneQuestion(
  index: number,
  heading: string,
  writtenCount: number
): LossQuestionInput {
  const lostWritten = Math.max(0, writtenCount - index);
  const name = heading.trim() ? ` “${heading.trim()}”` : '';
  const from = index + 1;
  return {
    what: 'Take out',
    lost: [
      `scene ${from}${name}`,
      ...(lostWritten === 1
        ? [`lose the writing of scene ${from}`]
        : lostWritten > 1
          ? [`lose the writing of scenes ${from} to ${writtenCount} (${lostWritten} scenes)`]
          : []),
    ],
    confirmLabel: 'Take it out',
    testId: 'episode-take-out-confirm',
  };
}

/**
 * Autopilot waiting (the script limit is full): Don't make it drops the written episode, which
 * was never kept as a script.
 */
export function letGoWaitingEpisodeQuestion(title: string): LossQuestionInput {
  return {
    what: 'Let go of',
    lost: [`the episode “${title.trim() || 'Untitled'}” (it isn’t kept as a script)`],
    kept: 'Nothing was rendered.',
    confirmLabel: 'Let it go',
    testId: 'script-autopilot-stop-confirm',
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

/** End pose Clear: the end picture is unlinked from the moment. Put back by Undo. */
export const CLEAR_END_POSE_QUESTION: LossQuestionInput = {
  what: 'Clear',
  lost: ['the end pose'],
  confirmLabel: 'Clear',
  testId: 'day-end-pose-clear-confirm',
};
export const CLEARED_END_POSE_NOTICE = 'Cleared the end pose';
export const NEWER_END_POSE_NOTICE = 'A newer end pose was set since — nothing put back';

/**
 * Keep this one's Undo: the short let go comes back only if nothing else was set aside since.
 * `current` is what is set aside now.
 */
export function setAsideUndoTarget<T>(current: T | undefined, letGo: T): 'restore' | 'newer' {
  return current && current !== letGo ? 'newer' : 'restore';
}
export const NEWER_SET_ASIDE_NOTICE = 'A newer short was set aside since — nothing put back';

/** Sketch Clear: the strokes are wiped. Put back by Undo. */
export const CLEAR_SKETCH_QUESTION: LossQuestionInput = {
  what: 'Clear',
  lost: ['your drawing'],
  confirmLabel: 'Clear',
  testId: 'sketch-clear-confirm',
};
