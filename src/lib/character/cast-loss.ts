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
  /** How many of the rest of the Cast are linked to them (castRelationshipCount): those links go. */
  relationshipCount?: number;
};

/** Counted danger question shared by K1 (Cast page), K2 (roster menu), and K3 (picker). */
export function castRemoveQuestion(input: CastRemoveCounts): LossQuestionInput {
  const name = input.name.trim() || 'this character';
  const looks = Math.max(0, Math.floor(input.lookCount));
  const links = Math.max(0, Math.floor(input.relationshipCount ?? 0));
  const lost = [
    `${name} from the cast`,
    ...(looks > 0 ? [countOf(looks, 'look')] : []),
    ...(input.hasBible ? ['their bible'] : []),
    ...(input.hasVoice ? ['their voice'] : []),
    ...(input.hasStorySession ? ['their Story session'] : []),
    ...(links > 0 ? [`${countOf(links, 'relationship')} with the rest of the Cast`] : []),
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

/**
 * Clear bible's Undo notice and notices-off question. Story's reel (its story and rejected
 * scenes) is emptied too when Story is open on this Cast member, so it is named, with counts.
 */
export function castBibleClearLoss(input: {
  name: string;
  bibleLabel: string;
  /** Scenes in Story's reel when Story is open on this Cast member; null when it isn't. */
  storyReel: { story: number; rejected: number } | null;
}): { text: string; ask: LossQuestionInput } {
  const name = input.name.trim() || 'this character';
  const story = Math.max(0, Math.floor(input.storyReel?.story ?? 0));
  const rejected = Math.max(0, Math.floor(input.storyReel?.rejected ?? 0));
  const reel = story + rejected > 0;
  return castUndoLoss({
    text: reel
      ? `${input.bibleLabel} cleared, and the Story reel emptied (its story and rejected scenes)`
      : `${input.bibleLabel} cleared`,
    what: 'Clear',
    lost: reel
      ? `${name}’s bible, and the Story reel open on them: its story and rejected scenes (${countOf(story, 'story scene')}, ${countOf(rejected, 'rejected scene')})`
      : `${name}’s bible`,
    kept: 'Their looks and Gallery stills stay.',
    confirmLabel: 'Clear bible',
    testId: 'cast-bible-clear-question',
  });
}

/**
 * Undo for removing one item from a list: puts `item` back at `index` (clamped) into the list as
 * it is now, so items removed or edited since stay as they are (not a copy of the list from when
 * it was clicked). "present" when a matching item is there already; "full" when the list has
 * `max` items: nothing changes, so no other item is pushed out.
 */
export function restoreListItem<T>(
  current: readonly T[],
  item: T,
  index: number,
  same: (a: T, b: T) => boolean,
  max = Number.POSITIVE_INFINITY
): { list: T[]; outcome: 'restored' | 'present' | 'full' } {
  if (current.some(candidate => same(candidate, item))) {
    return { list: [...current], outcome: 'present' };
  }
  if (current.length >= max) return { list: [...current], outcome: 'full' };
  return { list: insertAtClamped(current, item, index, same), outcome: 'restored' };
}

/** The visible refusal when an Undo can't put an item back because its list is full. */
export function listFullUndoText(what: string, max: number, listName: string): string {
  return `Couldn't put back ${what}: there are ${max} ${listName} already, the most kept. Remove one first.`;
}
