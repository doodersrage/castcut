import { plateUrl } from '@/lib/gallery/shared-plate';
import { sourcesOf } from '@/lib/media/file-source';
import { castMarksPlateLine } from '../cast/marks';
import { castFaceQueueParamsBase, syncSharedIdentityToCast } from '@/lib/character/identity';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import {
  activeLook,
  createLookId,
  getCharacter,
  isCharacterRemoved,
  upsertCharacter,
  withNewPlateLook,
  type CharacterRecord,
} from '@/lib/character/os';
import {
  plateTraitDetails,
  sanitizeCharacterAppearanceDescriptor,
} from '@/lib/character/appearance';
import { followCastPlateInSessions } from '@/lib/cast/plate-switch';
import { resolveFittingPlateFromCharacter } from '@/lib/fitting/room';
import {
  collectIsolateSourceUrls,
  isolateSubjectOnWhite,
  loadImageBlobFromUrls,
} from '@/lib/edit/isolate-subject';
import type { MoodboardTile } from '@/lib/scene/moodboard-scene';
import type { LookPack } from '@/lib/look/pack';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import {
  COMFYUI_GALLERY_UPDATED_EVENT,
  galleryEntryDownloadUrls,
  galleryEntryPrimaryViewUrl,
  loadComfyGallery,
} from '@/lib/gallery/comfyui-gallery';
import { castPlateMediaId, persistOwnedPlateImage } from '@/lib/gallery/media-client';
import { UploadSourceRefused } from '@/lib/comfyui/image-upload';
import { resolveQueueInputImage } from '@/lib/queue/input-image';
import { stampedUploadName } from '@/lib/storage/upload-name';
import { loadSettingsCache, loadToolSettings, saveToolSettings } from '@/lib/settings/cache';
import { DEFAULT_FITTING_TOOL_CACHE, type FittingToolCache } from '@/lib/play/settings';
import type { SendComfyUiOptions } from '@/hooks/prompt-result/comfy-ui-types';

export type OutfitPlateEnsureResult = 'ready' | 'queued' | 'skipped' | 'failed';

/** Prefer Capture-seeded subject tiles, then any tile with an image. */
export function pickMoodboardPlateSource(
  tiles: MoodboardTile[] | null | undefined
): { imageUrl?: string; filename?: string; label?: string } | null {
  const withImage = (tiles ?? []).filter(tile =>
    Boolean(tile.imageUrl?.trim() || tile.imageFilename?.trim())
  );
  if (withImage.length === 0) {
    return null;
  }
  const preferred =
    withImage.find(tile => tile.role === 'other') ??
    withImage.find(tile => tile.role === 'style') ??
    withImage[0]!;
  return {
    imageUrl: preferred.imageUrl?.trim() || undefined,
    filename: preferred.imageFilename?.trim() || undefined,
    label: preferred.label?.trim() || preferred.notes?.trim() || undefined,
  };
}

/** Resolve Cast appearance text for a body plate — active look wins over session vibe. */
export function resolveCharacterAppearanceForPlate(character: CharacterRecord | null | undefined): {
  name: string;
  appearance: string;
  loraTriggers: string[];
} {
  const shared = typeof window !== 'undefined' ? loadSettingsCache().shared : undefined;
  let look;
  try {
    look = character ? activeLook(character) : undefined;
  } catch {
    look = undefined;
  }
  const lookDescriptorRaw = look?.descriptor?.trim() || character?.descriptor?.trim() || '';
  const sharedDescriptor = shared?.activeCharacterDescriptor?.trim() || '';
  const hints = look?.hints?.trim() || character?.hints?.trim() || '';
  const lookDescriptor = lookDescriptorRaw
    ? sanitizeCharacterAppearanceDescriptor(lookDescriptorRaw)
    : '';
  const sharedSanitized = sharedDescriptor
    ? sanitizeCharacterAppearanceDescriptor(sharedDescriptor)
    : '';
  // Look/character descriptor is authoritative. Shared is fallback only — never let a
  // stale session descriptor fight the active look (e.g. vibe-adjacent leftovers).
  // Not the Story bible's look: that is Story's (clothes, mood); the body comes from the traits.
  const parts = [lookDescriptor || sharedSanitized || null, hints || null]
    .filter((part): part is string => Boolean(part && part.trim()))
    .map(part => part.trim());
  // Dedupe while preserving order.
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(part);
  }
  const triggers = [
    ...(character?.loraTriggerPhrases ?? []),
    ...((shared as { loraTriggerPhrases?: string[] } | undefined)?.loraTriggerPhrases ?? []),
  ]
    .map(entry => entry?.trim())
    .filter((entry): entry is string => Boolean(entry));
  const triggerUnique = [...new Set(triggers)];
  return {
    name: character?.name?.trim() || 'the Cast lead',
    appearance: unique.join(', '),
    loraTriggers: triggerUnique,
  };
}

type PlateEthnicityKey =
  | 'black'
  | 'white'
  | 'east-asian'
  | 'south-asian'
  | 'southeast-asian'
  | 'latina'
  | 'middle-eastern'
  | 'nordic'
  | 'mediterranean'
  | 'indigenous'
  | 'polynesian'
  | 'caribbean'
  | 'mixed';

const PLATE_ETHNICITY_PATTERNS: Array<{ key: PlateEthnicityKey; re: RegExp }> = [
  { key: 'east-asian', re: /\b(east[\s-]?asian|chinese|japanese|korean|monolid)\b/i },
  { key: 'south-asian', re: /\b(south[\s-]?asian|indian|pakistani|bangladeshi)\b/i },
  {
    key: 'southeast-asian',
    re: /\b(southeast[\s-]?asian|filipina|filipino|vietnamese|thai|indonesian)\b/i,
  },
  { key: 'middle-eastern', re: /\b(middle[\s-]?eastern|arab|persian|iranian|turkish)\b/i },
  { key: 'latina', re: /\b(latina|latino|latine|hispanic|mexican|brazilian)\b/i },
  { key: 'nordic', re: /\b(nordic|scandinavian)\b/i },
  { key: 'mediterranean', re: /\b(mediterranean|greek|italian|spanish)\b/i },
  { key: 'indigenous', re: /\b(indigenous|native[\s-]?american|first[\s-]?nations)\b/i },
  { key: 'polynesian', re: /\b(polynesian|samoan|hawaiian|maori|pasifika)\b/i },
  { key: 'caribbean', re: /\b(caribbean|afro[\s-]?caribbean|jamaican|haitian)\b/i },
  { key: 'mixed', re: /\b(mixed[\s-]?race|biracial|multiracial)\b/i },
  { key: 'black', re: /\b(black|african[\s-]?american|dark[\s-]?skinned)\b/i },
  { key: 'white', re: /\b(white|caucasian|fair[\s-]?skinned|pale[\s-]?skinned)\b/i },
];

/** Infer ethnicity family from Cast appearance / hints text. */
export function inferPlateEthnicityKey(appearance: string): PlateEthnicityKey | null {
  const text = appearance.trim();
  if (!text) {
    return null;
  }
  // Prefer explicit Cast hints labels ("White", "East Asian") before weaker adjectives.
  for (const entry of PLATE_ETHNICITY_PATTERNS) {
    if (entry.re.test(text)) {
      return entry.key;
    }
  }
  return null;
}

const PLATE_SKIN_LOCK: Record<PlateEthnicityKey, string> = {
  black: 'Black presentation with deep rich brown to dark brown skin',
  white: 'White Caucasian presentation with fair to light skin (not brown, not deep dark)',
  'east-asian': 'East Asian presentation with light-to-medium East Asian skin tone',
  'south-asian': 'South Asian presentation with warm medium-to-deep South Asian skin tone',
  'southeast-asian': 'Southeast Asian presentation with warm light-to-medium skin tone',
  latina: 'Latina/Latino presentation with warm olive to medium-brown skin',
  'middle-eastern': 'Middle Eastern presentation with olive to warm medium skin',
  nordic: 'Nordic presentation with very fair light skin and cool undertones',
  mediterranean: 'Mediterranean presentation with olive to light-tan skin',
  indigenous: 'Indigenous presentation with warm medium-to-deep skin',
  polynesian: 'Polynesian presentation with warm medium-to-deep brown skin',
  caribbean: 'Caribbean presentation with warm medium-to-deep brown skin',
  mixed: 'mixed-race presentation matching the Cast look skin tone exactly',
};

const PLATE_ETHNICITY_NEGATIVES: Record<PlateEthnicityKey, string> = {
  black:
    'pale white skin, fair Caucasian skin, East Asian features, monolid eyes, blonde Nordic look',
  white:
    'dark brown skin, deep Black skin, African features, East Asian monolid, South Asian features',
  'east-asian':
    'dark Black skin, fair Nordic blonde Caucasian, heavy African features, South Asian features',
  'south-asian': 'fair Nordic white skin, deep Black skin, East Asian monolid, pale Caucasian',
  'southeast-asian': 'fair Nordic white skin, deep Black skin, African features',
  latina: 'fair Nordic pale skin, deep Black skin, East Asian monolid',
  'middle-eastern': 'fair Nordic pale skin, deep Black skin, East Asian monolid',
  nordic: 'dark brown skin, deep Black skin, East Asian monolid, South Asian features',
  mediterranean: 'fair Nordic pale skin, deep Black skin, East Asian monolid',
  indigenous: 'fair Nordic pale skin, East Asian monolid',
  polynesian: 'fair Nordic pale skin, East Asian monolid',
  caribbean: 'fair Nordic pale skin, East Asian monolid',
  mixed: 'wrong race for the Cast look, swapped ethnicity, incorrect skin tone',
};

/** Amplify ethnicity / skin tone so models cannot “nearly” match body type while swapping race. */
export function reinforceAppearanceForPlate(appearance: string): string {
  const trimmed = appearance.trim();
  if (!trimmed) {
    return '';
  }
  const key = inferPlateEthnicityKey(trimmed);
  if (!key) {
    return trimmed;
  }
  const lock = PLATE_SKIN_LOCK[key];
  if (trimmed.toLowerCase().includes(lock.slice(0, 24).toLowerCase())) {
    return trimmed;
  }
  return `${lock}. ${trimmed}`;
}

/** Negative prompt terms that fight the Cast ethnicity when generating a body plate. */
export function buildLookCastPlateNegative(appearance: string, marks?: string): string {
  const key = inferPlateEthnicityKey(appearance);
  const ethnicityNeg = key ? PLATE_ETHNICITY_NEGATIVES[key] : 'wrong race, incorrect skin tone';
  return [
    ethnicityNeg,
    'different person, race swap, ethnicity swap, skin tone change',
    // Not when one of her marks is a tattoo (cast-marks.ts).
    /\btattoo/i.test(marks ?? '') ? '' : 'tattoo, tattoos, tattoo sleeve, inked skin, body ink',
    '3D render, CGI, clay sculpt, grey clay, monochrome sculpture, base mesh, ZBrush, Blender viewport, untextured, albedo only, plastic mannequin, statue, doll, blank eyes, no pupils, featureless face, video-game character',
    'cartoon, anime, illustration, painting',
    'crowd, multiple people, busy wardrobe, outerwear, text overlay',
  ]
    .filter(Boolean)
    .join(', ');
}

/** Drop people / race / body cues from Look vibe so style notes cannot redefine the subject. */
export function stripDemographicCuesFromStyle(text: string): string {
  let next = text.trim();
  if (!next) {
    return '';
  }
  // Remove common person-description phrases (keep lighting/palette words around them).
  next = next
    .replace(
      /\b(a|an|the)?\s*(young|old|tall|short|slim|skinny|slender|petite|curvy|large|plus[\s-]?size|heavyset|athletic)?\s*(black|white|asian|east[\s-]?asian|south[\s-]?asian|latina|latino|african|caucasian|mixed[\s-]?race)?\s*(woman|man|girl|boy|person|model|figure|subject)s?\b/gi,
      ' '
    )
    .replace(/\b(dark|deep|fair|light|pale|brown|olive)\s+skin(ned| tone)?\b/gi, ' ')
    .replace(/\b(african[\s-]?american|caucasian|monolid|afro|box braids|locs)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s([,.;:])/g, '$1')
    .replace(/^[,.;:\s]+|[,.;:\s]+$/g, '')
    .trim();
  return next.slice(0, 280);
}

/** Style-only cues for the plate — never let Look vibe redefine the person. */
export function styleNotesForLookPlate(input: {
  lookPack?: LookPack | null;
  vibePrompt?: string;
}): string {
  const pack = input.lookPack;
  const structured = [
    pack?.lightingNotes?.trim() ? `lighting: ${pack.lightingNotes.trim()}` : null,
    pack?.paletteNotes?.trim() ? `palette: ${pack.paletteNotes.trim()}` : null,
    pack?.moodNotes?.trim() ? `mood: ${pack.moodNotes.trim()}` : null,
    pack?.styleNotes?.trim() ? `style: ${pack.styleNotes.trim()}` : null,
  ].filter(Boolean);
  if (structured.length > 0) {
    return stripDemographicCuesFromStyle(structured.join(' · ')).slice(0, 360);
  }
  const vibe = input.vibePrompt?.trim();
  if (!vibe) {
    return '';
  }
  return stripDemographicCuesFromStyle(vibe);
}

/** Full-body try-on reference photo queued after Look extract for Outfit / Day. */
/**
 * The Cast's original plate: the picture her first plate was made from, kept as the Cast's face
 * lock (CharacterRecord.ipAdapter). A look's plate history drops it after six replacements; the
 * face lock never changes, so every later plate can start from it.
 */
export function castOriginalPlate(
  character: CharacterRecord | null | undefined
): { imageUrl?: string; filename?: string } | null {
  const ip = character?.ipAdapter;
  const filename = ip?.imageFilename?.trim() || undefined;
  // The edit is queued by this address alone (ensureOutfitPlateAfterLook).
  const imageUrl = plateUrl(ip?.imageUrl, filename) || undefined;
  return imageUrl || filename ? { imageUrl, filename } : null;
}

/**
 * A new plate for a look, edited from the Cast's original plate on Edit 2511 (Image 1): the same
 * woman, the plate's plain grey base layer, and only what the look changes. UltraReal renders a
 * Cast's first plate only — later plates rendered from words drifted to another face and wavy
 * auburn hair (face distance to the original 0.86, 4 seeds); edited from the original on 2511
 * 0.05–0.11, and "a high ponytail" still changed the hair (2026-10-14).
 */
export function buildLookPlateEditPrompt(input: {
  /** What this look changes (hair, makeup) — Cast home's Generate plate. */
  lookNote?: string;
  marks?: string;
  man?: boolean;
}): string {
  const they = input.man ? 'man' : 'woman';
  const pronoun = input.man ? 'his' : 'her';
  const lookNote = input.lookNote?.replace(/\s+/g, ' ').trim().slice(0, 300);
  return [
    `Edit Image 1 into a new full-length plate photo of the same ${they}. Keep ${pronoun} face, hair, body, build and skin exactly as in Image 1.`,
    lookNote ? `Change only this for the new look: ${lookNote}.` : null,
    input.marks?.trim() ? `Keep ${pronoun} marks exactly: ${input.marks.trim()}` : null,
    `${input.man ? 'He' : 'She'} stands facing the camera, the whole body from the top of the head to both feet, arms relaxed at the sides, on a plain light-grey studio wall with even soft studio light.`,
    input.man
      ? 'He wears plain light-grey boxer briefs.'
      : 'She wears a plain light-grey sports bra and plain light-grey briefs.',
    'Photorealistic photograph.',
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\.\./g, '.');
}

export function buildLookCastPlatePrompt(input: {
  characterName?: string;
  descriptor?: string;
  /** LoRA / identity trigger phrases that must appear in the positive prompt. */
  loraTriggers?: string[];
  /** Lighting / palette / mood only — must not redefine the person. */
  styleNotes?: string;
  /** @deprecated Prefer styleNotes — vibe often describes tile people and fights Cast. */
  vibePrompt?: string;
  /** What this look changes (hair, makeup) — Cast home's Generate plate. */
  lookNote?: string;
  /** Her marks (cast-marks.ts castMarksPlateLine): the plate carries them into every still. */
  marks?: string;
  /** Picked face / body details as sentences (plateTraitDetails), right after the opening line. */
  details?: string;
}): string {
  const name = input.characterName?.trim() || 'the Cast lead';
  const details = input.details?.replace(/\s+/g, ' ').trim();
  const appearance = reinforceAppearanceForPlate(
    input.descriptor?.trim() ? sanitizeCharacterAppearanceDescriptor(input.descriptor.trim()) : ''
  );
  const triggers = (input.loraTriggers ?? []).map(entry => entry.trim()).filter(Boolean);
  const styleRaw =
    input.styleNotes?.trim() ||
    (input.vibePrompt?.trim() ? styleNotesForLookPlate({ vibePrompt: input.vibePrompt }) : '');
  const style = stripDemographicCuesFromStyle(styleRaw);
  const lookNote = input.lookNote?.replace(/\s+/g, ' ').trim().slice(0, 300);
  // Lead with photo language — "body plate" / grey seamless alone steers some models into clay CGI.
  // Full length from a distance, facing the camera, on a 3:4 canvas: on a square canvas with
  // "full-body" UltraReal cut at the thighs; this line + 3:4 kept head to feet 3 of 3. Without
  // "facing the camera" and a named, clearly-worn base layer, a second Cast came out from
  // behind, side-on, topless or as a face close-up (0 of 4 usable); with them, clothed and
  // facing 4 of 4, full length 3 of 4 (2026-10-14). On UltraReal that line still gave a back
  // view on 1 of 8 seeds (the user's look 2 twice); "front-view … her face and the front of her
  // body toward the camera" and a studio wall instead of a "backdrop": 0 of 8, same seeds.
  const man =
    /\b(?:man|male|boy|guy)\b/i.test(appearance) && !/\b(?:woman|female|girl)\b/i.test(appearance);
  return [
    `Full-length front-view color photograph of ${name}, a real living person, ${man ? 'his' : 'her'} face and the front of ${man ? 'his' : 'her'} body toward the camera, looking into the lens, taken from a few metres away — the whole body in frame from the top of the head to both feet and the floor under them${details ? `. ${details}` : ':'}`,
    appearance
      ? `SUBJECT (mandatory — exact Cast person; race, ethnicity, and skin tone locked; do not swap race): ${appearance}`
      : 'SUBJECT: distinct consistent face and body matching the Cast lead — do not invent a different race or body type',
    lookNote ? `THIS LOOK (same person, same face and body; only this changes): ${lookNote}` : null,
    // "Clearly visible" freckles pulled the camera in to her face; they are details of a full-length picture.
    input.marks?.trim()
      ? `MARKS (keep exactly, as small details in the full-length picture): ${input.marks.trim()}`
      : null,
    triggers.length > 0 ? `identity triggers: ${triggers.join(', ')}` : null,
    'shot on a DSLR, natural skin with visible pores and subsurface color, real eyes with irises and pupils, real hair strands, lifelike soft shadows',
    style
      ? `STYLE ONLY (lighting / palette / mood — ignore any people or race if still present): ${style}`
      : 'even soft studio beauty light, plain light-grey studio wall',
    'single person facing the camera, head-to-toe in frame, feet visible, arms relaxed at the sides slightly away from the torso',
    man
      ? 'wearing plain light-grey boxer briefs, clearly on — no outerwear, no accessories, no busy patterns'
      : 'wearing a plain light-grey sports bra and plain light-grey briefs, both clearly on — no outerwear, no accessories, no busy patterns',
    'not a 3D model, not clay, not grey sculpt, not a mannequin, not CGI, not a statue, not blank-eyed',
  ]
    .filter(Boolean)
    .join('\n');
}

export function fittingHasSessionPlate(cache: FittingToolCache | null | undefined): boolean {
  return Boolean(cache?.referenceImageFilename?.trim() || cache?.referenceImageUrl?.trim());
}

/** A plate is being made for another Cast: this Cast's Clear leaves it alone (#747). */
function otherCastPlateWaits(
  fitting: { pendingOutfitPlatePromptId?: string; pendingOutfitPlateCharacterId?: string },
  characterId: string
): boolean {
  const owner = fitting.pendingOutfitPlateCharacterId?.trim();
  return Boolean(fitting.pendingOutfitPlatePromptId?.trim() && owner && owner !== characterId);
}

/** Drop the Cast body plate so Look Extract can queue a fresh Outfit plate (keep face lock). */
export function clearCharacterBodyPlate(characterId?: string | null): boolean {
  const id = characterId?.trim();
  if (!id) {
    return false;
  }
  const character = getCharacter(id);
  if (!character) {
    return false;
  }
  const look = activeLook(character);
  const hasBodyPlate = Boolean(look.reference || character.reference);
  if (!hasBodyPlate) {
    const previous = loadToolSettings('fitting', DEFAULT_FITTING_TOOL_CACHE);
    const keepOtherPending = otherCastPlateWaits(previous, character.id);
    if (
      !fittingHasSessionPlate(previous) &&
      (keepOtherPending || !previous.pendingOutfitPlatePromptId?.trim())
    ) {
      return false;
    }
    saveToolSettings('fitting', {
      ...previous,
      referenceImageUrl: undefined,
      referenceImageFilename: undefined,
      referenceOriginalUrl: undefined,
      referenceOriginalFilename: undefined,
      referenceIsolated: false,
      ...(keepOtherPending
        ? {}
        : {
            pendingOutfitPlatePromptId: undefined,
            pendingOutfitPlateCharacterId: undefined,
            pendingOutfitPlateLookId: undefined,
          }),
      suppressAutoPlateSeed: true,
    });
    return true;
  }
  const looks = (character.looks ?? [look]).map(entry =>
    entry.id === look.id ? { ...entry, reference: undefined } : entry
  );
  upsertCharacter({
    ...character,
    reference: undefined,
    looks,
    activeLookId: look.id,
    updatedAt: Date.now(),
  });

  const previous = loadToolSettings('fitting', DEFAULT_FITTING_TOOL_CACHE);
  const keepOtherPending = otherCastPlateWaits(previous, character.id);
  saveToolSettings('fitting', {
    ...previous,
    referenceImageUrl: undefined,
    referenceImageFilename: undefined,
    referenceOriginalUrl: undefined,
    referenceOriginalFilename: undefined,
    referenceIsolated: false,
    ...(keepOtherPending
      ? {}
      : {
          pendingOutfitPlatePromptId: undefined,
          pendingOutfitPlateCharacterId: undefined,
          pendingOutfitPlateLookId: undefined,
        }),
    suppressAutoPlateSeed: true,
  });
  return true;
}

/**
 * User-facing Cast home clear — remove whatever shows as the look plate
 * (body reference and face IP on every look, plus Outfit session plate).
 */
export function clearCharacterLookPlate(characterId?: string | null): boolean {
  const id = characterId?.trim();
  if (!id) {
    return false;
  }
  const character = getCharacter(id);
  if (!character) {
    return false;
  }
  const look = activeLook(character);
  const hasReference = Boolean(
    look.reference || character.reference || (character.looks ?? []).some(entry => entry.reference)
  );
  const hasFace = Boolean(
    look.ipAdapter?.imageFilename?.trim() ||
    look.ipAdapter?.imageUrl?.trim() ||
    look.ipAdapter?.comfyUrl?.trim() ||
    character.ipAdapter?.imageFilename?.trim() ||
    character.ipAdapter?.imageUrl?.trim() ||
    character.ipAdapter?.comfyUrl?.trim() ||
    (character.looks ?? []).some(
      entry =>
        entry.ipAdapter?.imageFilename?.trim() ||
        entry.ipAdapter?.imageUrl?.trim() ||
        entry.ipAdapter?.comfyUrl?.trim()
    )
  );
  const previous = loadToolSettings('fitting', DEFAULT_FITTING_TOOL_CACHE);
  const keepOtherPending = otherCastPlateWaits(previous, character.id);
  const hasFitting =
    fittingHasSessionPlate(previous) ||
    (!keepOtherPending && Boolean(previous.pendingOutfitPlatePromptId?.trim()));

  if (!hasReference && !hasFace && !hasFitting) {
    return false;
  }

  // Clear every look — active-only left secondary looks showing the old face as the plate.
  const looks = (character.looks ?? [look]).map(entry => ({
    ...entry,
    reference: undefined,
    ipAdapter: undefined,
  }));
  upsertCharacter({
    ...character,
    reference: undefined,
    ipAdapter: undefined,
    looks,
    activeLookId: look.id,
    updatedAt: Date.now(),
  });

  saveToolSettings('fitting', {
    ...previous,
    referenceImageUrl: undefined,
    referenceImageFilename: undefined,
    referenceOriginalUrl: undefined,
    referenceOriginalFilename: undefined,
    referenceIsolated: false,
    ...(keepOtherPending
      ? {}
      : {
          pendingOutfitPlatePromptId: undefined,
          pendingOutfitPlateCharacterId: undefined,
          pendingOutfitPlateLookId: undefined,
        }),
    suppressAutoPlateSeed: true,
  });
  return true;
}

function resolveTileImageUrl(source: { imageUrl?: string; filename?: string }): string | undefined {
  const direct = source.imageUrl?.trim();
  if (direct) {
    return direct;
  }
  const filename = source.filename?.trim();
  if (!filename) {
    return undefined;
  }
  const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
  return (
    collectIsolateSourceUrls({
      filename,
      comfyUrl,
    }).find(url => url.includes('/api/comfyui/view?')) ||
    collectIsolateSourceUrls({ filename, comfyUrl })[0]
  );
}

/** Write Outfit session plate + Cast character reference so Fitting auto-picks it up. */
export function assignOutfitPlateToCastAndFitting(input: {
  characterId: string;
  imageUrl: string;
  filename?: string;
  isolated?: boolean;
  /**
   * Cast gallery/upload replace — also refresh the face lock so a stale IP
   * Adapter thumbnail cannot keep showing as the look plate.
   */
  syncFace?: boolean;
  /**
   * False when the plate belongs to a Cast who is no longer active.
   * Their record updates; the Outfit session plate stays with the current Cast.
   */
  syncFitting?: boolean;
  /** Add the picture as another plate (a new look, made active) instead of replacing this one. */
  newLook?: { id?: string; name?: string };
  /** Replace this look's plate (default: the active look's). Another look stays inactive. */
  lookId?: string;
}): CharacterRecord | null {
  const characterId = input.characterId.trim();
  const imageUrl = input.imageUrl.trim();
  const filename = input.filename?.trim() || undefined;
  if (!characterId || !imageUrl) {
    return null;
  }
  const character = getCharacter(characterId);
  if (!character) {
    return null;
  }
  const reference: NonNullable<CharacterRecord['reference']> = {
    originalUrl: imageUrl,
    originalFilename: filename,
    isolatedUrl: imageUrl,
    isolatedFilename: filename,
    isolated: input.isolated === true,
    isolateSubject: true,
  };
  const active = activeLook(character);
  const target = input.lookId?.trim()
    ? (character.looks ?? []).find(entry => entry.id === input.lookId?.trim())
    : undefined;
  if (target && target.id !== active.id && !input.newLook) {
    // A plate for a look that is not the active one: that look changes, nothing else does.
    const targetFace = target.ipAdapter;
    const faceKept = Boolean(targetFace?.imageFilename?.trim() || targetFace?.imageUrl?.trim());
    upsertCharacter({
      ...character,
      looks: (character.looks ?? []).map(entry =>
        entry.id === target.id
          ? {
              ...entry,
              reference,
              ipAdapter: faceKept ? targetFace : { imageFilename: filename, imageUrl },
            }
          : entry
      ),
      updatedAt: Date.now(),
    });
    const fitting = loadToolSettings('fitting', DEFAULT_FITTING_TOOL_CACHE);
    saveToolSettings('fitting', {
      ...fitting,
      pendingOutfitPlatePromptId: undefined,
      pendingOutfitPlateCharacterId: undefined,
      pendingOutfitPlateLookId: undefined,
    });
    return getCharacter(characterId) ?? null;
  }
  const look = active;
  // Outfit body-only attach keeps an existing face lock. Cast gallery/upload
  // replaces face so the new still is identity end-to-end.
  const existingFace = look.ipAdapter ?? character.ipAdapter;
  const hasFace = Boolean(
    existingFace?.imageFilename?.trim() ||
    existingFace?.imageUrl?.trim() ||
    existingFace?.comfyUrl?.trim()
  );
  const plateAsFace = filename
    ? {
        imageFilename: filename,
        imageUrl,
      }
    : {
        imageUrl,
      };
  if (input.newLook) {
    // A new plate is a new person-picture end to end: its own face, never the other plate's.
    upsertCharacter(
      withNewPlateLook(character, {
        id: input.newLook.id,
        name: input.newLook.name,
        reference,
        ipAdapter: plateAsFace,
      })
    );
  } else {
    const ipAdapter = input.syncFace === true || !hasFace ? plateAsFace : existingFace;
    const looks = (character.looks ?? [look]).map(entry =>
      entry.id === look.id ? { ...entry, reference, ipAdapter } : entry
    );
    upsertCharacter({
      ...character,
      reference,
      ipAdapter,
      looks,
      activeLookId: look.id,
      updatedAt: Date.now(),
    });
  }

  const previous = loadToolSettings('fitting', DEFAULT_FITTING_TOOL_CACHE);
  if (input.syncFitting === false) {
    saveToolSettings('fitting', {
      ...previous,
      pendingOutfitPlatePromptId: undefined,
      pendingOutfitPlateCharacterId: undefined,
      pendingOutfitPlateLookId: undefined,
    });
    return getCharacter(characterId) ?? null;
  }
  saveToolSettings('fitting', {
    ...previous,
    isolateSubject: true,
    referenceIsolated: input.isolated === true,
    referenceImageUrl: imageUrl,
    referenceImageFilename: filename,
    referenceOriginalUrl: imageUrl,
    referenceOriginalFilename: filename,
    // Cancel in-flight Look→Outfit extract so a late still cannot clobber this plate.
    pendingOutfitPlatePromptId: undefined,
    pendingOutfitPlateCharacterId: undefined,
    pendingOutfitPlateLookId: undefined,
    suppressAutoPlateSeed: false,
  });

  return getCharacter(characterId) ?? null;
}

export function setPendingOutfitPlatePromptId(
  promptId: string | undefined,
  characterId?: string,
  lookId?: string
): void {
  const previous = loadToolSettings('fitting', DEFAULT_FITTING_TOOL_CACHE);
  const id = promptId?.trim() || undefined;
  // Only the same plate keeps the Cast it was noted for; a new one doesn't inherit it.
  const owner = id
    ? characterId?.trim() ||
      (previous.pendingOutfitPlatePromptId === id
        ? previous.pendingOutfitPlateCharacterId
        : undefined)
    : undefined;
  const look = id ? lookId?.trim() || undefined : undefined;
  if (
    previous.pendingOutfitPlatePromptId === id &&
    previous.pendingOutfitPlateCharacterId === owner &&
    previous.pendingOutfitPlateLookId === look
  ) {
    return;
  }
  const prevId = previous.pendingOutfitPlatePromptId?.trim();
  const prevOwner = previous.pendingOutfitPlateCharacterId?.trim();
  const prevLook = previous.pendingOutfitPlateLookId?.trim();
  if (id && prevId && prevId !== id && (prevOwner !== owner || prevLook !== look)) {
    const prevName = (prevOwner && getCharacter(prevOwner)?.name?.trim()) || 'another Cast';
    pushSystemTrayMessage({
      text: `A look plate for ${prevName} is still rendering — it stays in the Gallery and can be set from there.`,
      tone: 'warning',
      href: '/gallery',
      ttlMs: 12_000,
      always: true,
    });
  }
  saveToolSettings('fitting', {
    ...previous,
    pendingOutfitPlatePromptId: id,
    pendingOutfitPlateCharacterId: owner,
    pendingOutfitPlateLookId: look,
  });
}

export function findCompletedOutfitPlateStill(promptId: string): {
  imageUrl: string;
  filename?: string;
} | null {
  const id = promptId.trim();
  if (!id) {
    return null;
  }
  const entry = loadComfyGallery().find(item => item.promptId === id);
  if (!entry || entry.status !== 'completed') {
    return null;
  }
  const imageUrl = galleryEntryPrimaryViewUrl(entry)?.trim();
  if (!imageUrl) {
    return null;
  }
  const download = galleryEntryDownloadUrls(entry);
  const index = entry.images.findIndex((_image, i) => download.url[i] === imageUrl);
  const filename =
    (index >= 0 ? download.filename[index] : download.filename[0])?.trim() ||
    entry.images[0]?.filename?.trim() ||
    undefined;
  return { imageUrl, filename };
}

/**
 * After Look extract/handoff: reuse Cast/session plate, promote a Moodboard tile,
 * or queue a full-body Cast plate still so Outfit / Day are not blocked.
 *
 * Pass `forceReplace: true` from Extract look so an existing Outfit plate is cleared
 * and a new full-body minimal-clothing still is queued (moodboard tiles stay vibe refs).
 * Handoffs keep the default ensure path (reuse plate or stamp a subject tile).
 */
export async function ensureOutfitPlateAfterLook(input: {
  characterId?: string;
  tiles: MoodboardTile[];
  vibePrompt?: string;
  /** Prefer structured Look pack notes over raw vision vibe for style. */
  lookPack?: LookPack | null;
  /** Extract look — replace any existing Outfit / Cast plate. */
  forceReplace?: boolean;
  /**
   * Cast home's Generate plate: always render a new plate for `lookId`, and keep the current one
   * until the new one lands (a failed render leaves the look as it was).
   */
  replaceWhenReady?: boolean;
  /** The look the plate is for (default: the active look). */
  lookId?: string;
  /** What this look changes (hair, makeup), added to the plate prompt. */
  lookNote?: string;
  /** The engine the plate renders on (default: the queue's model). */
  queueModel?: SendComfyUiOptions['queueModel'];
  /**
   * Edit the new plate from the Cast's original plate (castOriginalPlate) on an edit model
   * (`queueModel`, Edit 2511) instead of rendering it from words.
   */
  fromOriginal?: { imageUrl?: string; filename?: string } | null;
  sendComfyUi: (
    prompt: string,
    sport?: null,
    historyId?: undefined,
    options?: Pick<
      SendComfyUiOptions,
      | 'characterId'
      | 'lookId'
      | 'identityLock'
      | 'identityLockStrength'
      | 'identityKind'
      | 'inputImageFilename'
      | 'inputImageUrl'
      | 'queueHints'
      | 'explicitNegative'
      | 'queueParamsBase'
      | 'queueModel'
      | 'resolutionOrientation'
      | 'preserveInputAspect'
    >
  ) => Promise<string | undefined>;
}): Promise<OutfitPlateEnsureResult> {
  const characterId = input.characterId?.trim();
  if (!characterId) {
    return 'skipped';
  }
  const character = getCharacter(characterId);
  if (!character) {
    return 'skipped';
  }

  // Snapshot Cast appearance BEFORE clear (face is re-read from fresh after sync).
  const appearance = resolveCharacterAppearanceForPlate(character);

  let fitting = loadToolSettings('fitting', DEFAULT_FITTING_TOOL_CACHE);
  const forceReplace = input.forceReplace === true;

  if (forceReplace) {
    clearCharacterBodyPlate(characterId);
    fitting = {
      ...fitting,
      isolateSubject: true,
      referenceIsolated: false,
      referenceImageUrl: undefined,
      referenceImageFilename: undefined,
      referenceOriginalUrl: undefined,
      referenceOriginalFilename: undefined,
      pendingOutfitPlatePromptId: undefined,
      pendingOutfitPlateCharacterId: undefined,
      pendingOutfitPlateLookId: undefined,
      // Block Fitting auto-seed from a stale Cast plate until the queued still attaches.
      suppressAutoPlateSeed: true,
    };
    saveToolSettings('fitting', fitting);
  }

  const replaceWhenReady = input.replaceWhenReady === true;
  const forceNewPlate = forceReplace || replaceWhenReady || fitting.suppressAutoPlateSeed === true;

  // Session plate already set — skip unless the user cleared it / Extract force-replace.
  if (
    !forceNewPlate &&
    fittingHasSessionPlate(fitting) &&
    !fitting.pendingOutfitPlatePromptId?.trim()
  ) {
    return 'skipped';
  }

  if (!forceNewPlate) {
    let castPlate;
    try {
      castPlate = resolveFittingPlateFromCharacter(character);
    } catch {
      castPlate = null;
    }
    if (castPlate?.imageUrl?.trim() || castPlate?.filename?.trim()) {
      if (!fittingHasSessionPlate(fitting)) {
        const imageUrl =
          castPlate.imageUrl?.trim() || resolveTileImageUrl({ filename: castPlate.filename }) || '';
        if (imageUrl) {
          assignOutfitPlateToCastAndFitting({
            characterId,
            imageUrl,
            filename: castPlate.filename,
            isolated: castPlate.isolated,
          });
          return 'ready';
        }
      }
      return 'skipped';
    }
  }

  // Handoff / ensure: a Capture subject tile can seed Outfit immediately.
  // Extract (forceReplace) skips this — mood tiles are often clothed style refs;
  // queue a dedicated full-body minimal-clothing plate instead.
  if (!forceReplace && !replaceWhenReady) {
    const source = pickMoodboardPlateSource(input.tiles);
    if (source) {
      const imageUrl = resolveTileImageUrl(source);
      if (imageUrl) {
        assignOutfitPlateToCastAndFitting({
          characterId,
          imageUrl,
          filename: source.filename,
        });
        return 'ready';
      }
    }
  }

  // Re-read character after clear — face should still be on the look when present.
  const fresh = getCharacter(characterId) ?? character;
  // Fresh sync clears any prior Cast's session face before this plate job.
  syncSharedIdentityToCast(fresh);
  const shared = loadSettingsCache().shared;

  // Subject + clothing only — Look vibe must not redefine the person.
  const prompt = buildLookCastPlatePrompt({
    characterName: appearance.name || fresh.name,
    descriptor: appearance.appearance || undefined,
    loraTriggers: appearance.loraTriggers,
    lookNote: input.lookNote,
    marks: castMarksPlateLine(fresh.marks),
    details: plateTraitDetails(fresh.traits),
  });
  const lookId = input.lookId?.trim() || fresh.activeLookId || shared.activeLookId;
  const explicitNegative = buildLookCastPlateNegative(
    appearance.appearance,
    castMarksPlateLine(fresh.marks)
  );
  const strength = shared.ipAdapterStrength ?? 0.75;
  const original = input.fromOriginal;
  if (original?.imageUrl || original?.filename) {
    const man =
      /\b(?:man|male|boy|guy)\b/i.test(appearance.appearance) &&
      !/\b(?:woman|female|girl)\b/i.test(appearance.appearance);
    try {
      const promptId = await input.sendComfyUi(
        buildLookPlateEditPrompt({
          lookNote: input.lookNote,
          marks: castMarksPlateLine(fresh.marks),
          man,
        }),
        null,
        undefined,
        {
          characterId,
          lookId,
          identityLock: false,
          queueHints: '',
          ...(original.imageUrl
            ? { inputImageUrl: original.imageUrl }
            : { inputImageFilename: original.filename }),
          ...(input.queueModel ? { queueModel: input.queueModel } : {}),
          // The plate canvas (3:4 portrait), snapped to an edit-safe size; a square original is
          // padded into it whole.
          resolutionOrientation: 'portrait-34',
          preserveInputAspect: true,
        }
      );
      const id = typeof promptId === 'string' ? promptId.trim() : '';
      if (!id) return 'failed';
      setPendingOutfitPlatePromptId(id, characterId, input.lookId?.trim() || undefined);
      return 'queued';
    } catch {
      return 'failed';
    }
  }
  try {
    const faceQueueParams = castFaceQueueParamsBase(fresh, strength);
    const promptId = await input.sendComfyUi(prompt, null, undefined, {
      characterId,
      lookId,
      identityLock: false,
      queueHints: '',
      explicitNegative,
      ...(input.queueModel ? { queueModel: input.queueModel } : {}),
      // A plate is a standing figure: 3:4 portrait, not the square default (it cropped her).
      resolutionOrientation: 'portrait-34',
      // Pin this Cast's face when it has one; otherwise Fresh sync already cleared
      // shared IP so a previous character cannot race-swap the plate.
      ...(faceQueueParams ? { queueParamsBase: faceQueueParams } : {}),
    });
    const id = typeof promptId === 'string' ? promptId.trim() : '';
    if (!id) {
      return 'failed';
    }
    setPendingOutfitPlatePromptId(id, characterId, input.lookId?.trim() || undefined);
    return 'queued';
  } catch {
    return 'failed';
  }
}

export type ApplyCastLookPlateInput = {
  characterId: string;
  file?: File | null;
  imageUrl?: string;
  filename?: string;
  /** The address `file` was read from (default: what it is known by, file-source.ts): the server ties the plate to it. */
  sourceUrl?: string;
  /** Default true — isolate on white like Outfit. */
  isolate?: boolean;
  /** With `isolate: false`: the image is already a white cutout (an edit of an isolated plate). */
  alreadyIsolated?: boolean;
  model?: string;
  /** Add the picture as another plate of the Cast (a new look) rather than replace this one. */
  newPlate?: { name?: string };
  /** Replace this look's plate (default: the active look's); another look stays inactive. */
  lookId?: string;
};

/**
 * Upload / gallery still → Cast look plate (+ Outfit session mirror).
 * Used from character home for replace.
 *
 * Gallery picks must work without Comfy — durable URL + identity persist are
 * enough; Comfy upload / isolate are best-effort for Outfit queue filenames.
 */
export async function applyCastLookPlateFromSource(
  input: ApplyCastLookPlateInput
): Promise<{ character: CharacterRecord; imageUrl: string; filename?: string; isolated: boolean }> {
  const characterId = input.characterId.trim();
  if (!characterId) {
    throw new Error('Pick a Cast character first.');
  }
  const target = getCharacter(characterId);
  if (!target) {
    throw new Error('That Cast character is not on this device.');
  }
  // Each plate keeps its own file. A record with no saved looks yet keeps the Cast-wide name
  // (its one look's id is not stable until saved).
  const newLookId = input.newPlate ? createLookId() : undefined;
  const otherLookId =
    !newLookId && input.lookId?.trim() && input.lookId.trim() !== activeLook(target).id
      ? target.looks?.find(look => look.id === input.lookId?.trim())?.id
      : undefined;
  const plateLookId =
    newLookId ?? otherLookId ?? (target.looks?.length ? activeLook(target).id : undefined);
  const file = input.file ?? null;
  const imageUrl = input.imageUrl?.trim() || '';
  if (!file && !imageUrl && !input.filename?.trim()) {
    throw new Error('Choose a photo or a gallery still first.');
  }
  const shouldIsolate = input.isolate !== false;
  const originalName = input.filename?.trim() || file?.name || `cast-plate-${Date.now()}.png`;
  const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
  const incomingDurable = imageUrl && !imageUrl.startsWith('blob:') ? imageUrl : '';

  // Where the picture was really read from (a fallback, maybe): the server ties each copy to it.
  let sourceUrl = input.sourceUrl?.trim() || (file ? (sourcesOf(file)[0] ?? '') : imageUrl);
  const sourceFile =
    file ??
    (await (async () => {
      const blob = await loadImageBlobFromUrls(
        collectIsolateSourceUrls({
          imageUrl,
          filename: originalName,
          comfyUrl,
        }),
        url => {
          sourceUrl = url;
        }
      );
      return new File([blob], originalName, {
        type: blob.type || 'image/png',
        lastModified: Date.now(),
      });
    })());

  // Its own name in ComfyUI: another photo called the same would overwrite it, and the dressed
  // plates (keyed by the Cast plate's filename) would start from the old one (upload-name.ts).
  const uploadName = stampedUploadName(originalName);
  const uploadFile = new File([sourceFile], uploadName, {
    type: sourceFile.type || 'image/png',
    lastModified: Date.now(),
  });

  // Best-effort Comfy input upload — never block saving the Cast plate on it. Only a refusal
  // because of the picture itself stops here: the Cast keeps the plate it has.
  let comfyFilename: string | undefined;
  try {
    const originalUploaded = await resolveQueueInputImage({
      file: uploadFile,
      filename: uploadName,
      sourceUrl,
      model: input.model,
    });
    comfyFilename = originalUploaded?.filename?.trim() || undefined;
  } catch (error) {
    if (error instanceof UploadSourceRefused) throw error;
    comfyFilename = undefined;
  }

  const originalViewUrl = comfyFilename
    ? (collectIsolateSourceUrls({
        filename: comfyFilename,
        comfyUrl,
      }).find(url => url.includes('/api/comfyui/view?')) ?? '')
    : '';
  const originalUrl = incomingDurable || originalViewUrl || imageUrl;

  let queueFilename = comfyFilename || uploadName;
  let queueUrl = originalUrl || incomingDurable;
  let isolated = false;

  const persistPlate = (file: Blob, filename: string) => {
    const mediaId = castPlateMediaId(characterId, plateLookId);
    if (!mediaId) {
      return Promise.resolve(null);
    }
    return persistOwnedPlateImage({ mediaId, file, filename, madeFrom: sourceUrl });
  };

  if (!shouldIsolate) {
    const durable = await persistPlate(sourceFile, queueFilename);
    queueUrl = durable || originalUrl || incomingDurable;
    isolated = input.alreadyIsolated === true;
  } else {
    try {
      const cutout = await isolateSubjectOnWhite(sourceFile, uploadName);
      let cutoutFilename = cutout.name;
      try {
        const cutoutUploaded = await resolveQueueInputImage({
          file: cutout,
          filename: cutout.name,
          sourceUrl,
          model: input.model,
        });
        cutoutFilename = cutoutUploaded?.filename?.trim() || cutout.name;
      } catch (error) {
        if (error instanceof UploadSourceRefused) throw error;
        // Keep local cutout name when Comfy is down.
      }
      const cutoutDurable = await persistPlate(cutout, cutoutFilename);
      queueFilename = cutoutFilename;
      queueUrl = cutoutDurable || incomingDurable || originalUrl;
      if (!queueUrl) {
        // Last resort — blob URL only lives for this session.
        queueUrl = URL.createObjectURL(cutout);
      }
      isolated = true;
    } catch (error) {
      if (error instanceof UploadSourceRefused) throw error;
      const durable = await persistPlate(sourceFile, queueFilename);
      queueUrl = durable || originalUrl || incomingDurable;
      isolated = false;
    }
  }

  if (!queueUrl?.trim()) {
    throw new Error('Could not resolve a plate image URL.');
  }

  const previousPlate = resolveFittingPlateFromCharacter(getCharacter(characterId));
  const character = assignOutfitPlateToCastAndFitting({
    characterId,
    imageUrl: queueUrl,
    filename: queueFilename,
    isolated,
    syncFace: true,
    ...(newLookId ? { newLook: { id: newLookId, name: input.newPlate?.name } } : {}),
    ...(otherLookId ? { lookId: otherLookId } : {}),
  });
  if (!character) {
    throw new Error('Could not save the plate to Cast.');
  }
  // Outfit's session plate was written above; Story's follows when it showed the old plate.
  followCastPlateInSessions(characterId, previousPlate, character, { fitting: false });
  return { character, imageUrl: queueUrl, filename: queueFilename, isolated };
}

/** Attach a completed Look→Outfit plate still when Fitting mounts or gallery updates. */
export function tryAttachPendingOutfitPlate(characterId?: string): boolean {
  const fitting = loadToolSettings('fitting', DEFAULT_FITTING_TOOL_CACHE);
  const pendingId = fitting.pendingOutfitPlatePromptId?.trim();
  if (!pendingId) {
    return false;
  }
  const still = findCompletedOutfitPlateStill(pendingId);
  if (!still) {
    return false;
  }
  const entry = loadComfyGallery().find(item => item.promptId === pendingId);
  const activeId = characterId?.trim() || '';
  // Never guess the active Cast when pending has no owner; use the Gallery entry's own Cast (#747).
  const owner = fitting.pendingOutfitPlateCharacterId?.trim() || entry?.characterId?.trim() || '';
  const clearPending = () =>
    saveToolSettings('fitting', {
      ...fitting,
      pendingOutfitPlatePromptId: undefined,
      pendingOutfitPlateCharacterId: undefined,
      pendingOutfitPlateLookId: undefined,
    });
  if (!owner && !activeId) {
    // Outfit without a Cast: the plate is the page's own, so try-on can go on.
    saveToolSettings('fitting', {
      ...fitting,
      isolateSubject: true,
      referenceIsolated: false,
      referenceImageUrl: still.imageUrl,
      referenceImageFilename: still.filename,
      referenceOriginalUrl: still.imageUrl,
      referenceOriginalFilename: still.filename,
      pendingOutfitPlatePromptId: undefined,
      pendingOutfitPlateCharacterId: undefined,
      pendingOutfitPlateLookId: undefined,
      suppressAutoPlateSeed: false,
    });
    return true;
  }
  if (!owner) {
    clearPending();
    pushSystemTrayMessage({
      text: 'A finished look plate has no Cast recorded — it stayed in the Gallery and can be set from there.',
      tone: 'warning',
      href: '/gallery',
      ttlMs: 12_000,
      always: true,
    });
    return false;
  }
  if (!getCharacter(owner)) {
    if (isCharacterRemoved(owner)) {
      clearPending();
      pushSystemTrayMessage({
        text: 'A finished look plate belonged to a removed Cast — it stayed in the Gallery.',
        tone: 'warning',
        href: '/gallery',
        ttlMs: 12_000,
        always: true,
      });
    }
    // Cast hasn't arrived in this browser yet: keep pending waiting.
    return false;
  }
  const syncFitting = !activeId || owner === activeId;
  assignOutfitPlateToCastAndFitting({
    characterId: owner,
    imageUrl: still.imageUrl,
    filename: still.filename,
    syncFitting,
    lookId: fitting.pendingOutfitPlateLookId,
  });
  // False when the still belonged to another Cast — their record is updated,
  // and the Outfit session must not adopt that plate.
  return syncFitting;
}

export { COMFYUI_GALLERY_UPDATED_EVENT };

export {
  castFaceQueueParamsBase,
  resolveCastFaceForPlate,
  syncSharedIdentityToCast,
  withCastFaceQueueParams,
  withCastIdentityQueueFields,
} from '@/lib/character/identity';
