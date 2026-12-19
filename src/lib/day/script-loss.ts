/**
 * Loss questions and Undo helpers for Script's destructive actions (UI2 item 2, 2026-12-16):
 * - C1: Deleting a script asks with its scene count, planned-shot count, and whether it has a
 *   story bible, and points to Archive as the reversible option.
 * - C3: Replacing a script via re-import asks when anything is changed or removed, naming the
 *   counts and noting that the previous version stays available via Undo on the page.
 * - C4: Removing a planned shot that has no Shot yet acts at once with an Undo notice that puts it
 *   back at its index (falling back to a counted question when notices are off).
 *
 * Pure — no React, no browser.
 */

import { countOf, type LossQuestionInput } from '../app/loss-question';
import type { PlannedShot } from './script-shots';

/** Counted danger question before deleting a script (C1). */
export function scriptDeleteQuestion(input: {
  name: string;
  sceneCount: number;
  plannedShotCount: number;
  hasBible: boolean;
}): LossQuestionInput {
  const name = input.name.trim();
  const scenes = Math.max(0, Math.floor(input.sceneCount));
  const planned = Math.max(0, Math.floor(input.plannedShotCount));
  const lost = [
    name ? `the script “${name}”` : 'this script',
    ...(scenes > 0 ? [countOf(scenes, 'scene')] : []),
    ...(planned > 0 ? [countOf(planned, 'planned shot')] : []),
    ...(input.hasBible ? ['its story bible'] : []),
  ];
  return {
    what: 'Delete',
    lost,
    kept: 'Shots already made from it stay. Use Archive instead to take it off the list without deleting it.',
    confirmLabel: 'Delete script',
    testId: 'script-delete-question',
  };
}

/** Counted danger question before replacing a script on re-import, or null if nothing changes/goes (C3). */
export function scriptReimportQuestion(input: {
  name: string;
  changed: number;
  added: number;
  removed: number;
  removedWithShots: number;
}): LossQuestionInput | null {
  const changed = Math.max(0, Math.floor(input.changed));
  const added = Math.max(0, Math.floor(input.added));
  const removed = Math.max(0, Math.floor(input.removed));
  const removedWithShots = Math.max(0, Math.floor(input.removedWithShots));
  if (changed === 0 && removed === 0) return null;
  const name = input.name.trim();
  const kept = [
    `${changed} changed, ${added} new, ${removed} removed.`,
    removedWithShots > 0
      ? 'Shots made from removed scenes stay, listed as no longer in the script.'
      : '',
    'You can go back to the version before with Undo on this page until you change the script again (or reload the page).',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    what: 'Replace',
    lost: [name ? `“${name}” with this version` : 'this script with this version'],
    kept,
    confirmLabel: 'Replace script',
    testId: 'script-reimport-question',
  };
}

/** Undo notice text and notices-off fallback question for removing an unmade planned shot (C4). */
export function plannedShotRemoveLoss(label: string): {
  text: string;
  ask: LossQuestionInput;
} {
  const clean = label.trim() || 'line';
  return {
    text: `Removed shot ${clean}`,
    ask: {
      what: 'Remove',
      lost: [`planned shot ${clean}`],
      kept: 'No shot has been made from it yet.',
      confirmLabel: 'Remove shot',
      testId: 'script-shot-remove-question',
    },
  };
}

/** Danger question before removing a shot line that already has a made Shot on the Shot page (C4). */
export const MADE_SHOT_REMOVE_QUESTION: LossQuestionInput = {
  what: 'Remove',
  lost: ['this shot from the list'],
  kept: 'Its shot and takes stay on the Shot page.',
  confirmLabel: 'Remove shot',
  testId: 'script-shot-remove-made-question',
};

/** Remove a planned shot by id, returning the updated list and its former index (-1 if absent). */
export function removePlannedShotAt(
  shots: readonly PlannedShot[],
  id: string
): { next: PlannedShot[]; index: number } {
  const index = shots.findIndex(shot => shot.id === id);
  if (index < 0) return { next: [...shots], index: -1 };
  return { next: [...shots.slice(0, index), ...shots.slice(index + 1)], index };
}

/** Re-insert a removed planned shot at `index` (clamped), unless an entry with its id is present. */
export function restorePlannedShotAt(
  current: readonly PlannedShot[],
  shot: PlannedShot,
  index: number
): PlannedShot[] {
  if (current.some(candidate => candidate.id === shot.id)) return [...current];
  const at = Math.max(0, Math.min(index, current.length));
  return [...current.slice(0, at), shot, ...current.slice(at)];
}
