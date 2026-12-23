/**
 * Play's parts of a Cast record: the Story bible fields (bio, tone, content, playAs), the film cut,
 * Look packs, and making / updating a Cast from a saved Story. Added to CharacterRecord by
 * declaration merging (CharacterFeatureFields, character-os.ts); docs/architecture-boundaries.md.
 */

import type { CharacterFilmCut } from '../film/character-film';
import type { LookPack } from '../look/pack';
import type { RoleplayLibrarySession } from '../story/roleplay-library';
import type {
  RoleplayBio,
  RoleplayContentId,
  RoleplayPlayAs,
  RoleplayTone,
} from '../story/roleplay';
import {
  getCharacter,
  upsertCharacter,
  readName,
  looksOf,
  nameIsTaken,
  slugCharacterName,
  roleplaySessionIdForCast,
  MAX_LOOK_PACKS,
  writeStore,
  readStore,
  newLookPackId,
  MAX_CHARACTERS,
  loadCharacters,
  characterFromBundle,
  castIdForRoleplaySession,
  applyRemovedCharacterIds,
  type CharacterRecord,
} from '../character/os';
import { isRolledAppearanceDescriptor } from '../character/appearance';
import { withSuppressedDurableSyncPush } from '../storage/browser-storage';
import type { CharacterIdentityBundle } from '../character/identity-bundle';
import {
  castCharacterDraft,
  fillEmptyCharacterParts,
  normalizeCastCharacterProfile,
  personalityLoss,
  sameCharacterPart,
  type CastCharacterDraft,
  type CastCharacterFillKey,
  type CastCharacterProfile,
} from '../cast/character-profile';

declare module '../character/os' {
  interface CharacterFeatureFields {
    bio?: RoleplayBio;
    tone?: RoleplayTone;
    content?: RoleplayContentId;
    playAs?: RoleplayPlayAs;
    /** Watch/cut list for assembling a film from this character's clips and stills. */
    filmCut?: CharacterFilmCut;
    /** Named Moodboard look packs saved on this character. */
    lookPacks?: CharacterLookPack[];
    /** Who they are, for the writers (cast/character-profile.ts): sample lines, history, wants, never. */
    characterProfile?: CastCharacterProfile;
  }
}

export type CharacterLookPack = {
  id: string;
  name: string;
  savedAt: number;
  pack: LookPack;
};

function normalizeLookPacks(input: CharacterLookPack[] | undefined): CharacterLookPack[] {
  const next: CharacterLookPack[] = [];
  for (const entry of input ?? []) {
    if (!entry?.id || !entry.pack || entry.pack.version !== 1) {
      continue;
    }
    const name = readName(entry.name) || 'Look pack';
    next.push({
      id: entry.id.trim(),
      name,
      savedAt: typeof entry.savedAt === 'number' ? entry.savedAt : Date.now(),
      pack: {
        ...entry.pack,
        source: entry.pack.source === 'saved' ? 'saved' : 'moodboard',
        characterId: entry.pack.characterId?.trim() || undefined,
      },
    });
  }
  return next.sort((left, right) => right.savedAt - left.savedAt).slice(0, MAX_LOOK_PACKS);
}

export function lookPacksOf(character: CharacterRecord): CharacterLookPack[] {
  return normalizeLookPacks(character.lookPacks);
}

export function getCharacterLookPack(
  characterId: string,
  lookPackId: string
): CharacterLookPack | undefined {
  const character = getCharacter(characterId);
  if (!character) {
    return undefined;
  }
  const id = lookPackId.trim();
  return lookPacksOf(character).find(entry => entry.id === id);
}

export function addCharacterLookPack(
  characterId: string,
  name: string,
  pack: LookPack
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character || pack.version !== 1) {
    return character;
  }
  const label = readName(name) || 'Look pack';
  const saved: LookPack = {
    ...pack,
    source: 'saved',
    characterId: character.id,
    savedAt: Date.now(),
  };
  const entry: CharacterLookPack = {
    id: newLookPackId(),
    name: label,
    savedAt: saved.savedAt,
    pack: saved,
  };
  const existing = lookPacksOf(character);
  upsertCharacter({
    ...character,
    looks: looksOf(character),
    lookPacks: [entry, ...existing.filter(item => item.name !== label)].slice(0, MAX_LOOK_PACKS),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

export function removeCharacterLookPack(
  characterId: string,
  lookPackId: string
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  const id = lookPackId.trim();
  if (!character || !id) {
    return character;
  }
  upsertCharacter({
    ...character,
    looks: looksOf(character),
    lookPacks: lookPacksOf(character).filter(entry => entry.id !== id),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

/**
 * Undo for removing one look pack: puts it back at `index` (clamped) in the packs as they are
 * now. "present" when a pack with its id is there already; "full" at MAX_LOOK_PACKS (nothing is
 * written, so no other pack is pushed out); "gone" when the Cast member no longer exists.
 */
export function restoreCharacterLookPack(
  characterId: string,
  entry: CharacterLookPack,
  index: number
): { character?: CharacterRecord; outcome: 'restored' | 'present' | 'full' | 'gone' } {
  const character = getCharacter(characterId);
  if (!character) {
    return { outcome: 'gone' };
  }
  const existing = lookPacksOf(character);
  if (existing.some(item => item.id === entry.id)) {
    return { character, outcome: 'present' };
  }
  if (existing.length >= MAX_LOOK_PACKS) {
    return { character, outcome: 'full' };
  }
  const at = Math.max(0, Math.min(index, existing.length));
  upsertCharacter({
    ...character,
    looks: looksOf(character),
    lookPacks: [...existing.slice(0, at), entry, ...existing.slice(at)],
    updatedAt: Date.now(),
  });
  return { character: getCharacter(characterId), outcome: 'restored' };
}

/**
 * After a bible is saved: the bible's name is another Cast's, so this Cast kept its own
 * (upsertCharacter). Said after the save's status line, with the space before it; '' when the Cast
 * took the name.
 */
export function castNameKeptNote(characterId: string): string {
  const character = getCharacter(characterId);
  const wanted = readName(character?.bio?.name);
  if (!character || !wanted) return '';
  if (slugCharacterName(wanted) === slugCharacterName(character.name)) return '';
  if (!nameIsTaken(wanted, character.id, loadCharacters())) return '';
  return ` “${wanted}” is another Cast’s name, so this Cast is still called “${character.name}”.`;
}

export function characterFromRoleplaySession(
  session: RoleplayLibrarySession
): CharacterRecord | null {
  const snapshot = session.snapshot;
  const name =
    readName(session.title) || readName(snapshot.characterName) || readName(snapshot.bio?.name);
  if (!name) {
    return null;
  }
  return {
    id: castIdForRoleplaySession(session.id),
    name,
    version: 1,
    updatedAt: session.updatedAt || Date.now(),
    descriptor: snapshot.bio?.look?.trim() || undefined,
    bio: snapshot.bio,
    reference: {
      originalUrl: snapshot.referenceOriginalUrl,
      originalFilename: snapshot.referenceOriginalFilename,
      isolatedUrl: snapshot.referenceImageUrl,
      isolatedFilename: snapshot.referenceImageFilename,
      isolated: snapshot.referenceIsolated,
      isolateSubject: snapshot.isolateSubject,
    },
    ipAdapter: snapshot.referenceImageFilename
      ? {
          imageFilename: snapshot.referenceImageFilename,
          imageUrl: snapshot.referenceImageUrl,
        }
      : undefined,
    personaId: snapshot.personaId,
    customPersona: snapshot.customPersona,
    characterName: snapshot.characterName,
    setting: snapshot.setting,
    tone: snapshot.tone,
    content: snapshot.content,
    playAs: snapshot.playAs,
  };
}

export function mergeMigratedCharacters(input: {
  existing: CharacterRecord[];
  bundles?: CharacterIdentityBundle[];
  roleplaySessions?: RoleplayLibrarySession[];
}): CharacterRecord[] {
  const merged = new Map<string, CharacterRecord>();
  for (const character of input.existing) {
    if (character.id) {
      merged.set(character.id, character);
    }
  }

  const nameOwner = (name: string) =>
    [...merged.values()].find(entry => slugCharacterName(entry.name) === slugCharacterName(name));

  for (const bundle of input.bundles ?? []) {
    const key = slugCharacterName(bundle.name);
    if (!key || nameOwner(bundle.name)) {
      continue;
    }
    const record = characterFromBundle(bundle);
    merged.set(record.id, record);
  }

  for (const session of input.roleplaySessions ?? []) {
    const converted = characterFromRoleplaySession(session);
    if (!converted || merged.has(converted.id)) {
      continue;
    }
    // A Cast already owns this session: session "cast-<id>" is owned by Cast "<id>" or by the
    // "char-rp-cast-<id>" copy an older version made. Importing it again as "<id>" beside that
    // copy put a second Cast with the same name in the roster on every fresh browser.
    if ([...merged.keys()].some(id => roleplaySessionIdForCast(id) === session.id)) {
      continue;
    }
    const clash = nameOwner(converted.name);
    if (clash && !clash.id.startsWith('char-rp-')) {
      continue;
    }
    merged.set(converted.id, converted);
  }

  return [...merged.values()]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, MAX_CHARACTERS);
}

export function migrateCharactersFromLegacy(input: {
  bundles?: CharacterIdentityBundle[];
  roleplaySessions?: RoleplayLibrarySession[];
}): CharacterRecord[] {
  const store = readStore();
  const firstImport = !store.migratedFromBundles;
  const characters = applyRemovedCharacterIds(
    mergeMigratedCharacters({
      existing: store.characters,
      bundles: firstImport ? input.bundles : [],
      roleplaySessions: input.roleplaySessions,
    }),
    store.removedIds
  );
  const existingIds = new Set(store.characters.map(entry => entry.id));
  const importedNew = characters.some(entry => !existingIds.has(entry.id));
  if (!firstImport && !importedNew) {
    return store.characters;
  }
  // A migration is not an edit: on a fresh browser it runs while the startup pull is in flight,
  // and counting its empty list as a local write kept it over the server's characters.
  withSuppressedDurableSyncPush(() =>
    writeStore({
      version: 1,
      migratedFromBundles: true,
      characters,
      removedIds: store.removedIds,
      removedAt: store.removedAt,
    })
  );
  return characters;
}

/**
 * The Cast a Story session belongs to: the one it was opened from (session "cast-<id>" for Cast
 * "<id>"), or a copy an older version made under "char-rp-cast-<id>". The Cast's own record
 * wins over that copy.
 */
export function castForStorySession(
  sessionId: string | undefined,
  convertedId?: string
): CharacterRecord | undefined {
  const id = sessionId?.trim();
  if (!id) return undefined;
  const existing = loadCharacters();
  const owners = existing.filter(entry => roleplaySessionIdForCast(entry.id) === id);
  return (
    owners.find(entry => !entry.id.startsWith('char-rp-')) ??
    owners[0] ??
    existing.find(entry => entry.id === (convertedId ?? castIdForRoleplaySession(id)))
  );
}

/**
 * Story wrote or took a bible whose personality would replace the one on its Cast: the Cast and
 * the text that would be lost, for the question Story asks first. Null when nothing would be lost.
 */
export function storyPersonalityConflict(
  sessionId: string | undefined,
  personality: string | undefined
): { castId: string; castName: string; lost: string } | null {
  const cast = castForStorySession(sessionId);
  const lost = cast ? personalityLoss(cast.bio?.personality, personality) : null;
  return cast && lost ? { castId: cast.id, castName: cast.name, lost } : null;
}

/**
 * The bible Story plays (review, 2026-12-15): after a sync that kept the Cast's personality
 * (storyBioKeepingCastPersonality), Story's own copy still held its older text and went on
 * playing it. The Cast's personality wins for what Story sends; the rest is Story's.
 */
export function storyBioPlayedForSession(
  sessionId: string | undefined,
  bio: RoleplayBio | undefined
): RoleplayBio | undefined {
  if (!bio) return bio;
  const castPersonality = castForStorySession(sessionId)?.bio?.personality?.trim();
  return castPersonality && personalityLoss(castPersonality, bio.personality)
    ? { ...bio, personality: castPersonality }
    : bio;
}

/**
 * The bio a Story session brings to a Cast, with the Cast's own personality kept: a session with no
 * bible leaves the Cast's bible as it is, and one with a different personality keeps the Cast's.
 */
export function storyBioKeepingCastPersonality(
  cast: Pick<CharacterRecord, 'bio'>,
  bio: RoleplayBio | undefined
): RoleplayBio | undefined {
  const current = cast.bio?.personality;
  if (!personalityLoss(current, bio?.personality)) return bio;
  return bio ? { ...bio, personality: current!.trim() } : cast.bio;
}

export function upsertCharacterFromRoleplaySession(
  session: RoleplayLibrarySession,
  options?: {
    /** The user said yes to replacing the Cast's personality with the session's. */
    replacePersonality?: boolean;
  }
): CharacterRecord | undefined {
  const converted = characterFromRoleplaySession(session);
  if (!converted) {
    return undefined;
  }
  const prev = castForStorySession(session.id, converted.id);
  if (prev) {
    upsertCharacter({
      ...converted,
      // Story's copy of the bible never replaces or clears the Cast's personality on its own:
      // it is the user's (owner, Cast Q1). Story asks first and passes replacePersonality.
      bio: options?.replacePersonality
        ? converted.bio
        : storyBioKeepingCastPersonality(prev, converted.bio),
      id: prev.id,
      looks: looksOf(prev),
      loraLibraryIds: prev.loraLibraryIds,
      loraTriggerPhrases: prev.loraTriggerPhrases,
      filmCut: prev.filmCut,
    });
    return getCharacter(prev.id);
  }
  upsertCharacter(converted);
  return getCharacter(converted.id);
}

/**
 * Persist a Story bible onto a Cast lead — updates bio, display name, and active look
 * descriptor so normalize/applyLookFields cannot clobber the bible look.
 */
export function saveCharacterBio(
  characterId: string,
  bio: RoleplayBio,
  options?: {
    /**
     * 'replace': the user wrote this personality, or said yes to replacing theirs. Otherwise a
     * personality the Cast has is kept and the rest of the bible saved (owner, Cast Q1).
     */
    personality?: 'replace' | 'keep';
  }
): CharacterRecord | undefined {
  const id = characterId.trim();
  if (!id) {
    return undefined;
  }
  const character = getCharacter(id);
  if (!character) {
    return undefined;
  }
  const name = bio.name.trim() || character.name;
  const look = bio.look.trim();
  // The bible is Story's. It used to seed the description of a Cast that had none, and that copy
  // is what Short's writer and every still read: the bible's wording took over Short scenes, and
  // stayed after the bible was cleared. A Cast's look is its Appearance; Story-made Casts get
  // theirs from their session (characterFromRoleplaySession).
  upsertCharacter({
    ...character,
    name,
    characterName: name,
    bio: {
      name,
      look: look || character.bio?.look || character.descriptor || name,
      personality:
        options?.personality === 'replace' ||
        !personalityLoss(character.bio?.personality, bio.personality)
          ? bio.personality.trim()
          : character.bio!.personality.trim(),
      ...(bio.catchphrase?.trim() ? { catchphrase: bio.catchphrase.trim() } : {}),
    },
    looks: looksOf(character),
  });
  return getCharacter(id);
}

export function saveCharacterFilmCut(
  characterId: string,
  filmCut: CharacterFilmCut
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) {
    return undefined;
  }
  upsertCharacter({
    ...character,
    looks: looksOf(character),
    filmCut: {
      ...filmCut,
      updatedAt: Date.now(),
    },
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

/** Look packs tidied whenever a Cast record is normalised (registered by play-features.ts). */
export function normalizeCharacterLookPacks(character: CharacterRecord): CharacterRecord {
  return 'lookPacks' in character
    ? { ...character, lookPacks: normalizeLookPacks(character.lookPacks) }
    : character;
}

/**
 * Drop the Cast bible (and linked Story session bio) so rewrite starts clean. A bible with a
 * personality is cleared only once the user said yes (`personalityLost`, from the question that
 * names it): otherwise nothing changes and undefined is returned.
 */
export function clearCharacterBio(
  characterId: string,
  options?: { personalityLost?: boolean }
): CharacterRecord | undefined {
  const id = characterId.trim();
  if (!id) {
    return undefined;
  }
  const character = getCharacter(id);
  if (!character) {
    return undefined;
  }
  if (personalityLoss(character.bio?.personality, '') && !options?.personalityLost) {
    return undefined;
  }
  // A description that is only the bible's look (copied in by saveCharacterBio before 4.42, or a
  // Story-made Cast's) goes with it: left, Short kept writing and drawing the cleared bible. A
  // description the Cast set itself (traits, or any other wording) stays.
  const bibleLook = character.bio?.look?.trim();
  const copied = (descriptor: string | undefined) =>
    Boolean(bibleLook) && !character.traits && descriptor?.trim() === bibleLook;
  upsertCharacter({
    ...character,
    bio: undefined,
    // The picture showed that bible.
    biblePicture: undefined,
    ...(copied(character.descriptor) ? { descriptor: undefined } : {}),
    looks: looksOf(character).map(look =>
      copied(look.descriptor) ? { ...look, descriptor: undefined } : look
    ),
    updatedAt: Date.now(),
  });
  return getCharacter(id);
}

/**
 * What a bible rewrite is told about how the Cast looks: its own description, as fixed. Not one
 * that is only a bible's look — this bible's, a Story-made Cast's (its description is its
 * session's bible look), or one rolled at random before 2.3: told as fixed, the writer agreed
 * with it and wrote much the same bible again. A description typed or imported with no traits
 * stays fixed; a stale copy of an older bible can be cleared in Appearance.
 */
export function castBibleWriterAppearance(
  character: Pick<CharacterRecord, 'id' | 'descriptor' | 'hints' | 'bio' | 'traits'>
): string {
  const descriptor = character.descriptor?.trim();
  const bibleCopy =
    !descriptor ||
    descriptor === character.bio?.look?.trim() ||
    (!character.traits &&
      (isRolledAppearanceDescriptor(descriptor) || character.id.startsWith('char-rp-')));
  if (!bibleCopy) {
    return `Appearance (fixed — the look must agree with it, never contradict it): ${descriptor}`;
  }
  return character.hints?.trim() || '';
}

/**
 * The look a Story bible should use for a Cast. A bible still holding a rolled description
 * ("a White man in his forties with … and a body that is …") from before the Cast's own
 * description changed — older Casts made from a photo — gives way to the Cast's description.
 */
export function castBibleLook(
  character: Pick<CharacterRecord, 'bio' | 'descriptor'>
): string | undefined {
  const look = character.bio?.look?.trim();
  const descriptor = character.descriptor?.trim();
  if (
    look &&
    descriptor &&
    look !== descriptor &&
    isRolledAppearanceDescriptor(look) &&
    !isRolledAppearanceDescriptor(descriptor)
  ) {
    return descriptor;
  }
  return look || undefined;
}

/**
 * Save the Character's own parts. Cleared parts are stored as `{}`, not left out: the field is
 * sticky (registerStickyCharacterFields keeps `after ?? before`), so an undefined would keep the
 * old text. The record normaliser then drops the empty object.
 */
export function saveCastCharacterProfile(
  castId: string,
  profile: CastCharacterProfile
): CharacterRecord | undefined {
  const character = getCharacter(castId.trim());
  if (!character) return undefined;
  upsertCharacter({
    ...character,
    characterProfile: normalizeCastCharacterProfile(profile) ?? {},
    updatedAt: Date.now(),
  });
  return getCharacter(character.id);
}

/**
 * The personality as the user typed it in the Character section: their own edit, so it replaces
 * (or clears) without asking. A Cast with no bible gets one, named and looked as saveCharacterBio
 * does for an empty look. With a bible, only the personality is written: the bible's name can differ
 * from the Cast's (an import, "Wren (imported)"), and saving the name with it renamed the Cast and
 * removed the one that already had it (review, 2026-12-22).
 */
export function saveCastPersonality(
  castId: string,
  personality: string
): CharacterRecord | undefined {
  const character = getCharacter(castId.trim());
  if (!character) return undefined;
  if (character.bio) {
    upsertCharacter({
      ...character,
      bio: { ...character.bio, personality: personality.trim() },
      looks: looksOf(character),
    });
    return getCharacter(character.id);
  }
  const bio = { name: character.name, look: '', personality };
  return saveCharacterBio(character.id, bio, { personality: 'replace' });
}

/** The four new parts of `draft`, as a profile. */
function profileParts(draft: CastCharacterDraft): CastCharacterProfile {
  return {
    sampleLines: draft.sampleLines,
    history: draft.history,
    wants: draft.wants,
    never: draft.never,
  };
}

/**
 * Suggest's answer, saved (review, 2026-12-15: the Suggest race). The record is read again when
 * the answer arrives — the user may have typed while the writer worked — and only the parts that
 * are still empty are written, the personality too, so one typed in the meantime is never
 * replaced. `wouldReplace` lists the parts the user wrote that Suggest would change, and `shown`
 * is the user's text for them, for the question.
 */
export function fillCastCharacterFromSuggestion(
  castId: string,
  suggestion: CastCharacterDraft
):
  | { character: CharacterRecord; wouldReplace: CastCharacterFillKey[]; shown: CastCharacterDraft }
  | undefined {
  const fresh = getCharacter(castId.trim());
  if (!fresh) return undefined;
  const now = castCharacterDraft(fresh);
  // With no bible there is no personality to fill: Suggest never makes a bible of its own.
  const { personality: _noBible, ...withoutPersonality } = suggestion;
  void _noBible;
  const { filled, wouldReplace } = fillEmptyCharacterParts(
    now,
    fresh.bio ? suggestion : withoutPersonality
  );
  let saved: CharacterRecord | undefined = fresh;
  if (fresh.bio && filled.personality && !now.personality) {
    saved = saveCastPersonality(fresh.id, filled.personality);
  }
  const parts = profileParts(filled);
  const before = profileParts(now);
  if (
    (['sampleLines', 'history', 'wants', 'never'] as const).some(
      key => !sameCharacterPart(parts[key], before[key])
    )
  ) {
    saved = saveCastCharacterProfile(fresh.id, parts);
  }
  return saved ? { character: saved, wouldReplace, shown: now } : undefined;
}

/**
 * The user said Replace to the parts listed: each is replaced only if it still reads as it did in
 * the question (`shown`); a part changed since is kept and listed in `skipped`.
 */
export function replaceCastCharacterParts(
  castId: string,
  suggestion: CastCharacterDraft,
  keys: readonly CastCharacterFillKey[],
  shown: CastCharacterDraft
): { character: CharacterRecord; skipped: CastCharacterFillKey[] } | undefined {
  const fresh = getCharacter(castId.trim());
  if (!fresh) return undefined;
  const now = castCharacterDraft(fresh);
  const replace = keys.filter(key => sameCharacterPart(now[key], shown[key]));
  const skipped = keys.filter(key => !replace.includes(key));
  let saved: CharacterRecord | undefined = fresh;
  if (replace.includes('personality') && suggestion.personality) {
    saved = saveCastPersonality(fresh.id, suggestion.personality);
  }
  const profileKeys = replace.filter(key => key !== 'personality');
  if (profileKeys.length) {
    const next = profileParts(castCharacterDraft(getCharacter(fresh.id) ?? fresh));
    for (const key of profileKeys) (next as Record<string, unknown>)[key] = suggestion[key];
    saved = saveCastCharacterProfile(fresh.id, next);
  }
  return saved ? { character: saved, skipped } : undefined;
}
