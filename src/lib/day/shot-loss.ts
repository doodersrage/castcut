/**
 * Loss wording and Undo helpers for Shot's destructive actions (UI2 item 2, 2026-12-16):
 * - H1/H2: Inline Delete shot summary naming take count, whether a kept take is included, and
 *   that takes stay in the Gallery.
 * - H4: Counted danger question for Discard run (`run.items.length`).
 * - H3, X1, X2, X2b, X4: Undo notice + notices-off fallback question builders.
 *
 * Pure — no React, no browser storage.
 */

import { countOf, type LossQuestionInput } from '../app/loss-question';
import { trashOverflowText } from '../gallery/gallery-loss';

/** Inline confirmation sentence for deleting a shot (H1 phone, H2 desk). */
export function shotDeletePromptText(input: {
  name: string;
  takeCount: number;
  hasKeptTake: boolean;
}): string {
  const name = input.name.trim() || 'this shot';
  const takes = Math.max(0, Math.floor(input.takeCount));
  if (takes === 0) {
    return `Delete ${name}? Its takes stay in the Gallery.`;
  }
  const kept = input.hasKeptTake ? ' (including its kept take)' : '';
  return `Delete ${name}? It has ${countOf(takes, 'take')}${kept}; they stay in the Gallery.`;
}

/** Counted danger question for Discard run (H4). */
export function shotRunDiscardQuestion(itemCount: number): LossQuestionInput {
  const count = Math.max(0, Math.floor(itemCount));
  return {
    what: 'Discard',
    lost: [count > 0 ? `this run (${countOf(count, 'shot')})` : 'this run'],
    kept: 'Its shots stay, with their takes. Only the run’s list goes.',
    confirmLabel: 'Discard run',
    testId: 'scene-run-discard-question',
  };
}

/**
 * Undo notice + notices-off fallback question for removing an unkept take (H3). `trashCount`: how
 * many are in Recently deleted now; when full, both say the take pushes an older one out (#446), and the page asks first.
 */
export function unkeptTakeRemoveLoss(
  takeNumber: number,
  trashCount = 0
): {
  text: string;
  ask: LossQuestionInput;
} {
  const pushedOut = trashOverflowText(trashCount, 1);
  return {
    text: `Removed take ${takeNumber}${pushedOut ? `. ${pushedOut}` : ''}`,
    ask: {
      what: 'Remove',
      lost: [`take ${takeNumber}`],
      kept: `It stays in the Gallery and in Recently deleted.${pushedOut ? ` ${pushedOut}` : ''}`,
      confirmLabel: 'Remove take',
      testId: 'scene-remove-take-question',
    },
  };
}
