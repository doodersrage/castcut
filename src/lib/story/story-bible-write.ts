import { getCharacter, loadCharacters, roleplaySessionIdForCast } from '../character/os';
import { saveCharacterBio } from '../play/cast';
import type { RoleplayBio } from './roleplay';
import { syncRoleplayLibraryBioFromCharacter } from './roleplay-library';

/** The Cast and bible as they were when Story asked the writer. */
export type StoryBibleTarget = { characterId: string; bible: string };

function bibleKey(bio: RoleplayBio | undefined): string {
  return JSON.stringify(bio ? [bio.name, bio.look, bio.personality, bio.catchphrase ?? ''] : null);
}

export function captureStoryBibleTarget(
  sessionId: string | undefined,
  activeCharacterId: string | undefined
): StoryBibleTarget | undefined {
  const session = sessionId?.trim();
  const owners = session
    ? loadCharacters().filter(cast => roleplaySessionIdForCast(cast.id) === session)
    : [];
  const cast = session
    ? (owners.find(entry => !entry.id.startsWith('char-rp-')) ?? owners[0])
    : getCharacter(activeCharacterId);
  return cast ? { characterId: cast.id, bible: bibleKey(cast.bio) } : undefined;
}

export function storyBibleTargetUnchanged(target: StoryBibleTarget): boolean {
  const cast = getCharacter(target.characterId);
  return Boolean(cast && bibleKey(cast.bio) === target.bible);
}

/** Save only the requested Cast's bible, leaving both stories and the active draft alone. */
export function saveFinishedStoryBible(
  target: StoryBibleTarget | undefined,
  bio: RoleplayBio
): 'saved' | 'changed' | 'missing' {
  if (!target || !getCharacter(target.characterId)) return 'missing';
  if (!storyBibleTargetUnchanged(target)) return 'changed';
  const saved = saveCharacterBio(target.characterId, bio);
  if (!saved?.bio) return 'missing';
  syncRoleplayLibraryBioFromCharacter(saved);
  return 'saved';
}
