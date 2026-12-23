/**
 * Character OS — one character record for Generate, Roleplay, Compose, Video, and LoRA export.
 * Absorbs identity bundles, session IP-Adapter lock, and Roleplay cast fields.
 */

import {
  BROWSER_STORAGE_HEALTH_EVENT,
  readBrowserValue,
  writeBrowserValue,
} from '../storage/browser-storage';
import {
  normalizeCastBiblePicture,
  type CastBiblePicture,
  type CastBiblePictureSwap,
} from './bible-picture';
import type { CharacterIdentityBundle } from './identity-bundle';
import { normalizeCastVoiceGivenNote, type CastVoiceGivenNote } from './voice-given-note';
import { normalizeCastRoleFields, type CastRole, type CastSourceScript } from './role';
import { normalizePlateStance, type PlateStance } from '../plate/stance';
import { applyCharacterIdentityBundle, buildCharacterIdentityBundle } from './identity-bundle';
import { normalizeComposeIdentityKind } from '../prompt/compose-identity-lock';
import {
  identityLockForLook,
  identityLockSource,
  lockOnLookFace,
  lookFace,
} from './identity-lock-look';
import { loadSettingsCache, saveSharedSettings, type SharedToolSettings } from '../settings/cache';
import {
  type CharacterAppearanceDraft,
  type CharacterAppearanceFormDraft,
  characterAppearanceHints,
  composeCharacterAppearanceDescriptor,
  createFormPickedTraits,
  describeChosenAppearance,
  normalizeCharacterTraits,
  physicalDescriptionFromTraits,
  type CharacterTraits,
  resolveCharacterAppearance,
  sanitizeCharacterAppearanceDescriptor,
} from './appearance';
import { readMergeBases } from '../storage/record-three-way';
import { DEFAULT_LOOK_AT, defaultLookId } from './cast-merge-fields';
import { setSessionLoraIdsForModel } from '../model/lora-map';

export const CHARACTERS_KEY = 'comfy-prompt-characters-v1';
export const CHARACTERS_UPDATED_EVENT = 'prompt-studio-characters-updated';
export const MAX_CHARACTERS = 48;
export const MAX_LOOKS = 24;
export const MAX_LOOK_PACKS = 16;

/**
 * Cast-record fields features add (Play: Story bio/tone/content/playAs, film cut, Look packs —
 * play-cast.ts) by declaration merging. The record normaliser keeps any field it does not name,
 * so a feature's data survives even where the feature is not loaded.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- extended by features
export interface CharacterFeatureFields {}

export type CharacterRecord = CharacterFeatureFields & {
  id: string;
  name: string;
  version: 1;
  updatedAt: number;
  /** Active look id — switching looks must not destroy prior ones. */
  activeLookId?: string;
  looks?: CharacterLook[];
  /** LoRA library ids pinned to this character (session stack on apply). */
  loraLibraryIds?: string[];
  descriptor?: string;
  hints?: string;
  /**
   * Sex, ethnicity, age, height and build as picked (character-appearance: CharacterTraits).
   * The physical description comes from these; the bible's look is Story's.
   */
  traits?: CharacterTraits;
  /**
   * The traits the Cast's first plate was rendered from (UltraReal, cast-plate-queue.ts). While it
   * and a face lock stand, the identity traits (CHARACTER_IDENTITY_TRAIT_KEYS) are read-only on
   * Cast home: the plate shows them, and words that disagree pull stills two ways.
   */
  plateTraits?: CharacterTraits;
  /**
   * Home and workplace looks (cast-places.ts): a design, their own words, or off. Unset = a
   * design picked from the Cast's id, so every Cast has a home without setting one up.
   */
  places?: CastPlaces;
  /**
   * Photos of their own rooms (cast-places.ts placePhotoKey: "home:living room", "work:desk")
   * as ComfyUI input names: Edit 2511 stills set in that room are built around the photo.
   */
  placePhotos?: Record<string, string>;
  /** Tattoos, scars, moles, freckles, glasses… kept in every still where they show (cast-marks.ts). */
  marks?: CastMark[];
  /** Her phone, bag, car, dog… described once, the same whenever a beat mentions it (cast-props.ts). */
  props?: CastProp[];
  /** Words the clip voice says wrong (sounds-like spellings) and lines they'd say (cast-speech.ts). */
  speech?: CastSpeech;
  /** Who the other Cast are to them — partner, sister, best friend (cast-relationships.ts). */
  relationships?: CastRelationship[];
  /** Outfits Day stills were queued in, newest first (cast-wardrobe.ts). */
  wardrobe?: CastWornOutfit[];
  /** Last "Picture this bible" still (Cast → Bible), shown again on a revisit. */
  biblePicture?: CastBiblePicture;
  /**
   * The Cast's voice for talking clips (cast-voice.ts): a ~5 s ComfyUI input audio clip, cut
   * from one of their talking clips, that LTX-2.5 conditions the voice on (with the ID-LoRA).
   */
  voice?: CastVoice;
  /**
   * A voice was given to them before a run (cast/voice-given.ts) when talking clips of theirs had
   * been made without one: the Cast page says so. Read through normalizeCastVoiceGivenNote.
   */
  voiceGivenNote?: CastVoiceGivenNote;
  /**
   * The look of everything this Cast's films render (day/shot-look.ts): a ready style's id and /
   * or words of their own — a STYLE line on each still. Unset: as before.
   */
  filmStyle?: { preset?: string; words?: string };
  /** Reference pictures pinned from the Cast's Gallery (character/mood-board.ts). */
  moodBoard?: Array<{ id: string; url: string; note?: string }>;
  /**
   * Lead or supporting part (character/role.ts). Unset: a lead, as every record made before
   * roles. Who's who's "Make … Cast" makes supporting parts.
   */
  castRole?: CastRole;
  /** The script a supporting part was made from (character/role.ts). */
  sourceScript?: CastSourceScript;
  ipAdapter?: {
    imageFilename?: string;
    imageFilenames?: string[];
    imageUrl?: string;
    comfyUrl?: string;
    strength?: number;
    modelFilename?: string;
    kind?: SharedToolSettings['identityKind'];
  };
  reference?: {
    originalUrl?: string;
    originalFilename?: string;
    isolatedUrl?: string;
    isolatedFilename?: string;
    isolated?: boolean;
    isolateSubject?: boolean;
  };
  lockedWardrobeId?: string;
  lockedLocation?: string;
  lockedVariationSeed?: string;
  alwaysIncludeClothing?: boolean;
  model?: string;
  detail?: SharedToolSettings['detail'];
  negativeProfileId?: string;
  loraTriggerPhrases?: string[];
  personaId?: string;
  customPersona?: string;
  characterName?: string;
  setting?: string;
  notes?: string;
};

export type CastVoice = {
  /** ComfyUI input audio filename. */
  sample: string;
  /** The talking clip it was cut from (gallery view URL), to play it back. */
  fromClipUrl?: string;
  /**
   * ~1.6 s of them speaking, picture and sound (a ComfyUI input MP4, cast/voice-anchor-server.ts):
   * what MiniMax-H3 speaks in, clip after clip (M11 T16). Cut from the clip the voice came from;
   * none for a voice from the player's own recording (H3 then takes the sample alone).
   */
  clip?: string;
  /**
   * What `clip` says (Whisper): H3 is told never to say those words (it now and then said the
   * audition's "This is what I sound like" after a line). Filled in on first use for a clip kept
   * before 2026-11-03 (ensureCastVoiceClip); '' when it says nothing that could be heard.
   */
  clipWords?: string;
  /** The player's own recording it was cut from (file name, for display). */
  fromFile?: string;
  /**
   * Steer harder with LTX-2.5's ID-LoRA (talking clips speak in the kept voice without it, M11
   * T17: as reference tokens). Off unless switched on: on LTX-2.5 the LoRA warped
   * faces around the mouth at full strength (live 2026-10-10); kept voices are never lost.
   */
  steer?: boolean;
  /**
   * A base voice Cut gave them (one introduction line on their own seed, before their lines were
   * read), not one auditioned or recorded: read lines go on their seed alone (cast/voice.ts).
   */
  base?: boolean;
  at: number;
};

export type { CastVoiceGivenNote } from './voice-given-note';

/** A tattoo, scar, mole, freckles or glasses kept from still to still (cast-marks.ts). */
export type CastMarkSpot =
  | 'face'
  | 'neck'
  | 'left arm'
  | 'right arm'
  | 'hands'
  | 'chest'
  | 'stomach'
  | 'back'
  | 'left leg'
  | 'right leg'
  | 'ankle';

export type CastMark = {
  id: string;
  /** What it is, in a few words: "a small black rose tattoo", "a thin scar", "round wire glasses". */
  what: string;
  where: CastMarkSpot;
  /** Words for exactly where, when "left arm" is too loose: "on the inside of her left wrist". */
  detail?: string;
};

/** Her phone, bag, car, dog… (cast-props.ts). */
export type CastProp = {
  id: string;
  /** What it is, as a beat would say it: "phone", "dog". */
  name: string;
  /** What hers looks like: "rose-gold with a clear case". */
  looks: string;
};

export type CastPronunciation = { word: string; sayAs: string };

/** How a Cast talks beyond the voice sample (cast-speech.ts). */
export type CastSpeech = {
  /** How they sound when they talk: one of CAST_ACCENTS (cast/speech.ts). */
  accent?: string;
  pronunciations?: CastPronunciation[];
  catchphrases?: string[];
  /**
   * How they talk, for the script writer (2026-11-10): a manner in a few words ("says little,
   * jokes when nervous"), not dialect or words to repeat (episode-cast.ts).
   */
  manner?: string;
};

export type CastRelationKind =
  | 'partner'
  | 'spouse'
  | 'ex'
  | 'best-friend'
  | 'friend'
  | 'roommate'
  | 'coworker'
  | 'rival'
  | 'sibling'
  | 'cousin'
  | 'parent'
  | 'child';

/**
 * What another Cast is to this one (cast-relationships.ts), and an optional one-line note about
 * the pair ("grew up next door; not speaking since the wedding"). Both sides keep the same note.
 */
export type CastRelationship = { castId: string; kind: CastRelationKind; note?: string };

/** An outfit a Day still was queued in (cast-wardrobe.ts). */
export type CastWornOutfit = {
  /** wardrobeId, or the clothing photo's file name. */
  key: string;
  label: string;
  outfit: CharacterLookOutfit;
  firstAt: number;
  lastAt: number;
  count: number;
  /** Latest stills made in it (Gallery prompt ids), newest first. */
  promptIds: string[];
  /** A still of it that came with an imported Cast file (its Gallery stills stayed behind). */
  pictureUrl?: string;
  /** A turn-around clip of the outfit (Cast home → Wardrobe → Runway), and the picture it came from. */
  runwayUrl?: string;
  runwayFor?: string;
};

export type ReferenceSheetViewId =
  'three-quarter' | 'side' | 'back' | 'smile' | 'laugh' | 'serious' | 'surprised';

/** One render of a look's reference sheet (cast-reference-sheet.ts). */
export type ReferenceSheetView = {
  id: ReferenceSheetViewId;
  label: string;
  /** Gallery view URL of the render. */
  url: string;
  promptId?: string;
  at: number;
};

/** What a Cast keeps for one kind of place (cast-places.ts): a design, their own words, or off. */
export type CastPlaceChoice = { design: string } | { custom: string } | { off: true };

export type CastPlaces = Partial<Record<'home' | 'work', CastPlaceChoice>>;

export type CharacterLook = {
  id: string;
  name: string;
  createdAt: number;
  descriptor?: string;
  hints?: string;
  ipAdapter?: CharacterRecord['ipAdapter'];
  reference?: CharacterRecord['reference'];
  lockedWardrobeId?: string;
  lockedLocation?: string;
  lockedVariationSeed?: string;
  alwaysIncludeClothing?: boolean;
  model?: string;
  detail?: SharedToolSettings['detail'];
  negativeProfileId?: string;
  /** Gallery still ids marked as LoRA keepers for this era. Undefined = fall back to favorites. */
  keeperEntryIds?: string[];
  /** Whether this look's plate stands full body (DWPose read; see plate-stance.ts). */
  plateStance?: PlateStance;
  /**
   * The outfit kept for this look in Outfit (Keep). A catalog kit is also the look's
   * {@link lockedWardrobeId}; a clothing photo and the shoes live only here. Switching to the look
   * puts them back in Outfit, Day and Story; a Day slot wearing the look queues with them.
   */
  keptOutfit?: CharacterLookOutfit;
  /**
   * Kept try-ons rendered in a custom pose, by keeper entry id: the standing picture of the same
   * outfit rendered at Keep (fitting/keeper-stand-in.ts). Day and Story start from it instead of
   * the posed picture once it has landed.
   */
  keeperStandIns?: Record<string, CharacterKeeperStandIn>;
  /** Plates this look had before, newest first (Cast home → Looks → Earlier plates). */
  plateHistory?: CharacterLookPlateRecord[];
  /**
   * The keeper Day and Story build their plate from (M2 C6, "Use for Day and Story"); unset =
   * the newest finished keeper (day/plate.ts).
   */
  preferredKeeperId?: string;
  /** Side, back and expression renders of this look's plate (cast-reference-sheet.ts). */
  referenceSheet?: ReferenceSheetView[];
  /**
   * The likeness guard's reading of this look's plate (look-plate-guard.ts): its face against the
   * Cast's reference look (or, for that look, its previous plate). `plate` is the plate checked.
   */
  plateCheck?: {
    plate: string;
    face: number | null;
    against: string;
    at: number;
    /** No face found on the plate (from behind, or cropped above the head). */
    noFace?: boolean;
  };
  /**
   * The Look page's notes (mood, light, palette, place) when it gave this look its plate — Story
   * writes with the active look's notes, so switching looks switches them.
   */
  lookNotes?: string;
};

/** A plate a look had before it was replaced or removed, with the face that went with it. */
export type CharacterLookPlateRecord = {
  reference?: CharacterRecord['reference'];
  ipAdapter?: CharacterRecord['ipAdapter'];
  plateStance?: PlateStance;
  replacedAt: number;
  /**
   * "Don't offer again" (M2 C6): a plate you know is wrong — no Restore, and the likeness
   * guard's "use the earlier plate" skips it.
   */
  deprecated?: boolean;
};

/** Earlier plates kept per look. */
export const MAX_LOOK_PLATE_HISTORY = 6;

/** The picture a look's plate shows: its reference photo, else its face lock ('' = none). */
export function lookPlateKey(
  look: Pick<CharacterLook, 'reference' | 'ipAdapter'> | null | undefined
): string {
  const reference = look?.reference;
  const face = look?.ipAdapter;
  return (
    reference?.isolatedUrl?.trim() ||
    reference?.originalUrl?.trim() ||
    reference?.isolatedFilename?.trim() ||
    reference?.originalFilename?.trim() ||
    face?.imageUrl?.trim() ||
    face?.imageFilename?.trim() ||
    ''
  );
}

/**
 * Every look whose plate changed (replaced, prepared, generated, removed) keeps the one it had in
 * its history, so a bad replacement can be undone. Applied on every Cast save.
 */
export function withLookPlateHistory(
  prev: CharacterRecord | undefined,
  next: CharacterRecord,
  now = Date.now()
): CharacterRecord {
  if (!prev || !next.looks?.length) return next;
  const before = new Map(looksOf(prev).map(look => [look.id, look]));
  let changed = false;
  const looks = next.looks.map(look => {
    const old = before.get(look.id);
    if (!old) return look;
    const history = look.plateHistory ?? old.plateHistory;
    const oldKey = lookPlateKey(old);
    const newKey = lookPlateKey(look);
    if (!oldKey || oldKey === newKey) {
      if (history === look.plateHistory) return look;
      changed = true;
      return history ? { ...look, plateHistory: history } : look;
    }
    const entry: CharacterLookPlateRecord = {
      ...(old.reference ? { reference: old.reference } : {}),
      ...(old.ipAdapter ? { ipAdapter: old.ipAdapter } : {}),
      ...(old.plateStance ? { plateStance: old.plateStance } : {}),
      // It names the plate (Restore, Don't offer again): never the same as the one before it.
      replacedAt: Math.max(now, (history?.[0]?.replacedAt ?? 0) + 1),
    };
    const kept = [entry, ...(history ?? [])].filter(
      (item, index, all) =>
        lookPlateKey(item) &&
        lookPlateKey(item) !== newKey &&
        all.findIndex(other => lookPlateKey(other) === lookPlateKey(item)) === index
    );
    changed = true;
    return { ...look, plateHistory: kept.slice(0, MAX_LOOK_PLATE_HISTORY) };
  });
  return changed ? { ...next, looks } : next;
}

/**
 * Put an earlier plate back on a look (its face lock too); the plate it replaces goes into the
 * history in its place.
 */
export function restoreLookPlate(
  characterId: string,
  lookId: string,
  replacedAt: number
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) return character;
  const looks = looksOf(character);
  const look = looks.find(entry => entry.id === lookId);
  const pick = look?.plateHistory?.find(entry => entry.replacedAt === replacedAt);
  if (!look || !pick) return character;
  const restored: CharacterLook = {
    ...look,
    reference: pick.reference,
    ipAdapter: pick.ipAdapter ?? look.ipAdapter,
    plateHistory: look.plateHistory?.filter(entry => entry !== pick),
  };
  if (pick.plateStance) restored.plateStance = pick.plateStance;
  else delete restored.plateStance;
  upsertCharacter({
    ...character,
    looks: looks.map(entry => (entry.id === lookId ? restored : entry)),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

/** Mark an earlier plate "don't offer again" (or offer it again) — M2 C6. */
export function setLookPlateDeprecated(
  characterId: string,
  lookId: string,
  replacedAt: number,
  deprecated: boolean
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) return character;
  const looks = looksOf(character);
  const look = looks.find(entry => entry.id === lookId);
  if (!look?.plateHistory?.some(entry => entry.replacedAt === replacedAt)) return character;
  const plateHistory = look.plateHistory.map(entry => {
    if (entry.replacedAt !== replacedAt) return entry;
    const { deprecated: _was, ...rest } = entry;
    return deprecated ? { ...rest, deprecated: true } : rest;
  });
  upsertCharacter({
    ...character,
    looks: looks.map(entry => (entry.id === lookId ? { ...look, plateHistory } : entry)),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

/** The earlier plates still offered (not marked don't use), newest first. */
export function offeredLookPlates(
  look: Pick<CharacterLook, 'plateHistory'> | null | undefined
): CharacterLookPlateRecord[] {
  return (look?.plateHistory ?? []).filter(entry => !entry.deprecated);
}

/** "Use for Day and Story": the keeper Day and Story build their plate from (null = newest). */
export function setLookPreferredKeeper(
  characterId: string,
  lookId: string,
  keeperId: string | null
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) return character;
  const looks = looksOf(character);
  const look = looks.find(entry => entry.id === lookId);
  if (!look) return character;
  const id = keeperId?.trim();
  if (id && !look.keeperEntryIds?.includes(id)) return character;
  const { preferredKeeperId: _was, ...rest } = look;
  const next: CharacterLook = id ? { ...rest, preferredKeeperId: id } : rest;
  upsertCharacter({
    ...character,
    looks: looks.map(entry => (entry.id === lookId ? next : entry)),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

/** The standing re-render of a posed Keep (fitting/keeper-stand-in.ts). */
export type CharacterKeeperStandIn = {
  /** Its ComfyUI job: found in the gallery by it while it renders. */
  promptId?: string;
  /** Its gallery entry, once it landed. */
  entryId?: string;
  /** Its picture, once it landed. */
  imageUrl?: string;
  /** When it was queued (ms). */
  at: number;
  /** It failed (or could not be queued): the posed picture stays, and a retry is offered. */
  failed?: boolean;
  /** The dressed-plate key it is stored under when it lands (Story's and Day's dress plate). */
  dressPlateKey?: string;
  /** The engine it rendered on (the dressed plate records it). */
  model?: string;
};

/** What a look wears, from the try-on kept on it (Outfit → Keep). */
export type CharacterLookOutfit = {
  /** Gallery entry of the kept try-on. */
  entryId?: string;
  /** The dressed-plate store key the kept try-on was registered under. */
  dressPlateKey?: string;
  /** The catalog kit kept (absent for a clothing photo). */
  wardrobeId?: string;
  customGarmentImageUrl?: string;
  customGarmentImageFilename?: string;
  customGarmentDescription?: string;
  footwear?: string;
  footwearImageUrl?: string;
  footwearImageFilename?: string;
};

type CharacterStore = {
  version: 1;
  migratedFromBundles: boolean;
  characters: CharacterRecord[];
  /** Ids dropped from Cast — migrate must not resurrect them from Roleplay archives. */
  removedIds?: string[];
  /** When each removed id was dropped (ms) — the cross-device merge (record-list-sync.ts). */
  removedAt?: Record<string, number>;
  /**
   * What each Cast edited here was edited from, until the server has those edits (#644,
   * cast-sync-bases.ts). This browser's own: never part of the Cast that is synced or backed up.
   */
  syncBases?: CastSyncBases;
};

/** By Cast id: the version before the first edit, then the last copies sent (record-three-way.ts). */
export type CastSyncBases = Record<string, CharacterRecord[]>;

const EMPTY_CHARACTERS: CharacterRecord[] = [];
let charactersSnapshot: CharacterRecord[] = EMPTY_CHARACTERS;
let charactersSnapshotKey = '';
/**
 * Bumped on every write through writeStore. Two writes in the same millisecond carry the same
 * updatedAt (Suggest saves the personality, then the parts): keyed on id:updatedAt alone, the list
 * stayed the first write's and the page showed an empty History the store held (2026-12-16).
 */
let charactersStoreWrites = 0;

function charactersSnapshotKeyFor(characters: CharacterRecord[]): string {
  return `${charactersStoreWrites}#${characters.map(character => `${character.id}:${character.updatedAt}`).join('|')}`;
}

function cacheCharactersSnapshot(characters: CharacterRecord[]): CharacterRecord[] {
  const key = charactersSnapshotKeyFor(characters);
  if (key === charactersSnapshotKey) {
    return charactersSnapshot;
  }
  charactersSnapshotKey = key;
  charactersSnapshot = characters;
  return charactersSnapshot;
}

function notifyCharactersUpdated(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  window.dispatchEvent(new Event(CHARACTERS_UPDATED_EVENT));
}

/** Stable list for React `useSyncExternalStore` — same reference until the store changes. */
export function getCharactersSnapshot(): CharacterRecord[] {
  return cacheCharactersSnapshot(readStore().characters);
}

export function getServerCharactersSnapshot(): CharacterRecord[] {
  return EMPTY_CHARACTERS;
}

export function subscribeCharacters(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  window.addEventListener(CHARACTERS_UPDATED_EVENT, onStoreChange);
  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, onStoreChange);
  return () => {
    window.removeEventListener(CHARACTERS_UPDATED_EVENT, onStoreChange);
    window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, onStoreChange);
  };
}

function newCharacterId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `char-${crypto.randomUUID()}`;
  }
  return `char-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function newLookId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `look-${crypto.randomUUID()}`;
  }
  return `look-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A look id made before the look is (an added plate's file is named after it). */
export function createLookId(): string {
  return newLookId();
}

/** @internal shared with feature modules (play-cast.ts). */
export function newLookPackId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `lp-${crypto.randomUUID()}`;
  }
  return `lp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function characterHomeHref(id: string): string {
  return `/characters/${encodeURIComponent(id.trim())}`;
}

/** The Cast page's Looks section (Overview tab), where Prepare plate stands a plate up. */
export function characterLooksHref(id: string): string {
  return `${characterHomeHref(id)}?tab=overview#looks`;
}

function uniqueIds(ids: string[] | undefined): string[] | undefined {
  const next = [...new Set((ids ?? []).map(id => id.trim()).filter(Boolean))];
  return next.length > 0 ? next : undefined;
}

export function lookFromAppearance(
  source: Pick<
    CharacterRecord,
    | 'descriptor'
    | 'hints'
    | 'ipAdapter'
    | 'reference'
    | 'lockedWardrobeId'
    | 'lockedLocation'
    | 'lockedVariationSeed'
    | 'alwaysIncludeClothing'
    | 'model'
    | 'detail'
    | 'negativeProfileId'
  > & {
    keeperEntryIds?: string[];
  },
  name: string,
  id?: string,
  createdAt?: number
): CharacterLook {
  return {
    id: id?.trim() || newLookId(),
    name: readName(name) || 'Default',
    createdAt: createdAt ?? Date.now(),
    descriptor: source.descriptor,
    hints: source.hints,
    ipAdapter: source.ipAdapter,
    reference: source.reference,
    lockedWardrobeId: source.lockedWardrobeId,
    lockedLocation: source.lockedLocation,
    lockedVariationSeed: source.lockedVariationSeed,
    alwaysIncludeClothing: source.alwaysIncludeClothing,
    model: source.model,
    detail: source.detail,
    negativeProfileId: source.negativeProfileId,
    keeperEntryIds: uniqueIds(source.keeperEntryIds),
  };
}

/** @internal shared with feature modules (play-cast.ts). */
export function applyLookFields(character: CharacterRecord, look: CharacterLook): CharacterRecord {
  return {
    ...character,
    activeLookId: look.id,
    descriptor: look.descriptor,
    hints: look.hints,
    ipAdapter: look.ipAdapter,
    reference: look.reference,
    lockedWardrobeId: look.lockedWardrobeId,
    lockedLocation: look.lockedLocation,
    lockedVariationSeed: look.lockedVariationSeed,
    alwaysIncludeClothing: look.alwaysIncludeClothing,
    model: look.model,
    detail: look.detail,
    negativeProfileId: look.negativeProfileId,
  };
}

export function looksOf(character: CharacterRecord): CharacterLook[] {
  if (character.looks?.length) {
    const filtered = character.looks
      .filter(look => look && look.id && readName(look.name))
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, MAX_LOOKS);
    // Corrupt/legacy rows can leave a non-empty looks array that filters to
    // nothing — never return [] or activeLook / normalize will throw.
    if (filtered.length > 0) {
      return filtered;
    }
  }
  // The same look in every browser that reads this record, until one saves it.
  return [lookFromAppearance(character, 'Default', defaultLookId(character.id), DEFAULT_LOOK_AT)];
}

export function activeLook(character: CharacterRecord): CharacterLook {
  const looks = looksOf(character);
  return looks.find(look => look.id === character.activeLookId) ?? looks[0]!;
}

export function normalizeCharacterRecord(character: CharacterRecord): CharacterRecord {
  const looks = looksOf(character).map(look => {
    const descriptor = look.descriptor?.trim()
      ? sanitizeCharacterAppearanceDescriptor(look.descriptor)
      : look.descriptor;
    let next = descriptor === look.descriptor ? look : { ...look, descriptor };
    if ('plateStance' in next) {
      const plateStance = normalizePlateStance(next.plateStance);
      if (!plateStance) {
        const { plateStance: _dropped, ...rest } = next;
        void _dropped;
        next = rest;
      } else if (JSON.stringify(plateStance) !== JSON.stringify(next.plateStance)) {
        next = { ...next, plateStance };
      }
    }
    return next;
  });
  const current = looks.find(look => look.id === character.activeLookId) ?? looks[0]!;
  const rootDescriptor = character.descriptor?.trim()
    ? sanitizeCharacterAppearanceDescriptor(character.descriptor)
    : character.descriptor;
  const normalized = applyLookFields(
    {
      ...character,
      descriptor: rootDescriptor,
      loraLibraryIds: uniqueIds(character.loraLibraryIds),
      looks,
      // Only when set — an extra undefined key would differ in strict deep-equal checks.
      ...('biblePicture' in character
        ? { biblePicture: normalizeCastBiblePicture(character.biblePicture) }
        : {}),
      ...('voiceGivenNote' in character
        ? { voiceGivenNote: normalizeCastVoiceGivenNote(character.voiceGivenNote) }
        : {}),
      activeLookId: current.id,
    },
    current
  );
  return characterNormalizers.reduce(
    (record, normalize) => normalize(record),
    normalizeCastRoleFields(normalized)
  );
}

/** Features tidy their own Cast-record fields (Play: Look packs). Registered at app start. */
export type CharacterNormalizer = (character: CharacterRecord) => CharacterRecord;

const characterNormalizers: CharacterNormalizer[] = [];

export function registerCharacterNormalizer(normalize: CharacterNormalizer): void {
  if (!characterNormalizers.includes(normalize)) characterNormalizers.push(normalize);
}

/** @internal shared with feature modules (play-cast.ts). */
export function readName(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 80) : '';
}

export function slugCharacterName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function characterFromBundle(bundle: CharacterIdentityBundle, id?: string): CharacterRecord {
  return {
    id: id?.trim() || newCharacterId(),
    name: bundle.name.trim(),
    version: 1,
    updatedAt: Date.parse(bundle.exportedAt) || Date.now(),
    descriptor: bundle.descriptor?.trim() || undefined,
    hints: bundle.hints?.trim() || undefined,
    ipAdapter: {
      imageFilename: bundle.ipAdapterImageFilename?.trim() || undefined,
      strength: bundle.ipAdapterStrength,
      modelFilename: bundle.ipAdapterModelFilename?.trim() || undefined,
    },
    lockedWardrobeId: bundle.lockedWardrobeId,
    lockedLocation: bundle.lockedLocation,
    lockedVariationSeed: bundle.lockedVariationSeed,
    alwaysIncludeClothing: bundle.alwaysIncludeClothing,
    model: bundle.model,
    detail: bundle.detail,
    negativeProfileId: bundle.negativeProfileId,
    loraTriggerPhrases: bundle.loraTriggerPhrases?.filter(Boolean),
    notes: bundle.notes?.trim() || undefined,
  };
}

export function bundleFromCharacter(character: CharacterRecord): CharacterIdentityBundle {
  const updatedAt = Number(character.updatedAt);
  const exportedAt = Number.isFinite(updatedAt)
    ? new Date(updatedAt).toISOString()
    : new Date().toISOString();
  return {
    version: 1,
    exportedAt,
    name: character.name,
    hints: character.hints,
    model: character.model,
    detail: character.detail,
    lockedWardrobeId: character.lockedWardrobeId,
    lockedLocation: character.lockedLocation,
    lockedVariationSeed: character.lockedVariationSeed,
    alwaysIncludeClothing: character.alwaysIncludeClothing,
    negativeProfileId: character.negativeProfileId,
    loraTriggerPhrases: character.loraTriggerPhrases,
    notes: character.notes,
    descriptor: character.descriptor,
    ipAdapterImageFilename: character.ipAdapter?.imageFilename,
    ipAdapterStrength: character.ipAdapter?.strength,
    ipAdapterModelFilename: character.ipAdapter?.modelFilename,
  };
}

export function characterFromShared(
  shared: SharedToolSettings,
  input: { name: string; hints?: string; notes?: string } & Partial<CharacterFeatureFields>
): CharacterRecord {
  const { name: rawName, hints, notes, ...feature } = input;
  const name = rawName.trim();
  return {
    id: newCharacterId(),
    name,
    version: 1,
    updatedAt: Date.now(),
    descriptor: shared.activeCharacterDescriptor?.trim() || undefined,
    hints: hints?.trim() || undefined,
    ...feature,
    ipAdapter: {
      imageFilename: shared.ipAdapterImageFilename?.trim() || undefined,
      imageFilenames: shared.ipAdapterImageFilenames,
      imageUrl: shared.ipAdapterImageUrl?.trim() || undefined,
      comfyUrl: shared.ipAdapterComfyUrl?.trim() || undefined,
      strength: shared.ipAdapterStrength,
      modelFilename: shared.ipAdapterModelFilename?.trim() || undefined,
      kind: shared.identityKind,
    },
    lockedWardrobeId: shared.lockedWardrobeId,
    lockedLocation: shared.lockedLocation,
    lockedVariationSeed: shared.lockedVariationSeed,
    alwaysIncludeClothing: shared.alwaysIncludeClothing,
    model: shared.model,
    detail: shared.detail,
    characterName: name,
    notes: notes?.trim() || undefined,
  };
}

/**
 * Day's invented partner, kept: the stranger's face (the stand-in portrait, a head crop) and look
 * become a Cast, so the same partner can come back on later Days — or lead their own. Their face
 * is the plate; Day's "Make a plate from the description" gives them a body plate if they lead.
 */
export function characterFromPartnerStandIn(input: {
  look: string;
  filename: string;
  imageUrl?: string;
  name?: string;
  now?: number;
}): CharacterRecord {
  const now = input.now ?? Date.now();
  const name = input.name?.trim() || 'Day partner';
  const filename = input.filename.trim();
  const imageUrl = input.imageUrl?.trim() || undefined;
  return {
    id: newCharacterId(),
    name,
    version: 1,
    updatedAt: now,
    descriptor: input.look.trim().slice(0, 400) || undefined,
    characterName: name,
    reference: { originalFilename: filename, originalUrl: imageUrl },
    ipAdapter: { imageFilename: filename, imageUrl },
  };
}

export type CreateBlankCharacterOptions = Partial<CharacterFeatureFields> & {
  personaId?: string;
  customPersona?: string;
  /** Made from a photo: describe only the traits picked (describeChosenAppearance). */
  fromPhoto?: boolean;
};

/** Fresh Cast record — name plus a rolled (or chosen) face descriptor so Day/Generate are not blank. */
export function createBlankCharacter(
  name: string,
  appearance?: CharacterAppearanceDraft | CharacterAppearanceFormDraft,
  options?: CreateBlankCharacterOptions
): CharacterRecord {
  const trimmed = name.trim() || 'Untitled character';
  // Hair or finer traits picked on the create form: the description the Cast editor writes.
  const picks = createFormPickedTraits(appearance as Partial<CharacterAppearanceFormDraft>);
  if (picks) {
    const picked = options?.fromPhoto
      ? { ...normalizeCharacterTraits(appearance), ...picks }
      : { ...resolveCharacterAppearance(appearance ?? {}), ...picks };
    const physical = physicalDescriptionFromTraits(picked, {
      hasPicture: Boolean(options?.fromPhoto),
    });
    const personaId = options?.personaId?.trim() || undefined;
    const customPersona = options?.customPersona?.trim() || undefined;
    return {
      id: newCharacterId(),
      name: trimmed,
      version: 1,
      updatedAt: Date.now(),
      characterName: trimmed,
      ...(physical.traits ? { traits: physical.traits } : {}),
      ...(physical.descriptor ? { descriptor: physical.descriptor } : {}),
      ...(physical.hints ? { hints: physical.hints } : {}),
      ...(personaId ? { personaId } : {}),
      ...(customPersona ? { customPersona } : {}),
      ...featureFieldsOf(options),
    };
  }
  const fromPhoto = options?.fromPhoto ? describeChosenAppearance(appearance ?? {}) : null;
  const draft = fromPhoto ? null : resolveCharacterAppearance(appearance ?? {});
  // What was picked (from a photo) or rolled (no photo), so the Cast page can show and edit it.
  const traits = normalizeCharacterTraits(draft ?? appearance);
  const personaId = options?.personaId?.trim() || undefined;
  const customPersona = options?.customPersona?.trim() || undefined;
  return {
    id: newCharacterId(),
    name: trimmed,
    version: 1,
    updatedAt: Date.now(),
    characterName: trimmed,
    ...(traits ? { traits } : {}),
    ...(draft
      ? {
          descriptor: composeCharacterAppearanceDescriptor(draft),
          hints: characterAppearanceHints(draft),
        }
      : {
          ...(fromPhoto?.descriptor ? { descriptor: fromPhoto.descriptor } : {}),
          ...(fromPhoto?.hints ? { hints: fromPhoto.hints } : {}),
        }),
    ...(personaId ? { personaId } : {}),
    ...(customPersona ? { customPersona } : {}),
    ...featureFieldsOf(options),
  };
}

/** The feature fields in a create call's options (personaId / fromPhoto are this file's). */
function featureFieldsOf(
  options: CreateBlankCharacterOptions | undefined
): Partial<CharacterFeatureFields> {
  if (!options) return {};
  const { personaId: _p, customPersona: _c, fromPhoto: _f, ...feature } = options;
  void _p;
  void _c;
  void _f;
  return Object.fromEntries(
    Object.entries(feature).filter(([, value]) => Boolean(value))
  ) as Partial<CharacterFeatureFields>;
}

function omitUndefinedSettings(
  patch: Partial<SharedToolSettings> & Record<string, unknown>
): Partial<SharedToolSettings> {
  const next: Partial<SharedToolSettings> & Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      next[key] = value;
    }
  }
  return next as Partial<SharedToolSettings>;
}

export function applyCharacterRecord(character: CharacterRecord): Partial<SharedToolSettings> {
  const normalized = normalizeCharacterRecord(character);
  const bundlePatch = applyCharacterIdentityBundle(bundleFromCharacter(normalized));
  const shared = loadSettingsCache().shared;
  const loraIds = normalized.loraLibraryIds?.length ? [...normalized.loraLibraryIds] : undefined;
  // Per-model session picks win at queue time — write byModel or Cast pins are ignored.
  const modelForLoras = (normalized.model ?? shared.model)?.trim();
  const byModelPatch =
    loraIds !== undefined && modelForLoras
      ? {
          sessionActiveLoraIdsByModel: setSessionLoraIdsForModel(
            shared.sessionActiveLoraIdsByModel,
            modelForLoras,
            loraIds
          ),
        }
      : {};
  // Switching to another Cast: the previous one's face lock and identity go, whatever this
  // record defines. Left in place (undefined fields are omitted below), a Cast with no face
  // lock of her own was rendered with the previous lead's locked face.
  const previous = shared.activeCharacterId?.trim();
  const switching = Boolean(previous) && previous !== normalized.id;
  const clearPrevious: Partial<SharedToolSettings> = switching
    ? {
        activeCharacterDescriptor: undefined,
        ipAdapterImageFilename: undefined,
        ipAdapterImageFilenames: undefined,
        ipAdapterImageUrl: undefined,
        ipAdapterComfyUrl: undefined,
        ipAdapterStrength: undefined,
        ipAdapterModelFilename: undefined,
        ipAdapterSource: undefined,
        identityKind: undefined,
        activeLookId: undefined,
        lockedWardrobeId: undefined,
        lockedLocation: undefined,
        lockedVariationSeed: undefined,
        alwaysIncludeClothing: undefined,
      }
    : {};
  const { ipAdapterImageFilename: _bundleFace, ...bundleRest } = bundlePatch;
  void _bundleFace;
  const applied = omitUndefinedSettings({
    ...bundleRest,
    activeCharacterId: normalized.id,
    activeLookId: normalized.activeLookId,
    identityKind: normalized.ipAdapter?.kind
      ? normalizeComposeIdentityKind(normalized.ipAdapter.kind)
      : undefined,
    ...(loraIds ? { sessionActiveLoraIds: loraIds } : {}),
    ...byModelPatch,
  });
  // The face lock follows the active look (identity-lock-look.ts): a lock from the look moves to
  // this look's face; the player's own face stays. Another Cast starts on her look's face.
  const look = activeLook(normalized);
  const lockPatch =
    previous === normalized.id
      ? identityLockForLook({ lock: shared, looks: looksOf(normalized), look })
      : switching || lookFace(look)?.filename
        ? lockOnLookFace(look)
        : {};
  return { ...clearPrevious, ...applied, ...lockPatch };
}

/** Whether the session's face lock is the player's own face for this (already active) Cast. */
function keepsOwnIdentityLock(character: CharacterRecord): boolean {
  const shared = loadSettingsCache().shared;
  return (
    shared.activeCharacterId?.trim() === character.id &&
    identityLockSource(shared, looksOf(character)) === 'own'
  );
}

/**
 * Activate a character and drop prior Cast identity that the record does not define
 * (face lock, wardrobe, look). Session LoRAs are left alone unless the Cast has
 * pinned `loraLibraryIds` (those still replace the stack via applyCharacterRecord).
 * Use when creating a blank Cast so the previous character's look does not stick.
 */
export function applyCharacterRecordFresh(character: CharacterRecord): Partial<SharedToolSettings> {
  // The same Cast with the player's own face locked (a look switch): that face stays.
  const ownLock = keepsOwnIdentityLock(normalizeCharacterRecord(character));
  const applied = applyCharacterRecord(character);
  return {
    activeLookId: undefined,
    activeCharacterDescriptor: undefined,
    ...(ownLock
      ? {}
      : {
          ipAdapterImageFilename: undefined,
          ipAdapterImageFilenames: undefined,
          ipAdapterImageUrl: undefined,
          ipAdapterComfyUrl: undefined,
          ipAdapterSource: undefined,
          ipAdapterStrength: undefined,
          ipAdapterModelFilename: undefined,
          identityKind: undefined,
        }),
    lockedWardrobeId: undefined,
    lockedLocation: undefined,
    lockedVariationSeed: undefined,
    alwaysIncludeClothing: undefined,
    ...applied,
  };
}

/** Job-pinned Cast LoRA ids for Day/Story queues (mirrors face queueParamsBase). */
export function castLoraSessionIds(
  character: CharacterRecord | null | undefined
): string[] | undefined {
  return uniqueIds(character?.loraLibraryIds);
}

function emptyStore(): CharacterStore {
  return { version: 1, migratedFromBundles: false, characters: [], removedIds: [] };
}

export function roleplayLibraryIdFromCharacter(id: string): string | undefined {
  const key = id.trim();
  if (!key.startsWith('char-rp-')) {
    return undefined;
  }
  const sessionId = key.slice('char-rp-'.length).trim();
  return sessionId || undefined;
}

export function applyRemovedCharacterIds(
  characters: CharacterRecord[],
  removedIds: string[] | undefined
): CharacterRecord[] {
  const removed = new Set((removedIds ?? []).map(entry => entry.trim()).filter(Boolean));
  if (removed.size === 0) {
    return characters;
  }
  return characters.filter(entry => !removed.has(entry.id));
}

/** @internal shared with feature modules (play-cast.ts). */
export function readStore(): CharacterStore {
  const raw = readBrowserValue<CharacterStore>(CHARACTERS_KEY);
  if (!raw || raw.version !== 1 || !Array.isArray(raw.characters)) {
    return emptyStore();
  }
  return {
    version: 1,
    migratedFromBundles: raw.migratedFromBundles === true,
    characters: raw.characters
      .filter(entry => entry && readName(entry.name) && entry.id)
      .map(normalizeCharacterRecord),
    removedAt:
      raw.removedAt && typeof raw.removedAt === 'object'
        ? Object.fromEntries(Object.entries(raw.removedAt).filter(([, at]) => Number.isFinite(at)))
        : {},
    removedIds: uniqueIds(
      Array.isArray(raw.removedIds)
        ? raw.removedIds.filter((id): id is string => typeof id === 'string')
        : []
    ),
    ...(raw.syncBases ? { syncBases: normalizeSyncBases(raw.syncBases) } : {}),
  };
}

function normalizeSyncBases(raw: unknown): CastSyncBases {
  return Object.fromEntries(
    Object.entries(readMergeBases(raw)).map(([id, list]) => [
      id,
      (list as object[]).map(base => normalizeCharacterRecord(base as CharacterRecord)),
    ])
  );
}

/** The starting versions after an edit: a Cast that had none keeps what it was before it. */
function syncBasesAfterEdit(characters: CharacterRecord[]): CastSyncBases {
  const before = readStore();
  const was = new Map(before.characters.map(entry => [entry.id, entry]));
  const bases: CastSyncBases = {};
  for (const entry of characters) {
    const kept = before.syncBases?.[entry.id];
    const prev = was.get(entry.id);
    if (kept) bases[entry.id] = kept;
    else if (prev && prev !== entry && !sameCharacterIgnoringTime(prev, entry)) {
      bases[entry.id] = [prev];
    }
  }
  return bases;
}

/**
 * `syncBases` given: a write from sync, which says itself what is still to be sent (#644). Else
 * this is an edit, and each Cast it changes keeps the version the edit started from.
 * @internal shared with feature modules (play-cast.ts).
 */
export function writeStore(store: CharacterStore, syncBases?: CastSyncBases): void {
  persistStore(store, syncBases ?? syncBasesAfterEdit(store.characters));
  charactersStoreWrites += 1;
  notifyCharactersUpdated();
}

/** The starting versions alone (cast-sync-bases.ts): no Cast changed, so nobody is told. */
export function writeSyncBases(syncBases: CastSyncBases): void {
  persistStore(readStore(), syncBases);
}

function persistStore(store: CharacterStore, bases: CastSyncBases): void {
  writeBrowserValue(CHARACTERS_KEY, {
    version: 1,
    migratedFromBundles: store.migratedFromBundles,
    characters: store.characters.slice(0, MAX_CHARACTERS),
    removedIds: uniqueIds(store.removedIds) ?? [],
    removedAt: Object.fromEntries(
      Object.entries(store.removedAt ?? {}).filter(([id]) => (store.removedIds ?? []).includes(id))
    ),
    ...(Object.keys(bases).length > 0 ? { syncBases: bases } : {}),
  });
}

/** The Cast as synced in studio-extras: records plus deletions and their times. */
export function castSyncSnapshot(): {
  characters: CharacterRecord[];
  characterRemovedIds: string[];
  characterRemovedAt: Record<string, number>;
} {
  const store = readStore();
  return {
    characters: store.characters,
    characterRemovedIds: store.removedIds ?? [],
    characterRemovedAt: store.removedAt ?? {},
  };
}

/**
 * Write a merged Cast from sync (record-list-sync.ts) — records and deletions together. Not an
 * edit: `syncBases` is what this browser still has to send, nothing by default (#644).
 */
export function applySyncedCast(
  cast: {
    characters: CharacterRecord[];
    characterRemovedIds?: string[];
    characterRemovedAt?: Record<string, number>;
  },
  syncBases: Record<string, object[]> = {}
): void {
  const store = readStore();
  writeStore(
    {
      ...store,
      characters: cast.characters
        .filter(entry => entry && readName(entry.name) && entry.id)
        .map(normalizeCharacterRecord)
        .sort((left, right) => right.updatedAt - left.updatedAt),
      removedIds: cast.characterRemovedIds ?? store.removedIds ?? [],
      removedAt: cast.characterRemovedAt ?? store.removedAt ?? {},
    },
    normalizeSyncBases(syncBases)
  );
}

export function loadCharacters(): CharacterRecord[] {
  const store = readStore();
  if (store.migratedFromBundles || store.characters.length > 0) {
    return store.characters;
  }
  return store.characters;
}

/** Create or refresh a Cast record from a Roleplay library session without clobbering looks. */
/**
 * The Story session id for a Cast id (as roleplay-library's roleplayLibraryIdForCharacter): a
 * Story-made Cast "char-rp-<session>" owns "<session>", any other Cast "<id>" owns "cast-<id>".
 */
/** @internal shared with feature modules (play-cast.ts). */
export function roleplaySessionIdForCast(characterId: string): string {
  return characterId.startsWith('char-rp-')
    ? characterId.slice('char-rp-'.length)
    : `cast-${characterId}`;
}

/**
 * The Cast id for a Story session — the inverse of roleplaySessionIdForCast. Session
 * "cast-<id>" belongs to Cast "<id>": mapping it to "char-rp-cast-<id>" made a second Cast
 * with the same name, and the name clean-up in upsertCharacter then dropped the real one (its
 * looks and plates with it).
 */
export function castIdForRoleplaySession(sessionId: string): string {
  if (sessionId.startsWith('char-')) return sessionId;
  if (sessionId.startsWith('cast-') && sessionId.length > 'cast-'.length) {
    return sessionId.slice('cast-'.length);
  }
  return `char-rp-${sessionId}`;
}

export function saveCharacters(
  characters: CharacterRecord[],
  /** From sync (an older payload): see writeStore. */
  syncBases?: CastSyncBases
): CharacterRecord[] {
  const store = readStore();
  const next = characters
    .filter(entry => readName(entry.name) && entry.id)
    .map(normalizeCharacterRecord)
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, MAX_CHARACTERS);
  const kept = new Set(next.map(entry => entry.id));
  const written: CharacterStore = {
    ...store,
    characters: next,
    removedIds: (store.removedIds ?? []).filter(id => !kept.has(id)),
    removedAt: Object.fromEntries(
      Object.entries(store.removedAt ?? {}).filter(([id]) => !kept.has(id))
    ),
  };
  writeStore(written, syncBases);
  return next;
}

/**
 * Feature fields an update without them keeps (Play: film cut, Look packs) — a save from a screen
 * that doesn't know them must not drop them. Registered at app start.
 */
const stickyFeatureFields = new Set<string>();

export function registerStickyCharacterFields(
  ...fields: (keyof CharacterFeatureFields & string)[]
): void {
  for (const field of fields) stickyFeatureFields.add(field);
}

function keptFeatureFields(
  prev: CharacterRecord,
  incoming: CharacterRecord
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  const before = prev as unknown as Record<string, unknown>;
  const after = incoming as unknown as Record<string, unknown>;
  for (const field of stickyFeatureFields) kept[field] = after[field] ?? before[field];
  return kept;
}

function mergeCharacterUpdate(prev: CharacterRecord, incoming: CharacterRecord): CharacterRecord {
  if (Array.isArray(incoming.looks)) {
    return normalizeCharacterRecord({
      ...prev,
      ...incoming,
      looks: incoming.looks,
      loraLibraryIds: incoming.loraLibraryIds ?? prev.loraLibraryIds,
      loraTriggerPhrases: incoming.loraTriggerPhrases ?? prev.loraTriggerPhrases,
      ...keptFeatureFields(prev, incoming),
    });
  }

  const looks = looksOf(prev);
  const current = looks.find(look => look.id === prev.activeLookId) ?? looks[0]!;
  const appearance = lookFromAppearance(incoming, current.name, current.id, current.createdAt);
  // Read off the plate it shows: kept while that plate stays (2026-10-26: they were dropped on
  // every appearance-only save, with the keeper stand-ins and the look's notes).
  const samePlate = lookPlateKey(appearance) === lookPlateKey(current);
  const nextLook = {
    ...appearance,
    keeperEntryIds: current.keeperEntryIds,
    // Keyed to the plate it was read from: a replaced plate makes it stale, not wrong.
    ...(current.plateStance ? { plateStance: current.plateStance } : {}),
    // Only when set — an extra undefined key would differ in strict deep-equal checks.
    ...(current.keptOutfit ? { keptOutfit: current.keptOutfit } : {}),
    ...(current.plateHistory ? { plateHistory: current.plateHistory } : {}),
    ...(current.preferredKeeperId ? { preferredKeeperId: current.preferredKeeperId } : {}),
    ...(current.keeperStandIns ? { keeperStandIns: current.keeperStandIns } : {}),
    ...(current.lookNotes ? { lookNotes: current.lookNotes } : {}),
    ...(samePlate && current.referenceSheet ? { referenceSheet: current.referenceSheet } : {}),
    ...(samePlate && current.plateCheck ? { plateCheck: current.plateCheck } : {}),
  };
  const nextLooks = looks.some(look => look.id === nextLook.id)
    ? looks.map(look => (look.id === nextLook.id ? nextLook : look))
    : [nextLook, ...looks].slice(0, MAX_LOOKS);
  return normalizeCharacterRecord({
    ...prev,
    ...incoming,
    looks: nextLooks,
    activeLookId: nextLook.id,
    loraLibraryIds: incoming.loraLibraryIds ?? prev.loraLibraryIds,
    loraTriggerPhrases: incoming.loraTriggerPhrases ?? prev.loraTriggerPhrases,
    ...keptFeatureFields(prev, incoming),
  });
}

function sameCharacterIgnoringTime(a: CharacterRecord, b: CharacterRecord): boolean {
  const strip = (record: CharacterRecord) =>
    JSON.stringify({ ...normalizeCharacterRecord(record), updatedAt: 0 });
  return strip(a) === strip(b);
}

/** The copy an older version made of this Cast under its Story session: the same Cast. */
const ownOldCopyId = (id: string) => `char-rp-${roleplaySessionIdForCast(id)}`;

/**
 * Another Cast has this name. A Cast's own old copy is not another one. Story's own Casts
 * ("char-rp-…") may share a name: two sessions can play characters of the same name.
 */
export function nameIsTaken(name: string, id: string, existing: CharacterRecord[]): boolean {
  if (id.startsWith('char-rp-')) return false;
  const key = slugCharacterName(name);
  const ownOldCopy = ownOldCopyId(id);
  return existing.some(
    entry => entry.id !== id && entry.id !== ownOldCopy && slugCharacterName(entry.name) === key
  );
}

/**
 * Save one Cast; every other Cast stays. It used to keep one Cast per name by removing the other,
 * so a bible saved under a name in use (an import, "Wren (imported)" with the bible's "Wren", saved
 * from Cast or just opened in Story) deleted the Cast that had it, looks and plates included
 * (2026-12-22). A Cast now keeps its own name when the new one is taken. Only the copy an older
 * version made of this same Cast ("char-rp-cast-<id>") is still folded into it.
 */
export function upsertCharacter(record: CharacterRecord): CharacterRecord[] {
  const name = readName(record.name);
  if (!name) {
    return loadCharacters();
  }
  const id = record.id?.trim() || newCharacterId();
  const existing = loadCharacters();
  const prev = existing.find(entry => entry.id === id);
  const keepsName =
    prev !== undefined &&
    slugCharacterName(prev.name) !== slugCharacterName(name) &&
    nameIsTaken(name, id, existing);
  const drafted: CharacterRecord = {
    ...record,
    name,
    ...(keepsName ? { name: prev.name, characterName: prev.characterName } : {}),
    version: 1,
    id,
    updatedAt: Date.now(),
  };
  const nextRecord = prev
    ? withLookPlateHistory(prev, mergeCharacterUpdate(prev, drafted))
    : normalizeCharacterRecord(drafted);
  // Nothing but the time changed: keep the stored record. Story re-saved its lead on every
  // visit, and a fresh timestamp on unchanged data can win a sync over a real edit made on
  // another device.
  if (prev && sameCharacterIgnoringTime(prev, nextRecord)) {
    return existing;
  }
  const ownOldCopy = ownOldCopyId(id);
  const others = existing.filter(
    entry =>
      entry.id !== id &&
      !(entry.id === ownOldCopy && slugCharacterName(entry.name) === slugCharacterName(name))
  );
  return saveCharacters([nextRecord, ...others]);
}

/**
 * Save a Cast's mood board. An empty board is saved as empty: left out, the update kept the old
 * board (mergeCharacterUpdate spreads the stored record first) and the last pin never unpinned.
 */
export function saveCharacterMoodBoard(
  characterId: string,
  board: NonNullable<CharacterRecord['moodBoard']>
): CharacterRecord | undefined {
  const character = getCharacter(characterId.trim());
  if (!character) return undefined;
  upsertCharacter({ ...character, moodBoard: board.length ? board : undefined });
  return getCharacter(character.id);
}

/** Remember the last "Picture this bible" still on the Cast. */
export function saveCharacterBiblePicture(
  characterId: string,
  picture: CastBiblePicture
): CharacterRecord | undefined {
  const character = getCharacter(characterId.trim());
  const normalized = normalizeCastBiblePicture(picture);
  if (!character || !normalized) {
    return undefined;
  }
  upsertCharacter({ ...character, biblePicture: normalized, looks: looksOf(character) });
  return getCharacter(character.id);
}

/** Keep the "Gender swap" of the Cast's current bible picture. */
export function saveCharacterBiblePictureSwap(
  characterId: string,
  swapped: CastBiblePictureSwap
): CharacterRecord | undefined {
  const character = getCharacter(characterId.trim());
  const picture = character?.biblePicture;
  if (!character || !picture) return undefined;
  const normalized = normalizeCastBiblePicture({ ...picture, swapped });
  if (!normalized?.swapped) return undefined;
  upsertCharacter({ ...character, biblePicture: normalized, looks: looksOf(character) });
  return getCharacter(character.id);
}

export function addLookFromShared(
  characterId: string,
  shared: SharedToolSettings,
  lookName: string
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) {
    return undefined;
  }
  const look = lookFromAppearance(
    characterFromShared(shared, { name: character.name, hints: shared.activeCharacterDescriptor }),
    lookName || `Look ${looksOf(character).length + 1}`
  );
  const looks = [look, ...looksOf(character).filter(entry => entry.id !== look.id)].slice(
    0,
    MAX_LOOKS
  );
  upsertCharacter(
    applyLookFields(
      {
        ...character,
        looks,
        updatedAt: Date.now(),
      },
      look
    )
  );
  return getCharacter(characterId);
}

/**
 * Several look plates per Cast: an added plate is a new look carrying the picture, made from the
 * active look (description, wardrobe lock, model) and made active. The description comes from
 * the Cast's traits on every look, so it stays the Cast's, not the plate's; keepers start empty.
 */
export function withNewPlateLook(
  character: CharacterRecord,
  input: {
    id?: string;
    name?: string;
    reference: CharacterRecord['reference'];
    ipAdapter: CharacterRecord['ipAdapter'];
  }
): CharacterRecord {
  const looks = looksOf(character);
  const current = looks.find(look => look.id === character.activeLookId) ?? looks[0]!;
  const look: CharacterLook = {
    ...lookFromAppearance(
      { ...current, keeperEntryIds: undefined },
      readName(input.name) || `Plate ${looks.length + 1}`,
      input.id
    ),
    reference: input.reference,
    ipAdapter: input.ipAdapter,
    // A copy wears the same outfit; the kept try-on and its dressed plate were the old plate's.
    ...(current.keptOutfit
      ? {
          keptOutfit: {
            ...current.keptOutfit,
            entryId: undefined,
            dressPlateKey: undefined,
          },
        }
      : {}),
  };
  // The new plate leads, so the look cap never cuts it.
  const nextLooks = [look, ...looks.filter(entry => entry.id !== look.id)].slice(0, MAX_LOOKS);
  return applyLookFields({ ...character, looks: nextLooks, updatedAt: Date.now() }, look);
}

/**
 * The Cast as if `lookId` were its active look (its plate, face, description and outfit lock),
 * without storing anything — a Day slot that wears another look. The same record when the look
 * is already active or is not one of the Cast's.
 */
export function characterWithLook(
  character: CharacterRecord,
  lookId: string | null | undefined
): CharacterRecord {
  const id = lookId?.trim();
  if (!id || id === activeLook(character).id) {
    return character;
  }
  const looks = looksOf(character);
  const look = looks.find(entry => entry.id === id);
  return look ? applyLookFields({ ...character, looks }, look) : character;
}

/**
 * A look after a try-on was kept on it: the try-on is its outfit. A kit becomes its outfit lock;
 * a clothing photo replaces the lock (the look wears the photo now).
 */
export function withLookKeptOutfit(
  look: CharacterLook,
  outfit: CharacterLookOutfit
): CharacterLook {
  const kept: CharacterLookOutfit = {};
  for (const [key, value] of Object.entries(outfit) as Array<
    [keyof CharacterLookOutfit, unknown]
  >) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text) kept[key] = text;
  }
  return {
    ...look,
    keptOutfit: kept,
    lockedWardrobeId: kept.wardrobeId,
  };
}

/**
 * A look after a try-on was un-kept: its outfit goes when it was that try-on (with the kit lock
 * it set). Another try-on's outfit, or one set before, stays.
 */
export function withoutLookKeptOutfit(look: CharacterLook, entryId: string): CharacterLook {
  const id = entryId.trim();
  if (!id || look.keptOutfit?.entryId !== id) {
    return look;
  }
  const { keptOutfit, ...rest } = look;
  const kit = keptOutfit.wardrobeId?.trim();
  return kit && rest.lockedWardrobeId?.trim() === kit
    ? { ...rest, lockedWardrobeId: undefined }
    : rest;
}

/** Record (or with `outfit` null, drop when it was `entryId`) the kept outfit of one look. */
export function setLookKeptOutfit(
  characterId: string,
  lookId: string,
  change: { outfit: CharacterLookOutfit } | { removeEntryId: string }
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) {
    return undefined;
  }
  const looks = looksOf(character);
  const target = looks.find(look => look.id === lookId) ?? looks[0];
  if (!target) {
    return character;
  }
  const nextLook =
    'outfit' in change
      ? withLookKeptOutfit(target, change.outfit)
      : withoutLookKeptOutfit(target, change.removeEntryId);
  if (nextLook === target) {
    return character;
  }
  upsertCharacter({
    ...character,
    looks: looks.map(look => (look.id === target.id ? nextLook : look)),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

export function activateLook(characterId: string, lookId: string): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) {
    return undefined;
  }
  const look = looksOf(character).find(entry => entry.id === lookId);
  if (!look) {
    return character;
  }
  upsertCharacter(
    applyLookFields(
      {
        ...character,
        looks: looksOf(character),
        updatedAt: Date.now(),
      },
      look
    )
  );
  return getCharacter(characterId);
}

export function removeLook(characterId: string, lookId: string): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) {
    return undefined;
  }
  const remaining = looksOf(character).filter(look => look.id !== lookId);
  if (remaining.length === 0) {
    return character;
  }
  const nextActive = remaining.find(look => look.id === character.activeLookId) ?? remaining[0]!;
  upsertCharacter(
    applyLookFields(
      {
        ...character,
        looks: remaining,
        updatedAt: Date.now(),
      },
      nextActive
    )
  );
  return getCharacter(characterId);
}

/** Rename one of the Cast's looks / plates (the Cast keeps its own name). */
export function renameLook(
  characterId: string,
  lookId: string,
  name: string
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  const nextName = readName(name);
  if (!character || !nextName) {
    return character;
  }
  const looks = looksOf(character);
  if (!looks.some(look => look.id === lookId)) {
    return character;
  }
  upsertCharacter({
    ...character,
    looks: looks.map(look => (look.id === lookId ? { ...look, name: nextName } : look)),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

/** Rename the Cast's active look (the Cast keeps its own name). */
export function renameActiveLook(characterId: string, name: string): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) {
    return character;
  }
  return renameLook(characterId, activeLook(character).id, name);
}

export function setLookKeepers(
  characterId: string,
  lookId: string,
  keeperEntryIds: string[]
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) {
    return undefined;
  }
  const looks = looksOf(character);
  const target = looks.find(look => look.id === lookId) ?? looks[0];
  if (!target) {
    return character;
  }
  const nextLook = {
    ...target,
    keeperEntryIds: uniqueIds(keeperEntryIds),
  };
  upsertCharacter({
    ...character,
    looks: looks.map(look => (look.id === nextLook.id ? nextLook : look)),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

/** Remember how a look's plate stands (read from its pose, or set by Prepare plate). */
export function setLookPlateStance(
  characterId: string,
  lookId: string,
  stance: PlateStance
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  const normalized = normalizePlateStance(stance);
  if (!character || !normalized) {
    return character;
  }
  const looks = looksOf(character);
  // A Cast with no saved looks has one made up on each read — its id is never stable.
  const target =
    looks.find(look => look.id === lookId) ?? (character.looks?.length ? undefined : looks[0]);
  if (!target) {
    return character;
  }
  upsertCharacter({
    ...character,
    looks: looks.map(look => (look.id === target.id ? { ...look, plateStance: normalized } : look)),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

export function toggleLookKeeper(
  characterId: string,
  lookId: string,
  entryId: string,
  options?: { fallbackIds?: string[] }
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  const id = entryId.trim();
  if (!character || !id) {
    return character;
  }
  const looks = looksOf(character);
  const target = looks.find(look => look.id === lookId) ?? looks[0];
  if (!target) {
    return character;
  }
  const current = target.keeperEntryIds
    ? [...target.keeperEntryIds]
    : [...(options?.fallbackIds ?? [])];
  const next = current.includes(id) ? current.filter(item => item !== id) : [...current, id];
  return setLookKeepers(characterId, target.id, next);
}

/**
 * Record (or with `standIn` null, drop) the standing re-render of one kept try-on on a look. A
 * patch merges into what is there (the job first, its picture when it lands).
 */
export function setLookKeeperStandIn(
  characterId: string,
  lookId: string,
  keeperEntryId: string,
  standIn: CharacterKeeperStandIn | Partial<CharacterKeeperStandIn> | null
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  const id = keeperEntryId.trim();
  if (!character || !id) {
    return character;
  }
  const looks = looksOf(character);
  const target = looks.find(look => look.id === lookId);
  if (!target) {
    return character;
  }
  const current = { ...(target.keeperStandIns ?? {}) };
  if (standIn === null) {
    if (!(id in current)) return character;
    delete current[id];
  } else {
    const merged = { ...current[id], ...standIn } as CharacterKeeperStandIn;
    current[id] = { ...merged, at: merged.at ?? Date.now() };
  }
  const nextLook: CharacterLook = { ...target };
  if (Object.keys(current).length > 0) nextLook.keeperStandIns = current;
  else delete nextLook.keeperStandIns;
  upsertCharacter({
    ...character,
    looks: looks.map(look => (look.id === target.id ? nextLook : look)),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

export function pinLoraOnCharacter(
  characterId: string,
  loraLibraryId: string
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  const id = loraLibraryId.trim();
  if (!character || !id) {
    return character;
  }
  upsertCharacter({
    ...character,
    looks: looksOf(character),
    loraLibraryIds: uniqueIds([...(character.loraLibraryIds ?? []), id]),
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

export function setCharacterTrigger(
  characterId: string,
  trigger: string
): CharacterRecord | undefined {
  const character = getCharacter(characterId);
  if (!character) {
    return undefined;
  }
  const phrase = trigger.trim();
  upsertCharacter({
    ...character,
    looks: looksOf(character),
    loraTriggerPhrases: phrase ? [phrase] : undefined,
    updatedAt: Date.now(),
  });
  return getCharacter(characterId);
}

/**
 * How many of the rest of the Cast are linked to `castId`, on either side (cast-relationships.ts):
 * removing them removes those links, and the delete confirmation says so first.
 */
export function castRelationshipCount(
  castId: string,
  cast: readonly Pick<CharacterRecord, 'id' | 'relationships'>[]
): number {
  const id = castId.trim();
  const linkIds = (member: Pick<CharacterRecord, 'relationships'> | undefined) =>
    (Array.isArray(member?.relationships) ? member.relationships : []).map(link =>
      typeof link?.castId === 'string' ? link.castId.trim() : ''
    );
  const own = new Set(linkIds(cast.find(member => member.id === id)));
  return cast.filter(
    member => member.id !== id && (own.has(member.id) || linkIds(member).includes(id))
  ).length;
}

export function removeCharacter(id: string): CharacterRecord[] {
  const key = id.trim();
  if (!key) {
    return loadCharacters();
  }
  const store = readStore();
  // Their links on the rest of the Cast go with them (Cast brief item 2): a sister who was
  // removed isn't still named to the writers. Those records get a fresh time so the change syncs.
  const now = Date.now();
  writeStore({
    ...store,
    characters: store.characters
      .filter(entry => entry.id !== key)
      .map(entry => {
        const links = Array.isArray(entry.relationships) ? entry.relationships : undefined;
        if (!links?.some(link => link?.castId === key)) return entry;
        const kept = links.filter(link => link?.castId !== key);
        return { ...entry, relationships: kept.length ? kept : undefined, updatedAt: now };
      }),
    removedIds: uniqueIds([...(store.removedIds ?? []), key]) ?? [key],
    removedAt: { ...(store.removedAt ?? {}), [key]: now },
  });
  return loadCharacters();
}

/**
 * The rest of the Cast's links to `castId`: what removeCharacter takes off them, kept by a Cast
 * removal's snapshot so its Undo can put them back (restoreCastLinksTo).
 */
export function castLinksTo(castId: string): Array<{ id: string; links: CastRelationship[] }> {
  const key = castId.trim();
  if (!key) return [];
  return loadCharacters().flatMap(entry => {
    if (entry.id === key || !Array.isArray(entry.relationships)) return [];
    const links = entry.relationships.filter(link => link?.castId === key);
    return links.length ? [{ id: entry.id, links: structuredClone(links) }] : [];
  });
}

/**
 * A Cast removal's Undo for its links (castLinksTo): each member still here gets its links to
 * `castId` back, unless it has one to them again already. Those records get a fresh time so the
 * change syncs.
 */
export function restoreCastLinksTo(
  castId: string,
  saved: ReadonlyArray<{ id: string; links: readonly CastRelationship[] }>,
  now = Date.now()
): void {
  const key = castId.trim();
  if (!key || !saved.length) return;
  const byId = new Map(saved.map(entry => [entry.id, entry.links]));
  const store = readStore();
  let changed = false;
  const characters = store.characters.map(entry => {
    const links = byId.get(entry.id);
    if (!links?.length) return entry;
    const current = Array.isArray(entry.relationships) ? entry.relationships : [];
    if (current.some(link => link?.castId === key)) return entry;
    changed = true;
    return {
      ...entry,
      relationships: [...current, ...links.map(link => ({ ...link }))],
      updatedAt: Math.max(now, entry.updatedAt + 1),
    };
  });
  if (changed) writeStore({ ...store, characters });
}

/** Drop a Cast record, remember the id so Roleplay migrate does not bring it back, and clear the session lock. */
export function forgetCharacterRecord(id: string): {
  roleplaySessionId?: string;
  wasActive: boolean;
} {
  const key = id.trim();
  const wasActive = loadSettingsCache().shared.activeCharacterId?.trim() === key;
  removeCharacter(key);
  if (wasActive) {
    const shared = loadSettingsCache().shared;
    saveSharedSettings({
      ...shared,
      activeCharacterId: undefined,
      activeLookId: undefined,
    });
  }
  return {
    roleplaySessionId: roleplayLibraryIdFromCharacter(key),
    wasActive,
  };
}

/** Restore a forgotten Cast record with an updatedAt strictly newer than its removal tombstone. */
export function restoreCharacterRecord(
  record: CharacterRecord,
  now = Date.now(),
  restoreActive = false
): CharacterRecord | undefined {
  const key = record.id.trim();
  if (!key) {
    return undefined;
  }
  const store = readStore();
  const removedAt = store.removedAt?.[key] ?? 0;
  const existing = store.characters.filter(entry => entry.id !== key);
  const restored: CharacterRecord = {
    ...record,
    id: key,
    updatedAt: Math.max(now, removedAt + 1, record.updatedAt + 1),
  };
  saveCharacters([restored, ...existing]);
  if (restoreActive) {
    const shared = loadSettingsCache().shared;
    if (!shared.activeCharacterId) {
      saveSharedSettings({
        ...shared,
        activeCharacterId: key,
        activeLookId: restored.activeLookId,
      });
    }
  }
  return getCharacter(key);
}

export function getCharacter(id: string | undefined): CharacterRecord | undefined {
  const key = id?.trim();
  if (!key) {
    return undefined;
  }
  const characters = loadCharacters();
  return (
    characters.find(entry => entry.id === key) ??
    // An older version replaced a Film-made Cast "<id>" with a copy "char-rp-cast-<id>" when its
    // Story was saved; a reference to the old id finds that copy.
    // and the other way round once the copy has been folded back into the real Cast.
    (key.startsWith('char-rp-cast-')
      ? characters.find(entry => entry.id === key.slice('char-rp-cast-'.length))
      : key.startsWith('char-rp-')
        ? undefined
        : characters.find(entry => entry.id === `char-rp-cast-${key}`))
  );
}

export function loraTriggerFromCharacter(
  character: CharacterRecord | undefined
): string | undefined {
  const trigger = character?.loraTriggerPhrases?.map(entry => entry.trim()).find(Boolean);
  return trigger || undefined;
}

export function buildBundleFromShared(
  name: string,
  shared: SharedToolSettings,
  hints?: string
): CharacterIdentityBundle {
  return buildCharacterIdentityBundle({ name, shared, hints });
}

/** The Cast has a picture of its own (face lock or reference photo) on any look. */
export function castHasPicture(character: CharacterRecord): boolean {
  const has = (entry: Pick<CharacterRecord, 'ipAdapter' | 'reference'>) =>
    Boolean(
      entry.ipAdapter?.imageFilename?.trim() ||
      entry.ipAdapter?.imageUrl?.trim() ||
      entry.reference?.isolatedFilename?.trim() ||
      entry.reference?.originalFilename?.trim() ||
      entry.reference?.isolatedUrl?.trim() ||
      entry.reference?.originalUrl?.trim()
    );
  return has(character) || looksOf(character).some(has);
}

/** The first plate was rendered from the traits and is still the face lock (see plateTraits). */
export function castIdentityTraitsLocked(character: CharacterRecord | null | undefined): boolean {
  if (!character?.plateTraits) return false;
  const face = character.ipAdapter;
  return Boolean(face?.imageFilename?.trim() || face?.imageUrl?.trim());
}

/** Record (or with undefined, forget) the traits a Cast's first plate was rendered from. */
export function setCastPlateTraits(
  characterId: string,
  traits: CharacterTraits | undefined
): CharacterRecord | undefined {
  const character = getCharacter(characterId.trim());
  if (!character) return undefined;
  // Spread over the stored record on save, so a cleared marker is said as undefined.
  upsertCharacter({ ...character, plateTraits: traits ? { ...traits } : undefined });
  return getCharacter(character.id);
}

/**
 * Set a Cast's traits: they become its physical description (every look), which Day, Look and
 * Outfit use. The Story bible is left alone.
 */
export function saveCharacterTraits(
  characterId: string,
  traits: CharacterTraits | undefined
): CharacterRecord | undefined {
  const character = getCharacter(characterId.trim());
  if (!character) return undefined;
  const physical = physicalDescriptionFromTraits(traits, { hasPicture: castHasPicture(character) });
  const looks = looksOf(character).map(look => ({
    ...look,
    descriptor: physical.descriptor,
    hints: physical.hints,
  }));
  upsertCharacter({
    ...character,
    traits: physical.traits,
    descriptor: physical.descriptor,
    hints: physical.hints,
    looks,
  });
  return getCharacter(character.id);
}

/**
 * Clear a description that didn't come from the Cast's traits (none are set): one copied from a
 * Story bible's look before 4.42, or written elsewhere. Short, Look and Outfit read it as the
 * Cast's look, and Appearance showed it with no way to change it. A Cast with traits keeps its
 * description (it is built from them; Save appearance rewrites it). The Story bible is left alone.
 */
export function clearCharacterDescription(characterId: string): CharacterRecord | undefined {
  const character = getCharacter(characterId.trim());
  if (!character || character.traits) return character;
  const old = character.descriptor?.trim();
  if (!old) return character;
  upsertCharacter({
    ...character,
    descriptor: undefined,
    looks: looksOf(character).map(look =>
      look.descriptor?.trim() === old ? { ...look, descriptor: undefined } : look
    ),
  });
  return getCharacter(character.id);
}

/** Keep the Look page's notes on a look (CharacterLook.lookNotes). */
export function setLookNotes(characterId: string, lookId: string, notes: string): void {
  const character = getCharacter(characterId);
  if (!character) return;
  upsertCharacter({
    ...character,
    looks: (character.looks ?? []).map(look =>
      look.id === lookId ? { ...look, lookNotes: notes.trim() || undefined } : look
    ),
  });
}
