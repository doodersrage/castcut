/**
 * Loss questions and Undo helpers for Cast's destructive actions (UI2 item 2, 2026-12-16).
 * Pure — no React, no browser storage.
 */

import { countOf, type LossQuestionInput } from '../app/loss-question';

export type CastRemoveCounts = {
  name: string;
  lookCount: number;
  hasBible: boolean;
  hasVoice: boolean;
  hasStorySession: boolean;
};

/** Counted danger question shared by K1 (Cast page), K2 (roster menu), and K3 (picker). */
export function castRemoveQuestion(input: CastRemoveCounts): LossQuestionInput {
  const name = input.name.trim() || 'this character';
  const looks = Math.max(0, Math.floor(input.lookCount));
  const lost = [
    `${name} from the cast`,
    ...(looks > 0 ? [countOf(looks, 'look')] : []),
    ...(input.hasBible ? ['their bible'] : []),
    ...(input.hasVoice ? ['their voice'] : []),
    ...(input.hasStorySession ? ['their Story session'] : []),
  ];
  return {
    what: 'Remove',
    lost,
    kept: 'Gallery stills stay in the Gallery. Export keeps a copy first if you want one.',
    confirmLabel: 'Remove from cast',
    testId: 'cast-remove-question',
  };
}

/** Undo notice text shown after removing a Cast member (K1/K2/K3). */
export function castRemoveUndoText(name: string): string {
  return `Removed ${name.trim() || 'character'} from the cast`;
}

/** Reusable Undo notice + notices-off fallback question builder for reversible Cast removals. */
export function castUndoLoss(input: {
  text: string;
  what: string;
  lost: string;
  kept?: string;
  confirmLabel?: string;
  testId: string;
}): { text: string; ask: LossQuestionInput } {
  return {
    text: input.text,
    ask: {
      what: input.what,
      lost: [input.lost],
      ...(input.kept ? { kept: input.kept } : {}),
      ...(input.confirmLabel ? { confirmLabel: input.confirmLabel } : {}),
      testId: input.testId,
    },
  };
}

/** Re-insert `item` at `index` (clamped), unless an entry matching `same` is already present. */
export function insertAtClamped<T>(
  list: readonly T[],
  item: T,
  index: number,
  same: (a: T, b: T) => boolean
): T[] {
  if (list.some(candidate => same(candidate, item))) return [...list];
  const at = Math.max(0, Math.min(index, list.length));
  return [...list.slice(0, at), item, ...list.slice(at)];
}
