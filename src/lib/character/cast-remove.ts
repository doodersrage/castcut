/**
 * Shared snapshot/delete/restore helpers for removing a Cast member (K1, K2, K3).
 *
 * Play's Story library hooks in via `registerCastStorySessionHook` (registered by
 * `src/lib/play/features.ts`, docs/architecture-boundaries.md) so shared code such as
 * `CharacterOsPicker` can forget and restore both the Cast record and its Story session without
 * importing Play.
 */

import type { LossQuestionInput } from '../app/loss-question';
import { castRemoveQuestion } from './cast-loss';
import {
  castLinksTo,
  castRelationshipCount,
  forgetCharacterRecord,
  getCharacter,
  loadCharacters,
  looksOf,
  restoreCastLinksTo,
  restoreCharacterRecord,
  roleplayLibraryIdFromCharacter,
  type CharacterRecord,
} from './os';

export type CastStorySessionHook = {
  get: (id: string) => unknown | null;
  remove: (id: string) => void;
  restore: (session: unknown, now: number) => void;
};

let storySessionHook: CastStorySessionHook | null = null;

/** Registered once by `src/lib/play/features.ts` so Cast removal also snapshots/restores Story. */
export function registerCastStorySessionHook(hook: CastStorySessionHook | null): void {
  storySessionHook = hook;
}

export type RemovedCastSnapshot = {
  character: CharacterRecord;
  storySession: unknown | null;
  wasActive: boolean;
  /** The rest of the Cast's links to them, which the removal takes off (Undo puts them back). */
  links?: ReturnType<typeof castLinksTo>;
};

/**
 * How long a removed Cast's pictures still count as in use: well past the Undo notice, which stays
 * up while the pointer or focus is on it. In memory, as the Undo is. After that they are free.
 */
export const REMOVED_CAST_HOLD_MS = 10 * 60_000;

const recentlyRemoved = new Map<string, { character: CharacterRecord; until: number }>();

/** `characters`, and those just removed whose Undo may still bring them back. */
export function castWithRecentlyRemoved(
  characters: readonly CharacterRecord[],
  now = Date.now()
): CharacterRecord[] {
  const out = [...characters];
  for (const [id, held] of recentlyRemoved) {
    if (held.until <= now) recentlyRemoved.delete(id);
    else if (!characters.some(character => character.id === id)) out.push(held.character);
  }
  return out;
}

/** Build the K1/K2/K3 counted question from a live `CharacterRecord`. */
export function castRemoveQuestionFor(character: CharacterRecord): LossQuestionInput {
  const sessionId = roleplayLibraryIdFromCharacter(character.id);
  const hasStorySession = Boolean(sessionId && storySessionHook?.get(sessionId));
  const extras = character as { bio?: unknown; voice?: unknown };
  return castRemoveQuestion({
    name: character.name,
    lookCount: looksOf(character).length,
    hasBible: Boolean(extras.bio),
    hasVoice: Boolean(extras.voice),
    hasStorySession,
    relationshipCount: castRelationshipCount(character.id, loadCharacters()),
  });
}

/**
 * Snapshot a Cast record and its linked Story session (when Play registered its hook), then forget
 * both. Returns `null` if the character record does not exist.
 */
export function forgetCastWithStorySession(id: string): RemovedCastSnapshot | null {
  const record = getCharacter(id);
  if (!record) return null;
  const snapshotCharacter = structuredClone(record);
  const sessionId = roleplayLibraryIdFromCharacter(record.id);
  const existingSession = sessionId ? (storySessionHook?.get(sessionId) ?? null) : null;
  const snapshotSession = existingSession ? structuredClone(existingSession) : null;
  const links = castLinksTo(record.id);
  recentlyRemoved.set(record.id, {
    character: snapshotCharacter,
    until: Date.now() + REMOVED_CAST_HOLD_MS,
  });
  const { roleplaySessionId, wasActive } = forgetCharacterRecord(record.id);
  if (roleplaySessionId) {
    storySessionHook?.remove(roleplaySessionId);
  }
  return {
    character: snapshotCharacter,
    storySession: snapshotSession,
    wasActive,
    ...(links.length ? { links } : {}),
  };
}

/** Restore the Cast record and linked Story session captured by `forgetCastWithStorySession`. */
export function restoreCastWithStorySession(
  snapshot: RemovedCastSnapshot,
  now = Date.now()
): CharacterRecord | undefined {
  const restored = restoreCharacterRecord(snapshot.character, now, snapshot.wasActive);
  restoreCastLinksTo(snapshot.character.id, snapshot.links ?? [], now);
  if (snapshot.storySession) {
    storySessionHook?.restore(snapshot.storySession, now);
  }
  return restored;
}
