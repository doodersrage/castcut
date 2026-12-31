'use client';

import { UploadSourceRefused } from '@/lib/comfyui/image-upload';
import {
  noteStillWrittenHere,
  releaseInterruptedStoryWrites,
  stillWriteEnded,
  storyBeatKey,
} from '@/hooks/roleplay/story-beat-edit';
import { withStoryPlaceLead } from '@/lib/story/place-lead';
import { storyTwoPeopleLine, stripStoryTwoPeopleLine } from '@/lib/story/two-people';
import {
  storyClothedCoupleFits,
  storyCompanionRating,
  storyPoseForcePeople,
  storyPoseMapFailedLine,
} from '@/lib/story/scene-people';

import { composedPoseForScene } from '@/lib/pose/compose';
import { queuedDayStillPrompt } from '@/lib/day/still-prompt';
import {
  repairStillPrompt,
  stillPromptCheckRecord,
  stillPromptIssuesLine,
  type StillPromptCheck,
} from '@/lib/still/prompt-audit';
import { storyLeadIsMan, storyPromptForManLead } from '@/lib/story/lead-gender';
import { poseProfileForModel } from '@/lib/pose/pose-model-profile';
import {
  beatOwnsFootwear,
  footwearIsBarefoot,
  footwearPromptLine,
  normalizeFootwear,
} from '@/lib/wardrobe/footwear';
import {
  DRESS_PLATE_SHOE_PASS_STATUS,
  dayDressPlateStatus,
  DRESS_PLATE_OUTFIT_LINE,
  storyDressPlateApplies,
  storyDressPlatePrompt,
  stripOutfitLeadLines,
} from '@/lib/day/dress-plate';
import { setDressPlateActivity } from '@/lib/day/dress-plate-status';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { checkStillReferences } from '@/lib/checks/reference-check-client';
import { getCachedClothingLabel, humanizeClothingId } from '@/lib/wardrobe/clothing-catalog-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { applyCharacterRecord, castLoraSessionIds, getCharacter } from '@/lib/character/os';
import { storyCastLines, storyFamilyRomance, storyPeople } from '@/lib/story/cast-lines';
import { upsertCharacterFromRoleplaySession } from '@/lib/play/cast';
import {
  activeStoryCastId,
  assertStorySend,
  mayStorySend,
  sayStoryNotSent,
  sayStoryNotUpdated,
  StoryNotSentError,
  type StorySend,
} from '@/lib/story/late-send';
import { withoutUnsentStillTake } from '@/lib/story/roleplay-gallery-takes';
import { saveListedSceneResult, type SceneResult } from '@/lib/story/roleplay-library';
import { anotherStoryStored, sayIfSceneGone } from '@/hooks/roleplay/story-page-left';
import {
  buildRoleplayQueueStillOptions,
  resolveStoryAdultQueueModel,
  type RoleplayApiPayload,
} from '@/lib/story/roleplay-play-core';
import {
  buildStoryClothedDuoRecipe,
  buildStoryRapidDuoRecipe,
  buildStoryRapidSoloRecipe,
  dayWalkingDuoSkipsPoseGuide,
  rapidAdultSkipsPoseGuide,
} from '@/lib/play/rapid-duo-recipe';
import { buildKleinSpoonRecipe, kleinSpoonRecipeApplies } from '@/lib/play/klein-duo-recipe';
import { storyOnePersonGuideStopsDuo, storyRecipeModel } from '@/lib/story/story-recipe-model';
import { customPoseOffPlate } from '@/lib/pose/custom-pose-engine';
import {
  loadSettingsCache,
  saveSharedSettings,
  type SharedToolSettings,
} from '@/lib/settings/cache';
import { type RoleplayToolCache } from '@/lib/play/settings';
import {
  beginRoleplayStillRetryPatch,
  canRetryRoleplayStill,
  patchRoleplayStoryBeat,
  roleplayStillQueueResultPatch,
  roleplayStillTakes,
  storyBeatOmitsGarmentPackshot,
  storyIdentityLockStrengthForBeat,
  storyIntimateSnofsStrengthOverrides,
  storyLastOutfitPhrase,
  storyStillPromptSource,
  storyStillRetryQueueParamsBase,
  roleplayStillBrief,
  withRoleplayPoseGuidePrompt,
  withStoryEverydayWardrobe,
  withStoryOutfitImageClothes,
  withStoryImpliedNudityCoverage,
  isRoleplayAdultContent,
  type RoleplayBio,
  type RoleplayContentId,
  type RoleplayStoryBeat,
  roleplayStoryFactsFor,
} from '@/lib/story/roleplay';
import type { RoleplayBeatOutput } from '@/lib/story/roleplay-film';
import { withStoryAdultAges } from '@/lib/story/adult-ages';
import { adultCheckNeeded } from '@/lib/adult/adult-check-needed';
import type { CharacterAgeBand } from '@/lib/character/appearance';
import { roleplaySceneWritePlan, storyHasBeat } from '@/lib/story/roleplay-story-write';
import { rememberDraftFields } from '@/lib/app/remember-draft-fields';
import { dispatchWebhook } from '@/lib/settings/webhook-settings';
import { saySentNotAdded } from '@/lib/story/scene-take-notices';
import { SCENE_FULL, sceneFull } from '@/lib/story/scene-takes';
import { snapshotRoleplaySession, withCastFieldsOfNow } from '@/lib/story/roleplay-library';
import { syncSharedIdentityToCast, withCastFaceQueueParams } from '@/lib/look/outfit-plate';
import {
  loadWardrobeGarmentThumbManifest,
  resolveWardrobeGarmentThumbQueueUrl,
} from '@/lib/wardrobe/garment-thumbs';
import {
  buildStoryPoseGuide,
  isPenetrationLayout,
  parseIntimateLayout,
  photoPoseForStill,
} from '@/lib/day/pose-guide';
import { customPoseFirstLine, customPoseWords } from '@/lib/pose/describe';
import { groundSitRedoFor } from '@/lib/pose/ground-sit-redo';
import {
  KLEIN_MALE_PARTNER_GARMENTS,
  mergeAvoidedPoseLayouts,
  modelPlainPostureBase,
} from '@/lib/pose/guide-prompt';
import {
  KLEIN_FACE_REFERENCE_LINE,
  shouldAppendKleinFaceReference,
} from '@/lib/engine/klein-face-reference';
import {
  applySeatedOralFallback,
  mergePickedPose,
  pickedStillCamera,
  storyPoseSceneText,
} from '@/lib/day/slot-pose';
import { cameraChoiceLine } from '@/lib/pose/camera-shot';
import { cuePoseLayouts, poseLayoutFromKey, weakPoseLayouts } from '@/lib/play/metrics';
import { notePoseTakeQueued } from '@/lib/pose/outcome-stats';
import {
  ALWAYS_CUED_DUO_LAYOUTS,
  poseLayoutCueLine,
  poseLimbFixNudge,
  promptGivesHandsAJob,
  poseLookLine,
  postureCueLine,
} from '@/lib/pose/coaching';
import { DEFAULT_MIN_POSE_MATCH, POSE_MISMATCH_NUDGE } from '@/lib/pose/score';
import { probeImageUrlDimensions } from '@/lib/storage/browser-image-dimensions';
import { loadPoseLibrary } from '@/lib/pose/library';
import { isOpenPoseStyle } from '@/lib/pose/guide-prompt';
import { describePoseLeadPosition } from '@/lib/pose/guide-openpose';
import type { StoryPoseGuideExpect } from '@/lib/story/roleplay-pose-check';
import type { PoseGuideStylePreference } from '@/lib/pose/guide-prompt';
import { loadPoseGuideStylePreference } from '@/lib/engine/render-realism-settings';
import { poseGuideFailureReason } from '@/lib/pose/guide-status';
import { collectIsolateSourceUrls } from '@/lib/edit/isolate-subject';
import { resolveQueueInputImage } from '@/lib/queue/input-image';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import { resolveStoryNudeFaceFilename } from '@/lib/story/nude-face';
import { PLAY_FACE_CROP_CANVAS } from '@/lib/plate/render-size';
import type { usePromptResultActions } from '@/hooks/usePromptResultActions';
import type { MutableRefObject } from 'react';
import { useLatestRef } from '@/hooks/useLatestRef';
import { loadLocations } from '@/lib/location/records';

/** The pose guide's forcePeople option, when Story's words settle the headcount. */
const withForcedPeople = (people: 1 | 2 | undefined) => (people ? { forcePeople: people } : {});

/** The Cast face pin must not be the underwear plate on a nude beat either. */
/** No face crop: the scene goes on without it. Its picture refused: the step stops and says so. */
function faceOrStop(error: unknown): null {
  if (error instanceof UploadSourceRefused) throw error;
  return null;
}

function nudeFaceIdentityParams(nudeFace: string | null): Record<string, unknown> {
  return nudeFace ? { ipAdapterImageFilename: nudeFace, ipAdapterImageFilenames: [nudeFace] } : {};
}

const TOOL_ID = 'roleplay';

/** Whether the story's lead reads as a man (Cast record first, then the bible's look). */
export function leadIsMan(): boolean {
  const cache = loadSettingsCache();
  const castId = cache.shared.activeCharacterId?.trim();
  const cast = castId ? getCharacter(castId) : null;
  return storyLeadIsMan({
    look: cache.tools.roleplay?.bio?.look,
    descriptor: cast?.descriptor,
    hints: cast?.hints,
    traits: cast?.traits,
  });
}

/** The story lead's age for the adult age sentence: the Cast's picked age, else its look. */
function storyLeadAge(): { leadAgeBand?: CharacterAgeBand; leadDescriptor?: string } {
  const cache = loadSettingsCache();
  const castId = cache.shared.activeCharacterId?.trim();
  const cast = castId ? getCharacter(castId) : null;
  return {
    leadAgeBand: cast?.traits?.ageBand,
    leadDescriptor: cast?.descriptor || cache.tools.roleplay?.bio?.look || undefined,
  };
}

/**
 * Text contradictions in a still's prompt (still-prompt-audit): what can be repaired without
 * guessing is repaired, the rest raises a notice. Never a block — returns the prompt to queue
 * and the record the beat card shows (undefined when the prompt was clean). On an adult-rated
 * story the adult safeguards go on last (story-adult-ages.ts): everyone's age, no youth words.
 */
function checkedStoryPrompt(
  prompt: string,
  label: string | undefined,
  people?: number,
  manLead = false,
  adult?: { content: RoleplayContentId; strong?: boolean },
  /** Which extra images go with it (clothing = 2, pose map = 3); omitted for a text-only check. */
  images?: { second: boolean; third: boolean }
): { prompt: string; promptCheck: StillPromptCheck | undefined } {
  const voiced = manLead ? storyPromptForManLead(prompt) : prompt;
  // No clothing image: the queue moves the pose map into the second slot, so "Image 3" pointed
  // at a picture that was not there (101 of the user's Story stills, 2026-10-08) — as Day does.
  const numbered = images ? queuedDayStillPrompt(voiced, images).prompt : voiced;
  const repaired = repairStillPrompt(numbered, {
    people: people || undefined,
    ...(images ? { imageCount: 1 + Number(images.second) + Number(images.third) } : {}),
  });
  const checked = adult
    ? {
        ...repaired,
        prompt: withStoryAdultAges(repaired.prompt, {
          content: adult.content,
          manLead,
          people,
          strong: adult.strong,
          ...storyLeadAge(),
        }),
      }
    : repaired;
  if (checked.remaining.length > 0) {
    console.warn('Story prompt check:', label, checked.remaining, checked.prompt);
    pushSystemTrayMessage({
      text: stillPromptIssuesLine(checked.remaining, label),
      tone: 'warning',
      ttlMs: 20_000,
    });
  }
  return { prompt: checked.prompt, promptCheck: stillPromptCheckRecord(checked) };
}

/** The extra images a Story still queues with: clothing in the second slot, pose map in the third. */
function storyStillImages(
  stillOpts:
    | { inputImageFilenames?: (string | undefined)[]; inputImageUrls?: (string | undefined)[] }
    | null
    | undefined
): { second: boolean; third: boolean } | undefined {
  if (!stillOpts) return undefined;
  const has = (index: number) =>
    Boolean(
      stillOpts.inputImageFilenames?.[index]?.trim() || stillOpts.inputImageUrls?.[index]?.trim()
    );
  return { second: has(1), third: has(2) };
}

/** What the Story still prompt needs to know about the Image 3 guide that was drawn. */
type StoryPoseGuidePromptMeta = {
  style: PoseGuideStylePreference;
  headcount: number;
  leadPosition: string | null;
  camera: 'overhead' | 'side' | 'low' | null;
};

type PromptActions = ReturnType<typeof usePromptResultActions>;

export type UseRoleplayBeatQueueOptions = {
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  toolSettings: RoleplayToolCache;
  updateToolSettings: (partial: Partial<RoleplayToolCache>) => void;
  shared: SharedToolSettings;
  actions: PromptActions;
  playAs: import('@/lib/story/roleplay').RoleplayPlayAs;
  referenceImageUrl: string;
  isolateSubject: boolean;
  referenceImageFilename: string;
  autoQueue: boolean;
  beatOutput: RoleplayBeatOutput;
  /** Resolved Story rating — only adult ratings get sex pose layouts, locks and recipes. */
  content: RoleplayContentId;
  setError: (message: string | null) => void;
};

export function useRoleplayBeatQueueCore(options: UseRoleplayBeatQueueOptions) {
  const {
    storyRef,
    toolSettings,
    updateToolSettings,
    shared,
    actions,
    playAs,
    referenceImageUrl,
    isolateSubject,
    referenceImageFilename,
    autoQueue,
    beatOutput,
    content,
    setError,
  } = options;
  // Read when a still or clip is queued, not listed as deps: the queue callbacks drive effects
  // (the adult gate, clip auto-queue) that must not re-run because the Cast changed.
  const castRef = useLatestRef({
    activeCharacterId: shared.activeCharacterId,
    setting: toolSettings.setting,
    leadName: toolSettings.bio?.name,
  });
  const sharedRef = useLatestRef(shared);
  // Clean / PG-13 / Suggestive: "leans against a brick wall" must not become a wall-sex duo.
  const adult = isRoleplayAdultContent(content);
  // Clean and PG-13 only: a forced companion, the group line and the two-people line.
  const companions = storyCompanionRating(content);
  // Suggestive and the adult ratings: photo stills wait for the adult-appearance gate.
  const hasOutfitImage = Boolean(
    toolSettings.wardrobeId ||
    shared.lockedWardrobeId ||
    toolSettings.customGarmentImageFilename ||
    toolSettings.customGarmentImageUrl
  );
  /** Clean-rated still with no outfit image: name everyday clothes when the writer named none. */
  // A scene left "Writing still…" by a page that closed mid-write is released when this page first
  // sees it, so Retry can write it again (story-beat-edit: releaseInterruptedStoryWrites). A link
  // brings its story after the one that was open before.
  const [openedAt] = useState(() => Date.now());
  const seenScenesRef = useRef(new Set<string>());
  useEffect(() => {
    const seen = seenScenesRef.current;
    const fresh = storyRef.current.filter(beat => !seen.has(storyBeatKey(beat)));
    for (const beat of fresh) seen.add(storyBeatKey(beat));
    const released = releaseInterruptedStoryWrites(fresh, openedAt);
    if (released) {
      const story = storyRef.current.map(beat => released[fresh.indexOf(beat)] ?? beat);
      storyRef.current = story;
      updateToolSettings({ story });
    }
  }, [openedAt, storyRef, toolSettings.story, updateToolSettings]);

  const storyFactsText = roleplayStoryFactsFor(toolSettings.storyFacts, toolSettings.story);
  const dressForRating = useCallback(
    (prompt: string, headcount?: number) => {
      if (adult) return prompt;
      // A beat that names no place: lead it with the story's place, not the plate's white wall.
      const placed = withStoryPlaceLead(prompt, storyFactsText);
      return hasOutfitImage
        ? withStoryOutfitImageClothes(placed)
        : // Suggestive may be implied nudity (a sheet, a towel, an arm across her chest).
          (content === 'suggestive' && withStoryImpliedNudityCoverage(placed, headcount)) ||
            withStoryEverydayWardrobe(placed, headcount);
    },
    [adult, content, hasOutfitImage, storyFactsText]
  );

  const stampRoleplayCharacter = useCallback(
    (send: StorySend, cache?: Partial<RoleplayToolCache>) => {
      assertStorySend(send);
      const session = snapshotRoleplaySession({
        ...toolSettings,
        ...cache,
        story: cache?.story ?? storyRef.current,
        bio: cache?.bio ?? toolSettings.bio,
      });
      if (!session) {
        return undefined;
      }
      const character = upsertCharacterFromRoleplaySession(withCastFieldsOfNow(session));
      if (character) {
        saveSharedSettings({
          ...loadSettingsCache().shared,
          ...applyCharacterRecord(character),
        });
        send.cast = character.id;
      }
      return character;
    },
    [storyRef, toolSettings]
  );

  const roleplayCharacterQueueFields = useCallback(
    (
      send: StorySend,
      cache?: Partial<RoleplayToolCache>,
      queueParamsBase?: Record<string, unknown>,
      options?: { beat?: RoleplayStoryBeat; hasPoseGuide?: boolean }
    ) => {
      const character = stampRoleplayCharacter(send, cache);
      const identityStrength = storyIdentityLockStrengthForBeat(shared.ipAdapterStrength ?? 0.75, {
        beat: options?.beat,
        hasPoseGuide: options?.hasPoseGuide,
        adult,
      });
      if (!character) {
        return queueParamsBase ? { queueParamsBase } : {};
      }
      // 2.0: pin Cast face + LoRAs on Story stills/clips so identity survives session drift.
      syncSharedIdentityToCast(character);
      const merged = withCastFaceQueueParams(queueParamsBase, character, identityStrength);
      const castLoras = castLoraSessionIds(character);
      const snofsOverrides = storyIntimateSnofsStrengthOverrides({
        beat: options?.beat,
        hasPoseGuide: options?.hasPoseGuide,
        sessionActiveLoraIds: castLoras ?? shared.sessionActiveLoraIds,
        adult,
      });
      return {
        characterId: character.id,
        lookId: character.activeLookId,
        ...(merged ? { queueParamsBase: merged } : {}),
        ...(castLoras ? { sessionActiveLoraIds: castLoras } : {}),
        ...(snofsOverrides ? { sessionLoraStrengthOverrides: snofsOverrides } : {}),
      };
    },
    [adult, shared.ipAdapterStrength, shared.sessionActiveLoraIds, stampRoleplayCharacter]
  );

  /**
   * Face-only Image 1, as Day Intimate/Raunchy do: nude beats (garment dropped), and clean-rated
   * stills with no outfit image — the Cast plate is underwear, and Rapid kept it on a PG-13 hug
   * however the prompt dressed her (live 2026-09-27; the face crop dressed both seeds).
   */
  const resolveNudeFaceForBeat = useCallback(
    async (send: StorySend, beat: RoleplayStoryBeat): Promise<string | null> => {
      const needsFaceOnly = adult ? storyBeatOmitsGarmentPackshot(beat, adult) : !hasOutfitImage;
      if (playAs !== 'photo' || !needsFaceOnly) {
        return null;
      }
      return resolveStoryNudeFaceFilename({
        character: stampRoleplayCharacter(send),
        referenceFilename: referenceImageFilename,
        referenceUrl: referenceImageUrl,
        model: shared.model,
        comfyUrl: loadComfyUiSettings().apiUrl?.trim() || undefined,
      }).catch(faceOrStop);
    },
    [
      adult,
      hasOutfitImage,
      playAs,
      referenceImageFilename,
      referenceImageUrl,
      shared.model,
      stampRoleplayCharacter,
    ]
  );

  /**
   * FLUX.2 Klein: when Image 1 is the full plate, the same head crop rides along as the last
   * reference (see klein-face-reference.ts). Null when Image 1 already is the face crop.
   */
  const resolveKleinFaceReferenceForBeat = useCallback(
    async (
      send: StorySend,
      nudeFace: string | null,
      headcount?: number
    ): Promise<string | null> => {
      if (
        playAs !== 'photo' ||
        !shouldAppendKleinFaceReference({
          model: shared.model,
          imageOneIsFaceCrop: Boolean(nudeFace),
          headcount,
        })
      ) {
        return null;
      }
      return resolveStoryNudeFaceFilename({
        character: stampRoleplayCharacter(send),
        referenceFilename: referenceImageFilename,
        referenceUrl: referenceImageUrl,
        model: shared.model,
        comfyUrl: loadComfyUiSettings().apiUrl?.trim() || undefined,
      }).catch(faceOrStop);
    },
    [playAs, referenceImageFilename, referenceImageUrl, shared.model, stampRoleplayCharacter]
  );

  /**
   * Rapid AIO duo sex beats: a compact placement recipe instead of the long Story prompt —
   * the locks buried the pose (see rapid-duo-recipe.ts). Null keeps the normal prompt.
   */
  const storyRapidDuoRecipeFor = useCallback(
    (
      beat: RoleplayStoryBeat,
      stillOpts: ReturnType<typeof buildRoleplayQueueStillOptions>,
      extra?: string,
      clothed?: { people?: number; fromDressedPlate: boolean; scene: string },
      /** The pose map's layout (its pose key), so the recipe places the bodies the map draws. */
      guideLayout?: string | null
    ) => {
      const hasGarmentImage = Boolean(
        stillOpts?.inputImageFilenames?.[1]?.trim() || stillOpts?.inputImageUrls?.[1]
      );
      const hasPoseGuide = Boolean(
        stillOpts?.inputImageFilenames?.[2]?.trim() || stillOpts?.inputImageUrls?.[2]
      );
      // Only the setting the person entered may override the scene's own furniture — never stillBrief.
      const setting = castRef.current.setting?.trim() || undefined;
      const descriptor =
        getCharacter(castRef.current.activeCharacterId?.trim() || '')?.descriptor?.trim() ||
        undefined;
      if (!adult) {
        const queueModel = stillOpts?.queueModel ?? shared.model;
        // Klein reads the overlapping clothed spoon map as a third person (use compact recipe).
        if (
          kleinSpoonRecipeApplies({
            model: queueModel,
            adultMood: false,
            beat: beat.blurb,
          })
        ) {
          const spoonRecipe = buildKleinSpoonRecipe({
            setting,
            partnerOutfit: KLEIN_MALE_PARTNER_GARMENTS,
          });
          return extra?.trim() ? `${spoonRecipe} ${extra.trim()}` : spoonRecipe;
        }
        // A clothed two-person still on Rapid: the compact couple recipe holds the headcount.
        if (!clothed || !storyClothedCoupleFits({ ...clothed, companions })) {
          return null;
        }
        const recipe = buildStoryClothedDuoRecipe({
          model: storyRecipeModel(shared.model, queueModel),
          title: beat.title,
          blurb: beat.blurb,
          fromDressedPlate: clothed.fromDressedPlate,
          hasGarmentImage,
          hasPoseGuide,
          lead: leadIsMan() ? 'man' : 'woman',
          setting,
          descriptor,
        });
        return recipe && extra?.trim() ? `${recipe} ${extra.trim()}` : recipe;
      }
      const queueModel = stillOpts?.queueModel ?? shared.model;
      const recipeModel = storyRecipeModel(shared.model, queueModel);
      const beatLayout = parseIntimateLayout(beat.blurb);
      const beatHasPartner =
        /\b(?:drags?|pulls?|pins?|pushes?|lifts?|guides?|straddles?|mounts?|rides?)\s+you\b|\byour\s+(?:cock|dick|penis|shaft|balls|ribs|throat|neck|spine|chest|hips|waist|torso|thighs|back|shoulder|ear|lips|body|collarbone|hands?|fingers?|arms?|legs?|face|eyes|mouth)\b|\b(?:eyes|gaze)\s+locked\s+on\s+yours\b/i.test(
          beat.blurb ?? ''
        ) ||
        /\b(?:shadowed\s+figure|unseen\s+(?:guest|figure|stranger)|(?:his|their|the\s+(?:figure|stranger|partner|lover))['’]s\s+(?:hands?|fingers?|arms?|mouth|lips|body|hips|shoulder|chest|thighs))\b/i.test(
          beat.blurb ?? ''
        ) ||
        (!leadIsMan() &&
          /\b(?:drags?|pulls?|pins?|pushes?|lifts?|guides?|straddles?|mounts?|rides?)\s+him\b|\bhis\s+(?:cock|dick|penis|shaft|balls|ribs|throat|neck|spine|chest|hips|waist|torso|thighs|back|shoulder|ear|lips|body|collarbone|hands?|fingers?|arms?|legs?|face|eyes|mouth)\b|\b(?:eyes|gaze)\s+locked\s+on\s+his\b|\bwaits?\s+for\s+him\b/i.test(
            beat.blurb ?? ''
          ));
      // Never send a solo recipe when the drawn pose guide has two skeletons.
      const isSoloBeat =
        clothed?.people !== 2 &&
        (beatLayout === 'solo' ||
          (!beatHasPartner && (toolSettings.intimateMix === 'solo' || guideLayout === 'solo')));
      if (isSoloBeat) {
        const soloRecipe = buildStoryRapidSoloRecipe({
          model: recipeModel,
          title: beat.title,
          blurb: beat.blurb,
          hasGarmentImage,
          hasPoseGuide,
          setting,
          descriptor,
        });
        if (soloRecipe) {
          return extra?.trim() ? `${soloRecipe} ${extra.trim()}` : soloRecipe;
        }
      }
      // Never send a two-person sex recipe when the drawn pose guide only has one skeleton
      // (Qwen-Image 2.1 drops overlapping pose maps anyway).
      if (
        storyOnePersonGuideStopsDuo({
          guidePeople: clothed?.people,
          recipeModel,
          beatHasPartner,
        })
      ) {
        return null;
      }
      const outfit = !hasGarmentImage
        ? storyLastOutfitPhrase([beat], { includeIntimate: true }) ||
          storyLastOutfitPhrase(
            beat.prompt ? [{ ...beat, stillBrief: roleplayStillBrief(beat.prompt) }] : undefined,
            { includeIntimate: true }
          ) ||
          storyLastOutfitPhrase(storyRef.current, { includeIntimate: true }) ||
          undefined
        : undefined;
      const recipe = buildStoryRapidDuoRecipe({
        model: recipeModel,
        title: beat.title,
        blurb: beat.blurb,
        omitGarment: storyBeatOmitsGarmentPackshot(beat),
        hasGarmentImage,
        hasPoseGuide,
        guideLayout,
        lead: leadIsMan() ? 'man' : 'woman',
        setting,
        descriptor,
        outfit,
      });
      return recipe && extra?.trim() ? `${recipe} ${extra.trim()}` : recipe;
    },
    [adult, companions, shared.model, toolSettings.intimateMix]
  );

  // Story's clothed stills start from the full reference plate on every engine, so the dressed
  // plate simply takes its place (as the clothing image it would sit beside the undressed one).
  const dressAsPlate = Boolean(poseProfileForModel(shared.model).dressPlate);

  const queueStillOptions = useCallback(
    (
      poseGuide?: {
        filename?: string;
        imageUrl?: string;
        prompt?: { style?: PoseGuideStylePreference };
      },
      beat?: RoleplayStoryBeat,
      nudeFaceFilename?: string | null,
      kleinFaceFilename?: string | null,
      /** The dressed plate: Image 1 wears the outfit, so no clothing image rides along. */
      dressPlate?: { filename: string; imageUrl?: string } | null
    ) => {
      const omitGarment = storyBeatOmitsGarmentPackshot(beat, adult);
      const penetrationDuo =
        adult &&
        toolSettings.intimateMix !== 'solo' &&
        isPenetrationLayout(parseIntimateLayout(beat?.blurb));
      const customOffPlate =
        !adult &&
        Boolean(beat?.posePhoto?.people.length) &&
        customPoseOffPlate(photoPoseForStill(beat?.posePhoto, 1)) !== null;
      return buildRoleplayQueueStillOptions({
        photoMode: playAs === 'photo',
        isolateSubject,
        referenceIsolated: toolSettings.referenceIsolated === true,
        // Nude beats: face-only Image 1 so the plate's underwear never reaches the reference.
        filename:
          nudeFaceFilename || (dressAsPlate ? dressPlate?.filename : '') || referenceImageFilename,
        imageUrl: nudeFaceFilename
          ? undefined
          : dressAsPlate && dressPlate
            ? dressPlate.imageUrl
            : referenceImageUrl,
        identityLockStrength: storyIdentityLockStrengthForBeat(shared.ipAdapterStrength, {
          beat,
          hasPoseGuide: Boolean(poseGuide?.filename || poseGuide?.imageUrl),
          adult,
        }),
        identityKind: shared.identityKind,
        wardrobeId: dressPlate ? undefined : toolSettings.wardrobeId || shared.lockedWardrobeId,
        customGarmentUrl: dressPlate ? undefined : toolSettings.customGarmentImageUrl,
        // Face-crop engines: the dressed plate rides in the clothing image's place.
        customGarmentFilename: dressPlate
          ? dressAsPlate
            ? undefined
            : dressPlate.filename
          : toolSettings.customGarmentImageFilename,
        poseGuideFilename: poseGuide?.filename,
        poseGuideUrl: poseGuide?.imageUrl,
        poseGuideStyle: poseGuide?.prompt?.style,
        omitGarment,
        adult,
        penetrationDuo,
        customPoseOffPlate: customOffPlate,
        model: shared.model,
        faceReferenceFilename: kleinFaceFilename,
      });
    },
    [
      adult,
      isolateSubject,
      playAs,
      referenceImageFilename,
      referenceImageUrl,
      shared.identityKind,
      shared.ipAdapterStrength,
      shared.lockedWardrobeId,
      shared.model,
      toolSettings.customGarmentImageFilename,
      toolSettings.customGarmentImageUrl,
      toolSettings.intimateMix,
      toolSettings.referenceIsolated,
      dressAsPlate,
      toolSettings.wardrobeId,
    ]
  );

  const leadName = toolSettings.bio?.name;
  /**
   * Dress plate (day-dress-plate.ts): on a clothed photo story with clothing or shoes picked,
   * dress the Cast once and start each still from that plate. Null keeps the per-still outfit
   * image — also when the plate could not be rendered.
   */
  const resolveDressPlateForBeat = useCallback(
    async (beat: RoleplayStoryBeat): Promise<{ filename: string; imageUrl?: string } | null> => {
      const customPicked = Boolean(
        toolSettings.customGarmentImageUrl?.trim() ||
        toolSettings.customGarmentImageFilename?.trim()
      );
      const wardrobeId = (toolSettings.wardrobeId || shared.lockedWardrobeId)?.trim();
      const shoes = normalizeFootwear(toolSettings.footwear);
      const hasShoes = Boolean(shoes) && !footwearIsBarefoot(shoes);
      // A beat about the feet ("heels in one hand", "barefoot on the sand") cannot start from a
      // plate that has the shoes on.
      if (hasShoes && beatOwnsFootwear(beat.blurb)) {
        return null;
      }
      if (
        !storyDressPlateApplies({
          model: shared.model,
          adult,
          photoMode: playAs === 'photo',
          hasPlate: Boolean(referenceImageFilename?.trim() || referenceImageUrl?.trim()),
          clothingPicked: customPicked || Boolean(wardrobeId),
          footwearPicked: hasShoes,
          omitGarment: storyBeatOmitsGarmentPackshot(beat, adult),
        })
      ) {
        return null;
      }
      await loadWardrobeGarmentThumbManifest();
      const packshotUrl = customPicked
        ? undefined
        : resolveWardrobeGarmentThumbQueueUrl(wardrobeId);
      if (!customPicked && !packshotUrl) {
        // Shoes alone on the undressed plate are not an outfit.
        return null;
      }
      try {
        const { ensureDayDressPlate } = await import('@/lib/day/dress-plate-client');
        const { entry } = await ensureDayDressPlate(
          {
            model: shared.model,
            plate: { filename: referenceImageFilename, imageUrl: referenceImageUrl },
            clothing: customPicked
              ? {
                  imageUrl: toolSettings.customGarmentImageUrl?.trim() || undefined,
                  imageFilename: toolSettings.customGarmentImageFilename?.trim() || undefined,
                }
              : { imageUrl: packshotUrl ?? undefined },
            clothingKey: customPicked ? undefined : `kit:${wardrobeId ?? ''}`,
            clothingLabel: customPicked
              ? toolSettings.customGarmentDescription?.trim() || 'the outfit'
              : (wardrobeId &&
                  (getCachedClothingLabel(wardrobeId) ?? humanizeClothingId(wardrobeId))) ||
                'the outfit',
            clothingDescription: customPicked ? toolSettings.customGarmentDescription : undefined,
            footwear: shoes,
            footwearImage: {
              imageUrl: toolSettings.footwearImageUrl,
              imageFilename: toolSettings.footwearImageFilename,
            },
            subject: leadIsMan() ? 'he' : 'she',
            characterName: leadName,
            characterId: shared.activeCharacterId,
            lookId: shared.activeLookId,
          },
          {
            sendComfyUi: actions.sendComfyUi,
            // Shoes picked: the plate's feet are checked and fixed once (footwear-check.ts).
            visionShared: sharedRef.current,
            onShoePass: () => {
              setDressPlateActivity({ text: DRESS_PLATE_SHOE_PASS_STATUS, busy: true });
              pushSystemTrayMessage({ text: DRESS_PLATE_SHOE_PASS_STATUS, tone: 'info' });
            },
            onRender: ({ change }) => {
              const text = dayDressPlateStatus({
                name: leadName,
                clothing: true,
                footwear: hasShoes,
                change,
              });
              setDressPlateActivity({ text, busy: true });
              pushSystemTrayMessage({ text, tone: 'info' });
            },
          }
        );
        setDressPlateActivity({
          text: 'Dressed plate ready — the clothed stills start from it.',
          busy: false,
          key: entry.key,
        });
        return { filename: entry.filename, imageUrl: entry.imageUrl };
      } catch (dressError) {
        setDressPlateActivity({
          text: `Dress plate skipped (${dressError instanceof Error ? dressError.message : 'it did not render'}) — the stills dress her from the clothing image instead.`,
          busy: false,
        });
        return null;
      }
    },
    [
      actions,
      adult,
      playAs,
      referenceImageFilename,
      referenceImageUrl,
      shared.activeCharacterId,
      shared.activeLookId,
      shared.lockedWardrobeId,
      shared.model,
      leadName,
      toolSettings.customGarmentDescription,
      toolSettings.customGarmentImageFilename,
      toolSettings.customGarmentImageUrl,
      toolSettings.footwear,
      toolSettings.footwearImageFilename,
      toolSettings.footwearImageUrl,
      toolSettings.wardrobeId,
      sharedRef,
    ]
  );

  const resolvePoseGuideForBeat = useCallback(
    async (
      beat: RoleplayStoryBeat,
      options?: {
        variant?: number;
        afterPoseMiss?: boolean;
        /** The still's own description, when written (storyPoseSceneText). */
        stillText?: string;
        /** The planned headcount, told before the map is sent: it holds if the upload fails. */
        onPlanned?: (people: number) => void;
      }
    ) => {
      if (playAs !== 'photo') {
        return undefined;
      }
      try {
        const storyIndex = Math.max(
          0,
          storyRef.current.findIndex(entry => entry.id === beat.id && entry.at === beat.at)
        );
        const stylePreference = loadPoseGuideStylePreference(shared.model);
        const openPose = isOpenPoseStyle(stylePreference);
        // Story Image 1 is the reference photo; the still renders at its aspect.
        const referenceUrl =
          referenceImageUrl?.trim() ||
          collectIsolateSourceUrls({
            filename: referenceImageFilename?.trim() || undefined,
            comfyUrl: loadComfyUiSettings().apiUrl?.trim() || undefined,
          })[0];
        const aspect =
          openPose && referenceUrl
            ? await probeImageUrlDimensions(referenceUrl).catch(() => null)
            : null;
        // Checked against what the still is drawn from, not just the card (storyPoseSceneText).
        const poseText = storyPoseSceneText(beat.blurb, options?.stillText ?? beat.stillBrief);
        const playerPosed = Boolean(beat.poseLayout || beat.posePhoto);
        // Resolve the engine that will actually render this beat (Edit 2511 / Qwen 2.1 / Fibo 2.0
        // hand explicit beats off to Rapid AIO NSFW) so skip/fallback rules match the renderer.
        const effectiveModel =
          resolveStoryAdultQueueModel(shared.model, {
            adult,
            omitGarment: storyBeatOmitsGarmentPackshot(beat, adult),
            penetrationDuo:
              adult &&
              toolSettings.intimateMix !== 'solo' &&
              isPenetrationLayout(parseIntimateLayout(poseText)),
          }) ?? shared.model;
        // Rapid AIO's spoon / prone / wall / scissors recipes are worded for no pose map — the
        // map fought those words (Day skips it via rapidAdultSkipsPoseGuide).
        // Non-adult clothed safeguards: Edit 2511 walking hand-in-hand & Klein clothed spoon.
        if (
          !playerPosed &&
          (rapidAdultSkipsPoseGuide({
            model: effectiveModel,
            adultMood: adult,
            beat: poseText,
          }) ||
            (!adult &&
              (dayWalkingDuoSkipsPoseGuide(effectiveModel, poseText) ||
                kleinSpoonRecipeApplies({
                  model: effectiveModel,
                  adultMood: false,
                  beat: poseText,
                }))))
        ) {
          return undefined;
        }
        const storyCamera = pickedStillCamera(beat);
        const writtenPose = mergePickedPose(beat.poseLayout, beat.pose, poseText);
        const oralFallback = playerPosed
          ? { applied: false, guideText: poseText, pose: writtenPose }
          : applySeatedOralFallback({
              adult,
              model: effectiveModel,
              beatText: poseText,
              guideText: poseText,
              pose: writtenPose,
            });
        // A pose that is none of the named layouts, described limb by limb by the writer and
        // composed into a skeleton — drawn exactly, like a pose from a photo.
        const composedPose = composedPoseForScene({
          pose: oralFallback.pose,
          sceneText: oralFallback.guideText,
          playerPosed,
        });
        const poseBuild = await buildStoryPoseGuide({
          title: beat.title,
          blurb: oralFallback.guideText,
          prompt: beat.prompt,
          // A fork's blurb quotes the beat before it ("…the fallout of milk pitcher duel"):
          // those titles are labels, not this still's pose.
          quotedTitles: storyRef.current
            .filter(entry => !(entry.id === beat.id && entry.at === beat.at))
            .map(entry => entry.title),
          storyIndex: storyIndex >= 0 ? storyIndex : 0,
          model: shared.model,
          stylePreference,
          // A pose picked on the beat card wins over the writer's; it's drawn even if Edit has
          // a poor record with it (weak layouts are only routed around when nothing was picked).
          pose: oralFallback.pose,
          variant: (options?.variant ?? 0) + (beat.poseVariant ?? 0),
          ...(beat.poseLayout
            ? {}
            : { avoidLayouts: mergeAvoidedPoseLayouts(weakPoseLayouts(), shared.model) }),
          ...(modelPlainPostureBase(shared.model)
            ? { plainPostureBase: modelPlainPostureBase(shared.model) }
            : {}),
          // A two-figure custom pose is a duo; People → Solo draws its lead only.
          ...(beat.posePhoto
            ? {
                photoPose: photoPoseForStill(
                  beat.posePhoto,
                  adult && toolSettings.intimateMix === 'solo' ? 1 : undefined
                ),
              }
            : composedPose
              ? { photoPose: composedPose }
              : {}),
          // A custom 3D pose's own camera, else the beat's Camera row (pickedStillCamera).
          ...(storyCamera ? { camera: storyCamera.choice } : {}),
          ...(beat.poseLead ? { leadSide: beat.poseLead } : {}),
          ...(beat.poseLook ? { look: beat.poseLook } : {}),
          aspect,
          library: openPose ? loadPoseLibrary() : [],
          allowIntimate: adult,
          // People → Solo on an adult story: one figure, unless the player picked a pose.
          ...withForcedPeople(
            storyPoseForcePeople({
              text: poseText || beat.blurb,
              adult,
              solo: toolSettings.intimateMix === 'solo',
              playerPosed,
              companions,
              cardPeople: oralFallback.pose?.people,
            })
          ),
        });
        options?.onPlanned?.(poseBuild.figureCount);
        const poseFile = poseBuild.file;
        const uploaded = await resolveQueueInputImage({
          tool: 'roleplay',
          file: poseFile,
          filename: poseFile.name,
          model: shared.model,
        });
        const poseGuideFilename = uploaded?.filename?.trim() || undefined;
        if (!poseGuideFilename) {
          console.warn('Story pose guide upload returned no filename — queueing without Image 3.');
          pushSystemTrayMessage({
            text: storyPoseMapFailedLine(beat.title),
            tone: 'warning',
            ttlMs: 20_000,
          });
          return undefined;
        }
        const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
        const poseGuideUrl =
          collectIsolateSourceUrls({
            filename: poseGuideFilename,
            comfyUrl,
          }).find(url => url.includes('/api/comfyui/view?')) || undefined;
        // Spell the pose out in words after a pose miss, and always for layouts Edit has a
        // poor record with (step one before the guide falls back to a plainer pose), for
        // two-person layouts (no extra face in a hug) and for a kneel (Rapid squats otherwise).
        // A custom pose (the player's own, or one composed from the writer's limbs) leads the
        // prompt with its stance in words — the engines pose from the words, not the map.
        const customPose = poseBuild.poseKey.startsWith('photo:')
          ? customPoseWords({
              photo: beat.posePhoto ?? composedPose,
              drawn: {
                keypoints: poseBuild.keypoints,
                aspect: poseBuild.canvas.width / poseBuild.canvas.height,
              },
              sceneText: poseText,
              lead: leadIsMan() ? 'he' : 'she',
            })
          : '';
        const drawnLayout = poseLayoutFromKey(poseBuild.poseKey);
        // Solo kneel fallback can collide with text describing straddling a bed edge, arched back,
        // or heels dug into sheets — skip the upright-kneeling boilerplate so it doesn't contort her.
        const skipSoloKneelCue =
          poseBuild.figureCount === 1 &&
          poseBuild.poseKey.startsWith('kneel:') &&
          /\b(?:straddl\w*|heels?\s+dug|back\s+arched)\b/i.test(poseText);
        const cueLine =
          (drawnLayout &&
          (options?.afterPoseMiss ||
            ALWAYS_CUED_DUO_LAYOUTS.has(drawnLayout) ||
            cuePoseLayouts().has(drawnLayout))
            ? poseLayoutCueLine(drawnLayout, poseBuild.figureCount)
            : '') || (skipSoloKneelCue ? '' : postureCueLine(poseBuild.poseKey));
        return {
          cueLine: [
            cueLine,
            poseLookLine(beat.poseLook, poseBuild.figureCount),
            // The picked camera in words (the guide's own angle line steps aside for it).
            cameraChoiceLine(storyCamera?.choice, {
              who: poseBuild.figureCount > 1 ? 'them' : leadIsMan() ? 'him' : 'her',
            }),
          ]
            .filter(Boolean)
            .join('\n'),
          poseFirstLine: customPose
            ? customPoseFirstLine(customPose, leadIsMan() ? 'he' : 'she')
            : '',
          filename: poseGuideFilename,
          imageUrl: poseGuideUrl,
          prompt: {
            style: poseBuild.stylePreference,
            headcount: poseBuild.figureCount,
            leadPosition: poseBuild.leadPosition
              ? describePoseLeadPosition(poseBuild.leadPosition)
              : null,
            camera: poseBuild.camera,
          } satisfies StoryPoseGuidePromptMeta,
          expect: {
            keypoints: poseBuild.keypoints,
            aspect: poseBuild.canvas.width / poseBuild.canvas.height,
            style: poseBuild.stylePreference,
            poseKey: poseBuild.poseKey,
            ...(cueLine ? { cued: true } : {}),
          },
        };
      } catch (poseError) {
        // Pose guide is best-effort — Story still queues without Image 3 — but a silent drop
        // reads as "posing is broken", so say so in the tray, and why in the console.
        console.warn(
          `Story pose guide could not be attached: ${poseGuideFailureReason(poseError)}`,
          poseError
        );
        pushSystemTrayMessage({
          text: storyPoseMapFailedLine(beat.title),
          tone: 'warning',
          ttlMs: 20_000,
        });
        return undefined;
      }
    },
    [
      adult,
      companions,
      playAs,
      referenceImageFilename,
      referenceImageUrl,
      shared.model,
      storyRef,
      toolSettings.intimateMix,
    ]
  );

  const skipStillForClip = roleplaySceneWritePlan({ beatOutput, autoQueue }).skipStill;

  const leftRef = useRef(false);
  useEffect(() => {
    leftRef.current = false;
    return () => {
      leftRef.current = true;
    };
  }, []);
  /** Another story is open now, here or on another page: this scene isn't in the open draft. */
  const isElsewhere = useCallback(
    (beat: RoleplayStoryBeat) =>
      (leftRef.current || !storyHasBeat(storyRef.current, beat)) &&
      anotherStoryStored(toolSettings.activeSessionId, storyRef.current),
    [storyRef, toolSettings.activeSessionId]
  );

  /**
   * A job's result goes on its scene: `patch` in the open story, or `result` on its own scene in
   * the listed story when another one is open. Whether it did.
   */
  const landResult = useCallback(
    (began: RoleplayStoryBeat, patch: Partial<RoleplayStoryBeat>, result: SceneResult) => {
      if (isElsewhere(began)) {
        const saved = saveListedSceneResult(toolSettings.activeSessionId, began, result);
        if (saved === 'full') saySentNotAdded(began.title.trim(), result.what);
        if (!saved && result.state !== 'waits') sayStoryNotUpdated(began.title.trim());
        return Boolean(saved);
      }
      if (!storyHasBeat(storyRef.current, began)) {
        sayIfSceneGone(storyRef, began);
        return false;
      }
      updateToolSettings({ story: patchRoleplayStoryBeat(storyRef.current, began, patch) });
      return true;
    },
    [isElsewhere, storyRef, toolSettings.activeSessionId, updateToolSettings]
  );

  const writeStill = useCallback(
    async (
      data: RoleplayApiPayload,
      beat: RoleplayStoryBeat,
      nextBio: RoleplayBio,
      currentStory: RoleplayStoryBeat[],
      send: StorySend & { words?: Pick<RoleplayStoryBeat, 'prompt' | 'stillBrief'> },
      options?: {
        queueStill?: boolean;
        /**
         * Patch the reel as it is when the write finishes, not `currentStory`. For a scene
         * written again mid-reel: while it was being written the other scenes kept moving
         * (stills finishing, pose checks landing), and a snapshot would put them back.
         */
        liveStory?: boolean;
      }
    ) => {
      if (!data.prompt?.trim()) {
        throw new Error(data.error ?? 'Could not write a still.');
      }
      const copied = data.metadata?.previousStillCopied;
      if (copied === 'rewritten' || copied === 'again' || copied === 'kept') {
        // The writer repeated the scene before it (live 2026-12-17): never silent.
        pushSystemTrayMessage({
          text:
            copied === 'again'
              ? `${beat.title}: the writer repeated the previous scene twice — rewrite this scene.`
              : copied === 'kept'
                ? `${beat.title}: the writer repeated the previous scene — rewrite this scene.`
                : `${beat.title}: the writer repeated the previous scene, so it was written again.`,
          tone: copied === 'rewritten' ? 'info' : 'warning',
          ttlMs: 20_000,
        });
      }
      const queueStill = options?.queueStill ?? autoQueue;
      let sentId: string | undefined;
      // Kept when the map's upload fails: the words still say how many people there are.
      let plannedPeople: number | undefined;
      // Not sent: the words are kept as for a still that isn't asked for.
      let sending = queueStill && mayStorySend(send);
      const poseGuide =
        sending && playAs === 'photo'
          ? await resolvePoseGuideForBeat(beat, {
              stillText: data.prompt,
              onPlanned: people => {
                plannedPeople = people;
              },
            })
          : undefined;
      const people = poseGuide?.prompt.headcount ?? plannedPeople;
      const promptSource = storyStillPromptSource({
        llmPrompt: data.prompt,
        blurb: beat.blurb,
        title: beat.title,
        adult,
        guideLayout:
          poseLayoutFromKey(poseGuide?.expect.poseKey) ??
          (adult ? parseIntimateLayout(storyPoseSceneText(beat.blurb, data.prompt)) : null),
      });
      // Footwear picked beside the clothing: clothed stories only, and not a beat about the feet.
      const footwear =
        adult || beatOwnsFootwear(beat.blurb) ? '' : normalizeFootwear(toolSettings.footwear);
      // Dress plate: she is dressed once, and this still starts from that plate.
      sending = sending && mayStorySend(send);
      const dressPlate = sending ? await resolveDressPlateForBeat(beat) : null;
      const promptWithPose = [
        // Two figures, clean or PG-13: who the second person is (2.1 drops a two-person map).
        storyTwoPeopleLine(promptSource, people, {
          rating: content,
          seedKey: storyRef.current[0]?.id ?? 'story',
          outfitFromImage1: Boolean(dressPlate && dressAsPlate),
        }),
        poseGuide?.poseFirstLine ?? '',
        dressPlate && dressAsPlate ? DRESS_PLATE_OUTFIT_LINE : footwearPromptLine(footwear),
        withRoleplayPoseGuidePrompt(
          dressForRating(promptSource, people),
          Boolean(poseGuide) || (!sending && playAs === 'photo'),
          shared.renderRealismMode,
          shared.model,
          {
            ...(poseGuide?.prompt ?? { style: loadPoseGuideStylePreference(shared.model) }),
            groupFaces: companions,
          },
          adult
        ),
        poseGuide?.cueLine ?? '',
        // The Cast's marks that show in this scene and the props it mentions (as Day's stills).
        storyCastLines(getCharacter(castRef.current.activeCharacterId?.trim() || ''), {
          scene: [beat.title, beat.blurb].filter(Boolean).join('. '),
          outfit: promptSource,
          setting: castRef.current.setting,
          undressed: adult,
          man: leadIsMan(),
          locations: loadLocations(),
        }),
      ]
        .filter(Boolean)
        .join('\n');
      const prompt = await actions.finalizePrompt(promptWithPose, beat.title);
      // What the scene writer described (before locks) — the next still keeps its continuity.
      const stillBrief = roleplayStillBrief(promptSource);
      send.words = { prompt, ...(stillBrief ? { stillBrief } : {}) };
      // Taken back or started over while it was written: queue nothing, save nothing (the bible
      // too may have been replaced since).
      if (options?.liveStory && !storyHasBeat(storyRef.current, beat) && !isElsewhere(beat)) {
        sayIfSceneGone(storyRef, beat);
        return storyRef.current;
      }
      rememberDraftFields({
        toolKey: TOOL_ID,
        label: 'Story',
        href: '/story',
        fields: [nextBio.name, beat.title, prompt],
      });
      void dispatchWebhook({
        event: 'prompt.generated',
        tool: TOOL_ID,
        model: shared.model,
        prompt: prompt.slice(0, 500),
        completedAt: Date.now(),
      });
      let stillPatch: Partial<RoleplayStoryBeat> = {
        prompt,
        // The prompt now says what the scene says — an edited scene is no longer waiting.
        textEdited: undefined,
        stillWriteInterrupted: undefined,
        // The last check was of the previous prompt; the queue below records this one's.
        promptCheck: undefined,
        ...(stillBrief ? { stillBrief } : {}),
      };
      // Family never plays a romantic or sexual part (cast-relationships.ts): such a scene is
      // not drawn, and its card says why.
      const leadCast = getCharacter(castRef.current.activeCharacterId?.trim() || '');
      const familyClash = queueStill
        ? storyFamilyRomance(
            [beat.title, beat.blurb, promptSource].filter(Boolean).join('. '),
            storyPeople(leadCast, castId => getCharacter(castId)),
            adult
          )
        : null;
      if (familyClash) {
        stillPatch = {
          ...stillPatch,
          referenceNote: `${familyClash} is family — never in a romantic or sexual scene. Rewrite this scene without ${familyClash}, or pick another.`,
        };
      }
      if (queueStill && !familyClash) {
        if (!sending) throw new StoryNotSentError();
        assertStorySend(send);
        await loadWardrobeGarmentThumbManifest();
        const nudeFace = await resolveNudeFaceForBeat(send, beat);
        const kleinFace = await resolveKleinFaceReferenceForBeat(
          send,
          nudeFace,
          poseGuide?.prompt.headcount
        );
        const stillOpts = queueStillOptions(
          poseGuide,
          beat,
          nudeFace,
          kleinFace,
          nudeFace ? null : dressPlate
        );
        // A face-crop Image 1 must be a face, the clothing image clothing (reference-check.ts);
        // a miss is said on the beat card. Cached per picture, so a Story checks each one once.
        const referenceNote = await checkStillReferences({
          face: nudeFace ? { filename: nudeFace } : null,
          clothing: stillOpts?.inputImageFilenames?.[1]?.trim()
            ? { filename: stillOpts.inputImageFilenames[1] }
            : null,
          subject: nextBio.name,
          comfyUrl: loadComfyUiSettings().apiUrl?.trim() || undefined,
        });
        const fromDressPlate = Boolean(dressPlate) && dressAsPlate && !nudeFace;
        const rapidRecipe = storyRapidDuoRecipeFor(
          { ...beat, ...(stillBrief ? { stillBrief } : {}) },
          stillOpts,
          [poseGuide?.poseFirstLine, poseGuide?.cueLine].filter(Boolean).join(' ') || undefined,
          {
            people: poseGuide?.prompt.headcount,
            fromDressedPlate: fromDressPlate,
            scene: storyPoseSceneText(beat.blurb, data.prompt),
          },
          poseLayoutFromKey(poseGuide?.expect.poseKey)
        );
        const charOpts = roleplayCharacterQueueFields(
          send,
          { bio: nextBio, story: currentStory },
          stillOpts?.queueParamsBase,
          {
            beat,
            hasPoseGuide: Boolean(poseGuide),
          }
        );
        const { prompt: sentPrompt, promptCheck } = checkedStoryPrompt(
          rapidRecipe ?? (fromDressPlate ? storyDressPlatePrompt(prompt) : prompt),
          beat.title,
          people,
          leadIsMan(),
          { content },
          storyStillImages(stillOpts)
        );
        const promptId = await actions.sendComfyUi(
          kleinFace ? `${sentPrompt}\n${KLEIN_FACE_REFERENCE_LINE}` : sentPrompt,
          undefined,
          undefined,
          {
            ...(stillOpts ?? {}),
            ...(stillOpts ? { castPlateReference: true } : {}),
            ...(leadIsMan() ? { leadIsMan: true } : {}),
            // The strong edit opener says the wardrobe may change — not from a dressed plate.
            ...(stillOpts && fromDressPlate ? { turboEditStrength: 'balanced' as const } : {}),
            // A face crop is filename-only (no size probe) — without this the latent fell back
            // to a square 1536², squeezed the 3:4 pose guide and flipped a bent pose upside down.
            ...(stillOpts && nudeFace ? { figurePixelSize: { ...PLAY_FACE_CROP_CANVAS } } : {}),
            ...charOpts,
            ...(stillOpts?.queueParamsBase || charOpts.queueParamsBase
              ? {
                  queueParamsBase: {
                    ...stillOpts?.queueParamsBase,
                    ...charOpts.queueParamsBase,
                    ...nudeFaceIdentityParams(nudeFace),
                  },
                }
              : {}),
            rating: content,
            // Held until the adult-appearance gate passes it (useStoryAdultGate).
            ...(playAs === 'photo' && adultCheckNeeded({ mood: content, prompt: sentPrompt })
              ? { adultGate: {} }
              : {}),
          }
        );
        notePoseTakeQueued({
          takeId: typeof promptId === 'string' ? promptId : null,
          poseKey: poseGuide?.expect.poseKey,
          model: shared.model,
          surface: 'story',
          replaces: beat.imageUrl?.trim() ? beat.promptId : null,
        });
        // The scene's stills as they are now: another one may have come while this was written.
        sentId = promptId;
        const now = options?.liveStory
          ? storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at)
          : undefined;
        const queued = roleplayStillQueueResultPatch(now ?? { ...beat, prompt }, promptId);
        if (now && Object.keys(queued).length === 0 && !isElsewhere(beat)) {
          if (promptId) saySentNotAdded(now.title, 'still');
          return storyRef.current;
        }
        stillPatch = {
          ...stillPatch,
          ...queued,
          promptCheck,
          referenceNote,
          ...(poseGuide?.imageUrl ? { poseGuideUrl: poseGuide.imageUrl } : {}),
          ...(poseGuide?.expect && promptId
            ? { poseGuideExpect: { ...poseGuide.expect, promptId } }
            : {}),
        };
      } else {
        // Prompt is ready — clear writing so the reel does not say "Queueing…" with no Comfy job.
        stillPatch = { ...stillPatch, stillStatus: undefined };
      }
      if (isElsewhere(beat)) {
        landResult(beat, stillPatch, {
          what: 'still',
          state: sentId ? 'sent' : queueStill ? 'failed' : 'not asked',
          promptId: sentId,
          words: send.words,
        });
        return storyRef.current;
      }
      if (options?.liveStory && !storyHasBeat(storyRef.current, beat)) {
        sayIfSceneGone(storyRef, beat);
        return storyRef.current;
      }
      const nextStory = patchRoleplayStoryBeat(
        options?.liveStory ? storyRef.current : currentStory,
        beat,
        stillPatch
      );
      // Not the bible: it may have been changed, or put back, while the scene was written.
      updateToolSettings({ story: nextStory });
      return nextStory;
    },
    [
      actions,
      adult,
      companions,
      content,
      dressForRating,
      resolveNudeFaceForBeat,
      resolveKleinFaceReferenceForBeat,
      storyRapidDuoRecipeFor,
      autoQueue,
      playAs,
      queueStillOptions,
      resolvePoseGuideForBeat,
      resolveDressPlateForBeat,
      dressAsPlate,
      roleplayCharacterQueueFields,
      isElsewhere,
      landResult,
      shared.model,
      shared.renderRealismMode,
      storyRef,
      toolSettings.footwear,
      updateToolSettings,
      castRef,
    ]
  );

  const commitStill = useCallback(
    async (
      data: RoleplayApiPayload,
      beat: RoleplayStoryBeat,
      nextBio: RoleplayBio,
      currentStory: RoleplayStoryBeat[],
      options?: {
        queueStill?: boolean;
        liveStory?: boolean;
        /** The active Cast when it was asked for, before its words were written. */
        askedCast?: string | null;
      }
    ) => {
      const send: Parameters<typeof writeStill>[4] = {
        sessionId: toolSettings.activeSessionId,
        cast:
          options?.askedCast === undefined ? activeStoryCastId() : (options.askedCast ?? undefined),
        pressed: true,
      };
      let written: RoleplayStoryBeat[];
      try {
        written = await writeStill(data, beat, nextBio, currentStory, send, options);
      } catch (err) {
        const notSent = err instanceof StoryNotSentError;
        // Its story isn't open any more: what was written for it is kept there.
        if (!notSent && !(send.words && isElsewhere(beat))) throw err;
        const now =
          storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at) ?? beat;
        const failed = {
          ...send.words,
          textEdited: undefined,
          stillWriteInterrupted: undefined,
          promptCheck: undefined,
          ...roleplayStillQueueResultPatch({ ...now, ...send.words }, undefined),
        };
        const landed = landResult(beat, failed, {
          what: 'still',
          state: 'failed',
          words: send.words,
        });
        if (!notSent) setError(err instanceof Error ? err.message : 'Could not queue a still.');
        else if (landed) sayStoryNotSent(beat.title.trim(), 'still');
        written = patchRoleplayStoryBeat(storyRef.current, beat, failed);
      }
      // Its story isn't open any more: no next cards, and no facts, for it.
      return isElsewhere(beat)
        ? written.filter(entry => entry.id !== beat.id || entry.at !== beat.at)
        : written;
    },
    [isElsewhere, landResult, setError, storyRef, toolSettings.activeSessionId, writeStill]
  );

  const queueBeat = useCallback(
    async (
      beat: RoleplayStoryBeat,
      options?: {
        retry?: boolean;
        /** The adult-appearance gate withheld the last take: say the ages more strongly. */
        strongAgeLine?: boolean;
      }
    ) => {
      const prompt = beat.prompt?.trim();
      if (!prompt) {
        return;
      }
      const latest =
        storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at) ?? beat;
      const retry = options?.retry === true || canRetryRoleplayStill(latest);
      if (retry && sceneFull(latest, 'still')) {
        setError(SCENE_FULL.still);
        return;
      }
      // The page makes this one again by itself; the others were asked for.
      const pressed = options?.strongAgeLine !== true;
      const send: StorySend = {
        sessionId: toolSettings.activeSessionId,
        cast: pressed
          ? activeStoryCastId()
          : castRef.current.activeCharacterId?.trim() || undefined,
        pressed,
      };
      if (!pressed && !mayStorySend(send)) {
        sayStoryNotSent(latest.title.trim(), 'still');
        return;
      }
      setError(null);
      noteStillWrittenHere(latest);
      const startPatch = retry
        ? beginRoleplayStillRetryPatch(latest)
        : { stillStatus: 'writing' as const };
      updateToolSettings({
        story: patchRoleplayStoryBeat(storyRef.current, latest, startPatch),
      });
      const parentPromptId = retry
        ? roleplayStillTakes(latest)
            .map(take => take.promptId?.trim())
            .filter((id): id is string => Boolean(id))
            .at(-1)
        : undefined;
      const parentEntry = parentPromptId
        ? loadComfyGallery().find(entry => entry.promptId === parentPromptId)
        : undefined;
      let promptId: string | undefined;
      let promptCheck: StillPromptCheck | undefined;
      let referenceNote: string | undefined;
      let poseGuideUrl: string | undefined;
      let poseGuideExpectBase: Omit<StoryPoseGuideExpect, 'promptId'> | undefined;
      try {
        await loadWardrobeGarmentThumbManifest();
        // A retry draws a different variant of the layout (reseeded / mirrored). After a pose
        // miss it also spells the pose out and names the limbs the last still got wrong.
        const lastMatch =
          latest.poseMatch && latest.poseMatch.imageUrl === latest.imageUrl?.trim()
            ? latest.poseMatch
            : undefined;
        const afterPoseMiss =
          retry && Boolean(lastMatch && lastMatch.score < DEFAULT_MIN_POSE_MATCH);
        // She sat on the ground for a crouch / off-balance guide (the map sat her down): the
        // retry goes out words-only — no map, crouch words — judged against the guide it missed.
        // A words-only take retried again stays words-only.
        const lastExpect =
          latest.poseGuideExpect && latest.poseGuideExpect.promptId === latest.promptId
            ? latest.poseGuideExpect
            : undefined;
        const wordsOnly = retry
          ? lastMatch?.groundSit && lastExpect
            ? (groundSitRedoFor(
                { groundSitMiss: true },
                { body: lastExpect.keypoints[0], aspect: lastExpect.aspect },
                leadIsMan() ? 'he' : 'she'
              )?.words ?? lastExpect.wordsOnly)
            : lastExpect?.wordsOnly
          : undefined;
        let plannedPeople: number | undefined;
        const poseGuide = wordsOnly
          ? undefined
          : await resolvePoseGuideForBeat(latest, {
              variant: retry ? roleplayStillTakes(latest).length : 0,
              afterPoseMiss,
              onPlanned: people => {
                plannedPeople = people;
              },
            });
        const people = poseGuide?.prompt.headcount ?? plannedPeople;
        poseGuideUrl = poseGuide?.imageUrl;
        poseGuideExpectBase =
          wordsOnly && lastExpect
            ? {
                keypoints: lastExpect.keypoints,
                aspect: lastExpect.aspect,
                style: lastExpect.style,
                poseKey: lastExpect.poseKey,
                wordsOnly,
              }
            : poseGuide?.expect;
        const wordsOnlyLine = wordsOnly
          ? customPoseFirstLine(wordsOnly, leadIsMan() ? 'he' : 'she')
          : '';
        // The stored prompt carries the outfit / footwear / two-people lines of its first queue —
        // drop them and say what is true now.
        const promptSource = stripStoryTwoPeopleLine(
          stripOutfitLeadLines(
            storyStillPromptSource({
              llmPrompt: prompt,
              blurb: latest.blurb,
              title: latest.title,
              adult,
              guideLayout:
                poseLayoutFromKey(poseGuide?.expect.poseKey) ??
                (adult
                  ? parseIntimateLayout(storyPoseSceneText(latest.blurb, latest.stillBrief))
                  : null),
            })
          )
        );
        assertStorySend(send);
        const dressPlate = await resolveDressPlateForBeat(latest);
        const retryFootwear =
          adult || beatOwnsFootwear(latest.blurb) ? '' : normalizeFootwear(toolSettings.footwear);
        const queuePrompt = [
          storyTwoPeopleLine(
            promptSource,
            // A words-only retry draws no guide: the last guide's figures still stand.
            people ?? (wordsOnly ? lastExpect?.keypoints.length : undefined),
            {
              rating: content,
              seedKey: storyRef.current[0]?.id ?? 'story',
              outfitFromImage1: Boolean(dressPlate && dressAsPlate),
              // Not the stored prompt: its pose lock says "people" and reads as a group.
              scene: latest.stillBrief?.trim() || roleplayStillBrief(promptSource) || latest.blurb,
            }
          ),
          wordsOnlyLine || (poseGuide?.poseFirstLine ?? ''),
          dressPlate && dressAsPlate ? DRESS_PLATE_OUTFIT_LINE : footwearPromptLine(retryFootwear),
          withRoleplayPoseGuidePrompt(
            dressForRating(promptSource, people),
            Boolean(poseGuide),
            shared.renderRealismMode,
            shared.model,
            { ...poseGuide?.prompt, groupFaces: companions },
            adult
          ),
          poseGuide?.cueLine ?? '',
          afterPoseMiss && poseGuide
            ? `QUALITY FIX: ${[
                POSE_MISMATCH_NUDGE,
                poseLimbFixNudge(lastMatch?.missView?.misses ?? [], 3, {
                  handsInWords: promptGivesHandsAJob(promptSource),
                }),
              ]
                .filter(Boolean)
                .join(' ')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n');
        const nudeFace = await resolveNudeFaceForBeat(send, latest);
        const kleinFace = await resolveKleinFaceReferenceForBeat(
          send,
          nudeFace,
          poseGuide?.prompt.headcount
        );
        const stillOpts = queueStillOptions(
          poseGuide,
          latest,
          nudeFace,
          kleinFace,
          nudeFace ? null : dressPlate
        );
        referenceNote = await checkStillReferences({
          face: nudeFace ? { filename: nudeFace } : null,
          clothing: stillOpts?.inputImageFilenames?.[1]?.trim()
            ? { filename: stillOpts.inputImageFilenames[1] }
            : null,
          subject: castRef.current.leadName,
          comfyUrl: loadComfyUiSettings().apiUrl?.trim() || undefined,
        });
        const rapidRecipe = storyRapidDuoRecipeFor(
          latest,
          stillOpts,
          [
            wordsOnlyLine || (poseGuide?.poseFirstLine ?? ''),
            poseGuide?.cueLine ?? '',
            afterPoseMiss && poseGuide ? `QUALITY FIX: ${POSE_MISMATCH_NUDGE}` : '',
          ]
            .filter(Boolean)
            .join(' '),
          {
            people: poseGuide?.prompt.headcount,
            fromDressedPlate: Boolean(dressPlate) && dressAsPlate && !nudeFace,
            scene: storyPoseSceneText(latest.blurb, latest.stillBrief),
          },
          poseLayoutFromKey(poseGuide?.expect.poseKey)
        );
        const charOpts = roleplayCharacterQueueFields(
          send,
          undefined,
          {
            ...stillOpts?.queueParamsBase,
            ...(retry ? storyStillRetryQueueParamsBase() : {}),
          },
          { beat: latest, hasPoseGuide: Boolean(poseGuide) }
        );
        const fromDressPlate = Boolean(dressPlate) && dressAsPlate && !nudeFace;
        const checked = checkedStoryPrompt(
          rapidRecipe ?? (fromDressPlate ? storyDressPlatePrompt(queuePrompt) : queuePrompt),
          latest.title,
          people,
          leadIsMan(),
          { content, strong: options?.strongAgeLine === true },
          storyStillImages(stillOpts)
        );
        const sentPrompt = checked.prompt;
        promptCheck = checked.promptCheck;
        promptId = await actions.sendComfyUi(
          kleinFace ? `${sentPrompt}\n${KLEIN_FACE_REFERENCE_LINE}` : sentPrompt,
          undefined,
          undefined,
          {
            ...(stillOpts ?? {}),
            ...(stillOpts ? { castPlateReference: true } : {}),
            ...(leadIsMan() ? { leadIsMan: true } : {}),
            ...(stillOpts && fromDressPlate ? { turboEditStrength: 'balanced' as const } : {}),
            // A face crop is filename-only (no size probe) — without this the latent fell back
            // to a square 1536², squeezed the 3:4 pose guide and flipped a bent pose upside down.
            ...(stillOpts && nudeFace ? { figurePixelSize: { ...PLAY_FACE_CROP_CANVAS } } : {}),
            ...charOpts,
            ...(stillOpts?.queueParamsBase || charOpts.queueParamsBase
              ? {
                  queueParamsBase: {
                    ...stillOpts?.queueParamsBase,
                    ...charOpts.queueParamsBase,
                    ...nudeFaceIdentityParams(nudeFace),
                  },
                }
              : {}),
            ...(retry
              ? {
                  derivedKind: 'variation' as const,
                  parentGalleryEntryId: parentEntry?.id,
                }
              : {}),
            rating: content,
            // Held until the adult-appearance gate passes it (useStoryAdultGate).
            ...(playAs === 'photo' && adultCheckNeeded({ mood: content, prompt: sentPrompt })
              ? { adultGate: { strong: options?.strongAgeLine === true } }
              : {}),
          }
        );
        // Pose × engine stats: a retry with the same pose redoes the last take.
        notePoseTakeQueued({
          takeId: promptId,
          poseKey: poseGuide?.expect.poseKey,
          model: shared.model,
          surface: 'story',
          replaces: parentPromptId,
        });
      } catch (err) {
        if (err instanceof StoryNotSentError) {
          const now = storyRef.current.find(
            entry => entry.id === latest.id && entry.at === latest.at
          ) ?? { ...latest, ...startPatch };
          const landed = landResult(
            latest,
            pressed ? roleplayStillQueueResultPatch(now, undefined) : withoutUnsentStillTake(now),
            { what: 'still', state: pressed ? 'failed' : 'waits' }
          );
          if (landed) sayStoryNotSent(latest.title.trim(), 'still');
          stillWriteEnded(latest);
          return;
        }
        setError(err instanceof Error ? err.message : 'Could not queue a still.');
      }
      try {
        if (isElsewhere(latest)) {
          const state = promptId ? 'sent' : 'failed';
          landResult(latest, {}, { what: 'still', state, promptId });
          return;
        }
        sayIfSceneGone(storyRef, latest);
        const after = storyRef.current.find(
          entry => entry.id === latest.id && entry.at === latest.at
        ) ?? {
          ...latest,
          ...startPatch,
        };
        const patch = roleplayStillQueueResultPatch(after, promptId);
        if (Object.keys(patch).length === 0) {
          if (promptId) saySentNotAdded(after.title, 'still');
          return;
        }
        updateToolSettings({
          story: patchRoleplayStoryBeat(storyRef.current, latest, {
            ...patch,
            promptCheck,
            referenceNote,
            ...(poseGuideUrl
              ? { poseGuideUrl }
              : poseGuideExpectBase?.wordsOnly
                ? { poseGuideUrl: undefined }
                : {}),
            ...(poseGuideExpectBase && promptId
              ? { poseGuideExpect: { ...poseGuideExpectBase, promptId } }
              : {}),
          }),
        });
      } finally {
        stillWriteEnded(latest);
      }
    },
    [
      actions,
      adult,
      companions,
      content,
      playAs,
      dressForRating,
      resolveNudeFaceForBeat,
      resolveKleinFaceReferenceForBeat,
      storyRapidDuoRecipeFor,
      queueStillOptions,
      resolvePoseGuideForBeat,
      resolveDressPlateForBeat,
      dressAsPlate,
      toolSettings.footwear,
      roleplayCharacterQueueFields,
      isElsewhere,
      landResult,
      setError,
      shared.model,
      shared.renderRealismMode,
      storyRef,
      toolSettings.activeSessionId,
      updateToolSettings,
      castRef,
    ]
  );

  return {
    castRef,
    skipStillForClip,
    commitStill,
    queueBeat,
    queueStillOptions,
    roleplayCharacterQueueFields,
    isElsewhere,
    landResult,
  };
}

export type RoleplayBeatQueueCore = ReturnType<typeof useRoleplayBeatQueueCore>;
