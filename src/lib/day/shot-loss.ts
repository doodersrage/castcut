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

/** Inline confirmation sentence for deleting a shot (H1 phone, H2 desk). */
export function shotDeletePromptText(input: {
  name: string;
  takeCount: number;
  hasKeptTake: boolean;
}): string {
  const name = input.name.trim() || 'this shot';
  const takes = Math.max(0, Math.floor(input.takeCount));
  if (takes === 0) {
    return `Delete ${name}?`;
  }
  const kept = input.hasKeptTake ? ' (including its kept take)' : '';
  return `Delete ${name}? It has ${countOf(takes, 'take')}${kept}; ordinary takes stay in the Gallery, and takes cut from a scene’s master stay in ComfyUI’s output folder.`;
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

/** Undo notice + notices-off fallback question for removing an unkept take (H3). */
export function unkeptTakeRemoveLoss(takeNumber: number): {
  text: string;
  ask: LossQuestionInput;
} {
  return {
    text: `Removed take ${takeNumber}`,
    ask: {
      what: 'Remove',
      lost: [`take ${takeNumber}`],
      kept: 'It stays in Recently deleted; ordinary takes stay in the Gallery and cuts from a scene’s master stay in ComfyUI’s output folder.',
      confirmLabel: 'Remove take',
      testId: 'scene-remove-take-question',
    },
  };
}
