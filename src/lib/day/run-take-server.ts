/**
 * A run's take on the server (FINISHING_PLAN Phase 3, the runner): the page's own take
 * (runDayTake, day-take-run.ts) given a context made from the run's bundle alone — its Scene
 * opened as the page opens it (openScenePatch) on the run's working copy of the Scene settings,
 * the plates, look and brief resolved by the same functions the page calls (take-helpers.ts),
 * ComfyUI asked directly, records kept for the run. What the take changes is applied to the
 * working copy and kept as patches, for the page to apply (the patch queue): Scenes stay the
 * page's.
 *
 * Not yet on the server (the take says so and the run pauses there): an event's later moments.
 */
import type { SendComfyUiOptions } from '@/hooks/prompt-result/comfy-ui-types';
import { testSeedRandom } from '../comfyui/test-seed';
import type { StillPoseExpectation } from './still-review';
import type { DayPlate } from './plate';
import type { DayDressPlateDeps } from './dress-plate-client';
import type { CharacterRecord } from '@/lib/character/os';
import { fetchComfyObjectInfoNodeTypes, type ComfyUiModelLists } from '@/lib/comfyui/object-info';
import type { ComfyPromptStatus } from '@/lib/comfyui/status';
import { normalizeIsolateSubject } from '@/lib/edit/isolate-subject';
import { serverFacePlateOps } from '@/lib/day/face-plate-ops-server';
import { checkReferenceOnServer } from '@/lib/checks/reference-check-server';
import {
  stillReferenceNote,
  type StillReferenceCheck,
  type StillReferencesInput,
} from '@/lib/checks/reference-note';
import { renderEmptyPlace } from '@/lib/location/picture-client';
import { serverEmptyPlaceSteps } from '@/lib/location/picture-server';
import { serverPictureIo } from '@/lib/media/picture-io-server';
import { finalizePromptRules } from '@/lib/prompt/finalize';
import { recordPoseGuideOutcome } from '@/lib/pose/guide-status';
import { normalizeStoredPoseGuideStyle, poseGuideStyleForModel } from '@/lib/pose/guide-prompt';
import type { VramSnapshot } from '@/lib/queue/vram-queue-guard';
import {
  DEFAULT_SCENE_TOOL_CACHE,
  type DayToolCache,
  type SceneToolCache,
} from '@/lib/play/settings';
import { migrateDayMoodFields } from '@/lib/settings/day-mood-migration';
import { resolveWardrobeGarmentThumbQueueUrl } from '@/lib/wardrobe/garment-thumbs';
import { humanizeClothingId } from '@/lib/wardrobe/clothing-catalog-client';
import {
  runDayTake,
  type ClothingOption,
  type DayTakeContext,
  type DayTakeOptions,
  type DayTakeSteps,
} from '@/hooks/day-planner/day-take-run';
import type { DressPlateStore } from './dress-plate-client';
import { serverDressPlateDeps } from './dress-plate-server';
import { dayMoodFlavor } from './mood-flavor';
import { dayPartnerNoun } from './partner';
import type { DayPartnerStandIn } from './partner-stand-in';
import {
  dayMoodReplacesKeepOutfit,
  dayStillsCachePatch,
  normalizeDaySlotStills,
  upsertDaySlotStill,
  type DaySlot,
} from './planner';
import {
  dayPlateIsolatePending,
  resolveDayPlate,
  resolveDayPlateForIsolate,
  resolveDayQueueIdentityPlate,
} from './plate';
import type { RunBundle, RunBundlePage } from './run-bundle';
import { openScenePatch, sceneScriptRooms, sceneSlotOf, sceneSlotsPatch } from './scenes';
import {
  placeShotJob,
  placeShotStill,
  buildTakeSlotPrompt,
  planTakeStillModel,
  resolveTakeSlotLook,
  takeSceneRoom,
  takeWardrobeLabel,
} from './take-helpers';
import { sceneScriptSides, screenSideKey, slotWithScreenSide } from './screen-sides';
import { runTierEngine } from './run-tier';
import { dayAdultQueueBlocked } from './still-prompt';

type Fetch = typeof fetch;

/**
 * The node types the run's own ComfyUI has (object_info, read-only): the page's `nodeTypes` step
 * on a server run, asked only at the address the run renders on. Null when it can't be read.
 */
export function serverTakeNodeTypes(comfyUrl: string): Promise<Set<string> | null> {
  return fetchComfyObjectInfoNodeTypes({ apiUrl: comfyUrl } as never).catch(() => null);
}

/** The run's working copy of the Scene settings, and what changed in it (the patch queue). */
export type RunTakeState = {
  sceneTool: SceneToolCache;
  patches: Array<Partial<SceneToolCache>>;
};

export function runTakeState(page: RunBundlePage): RunTakeState {
  return {
    sceneTool: { ...DEFAULT_SCENE_TOOL_CACHE, ...(page.sceneTool as Partial<SceneToolCache>) },
    patches: [],
  };
}

export type ServerTakeDeps = {
  comfyUrl: string;
  /** A run's voice clip cut and words step (tests); the Cast → Voice ones otherwise (B11). */
  voiceClip?: import('./run-voice-clip-server').RunVoiceClipSteps;
  /** Where the app's own picture paths are fetched from (the server's own origin). */
  appOrigin?: string;
  /** Whose kept pictures (/api/gallery/media/…) a run reads: its user; null with sign-in off. */
  userId?: string | null;
  /** ComfyUI's models (object_info), for the engine hand-offs and the queue. */
  inventory: ComfyUiModelLists | null;
  /** The wardrobe catalog for the lead (the page's picker options). */
  catalog: ClothingOption[];
  /** The run's own dressed plates (merged back by the patch queue). */
  dressPlateStore: DressPlateStore;
  readVram?: (comfyUrl?: string) => Promise<VramSnapshot | null>;
  fetchImpl?: Fetch;
  status?: (promptId: string) => Promise<ComfyPromptStatus>;
  sleep?: (ms: number) => Promise<void>;
  /** How a take's request reaches ComfyUI (tests record it). */
  queue?: Parameters<typeof serverDressPlateDeps>[0]['queue'];
  /** Tests replace the picture steps (face crops, uploads) wholesale. */
  steps?: Partial<DayTakeSteps>;
  /** Each send the take makes, as runDayTake hands it over (tests compare it with the page's). */
  onSend?: (prompt: string, options: SendComfyUiOptions | undefined) => void;
  /** One reference picture's check for the card's note (default: checkReferenceOnServer). */
  referenceCheck?: StillReferenceCheck;
  /**
   * Tests only: the pictures the note's checks are asked of, as the take hands them over. A
   * stand-in take never has a face crop or a clothing image to check (its 1×1 plate has no
   * face to crop, and its dress plate takes the garment).
   */
  referenceInput?: (input: StillReferencesInput) => StillReferencesInput;
};

/**
 * The take's `checkStillReferences` step on a server run (settings-parity C3): the page's note
 * (reference-note.ts) from the server's own check of each picture.
 */
export function serverStillReferences(
  deps: Pick<ServerTakeDeps, 'referenceCheck' | 'referenceInput'>
): DayTakeSteps['checkStillReferences'] {
  return input =>
    stillReferenceNote(
      deps.referenceInput ? deps.referenceInput(input) : input,
      deps.referenceCheck ?? checkReferenceOnServer
    );
}

export type ServerTakeResult = {
  /** Why the take was not queued (the page's error line), or null. */
  error: string | null;
  /** What the take's checks read (run-checks-server.ts). */
  report?: ServerTakeReport;
};

/** Queue an edit, wait for it, name its picture (dress-plate-server.ts's steps). */
export type ServerTakeEdit = {
  send: DayDressPlateDeps['sendComfyUi'];
  wait: NonNullable<DayDressPlateDeps['waitForPromptIds']>;
  resultUrl: NonNullable<DayDressPlateDeps['resultUrl']>;
};

/** What Auto-review told the next take of a Scene (run-review-server.ts), as the page's refs. */
export type TakeReviewHints = {
  /** Added to the prompt: what the last take got wrong. */
  nudge?: string;
  /** How many times to move to another pose layout. */
  poseVariant?: number;
  /** Queue it without the pose map, in these words. */
  wordsOnly?: { words: string; expectation: StillPoseExpectation };
};

/** What a take decided, for its checks: as the page's after-checks read them from the page. */
export type ServerTakeReport = {
  /** The still's prompt as queued (its gallery entry's). */
  prompt?: string;
  /**
   * What the queue changed in the take's graph (a picture past the edit encoder's inputs, sent as
   * a reference latent only or left out): its line in What it did.
   */
  queueNotes?: string[];
  /** People the drawn pose guide had (none drawn: unknown). */
  drawnPeople?: number;
  /** What the drawn pose guide asked for (Auto-review reads the still's pose against it). */
  poseExpectation?: StillPoseExpectation;
  /**
   * The take's own way to queue an edit of it and wait (the marks repair's passes): the same
   * queue the take went out on. In memory only — a take picked up after a restart has none.
   */
  edit?: ServerTakeEdit;
  slot: DaySlot;
  toolSettings: DayToolCache;
  character?: CharacterRecord;
  leadNoun: ReturnType<typeof dayPartnerNoun>;
  plate: { filename?: string; imageUrl?: string } | null;
  /** The plate the take queued from, whole (Face finish cuts the Cast's face crop from it). */
  bodyPlate?: DayPlate;
  /** The partner's face crop the take was sent (a ComfyUI input filename) and who; none alone. */
  partnerFace?: { filename: string; noun: 'man' | 'woman' };
  wardrobeLabel: (wardrobeId?: string) => string;
  /**
   * What the page's own steps would have recorded for this take (settings-parity C9), kept as
   * plain data for the page to record when it files the take (run-patches-client.ts): the outfit
   * worn (Cast home's wardrobe) and the pose × engine takes. None: nothing to record.
   */
  records?: ServerTakeRecords;
};

/** The arguments of the take's record steps, as the page's steps would have been called. */
export type ServerTakeRecords = {
  outfitWorn?: Array<
    {
      castId: string;
      /** The Cast's name at Start: said if the Cast is gone by the time the page files it. */
      castName?: string;
    } & Parameters<DayTakeSteps['record']['castOutfitWorn']>[1]
  >;
  poseQueued?: Array<Parameters<DayTakeSteps['record']['poseTakeQueued']>[0]>;
};

const noop = () => undefined;

/** Run one Scene's take on the server: opened, put together, queued. */
export async function runServerTake(
  bundle: RunBundle,
  state: RunTakeState,
  sceneId: string,
  deps: ServerTakeDeps,
  options?: DayTakeOptions,
  hints?: TakeReviewHints,
  /**
   * `oneTake`: a redo — one take, Two takes or not (the owner's rule, 2026-12-14: a redo is a
   * single take, ranked with the Shot's takes). Unset: as the settings say.
   */
  run?: { oneTake?: boolean }
): Promise<ServerTakeResult> {
  const { queue, page } = bundle;
  if (!queue || !page) {
    return { error: 'This run was started before the server could render its takes.' };
  }
  const apply = (patch: Partial<SceneToolCache>) => {
    state.sceneTool = { ...state.sceneTool, ...patch };
    state.patches.push(patch);
  };
  const opened = openScenePatch(state.sceneTool, sceneId);
  if (!opened && state.sceneTool.activeSceneId !== sceneId) {
    return { error: 'The Shot is not in the run’s settings.' };
  }
  if (opened) apply(opened);

  const stored = state.sceneTool;
  const flavor = dayMoodFlavor(stored);
  const toolSettings = (
    flavor === stored.dayMood ? stored : { ...stored, dayMood: flavor }
  ) as DayToolCache;
  // A tiered run (run-tier.ts) renders on its tier's engine, as if the Engine were set to it.
  const tierEngine = runTierEngine(state.sceneTool.run);
  const shared = tierEngine ? { ...queue.shared, model: tierEngine } : queue.shared;
  const castById = new Map(bundle.cast.map(record => [record.id, record]));
  const getCharacter = (id: string | undefined | null) =>
    (id ? castById.get(id) : undefined) as CharacterRecord | undefined;
  const character = getCharacter(shared.activeCharacterId) ?? getCharacter(bundle.castId);
  const leadNoun = dayPartnerNoun(character ?? {});
  const intimateEnabled = bundle.settings.intimateEnabled;
  const adultBlocked = dayAdultQueueBlocked(toolSettings.dayMood, intimateEnabled);
  if (adultBlocked) return { error: adultBlocked };

  // The page's plate (useDayPlateIsolate), from the Cast and its keepers.
  const basePlate = resolveDayPlate({ character, gallery: page.gallery });
  const isolateSubject = normalizeIsolateSubject(toolSettings.isolateSubject);
  const isolateCache = {
    isolateSubject: toolSettings.isolateSubject,
    referenceIsolated: toolSettings.referenceIsolated,
    plateIsolateSourceKey: toolSettings.plateIsolateSourceKey,
    plateIsolateFailedKey: toolSettings.plateIsolateFailedKey,
    plateImageUrl: toolSettings.plateImageUrl,
    plateImageFilename: toolSettings.plateImageFilename,
    plateOriginalUrl: toolSettings.plateOriginalUrl,
    plateOriginalFilename: toolSettings.plateOriginalFilename,
  };
  const plate = resolveDayPlateForIsolate({ basePlate, isolateSubject, cache: isolateCache });
  const isolatePending = dayPlateIsolatePending({ basePlate, isolateSubject, cache: isolateCache });
  const hasPlate = Boolean(plate?.filename?.trim() || plate?.imageUrl?.trim());
  const preferCastPlate = dayMoodReplacesKeepOutfit(toolSettings.dayMood);
  const queuePlate = resolveDayQueueIdentityPlate({
    character,
    displayPlate: plate,
    preferCastPlate,
  });

  // The take's ComfyUI steps, as the dress plate's (queue-request-server.ts).
  const plateDeps = serverDressPlateDeps({
    settings: queue,
    config: { model: shared.model, tool: 'day', hints: toolSettings.notes },
    comfyUrl: deps.comfyUrl,
    ...(deps.appOrigin ? { appOrigin: deps.appOrigin } : {}),
    ...(deps.userId !== undefined ? { userId: deps.userId } : {}),
    inventory: deps.inventory,
    ...(character ? { character } : {}),
    store: deps.dressPlateStore,
    ...(deps.readVram ? { readVram: deps.readVram } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.status ? { status: deps.status } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deps.queue ? { queue: deps.queue } : {}),
  });
  const io = serverPictureIo({
    comfyUrl: deps.comfyUrl,
    ...(deps.appOrigin ? { appOrigin: deps.appOrigin } : {}),
    ...(deps.userId !== undefined ? { userId: deps.userId } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });

  const scenesRef = {
    get current() {
      return {
        scenes: state.sceneTool.scenes,
        activeSceneId: state.sceneTool.activeSceneId,
        scriptPartners: state.sceneTool.scriptPartners,
        run: state.sceneTool.run,
      };
    },
  };
  // The scene's screen direction (screen-sides.ts): her alone looks toward where the other person
  // stands; a two-shot keeps her on her side. Written on the Scene, so its checks and its page
  // read the shot as it was rendered.
  const unsided = sceneSlotOf(state.sceneTool.slots);
  const active = state.sceneTool.scenes?.find(scene => scene.id === state.sceneTool.activeSceneId);
  const sideKey = screenSideKey(active?.fromScript);
  const sided = slotWithScreenSide(
    unsided,
    sideKey ? sceneScriptSides(state.sceneTool.scriptSides)[sideKey] : undefined
  );
  if (sided !== unsided) {
    state.sceneTool = { ...state.sceneTool, slots: [sided] };
    state.patches.push({ slots: [sided] });
  }
  const slots = [sided];
  const hintSlot = slots[0]!.id;
  const stillsRef = { current: normalizeDaySlotStills(state.sceneTool.stills, slots) };
  const latestSlotsRef = { current: slots };
  const partnerStandInRef = {
    current: (state.sceneTool.partnerStandIn as DayPartnerStandIn | undefined) ?? null,
  };
  const storeToolSettings = (partial: Partial<DayToolCache>) =>
    apply(partial as Partial<SceneToolCache>);
  // The partner face this take was sent (day-take-run's partnerSentFace): the partner's face
  // finish and check hold the take against it.
  const records: ServerTakeRecords = {};
  let sentPartnerFace: { filename: string; noun: 'man' | 'woman' } | undefined;
  const updateToolSettings = (partial: Partial<DayToolCache>) => {
    const patch = partial.slots
      ? { ...partial, slots: sceneSlotsPatch(partial.slots, state.sceneTool.slots) }
      : partial;
    storeToolSettings(migrateDayMoodFields(patch));
    if (patch.stills) stillsRef.current = normalizeDaySlotStills(state.sceneTool.stills, slots);
  };
  let error: string | null = null;
  const setError = (next: string | null | ((previous: string | null) => string | null)) => {
    error = typeof next === 'function' ? next(error) : next;
  };

  const wardrobeLabelFor = (wardrobeId?: string) =>
    takeWardrobeLabel(wardrobeId, {
      labels: {},
      cached: () => null,
      options: deps.catalog,
      humanize: humanizeClothingId,
    });
  const resolveSlotLook = (slot: Pick<DaySlot, 'lookId'>) =>
    resolveTakeSlotLook(slot, {
      character,
      gallery: page.gallery,
      isolateSubject,
      outfit: {
        lockedWardrobeId: shared.lockedWardrobeId,
        customGarmentImageUrl: toolSettings.customGarmentImageUrl,
        customGarmentImageFilename: toolSettings.customGarmentImageFilename,
        customGarmentDescription: toolSettings.customGarmentDescription,
        footwear: toolSettings.footwear,
        footwearImageUrl: toolSettings.footwearImageUrl,
        footwearImageFilename: toolSettings.footwearImageFilename,
      },
      plate,
      hasPlate,
      queuePlate,
      preferCastPlate,
    });
  const poseGuideStyle = poseGuideStyleForModel(
    normalizeStoredPoseGuideStyle(shared.poseGuideStyle),
    shared.model
  );
  const weakLayouts = () => new Set(bundle.metrics.weakLayouts);
  const oneRoom = state.sceneTool.run?.auto?.oneRoom === true;
  let lastPrompt: string | undefined;
  /** What the queue changed in the take's graph (ComfyQueueResult.queueNotes), for What it did. */
  let queueNotes: string[] = [];
  const poseGuideExpectRef: DayTakeContext['poseGuideExpectRef'] = { current: {} };

  const ctx: DayTakeContext = {
    toolSettings: run?.oneTake ? { ...toolSettings, twoTakesIntimate: false } : toolSettings,
    shared,
    sceneCacheRef: scenesRef as DayTakeContext['sceneCacheRef'],
    actions: {
      sendComfyUi: (async (prompt: string, ...rest: unknown[]) => {
        deps.onSend?.(prompt, rest[2] as SendComfyUiOptions | undefined);
        lastPrompt = prompt;
        queueNotes = [];
        const options = rest[2] as { onQueueNotes?: (notes: string[]) => void } | undefined;
        if (options) {
          const told = options.onQueueNotes;
          rest[2] = {
            ...options,
            onQueueNotes: (notes: string[]) => {
              queueNotes = [...new Set([...queueNotes, ...notes])];
              told?.(notes);
            },
          };
        }
        return (plateDeps.sendComfyUi as (...args: unknown[]) => Promise<unknown>)(prompt, ...rest);
      }) as DayTakeContext['actions']['sendComfyUi'],
      finalizePrompt: async (prompt: string, hints?: string) =>
        finalizePromptRules(prompt, {
          hints: hints ?? toolSettings.notes,
          autoFixRules: shared.autoFixRules !== false,
        }),
      resetStatuses: noop,
    } as DayTakeContext['actions'],
    wardrobeLabelFor,
    stillsRef,
    latestSlotsRef,
    setBusy: noop,
    sceneMode: true,
    intimateEnabled,
    updateToolSettings,
    storeToolSettings,
    setDressPlateStatus: noop,
    partnerStandInRef,
    leadNoun,
    character,
    wardrobeOptions: deps.catalog,
    slots,
    setError: setError as DayTakeContext['setError'],
    scriptLineStays: () =>
      Boolean(
        state.sceneTool.scenes?.find(scene => scene.id === state.sceneTool.activeSceneId)
          ?.fromScript
      ),
    wordsOnlyRedoRef: { current: hints?.wordsOnly ? { [hintSlot]: hints.wordsOnly } : {} },
    sharedRef: { current: shared },
    rerollNudgeRef: { current: hints?.nudge ? { [hintSlot]: hints.nudge } : {} },
    poseGuideExpectRef,
    lastPlayerBeatRef: { current: {} },
    buildSlotPrompt: (slot, slotOptions) =>
      buildTakeSlotPrompt(
        slot,
        {
          look: resolveSlotLook(slot),
          leadNoun,
          packshotUrl: resolveWardrobeGarmentThumbQueueUrl,
          wardrobeLabel: wardrobeLabelFor,
          dayMood: toolSettings.dayMood,
          intimateEnabled,
          intimateMix: toolSettings.intimateMix,
          allowCompanions: toolSettings.allowCompanions === true,
          dayWeather: toolSettings.dayWeather,
          lockedLocation: shared.lockedLocation,
          locations: page.locations,
          notes: toolSettings.notes,
          model: shared.model,
          realismMode: shared.renderRealismMode,
          poseGuideStyle,
        },
        slotOptions
      ),
    setPoseGuideOutcomes: noop,
    setOutput: noop,
    setCopied: noop,
    setActiveSlotId: noop,
    scriptSceneRoom: slot =>
      takeSceneRoom(slot, {
        oneRoom,
        rooms: sceneScriptRooms(state.sceneTool.scriptRooms),
        link: state.sceneTool.scenes?.find(scene => scene.id === state.sceneTool.activeSceneId)
          ?.fromScript,
        character,
        leadNoun,
        locations: page.locations,
        render: (place, filename) =>
          renderEmptyPlace(
            place,
            filename,
            serverEmptyPlaceSteps({
              comfyUrl: deps.comfyUrl,
              ...(deps.appOrigin ? { appOrigin: deps.appOrigin } : {}),
              ...(deps.userId !== undefined ? { userId: deps.userId } : {}),
              ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
              ...(deps.status ? { status: deps.status } : {}),
              ...(deps.sleep ? { sleep: deps.sleep } : {}),
              ...(deps.queue ? { queue: deps.queue } : {}),
            })
          ),
        keep: rooms => apply({ scriptRooms: rooms } as Partial<SceneToolCache>),
      }),
    resolveSlotStillModel: queueTarget =>
      planTakeStillModel(
        {
          slot: queueTarget,
          pickedModel: shared.model,
          modelCheckpointMap: shared.modelCheckpointMap,
          dayMood: toolSettings.dayMood,
          intimateEnabled,
          intimateMix: toolSettings.intimateMix,
          allowCompanions: toolSettings.allowCompanions === true,
          bestEnginePerPose: toolSettings.bestEnginePerPose === true,
          hasPlate: resolveSlotLook(queueTarget).hasPlate,
        },
        {
          inventory: async () => deps.inventory,
          weakLayouts,
          poseReport: () => bundle.metrics.poseReport,
        }
      ),
    resolveSlotLook,
    // A place-only shot: the empty place on Qwen-Image 2.1 Turbo, its fixed graph queued as is.
    queuePlaceShot: async slot => {
      const queued = await serverEmptyPlaceSteps({
        comfyUrl: deps.comfyUrl,
        ...(deps.appOrigin ? { appOrigin: deps.appOrigin } : {}),
        ...(deps.userId !== undefined ? { userId: deps.userId } : {}),
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        ...(deps.queue ? { queue: deps.queue } : {}),
      }).queue!(placeShotJob(slot, { character, leadNoun, locations: page.locations })).catch(
        () => null
      );
      const id = queued?.ok && queued.promptId ? queued.promptId.trim() : '';
      const nextStills = upsertDaySlotStill(stillsRef.current, placeShotStill(slot, id));
      stillsRef.current = nextStills;
      updateToolSettings(dayStillsCachePatch(nextStills, shared.activeCharacterId));
      if (!id) {
        setError(
          `${slot.label}: the empty place didn't queue (it renders on Qwen-Image 2.1 Turbo)${queued?.error ? ` — ${queued.error}` : ''}.`
        );
      }
      return id || null;
    },
    queueEventMoment: async () => {
      throw new Error('An event’s later moments are rendered on the page for now.');
    },
    poseVariantRef: { current: hints?.poseVariant ? { [hintSlot]: hints.poseVariant } : {} },
    leanChrome: page.leanChrome,
    isolateSubject,
    isolatePending,
    clothingGender: bundle.settings.clothingGender,
    steps: {
      comfyUrl: () => deps.comfyUrl,
      getCharacter: ((id: string) => getCharacter(id)) as DayTakeSteps['getCharacter'],
      locations: () => page.locations,
      poseLibrary: () => page.poseLibrary,
      // The partner's Outfit Keep, from the bundle's keepers (settings-parity audit B10).
      plateGallery: () => page.gallery,
      upload: (file, model) => io.upload(file, model),
      imageSize: async url => {
        if (!url?.trim()) return null;
        try {
          const blob = await io.loadBlob([url]);
          const { orientedImageSize } = await import('@/lib/media/image-size-server');
          return await orientedImageSize(new Uint8Array(await blob.arrayBuffer()));
        } catch {
          return null;
        }
      },
      // The card's reference note from the server's own check, as the page builds it from its
      // route (settings-parity C3).
      checkStillReferences: serverStillReferences(deps),
      // The Castcut node pack, read from the run's own ComfyUI (settings-parity B4): Best of two
      // in one job when the pack is in. Asked only when a pose miss may act (POSE_MISS_MAY_ACT),
      // as on the page; read-only, to the configured address alone.
      nodeTypes: () => serverTakeNodeTypes(deps.comfyUrl),
      metrics: {
        weakLayouts,
        // The pose cue the page's play record asks for (settings-parity C1), as sent at Start.
        cueLayouts: (() =>
          new Set(bundle.metrics.cueLayouts ?? [])) as DayTakeSteps['metrics']['cueLayouts'],
      },
      notify: {
        toast: (() => null) as unknown as DayTakeSteps['notify']['toast'],
        tray: () => null,
      },
      record: {
        // A pure reducer (the page's own): imported from its module, not the take's — a value
        // from a 'use client' module isn't the object on the server.
        poseGuideOutcome: recordPoseGuideOutcome,
        // Kept for the page to record when it files the take (settings-parity C9): the same
        // arguments the page's own steps get, plain data (the browser's stores aren't here).
        poseTakeQueued: input => {
          (records.poseQueued ??= []).push({ ...input });
        },
        castOutfitWorn: ((castId, input) => {
          const id = castId?.trim();
          if (!id) return;
          const castName = bundle.cast.find(entry => entry.id === id)?.name?.trim();
          (records.outfitWorn ??= []).push({
            castId: id,
            ...(castName ? { castName } : {}),
            ...input,
          });
        }) as DayTakeSteps['record']['castOutfitWorn'],
        syncIdentity: noop,
        takeShadow: noop,
        draftFields: noop,
        playerSlotRender: noop as DayTakeSteps['record']['playerSlotRender'],
        partnerFaceSent: face => {
          sentPartnerFace = face;
        },
      },
      faceOps: serverFacePlateOps({
        comfyUrl: deps.comfyUrl,
        ...(deps.userId !== undefined ? { userId: deps.userId } : {}),
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      }),
      checkReference: checkReferenceOnServer,
      standIn: {
        io,
        waitForPromptIds: plateDeps.waitForPromptIds,
        resultUrl: plateDeps.resultUrl,
      },
      io,
      dressPlate: plateDeps,
      ...deps.steps,
    },
  };
  const slot = slots[0]!;
  // CASTCUT_TEST_SEED (test only): the take's own draws seeded, as #190's golden test does on the
  // page. A caller's drawRandom wins; unset, the take draws with Math.random as before.
  const testDraws = options?.drawRandom ? undefined : testSeedRandom('take-draw');
  await runDayTake(ctx, slot, {
    manageBusy: false,
    byPlayer: true,
    ...options,
    ...(testDraws ? { drawRandom: testDraws } : {}),
  });
  const after = sceneSlotOf(state.sceneTool.slots);
  return {
    error,
    report: {
      ...(lastPrompt ? { prompt: lastPrompt } : {}),
      ...(queueNotes.length > 0 ? { queueNotes } : {}),
      ...(poseGuideExpectRef.current?.[after.id]
        ? {
            drawnPeople: poseGuideExpectRef.current[after.id]!.keypoints.length,
            poseExpectation: poseGuideExpectRef.current[after.id],
          }
        : {}),
      slot: after,
      toolSettings,
      ...(plateDeps.waitForPromptIds && plateDeps.resultUrl
        ? {
            edit: {
              send: plateDeps.sendComfyUi,
              wait: plateDeps.waitForPromptIds,
              resultUrl: plateDeps.resultUrl,
            },
          }
        : {}),
      ...(character ? { character } : {}),
      leadNoun,
      ...(records.outfitWorn || records.poseQueued ? { records } : {}),
      plate: plate ? { filename: plate.filename, imageUrl: plate.imageUrl } : null,
      ...(plate ? { bodyPlate: plate } : {}),
      ...(sentPartnerFace ? { partnerFace: sentPartnerFace } : {}),
      wardrobeLabel: wardrobeLabelFor,
    },
  };
}
