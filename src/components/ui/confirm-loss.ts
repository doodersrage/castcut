'use client';

import { confirmAction } from '@/components/ui/ConfirmDialog';
import { lossQuestion, type LossQuestionInput } from '@/lib/app/loss-question';
import { loadToastPreferenceEnabled } from '@/lib/app/toast';
import { undoNotice } from '@/lib/app/undo-notice';

/** `signal` closes the question as Cancel does: what it asks about is no longer there. */
type AskLoss = LossQuestionInput & { signal?: AbortSignal };

/**
 * Asks before a step that can't be put back, naming what goes and how many, in the danger tone
 * with Cancel focused (`lossQuestion`). Resolves true only for the deleting answer; Cancel,
 * Escape and the backdrop resolve false.
 */
export function confirmLoss(input: AskLoss): Promise<boolean> {
  return confirmAction({ ...lossQuestion(input), signal: input.signal });
}

/**
 * A step that can be put back (the delete rule): it acts at once and offers Undo while the notice
 * shows. With notices off there is nowhere to offer Undo, so it asks `ask` first instead.
 * `succeeded` (optional) is asked right after `act`: false means the step didn't happen (`act`
 * shows its own error), so no Undo is offered. Resolves true when it acted.
 */
export async function loseWithUndo(input: {
  act: () => void;
  undo: () => void;
  /** The notice: what just happened ("Let go of the short you had"). */
  text: string;
  ask: AskLoss;
  succeeded?: () => boolean;
}): Promise<boolean> {
  const acted = () => {
    input.act();
    return input.succeeded ? input.succeeded() : true;
  };
  if (!loadToastPreferenceEnabled()) {
    if (!(await confirmLoss(input.ask))) return false;
    return acted();
  }
  if (!acted()) return false;
  if (undoNotice({ text: input.text, undo: input.undo })) return true;
  // The notice didn't show (turned off meanwhile): there is no Undo, so put it back and ask.
  input.undo();
  if (!(await confirmLoss(input.ask))) return false;
  return acted();
}
