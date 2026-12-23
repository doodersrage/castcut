import {
  castHasRoom,
  characterFromShared,
  upsertCharacter,
  type CharacterRecord,
} from '../character/os';
import { addCharacterLookPack, lookPacksOf } from '../play/cast';
import { loadSettingsCache } from '../settings/cache';
import type { PortableLookPack } from './pack';

/** The name a look pack suggests for the Cast made for it. */
export function lookPackCastName(portable: PortableLookPack): string {
  return portable.name?.trim() || portable.pack.characterId?.trim() || 'Imported look';
}

/**
 * A look pack imported with no Cast picked: a Cast is made for it, and the pack goes onto that
 * one. It went onto the last of the Cast list, which is newest first: the oldest Cast (#628).
 * Null when the Cast is full.
 */
export function newCastForLookPack(
  portable: PortableLookPack,
  name = lookPackCastName(portable)
): { character: CharacterRecord; lookPackId?: string } | null {
  if (!castHasRoom()) return null;
  const made = characterFromShared(loadSettingsCache().shared, { name });
  upsertCharacter(made);
  const character = addCharacterLookPack(made.id, portable.name || 'Imported look', {
    ...portable.pack,
    characterId: made.id,
    source: 'saved',
  });
  return character ? { character, lookPackId: lookPacksOf(character)[0]?.id } : null;
}
