/**
 * Loss questions and Undo helpers for Cut's own destructive actions (UI2 item 2, 2026-12-16):
 * - Deleting a saved version cannot be undone once marked removed, so it asks with the shot count.
 * - Taking out scenes added from another script acts at once with an Undo notice that puts the
 *   entry back at its index (and falls back to the counted question when notices are off).
 *
 * Pure — no React, no browser.
 */

import { countOf, type LossQuestionInput } from '../app/loss-question';
import type { CutAddedScenes } from './cut-added-scenes';
import type { CutExtra, CutVersion } from './cut-room';

function isIncludedExtra(extra: CutExtra): boolean {
  if (extra.kind === 'bridge' || extra.kind === 'generated' || extra.kind === 'extended') {
    return extra.status === 'ready' && Boolean(extra.url);
  }
  return true;
}

/**
 * Count of distinct included shots recorded in a saved cut version (its ordered keys, pinned/edited
 * shots, and ready added extras, minus shots explicitly left out). Returns 0 when an older version
 * stored no shot keys.
 */
export function cutVersionShotCount(version: CutVersion): number {
  const edits = version.options?.shotEdits;
  const shots = edits?.shots ?? {};
  const keys = new Set<string>();
  for (const key of edits?.order ?? []) {
    if (key) keys.add(key);
  }
  for (const key of Object.keys(shots)) {
    if (key) keys.add(key);
  }
  for (const extra of version.extras ?? []) {
    if (extra.key && isIncludedExtra(extra)) keys.add(extra.key);
  }
  let count = 0;
  for (const key of keys) {
    if (shots[key]?.include === false) continue;
    count += 1;
  }
  return count;
}

/** The counted danger question before deleting a saved cut version (U3). */
export function cutVersionDeleteQuestion(version: CutVersion | undefined): LossQuestionInput {
  const name = version?.name?.trim();
  const shots = version ? cutVersionShotCount(version) : 0;
  const countNote = shots > 0 ? ` (${countOf(shots, 'shot')})` : '';
  return {
    what: 'Delete',
    lost: [name ? `the version “${name}”${countNote}` : `this version${countNote}`],
    kept: 'The cut you are editing stays as it is.',
    confirmLabel: 'Delete version',
    testId: 'cut-version-delete-question',
  };
}

/** Undo notice text and notices-off fallback question for "Take out" on added scenes (U5). */
export function cutAddedSceneTakeOutLoss(input: { scriptName: string; shots: number }): {
  text: string;
  ask: LossQuestionInput;
} {
  const script = input.scriptName.trim() || 'another script';
  const count = Math.max(0, Math.floor(input.shots));
  const shotsLabel = count > 0 ? `${countOf(count, 'shot')} from “${script}”` : null;
  return {
    text: shotsLabel ? `Took out ${shotsLabel}` : `Took out added scenes from “${script}”`,
    ask: {
      what: 'Take out',
      lost: [shotsLabel ?? `the added scenes from “${script}”`],
      kept: 'Their scenes and takes stay where they are.',
      confirmLabel: 'Take out',
      testId: 'cut-added-scene-remove-question',
    },
  };
}

function sameAddedSceneEntry(a: CutAddedScenes, b: CutAddedScenes): boolean {
  if (a === b) return true;
  if (a.scriptId !== b.scriptId) return false;
  if ((a.toScriptId ?? '') !== (b.toScriptId ?? '')) return false;
  if (a.sceneIds.length !== b.sceneIds.length) return false;
  return a.sceneIds.every((id, index) => id === b.sceneIds[index]);
}

/** Remove `target` from `list`, returning the updated array and its former index (-1 if absent). */
export function removeCutAddedSceneAt(
  list: readonly CutAddedScenes[],
  target: CutAddedScenes
): { next: CutAddedScenes[]; index: number } {
  const index = list.findIndex(entry => sameAddedSceneEntry(entry, target));
  if (index < 0) return { next: [...list], index: -1 };
  return { next: [...list.slice(0, index), ...list.slice(index + 1)], index };
}

/** Put a removed `CutAddedScenes` entry back at `index` (clamped), unless already present. */
export function restoreCutAddedSceneAt(
  current: readonly CutAddedScenes[],
  entry: CutAddedScenes,
  index: number
): CutAddedScenes[] {
  if (current.some(candidate => sameAddedSceneEntry(candidate, entry))) return [...current];
  const at = Math.max(0, Math.min(index, current.length));
  return [...current.slice(0, at), entry, ...current.slice(at)];
}
