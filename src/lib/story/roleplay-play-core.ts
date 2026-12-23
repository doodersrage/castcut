import { getCharacter, type CharacterRecord } from '../character/os';
import { castCharacterDraft, type CastCharacterDraft } from '../cast/character-profile';
import { storyPeople, storyPeopleLine } from './cast-lines';
import { avoidedTokensRequestBody } from '../prompt/avoided-tokens';
import { getCachedClothingLabel } from '../wardrobe/clothing-catalog-client';
import { ISOLATE_QUEUE_BLOCKED_MESSAGE } from '../edit/isolate-subject';
import { sharedLlmRequestBody } from '../llm/request-options';
import { resolveAdultNudePlateQueueModel, resolveDayStillModel } from '../queue/tool-model';
import { poseProfileForModel } from '../pose/pose-model-profile';
import type { ComfyImageModel } from '../comfy-models/client';
import {
  normalizeAvoidedRoleplayNames,
  resolveRoleplayLockedCharacterName,
  type RoleplayBio,
  type RoleplayContentId,
  type RoleplayScene,
  type RoleplayStoryBeat,
  type RoleplayTone,
  roleplayStoryFactsFor,
  type RoleplayStoryFacts,
} from './roleplay';
import type { SharedToolSettings } from '../settings/cache';
import type { EnrichedToolGenerateResult } from '../specialized/types';
import { buildFittingGarmentReferenceExtras } from '../wardrobe/garment-thumbs';

export type RoleplayApiPayload = EnrichedToolGenerateResult & {
  /** A roll's built-in cards where the LLM's should be: how many, and why (no silent fallbacks). */
  fallback?: { cards: number; of: number; reason: string };
  error?: string;
  bio?: RoleplayBio;
  scenes?: RoleplayScene[];
  provider?: 'llm' | 'template';
};

/**
 * A bible request for the same Cast lead: the lead keeps their name (as Rewrite bible on Cast
 * does), everything else is written anew. A name already locked on the request stays.
 */
export function roleplayBioRequestForLead(
  body: Record<string, unknown>,
  leadName: string | null | undefined
): Record<string, unknown> {
  const name = resolveRoleplayLockedCharacterName(leadName);
  if (!name || body.characterName) {
    return body;
  }
  return { ...body, characterName: name, avoidCharacterNames: [] };
}

/**
 * Ask the scene writer for a still prompt. One call for every place a scene's still is written —
 * picking a card, typing your own scene, and writing an edited scene again — so they cannot
 * drift apart on what counts as a failed write.
 */
export async function requestRoleplayStillPrompt(
  body: Record<string, unknown>
): Promise<RoleplayApiPayload> {
  const response = await fetch('/api/roleplay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await response.json()) as RoleplayApiPayload;
  if (!response.ok || !data.prompt?.trim()) {
    throw new Error(data.error ?? 'Could not write a still.');
  }
  return data;
}

export type RoleplayQueueStillOptions = {
  inputImageFilename?: string;
  inputImageUrl?: string;
  /**
   * Sparse extras: slot 0 empty so plate stays Image 1;
   * slot 1 = garment packshot; slot 2 = crude pose stick figure.
   */
  inputImageUrls?: Array<string | undefined>;
  inputImageFilenames?: string[];
  /** Same mannequin as Image 3 when Settings has a ControlNet model mapped. */
  controlImageFilename?: string;
  controlImageUrl?: string;
  queueParamsBase?: import('../comfyui/config').WorkflowParamValues;
  identityLock: true;
  identityLockStrength?: number;
  identityKind?: SharedToolSettings['identityKind'];
  /** Match Day stills: strong Qwen edit so Image 3 pose can beat the standing Cast plate. */
  queueTool?: 'image-prompt';
  turboEditStrength?: 'strong';
  /** Adult nude + Rapid AIO → Edit NSFW (required for bare-skin NSFW stills). */
  queueModel?: string;
};

/** What the writer reads from the Cast lead to decide he / she. */
export type RoleplayLeadCast = {
  descriptor?: string;
  traits?: { sex?: string };
  /** Their people (cast-relationships.ts) — the writer is told who they are. */
  relationships?: CharacterRecord['relationships'];
  /** Cast → Bible → Character, and How they talk's manner: the scenes writer reads them. */
  characterProfile?: CharacterRecord['characterProfile'];
  speech?: CharacterRecord['speech'];
};

/** The lead's Sex trait (when picked) and descriptor for a /api/roleplay body. */
export function roleplayLeadFields(lead: RoleplayLeadCast | null | undefined): {
  leadSex?: 'woman' | 'man' | 'nonbinary';
  leadDescriptor?: string;
  leadPeople?: string;
} {
  const sex = lead?.traits?.sex;
  const descriptor = lead?.descriptor?.trim();
  const people = storyPeopleLine(
    storyPeople(lead, castId => getCharacter(castId)),
    sex === 'man'
  );
  return {
    ...(sex === 'woman' || sex === 'man' || sex === 'nonbinary' ? { leadSex: sex } : {}),
    ...(descriptor ? { leadDescriptor: descriptor } : {}),
    ...(people ? { leadPeople: people } : {}),
  };
}

/**
 * The lead's Character for a scenes request: the parts the bio doesn't hold. No sample lines:
 * they are Suggest a line's only (writer test, 2026-12-15: copied word for word).
 */
function leadCharacterField(lead: RoleplayLeadCast | null | undefined): {
  leadCharacter?: CastCharacterDraft;
} {
  if (!lead) return {};
  const {
    personality: _bio,
    sampleLines: _lines,
    ...rest
  } = castCharacterDraft({
    characterProfile: lead.characterProfile,
    speech: lead.speech,
  });
  void _bio;
  void _lines;
  return Object.keys(rest).length ? { leadCharacter: rest } : {};
}

export function buildRoleplayRequestBody(input: {
  action: 'bio' | 'scenes' | 'prompt';
  situation?: RoleplayScene;
  shared: SharedToolSettings;
  personaId: string;
  customPersona?: string;
  characterName?: string;
  extraHints?: string;
  setting?: string;
  tone: RoleplayTone;
  content: RoleplayContentId;
  allowGore?: boolean;
  hasReferenceImage: boolean;
  isolatedSubject: boolean;
  bio?: RoleplayBio;
  story?: RoleplayStoryBeat[];
  rejectedScenes?: RoleplayScene[];
  /** Catalog kit label or id for wardrobe cues. */
  wardrobeLabel?: string;
  /** Vision / manual description of a BYO clothing packshot. */
  garmentDescription?: string;
  /** True when Image 2 will carry a packshot / BYO garment. */
  hasGarmentReference?: boolean;
  /** Adult Solo/Duo/Mixed mix for rolled scenes. */
  intimateMix?: import('../day/planner').DayIntimateMix | string | null;
  /** The active Cast lead (its Sex trait and descriptor decide he / she over the bible's look). */
  lead?: RoleplayLeadCast | null;
  /** The story's facts section; sent only while it was written through the story's last scene. */
  storyFacts?: RoleplayStoryFacts;
}): Record<string, unknown> {
  const nameLock = resolveRoleplayLockedCharacterName(input.characterName);
  const writingBio = input.action === 'bio';
  return {
    action: input.action,
    model: input.shared.model,
    detail: input.shared.detail,
    personaId: input.personaId,
    customPersona: input.customPersona,
    characterName: nameLock,
    avoidCharacterNames:
      writingBio && !nameLock ? normalizeAvoidedRoleplayNames([input.bio?.name]) : [],
    extraHints: input.extraHints,
    setting: input.setting,
    lockedLocation: input.shared.lockedLocation,
    isolatedSubject: input.isolatedSubject,
    tone: input.tone,
    content: input.content,
    allowGore: input.allowGore === true,
    hasReferenceImage: input.hasReferenceImage,
    wardrobeLabel: input.wardrobeLabel?.trim() || undefined,
    garmentDescription: input.garmentDescription?.trim() || undefined,
    hasGarmentReference: input.hasGarmentReference === true,
    intimateMix: input.intimateMix ?? undefined,
    ...roleplayLeadFields(input.lead),
    // The lead's Character (Cast item 1): for the four next scenes only — not the still's
    // prompt, not the facts sheet. Capped again by the route.
    ...(input.action === 'scenes' ? leadCharacterField(input.lead) : {}),
    bio: writingBio ? undefined : input.bio,
    story: writingBio ? [] : input.story,
    rejectedScenes: input.action === 'scenes' ? input.rejectedScenes : undefined,
    storyFacts:
      input.action === 'scenes'
        ? roleplayStoryFactsFor(input.storyFacts, input.story) || undefined
        : undefined,
    situation: input.situation,
    ...avoidedTokensRequestBody(),
    ...sharedLlmRequestBody(input.shared),
  };
}

/** Resolve kit / BYO fields for Story LLM cues and queue Image 2. */
export function resolveRoleplayWardrobeFields(input: {
  wardrobeId?: string | null;
  lockedWardrobeId?: string | null;
  wardrobeLabel?: string | null;
  customGarmentUrl?: string | null;
  customGarmentFilename?: string | null;
  customGarmentDescription?: string | null;
}): {
  wardrobeId?: string;
  wardrobeLabel?: string;
  garmentDescription?: string;
  hasGarmentReference: boolean;
  garmentFilename?: string;
  garmentUrl?: string;
} {
  const wardrobeId = input.wardrobeId?.trim() || input.lockedWardrobeId?.trim() || undefined;
  const extras = buildFittingGarmentReferenceExtras({
    wardrobeId,
    customGarmentUrl: input.customGarmentUrl,
    customGarmentFilename: input.customGarmentFilename,
  });
  const label =
    input.wardrobeLabel?.trim() ||
    (wardrobeId ? getCachedClothingLabel(wardrobeId) || wardrobeId : undefined);
  return {
    ...(wardrobeId ? { wardrobeId } : {}),
    ...(label ? { wardrobeLabel: label } : {}),
    ...(input.customGarmentDescription?.trim()
      ? { garmentDescription: input.customGarmentDescription.trim() }
      : {}),
    hasGarmentReference: Boolean(extras),
    ...(extras?.inputImageFilenames?.[1] ? { garmentFilename: extras.inputImageFilenames[1] } : {}),
    ...(extras?.inputImageUrls?.[1] ? { garmentUrl: extras.inputImageUrls[1] } : {}),
  };
}

/**
 * The engine an explicit/raunchy Story still renders on when the picked model hands adult or
 * penetration beats off (Edit 2511 → Rapid AIO NSFW, non-Noct Qwen 2.1 penetration duos → Rapid
 * AIO NSFW, Fibo 2.0 clothed-only → Rapid AIO NSFW). Undefined keeps the user's picked model.
 */
export function resolveStoryAdultQueueModel(
  model: string | null | undefined,
  options: {
    adult: boolean;
    omitGarment: boolean;
    penetrationDuo: boolean;
    /** Non-adult solo custom pose off the plate (Edit 2511 → Noct-Q / Turbo). */
    customPoseOffPlate?: boolean;
    /** Optional live ComfyUI inventory predicate; defaults to assuming the target is installed. */
    installed?: (modelId: string) => boolean;
  }
): ComfyImageModel | undefined {
  const picked = model?.trim() || '';
  if (!picked) {
    return undefined;
  }
  const installed = options.installed ?? (() => true);
  const profile = poseProfileForModel(picked);
  if (!options.adult) {
    if (options.customPoseOffPlate && profile.customPoseEngines?.length) {
      return resolveDayStillModel(picked, {
        adultNude: false,
        customPoseOffPlate: true,
        installed,
      });
    }
    return undefined;
  }
  const explicitHandOff = options.omitGarment || options.penetrationDuo;
  if (explicitHandOff && profile.clothedOnly) {
    return resolveAdultNudePlateQueueModel(picked, {
      adultNude: true,
      ...(options.installed ? { installed: options.installed } : {}),
    });
  }
  const canHandOff =
    (options.penetrationDuo && Boolean(profile.penetrationEngine)) ||
    (explicitHandOff && Boolean(profile.adultEngine));
  if (canHandOff) {
    return resolveDayStillModel(picked, {
      adultNude: explicitHandOff,
      penetrationDuo: options.penetrationDuo,
      installed,
    });
  }
  return options.omitGarment
    ? resolveAdultNudePlateQueueModel(picked, { adultNude: true, installed })
    : undefined;
}

export function buildRoleplayQueueStillOptions(input: {
  photoMode: boolean;
  isolateSubject: boolean;
  referenceIsolated: boolean;
  filename?: string;
  imageUrl?: string;
  identityLockStrength?: SharedToolSettings['ipAdapterStrength'];
  identityKind?: SharedToolSettings['identityKind'];
  /** Clothing packshot / BYO as Image 2. */
  garmentFilename?: string | null;
  garmentUrl?: string | null;
  wardrobeId?: string | null;
  customGarmentUrl?: string | null;
  customGarmentFilename?: string | null;
  /** Crude stick-figure pose guide as Image 3. */
  poseGuideFilename?: string | null;
  poseGuideUrl?: string | null;
  /** Style the guide was drawn in — only OpenPose guides may go through ControlNet. */
  poseGuideStyle?: import('../pose/guide-prompt').PoseGuideStylePreference | null;
  /** Drop Image 2 clothing packshot (intimate nude/sex beats). */
  omitGarment?: boolean;
  /** Adult story rating — gates adultEngine / penetrationEngine / clothedOnly hand-offs. */
  adult?: boolean;
  /** Two-person penetration beat (hands off on 2.1 / Edit 2511 / Fibo 2.0). */
  penetrationDuo?: boolean;
  /** Non-adult solo custom pose off the plate (Edit 2511 → Noct-Q / Turbo). */
  customPoseOffPlate?: boolean;
  /** Active Comfy model — gates ControlNet attach when a CN weight is mapped. */
  model?: string | null;
  /** FLUX.2 Klein: head crop of the Cast as the last reference (see klein-face-reference.ts). */
  faceReferenceFilename?: string | null;
}): RoleplayQueueStillOptions | undefined {
  if (!input.photoMode) {
    return undefined;
  }
  if (input.isolateSubject && input.referenceIsolated !== true) {
    throw new Error(ISOLATE_QUEUE_BLOCKED_MESSAGE);
  }
  const filename = input.filename?.trim() || '';
  const imageUrl = input.imageUrl?.trim() || '';
  if (!filename && !imageUrl) {
    return undefined;
  }
  const wardrobe = input.omitGarment
    ? {
        garmentFilename: undefined as string | undefined,
        garmentUrl: undefined as string | undefined,
      }
    : resolveRoleplayWardrobeFields({
        wardrobeId: input.wardrobeId,
        customGarmentUrl: input.customGarmentUrl,
        customGarmentFilename: input.customGarmentFilename,
      });
  // Explicit garmentFilename/Url win when callers already resolved extras (unless omitted).
  const garmentFilename = input.omitGarment
    ? ''
    : input.garmentFilename?.trim() || wardrobe.garmentFilename || '';
  const garmentUrl = input.omitGarment ? '' : input.garmentUrl?.trim() || wardrobe.garmentUrl || '';
  const poseGuideFilename = input.poseGuideFilename?.trim() || '';
  const poseGuideUrl = input.poseGuideUrl?.trim() || '';
  const hasGarment = Boolean(garmentFilename || garmentUrl);
  const hasPoseGuide = Boolean(poseGuideFilename || poseGuideUrl);
  const extraUrls: Array<string | undefined> = [undefined];
  const extraFilenames: string[] = [''];
  if (hasGarment || hasPoseGuide) {
    extraUrls[1] = hasGarment ? garmentUrl || undefined : undefined;
    extraFilenames[1] = hasGarment ? garmentFilename : '';
  }
  if (hasPoseGuide) {
    extraUrls[2] = poseGuideUrl || undefined;
    extraFilenames[2] = poseGuideFilename;
  }
  const faceReferenceFilename = input.faceReferenceFilename?.trim() || '';
  if (faceReferenceFilename) {
    extraUrls[1] = extraUrls[1] ?? undefined;
    extraFilenames[1] = extraFilenames[1] ?? '';
    extraUrls[2] = extraUrls[2] ?? undefined;
    extraFilenames[2] = extraFilenames[2] ?? '';
    extraUrls[3] = undefined;
    extraFilenames[3] = faceReferenceFilename;
  }
  const hasExtras =
    extraUrls.some((url, index) => index > 0 && Boolean(url)) ||
    extraFilenames.some((name, index) => index > 0 && Boolean(name.trim()));
  const adultNudeQueueModel = resolveStoryAdultQueueModel(input.model, {
    adult: input.adult ?? Boolean(input.omitGarment),
    omitGarment: Boolean(input.omitGarment),
    penetrationDuo: Boolean(input.penetrationDuo),
    customPoseOffPlate: Boolean(input.customPoseOffPlate),
  });
  return {
    inputImageFilename: filename || undefined,
    inputImageUrl: imageUrl || undefined,
    ...(hasExtras
      ? {
          ...(extraUrls.some(url => Boolean(url)) ? { inputImageUrls: extraUrls } : {}),
          ...(extraFilenames.some(name => Boolean(name.trim()))
            ? { inputImageFilenames: extraFilenames }
            : {}),
        }
      : {}),
    identityLock: true,
    identityLockStrength: input.identityLockStrength,
    identityKind: input.identityKind,
    // Soft roleplay denoise (~0.65) keeps Image 1 standing pose; Day uses image-prompt + strong.
    queueTool: 'image-prompt',
    turboEditStrength: 'strong',
    ...(adultNudeQueueModel ? { queueModel: adultNudeQueueModel } : {}),
  };
}

export async function postRoleplayJson(body: unknown): Promise<{
  ok: boolean;
  data: RoleplayApiPayload;
}> {
  const response = await fetch('/api/roleplay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await response.json()) as RoleplayApiPayload;
  return { ok: response.ok, data };
}
