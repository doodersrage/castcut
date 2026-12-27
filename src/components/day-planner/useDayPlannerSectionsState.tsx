'use client';
/* eslint-disable react-hooks/preserve-manual-memoization -- moved here as they were from
   DayPlannerToolSections (no behaviour change); the app doesn't build with the React Compiler, and
   its lint reads this hook's hand-made memos differently from the component they came from. */

import { useShortDialogue } from '@/components/day-planner/useShortDialogue';
import { useShortMoments } from '@/components/day-planner/ShortMomentScene';
import { useDayShort } from '@/components/day-planner/DayShort';
import { useLocations } from '@/components/location/useLocations';
import { useCommandActions } from '@/hooks/useCommandActions';
import { dayCommandActions } from '@/lib/play/command-actions';
import type { DaySlot } from '@/lib/day/planner';
import { useDayCutReadiness, useDayPlannerBatchPlan } from '@/hooks/useDayPlannerShotIdentity';
import { applyCutShotEdits } from '@/lib/film/cut-plan';
import { clipUrlIsVideo } from '@/lib/clip/media-kind';
import type { KeyedShot } from '@/lib/film/cut-plan';
import SharedToolControls from '@/components/SharedToolControls';
import type { ImageLightboxState } from '@/components/ui/ImageLightbox';
import type { FixAreaTarget } from '@/lib/edit/fix-area-client';
import {
  buildDayProgressLightboxState,
  daySessionStatusLine,
  daySlotProgressState,
  type DaySlotId,
} from '@/lib/day/planner';
import { dayQualityPresetLabel } from '@/lib/day/quality-preset';
import type { useDayPlannerToolOrchestration } from '@/hooks/useDayPlannerToolOrchestration';
import { useDayQualityPreset } from '@/hooks/day-planner/useDayQualityPreset';
import type { ImageLightboxSlideChrome } from '@/components/ui/image-lightbox/types';
import { useWardrobeGarmentThumbManifestGeneration } from '@/hooks/useWardrobeGarmentThumbManifest';
import { welcomeSampleFilmShots } from '@/lib/film/welcome-sample-film';
import { changePageAddress } from '@/lib/app/page-address';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import DayEndPoseControl from '@/components/day-planner/DayEndPoseControl';
import { useDayOpenAsScene } from '@/hooks/day-planner/useDayOpenAsScene';
import DayClothingPicker, {
  type DayClothingPickerVm,
} from '@/components/day-planner/DayClothingPicker';
import { type DaySetupSheetVm } from '@/components/day-planner/DaySetupSheet';
import { dayClothingView } from '@/components/day-planner/DayOutfitRow';
import { usePlaySoftAdvance } from '@/hooks/usePlaySoftAdvance';
import {
  hasCompletedFirstFilm,
  loadPlayMetrics,
  PLAY_METRICS_UPDATED_EVENT,
} from '@/lib/play/metrics';
import { deriveDayPhase } from '@/lib/play/step-machine';
import { useRenderBackend } from '@/lib/engine/render-backend-status';
import { shortShotRows } from '@/lib/day/short-shot-list';
import { shortHasMoments, shortSetupSummary } from '@/lib/day/short-setup';
import { shortTimeOf } from '@/lib/day/planner';
import { useAdvancedChecksLink } from '@/components/day-planner/useAdvancedChecksLink';
import { useShortSetupDisclosure } from '@/components/day-planner/ShortSetupLine';
import { shortMainAction, shortRenderBusy, shortRunPart } from '@/lib/day/short-main-action';

const ACCENT = 'teal' as const;
const TOOL_ID = 'day' as const;

function subscribePlayMetrics(onStoreChange: () => void) {
  if (typeof window === 'undefined') {
    return () => undefined;
  }
  window.addEventListener(PLAY_METRICS_UPDATED_EVENT, onStoreChange);
  return () => window.removeEventListener(PLAY_METRICS_UPDATED_EVENT, onStoreChange);
}

type ViewModel = ReturnType<typeof useDayPlannerToolOrchestration>;
export type Props = ViewModel & { description: string };

/**
 * Short's page state: everything DayPlannerToolSections and its sections read, worked out from
 * the page's view model (split out of DayPlannerToolSections.tsx, which was 1,800 lines; no
 * behaviour change: the same hooks in the same order).
 */
export function useDayPlannerSectionsState({ description, ...vm }: Props) {
  useWardrobeGarmentThumbManifestGeneration();
  const {
    shared,
    toolSettings,
    updateShared,
    updateToolSettings,
    updateSwitchesByHand,
    output,
    setOutput,
    copied,
    setCopied,
    error,
    setError,
    filmGuideHref,
    busy,
    activeSlotId,
    setActiveSlotId,
    assemblingFilm,
    filmStatus,
    season,
    seasonStitching,
    seasonStatus,
    stitchSeason,
    startNewSeason,
    filmNeedsCast,
    slots,
    stills,
    watchPlaylist,
    activeSlot,
    character,
    addVoiceToSlot,
    slotMedia,
    silentClipSlotIds,
    addSoundToSilentClips,
    voicingSlotId,
    extendSlotClip,
    extendRequestFor,
    extending,
    extendResult,
    selectedModel,
    plate,
    hasPlate,
    isolateSubject,
    isolatePending,
    isolateBusy,
    isolateStatus,
    platePreviewUrl,
    setIsolateSubject,
    allowCompanions,
    dayLength,
    setDayLength,
    autoReviewStills,
    setAutoReviewStills,
    redoPoseMisses,
    setRedoPoseMisses,
    poseMissRedo,
    setPoseMissRedo,
    poseRedoStatus,
    poseRedoMarks,
    bestOfTwoHardPoses,
    setBestOfTwoHardPoses,
    twoTakesIntimate,
    setTwoTakesIntimate,
    bestOfTwoStatus,
    twoTakesOrderStatus,
    bestEnginePerPose,
    setBestEnginePerPose,
    posePriority,
    setPosePriority,
    identityBoost,
    setIdentityBoost,
    faceFinish,
    setFaceFinish,
    faceFinishStatus,
    afterChecksStatus,
    checkMarks,
    partnerOutfit,
    setCheckMarks,
    widescreenFilm,
    setWidescreenFilm,
    wideStills,
    setWideStills,
    qualityStatus,
    qualityLedger,
    clipChecks,
    flaggedRetryCount,
    retryFlagged,
    uploadCastPlate,
    redoSlotSameSeed,
    keepPreviousTake,
    dropPreviousTake,
    pickTwoTake,
    showWaitedTake,
    looksWrongSlot,
    fixAreaTargetForSlot,
    plateUploading,
    plateUploadError,
    makeCastPlate,
    makePlateStatus,
    dayMood,
    setDayMood,
    setIntimatePlayful,
    partnerCharacterId,
    partnerOptions,
    setPartnerCharacterId,
    partnerTwoWomen,
    leadNoun,
    partnerStandInUrl,
    partnerSentFaceUrl,
    newPartnerStandIn,
    keepPartnerAsCast,
    dayWeather,
    setDayWeather,
    people,
    setPeople,
    intimateEnabled,
    intimateMix,
    shortFollow,
    answerShortFollow,
    dismissShortFollow,
    suggestDayScenes,
    writeDayFromIdea,
    leaveDayEvent,
    rerollActiveSlotScene,
    queueBlockReason,
    poseGuideLine,
    dressPlateStatus,
    dressPlatePreviewUrl,
    redoDressPlate,
    keeperStandIn,
    makeStandingPicture,
    poseGuidePreviews,
    wardrobeOptions,
    wardrobeReady,
    wardrobeCategoryFilter,
    filteredWardrobeOptions,
    actions,
    updateSlot,
    poseMissViews,
    wardrobeLabelFor,
    queueSlot,
    queueAll,
    animateSlot,
    previewSlotClip,
    animateAllClips,
    animateAllDraft,
    setAnimateAllDraft,
    animateAllOffersDraft,
    dubDay,
    endPoseStatus,
    endPoseReposingSlotId,
    endPoseSupportedFor,
    activeEndPoseFor,
    pickEndPoseStill,
    clearEndPose,
    reposeEndPose,
    addCloseUps,
    cutProblems,
    setAsideDay,
    canUndoPlan,
    canRedoPlan,
    undoPlanLabel,
    redoPlanLabel,
    undoPlan,
    redoPlan,
    bringBackSetAsideDay,
    dismissSetAsideDay,
    resolveCutProblems,
    saveFilmToCast,
    goRoleplay,
    completedShotCount,
    fittingWardrobe,
    leanChrome,
    seedDemoStills,
    firstCutCelebrate,
    shareLastCut,
    saveFilmPoster,
    posterBusy,
    remixSameLookDay,
    remixThemeDay,
    remixNewOutfitDay,
    startTomorrow,
    writingTomorrow,
    filmCutOptions,
    garmentUploading,
    garmentScanStatus,
    applyCustomGarment,
    applyFootwearPhoto,
    clearCustomGarment,
    rescanCustomGarment,
    saveCurrentCustomGarment,
    applySavedCustomGarment,
    removeSavedCustomGarment,
    selectSlotWardrobe,
    differingSlotIds,
    handoffKeptSlotIds,
    slotDiffers,
    applyDayOutfitEverywhere,
    applyHandoffOutfitEverywhere,
    dismissHandoffNotice,
    applyDayOutfitToSlot,
    chooseDayLook,
    selectDayWardrobe,
  } = vm;
  // Open as Scene (slot sheet): this shot on its own on the Scene page (day/scenes.ts).
  const openAsScene = useDayOpenAsScene({ character, toolSettings, slots, stills, setError });
  const hasCustomGarment = Boolean(toolSettings.customGarmentImageUrl?.trim());
  const [sampleWatch, setSampleWatch] = useState(false);
  // The board as cards, or as the script's shot list (2026-11-12) — a Short with a script only.
  const [boardView, setBoardView] = useState<'cards' | 'list'>('cards');
  const [progressLightbox, setProgressLightbox] = useState<ImageLightboxState | null>(null);
  const [fixAreaTarget, setFixAreaTarget] = useState<FixAreaTarget | null>(null);
  // Nothing renders while ComfyUI is down (the shell's banner says why); Animate all also stops
  // being the main button when ComfyUI lacks the clip files.
  const renderOffline = useRenderBackend().state === 'offline';
  const [animateFilesMissing, setAnimateFilesMissing] = useState(false);
  const [progressLightboxSlotIds, setProgressLightboxSlotIds] = useState<DaySlotId[]>([]);
  const [slotSheetOpen, setSlotSheetOpen] = useState(false);
  // Location records (M8): the Location picker, and the place a Setting photo is kept on.
  const locations = useLocations();
  const [setupOpen, setSetupOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedId = useId();
  const { softAdvance, cancelSoftAdvance } = usePlaySoftAdvance();
  const sampleShots = useMemo(() => welcomeSampleFilmShots(), []);
  const quality = useDayQualityPreset({
    shared,
    updateShared,
    toolSettings,
    updateToolSettings: updateSwitchesByHand,
  });
  // The Day's short (DayShort.tsx): Make the short in the action bar, Its short under the cards.
  const short = useDayShort({
    character,
    toolSettings,
    slots,
    stills,
    updateDay: updateToolSettings,
  });
  // A linked Short's moments as its script has them (Step 5b-i): another voice, more shots.
  const shortMoments = useShortMoments(
    short.link,
    short.castId,
    JSON.stringify([
      short.sync.scriptName,
      slots,
      stills.map(still => [still.slotId, still.promptId, still.status]),
    ])
  );
  const shotRows = useMemo(
    () => shortShotRows(shortMoments.moments, shortMoments.flagged),
    [shortMoments.moments, shortMoments.flagged]
  );
  // Write it, with dialogue (Step 5c): each moment's scene written with its lines.
  const shortDialogue = useShortDialogue({ character, updateDay: updateToolSettings });
  const slotTotal = slots.length || 4;
  const completedClipCount = useMemo(
    () =>
      stills.filter(entry => entry.clipStatus === 'completed' && Boolean(entry.clipUrl?.trim()))
        .length,
    [stills]
  );
  const dayStatusLine = daySessionStatusLine({
    hasPlate,
    dayMood,
    intimateMix,
    completedStills: completedShotCount,
    completedClips: completedClipCount,
    slotTotal,
    kitLabel: wardrobeLabelFor(activeSlot.wardrobeId),
  });
  const cutCoachEligible = completedShotCount > 0 && !firstCutCelebrate && !assemblingFilm;
  // In the page, not stuck over it: it followed the scroll and players hid it, and with it Cut
  // options. The old Hide setting is ignored, so the banner is back for them.
  const showCutCoach = cutCoachEligible;
  const queueBlocked = Boolean(queueBlockReason) || renderOffline;
  const shownQueueBlockReason = renderOffline
    ? 'ComfyUI is offline — Queue and Animate wait until it’s back.'
    : queueBlockReason;
  const canAnimateAll =
    completedShotCount > 0 &&
    completedClipCount < completedShotCount &&
    !firstCutCelebrate &&
    !assemblingFilm;
  // Command palette while Day is open: the same handlers as Queue day and Animate all.
  useCommandActions(
    dayCommandActions({
      completedShotCount,
      busy,
      queueBlocked,
      canAnimateAll,
      renderOffline,
      queueAll: () => void queueAll(),
      animateAll: () => void animateAllClips(),
    })
  );
  // End pose in the slot sheet — only when this ComfyUI can pin a last frame on the clip engine.
  const endPoseControl = endPoseSupportedFor(activeSlot.id) ? (
    <DayEndPoseControl
      key={activeSlot.id}
      slot={activeSlot}
      slots={slots}
      stills={stills}
      endPose={activeEndPoseFor(activeSlot.id)}
      busy={busy}
      reposing={endPoseReposingSlotId === activeSlot.id}
      status={endPoseStatus}
      onPick={fromSlotId => pickEndPoseStill(activeSlot.id, fromSlotId)}
      onRepose={words => void reposeEndPose(activeSlot.id, words)}
      onClear={() => clearEndPose(activeSlot.id)}
    />
  ) : null;
  const showReelCut = !showCutCoach && !firstCutCelebrate;
  const showDemoEscape = completedShotCount === 0;
  const showSampleEscape = watchPlaylist.length === 0;
  const firstFilmDone = useSyncExternalStore(
    subscribePlayMetrics,
    () => hasCompletedFirstFilm(loadPlayMetrics()),
    () => false
  );
  const dayPhase = deriveDayPhase({
    completedStills: completedShotCount,
    completedClips: completedClipCount,
    firstFilmDone,
    filmNeedsCast,
    campaignCompleted: firstCutCelebrate || firstFilmDone,
    slotCount: slots.length,
  });
  const batchPlan = useDayPlannerBatchPlan({
    slots,
    stills,
    model: shared.model,
  });
  const cutReadiness = useDayCutReadiness({
    slots,
    stills,
    shotKeys: applyCutShotEdits(watchPlaylist as KeyedShot[], filmCutOptions.shotEdits).map(
      shot => shot.key
    ),
    reviewOn: autoReviewStills,
  });
  // The one solid button (owner's item 4): by the short's state (short-main-action.ts).
  const shortRun = shortRunPart({ runHere: short.runHere, state: short.progress?.state });
  const mainAction = shortMainAction({
    busy:
      busy ||
      assemblingFilm ||
      Boolean(voicingSlotId) ||
      Boolean(extending) ||
      Boolean(slotMedia.busy) ||
      shortRenderBusy(stills) ||
      shortRun.busy,
    firstCut: firstCutCelebrate,
    runWaiting: shortRun.waiting,
    stills: completedShotCount,
    slotTotal,
    clips: completedClipCount,
    canAnimate: canAnimateAll && !animateFilesMissing && !renderOffline,
  });
  // Animate opens a sheet: the engine, and the direction to edit (DayAnimateSheet).
  const [animateTarget, setAnimateTarget] = useState<DaySlot | null>(null);
  const galleryFilmHref = character
    ? `/gallery?character=${encodeURIComponent(character.id)}&derivedKind=film`
    : '/gallery';
  const watchCastHref = character
    ? `/characters/${encodeURIComponent(character.id)}?media=films`
    : '/characters';
  // What is worn, readable without opening a sheet: the whole Day's, and this slot's.
  const clothingView = dayClothingView({
    dayKitId: shared.lockedWardrobeId,
    slotKitId: activeSlot.wardrobeId,
    photoUrl: hasCustomGarment ? toolSettings.customGarmentImageUrl : null,
    footwear: toolSettings.footwear,
    footwearImageUrl: toolSettings.footwearImageUrl,
    labelFor: wardrobeLabelFor,
  });

  const openSlotSheet = useCallback(
    (slotId: DaySlotId) => {
      setActiveSlotId(slotId);
      setSlotSheetOpen(true);
    },
    [setActiveSlotId]
  );
  // ?slot=<id> (Cut's "Fix the line", a shared link): that slot's sheet opens once the plan is in.
  const deepSlotDone = useRef(false);
  useEffect(() => {
    if (deepSlotDone.current || !slots.length) return;
    const wanted = new URLSearchParams(window.location.search).get('slot')?.trim();
    if (!wanted || !slots.some(slot => slot.id === wanted)) {
      deepSlotDone.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      deepSlotDone.current = true;
      openSlotSheet(wanted as DaySlotId);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [openSlotSheet, slots]);

  // Keys on the board (not while typing, nor with a dialog or the slot sheet open): ← → the
  // slot before / after, Enter edits it, Q queues (or requeues) it, A animates its still.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (target &&
          (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) ||
        slotSheetOpen ||
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }
      const index = slots.findIndex(slot => slot.id === activeSlotId);
      const slot = slots[index];
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const next =
          slots[
            Math.max(0, Math.min(slots.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1)))
          ];
        if (next) {
          event.preventDefault();
          setActiveSlotId(next.id);
          document
            .querySelector(`[data-testid="day-progress-${CSS.escape(next.id)}"]`)
            ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        return;
      }
      if (!slot) return;
      const key = event.key.toLowerCase();
      if (event.key === 'Enter' && target?.tagName !== 'BUTTON' && target?.tagName !== 'A') {
        event.preventDefault();
        openSlotSheet(slot.id);
      } else if (key === 'q' && !busy && !queueBlocked) {
        event.preventDefault();
        void queueSlot(slot, { byPlayer: true });
      } else if (key === 'a' && !busy) {
        const still = stills.find(entry => entry.slotId === slot.id);
        if (daySlotProgressState(still) === 'done') {
          event.preventDefault();
          setAnimateTarget(slot);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    activeSlotId,
    busy,
    openSlotSheet,
    queueBlocked,
    queueSlot,
    setActiveSlotId,
    slotSheetOpen,
    slots,
    stills,
  ]);

  const openProgressLightbox = useCallback(
    (slotId: string) => {
      const next = buildDayProgressLightboxState(slots, stills, slotId, (url, still) =>
        clipUrlIsVideo(url, { promptId: still.clipPromptId })
      );
      if (!next) {
        return;
      }
      setProgressLightboxSlotIds(next.slotIds);
      setProgressLightbox({
        images: next.images,
        titles: next.titles,
        originalImages: next.images,
        mediaKinds: next.mediaKinds,
        index: next.index,
        title: next.title,
      });
    },
    [slots, stills]
  );

  const progressLightboxSlideChrome = useMemo((): ImageLightboxSlideChrome | null => {
    if (!progressLightbox || progressLightboxSlotIds.length === 0) {
      return null;
    }
    const slotId = progressLightboxSlotIds[progressLightbox.index];
    const slot = slotId ? slots.find(entry => entry.id === slotId) : undefined;
    if (!slot) {
      return null;
    }
    const fixTarget = fixAreaTargetForSlot(slot.id);
    return {
      showRequeue: true,
      showSeedVariation: false,
      showImprove: false,
      showCompose: false,
      showInpaint: false,
      showUseStack: false,
      showUsePromptStack: false,
      showUseFace: false,
      onRequeue: () => {
        void queueSlot(slot, { byPlayer: true });
      },
      fixArea: fixTarget
        ? {
            ...fixTarget,
            // The lightbox's slides were built from the old picture: close it once swapped.
            onUse: async result => {
              await fixTarget.onUse(result);
              setProgressLightbox(null);
              setProgressLightboxSlotIds([]);
            },
          }
        : null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rebuilds the lightbox when the stills land
  }, [fixAreaTargetForSlot, progressLightbox, progressLightboxSlotIds, queueSlot, slots, stills]);

  // A deep link that lands with a plan to edit opens the first slot's sheet.
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    let cancelled = false;
    scheduleAfterCommit(() => {
      if (cancelled) {
        return;
      }
      const params = new URLSearchParams(window.location.search);
      if (params.get('edit') === '1') {
        setSlotSheetOpen(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Cut is the film's own step (/cut): arriving from here, the Day's shots are picked.
  const cutHref = '/cut?from=day';
  // Cut's "Start tomorrow on Day" (?tomorrow=1): write the next Day once, then drop the param.
  const tomorrowAsked = useRef(false);
  useEffect(() => {
    if (tomorrowAsked.current || !character?.id) return;
    if (new URLSearchParams(window.location.search).get('tomorrow') !== '1') return;
    tomorrowAsked.current = true;
    changePageAddress({ tomorrow: undefined });
    void startTomorrow();
  }, [character?.id, startTomorrow]);

  const engineControls = (
    <SharedToolControls
      shared={shared}
      onModelChange={model => updateShared({ model })}
      onDetailChange={detail => updateShared({ detail })}
      onWorkflowPresetChange={id => updateShared({ selectedWorkflowFileId: id })}
      showWardrobeOption={false}
      seedLlmWithIngredients={false}
      autoFixRules={shared.autoFixRules !== false}
      onAutoFixRulesChange={value => updateShared({ autoFixRules: value })}
      recommendFromText={output}
      toolId={TOOL_ID}
      qualitySetBy={{
        label: dayQualityPresetLabel(quality.preset),
        hint: 'Change it in the plan bar above the board; Good / Best by hand under Advanced.',
      }}
      preferEditModels={hasPlate}
      onSharedSettingsChange={updateShared}
      variant="roleplay"
    />
  );

  const clothingVm: DayClothingPickerVm = {
    shared,
    toolSettings,
    updateToolSettings,
    busy,
    activeSlot,
    filteredWardrobeOptions,
    wardrobeOptions,
    wardrobeReady,
    wardrobeCategoryFilter,
    garmentUploading,
    garmentScanStatus,
    applyCustomGarment,
    applyFootwearPhoto,
    clearCustomGarment,
    rescanCustomGarment,
    saveCurrentCustomGarment,
    applySavedCustomGarment,
    removeSavedCustomGarment,
    selectSlotWardrobe,
    selectDayWardrobe,
    setError,
  };
  const setupVm: DaySetupSheetVm = {
    character,
    hasPlate,
    shared,
    updateShared,
    setError,
    plate,
    platePreviewUrl,
    activeSlot,
    busy,
    isolateSubject,
    isolateBusy,
    isolateStatus,
    isolatePending,
    setIsolateSubject,
    uploadCastPlate,
    makeCastPlate,
    makePlateStatus,
    plateUploading,
    plateUploadError,
  };
  // The Clothing picker for this slot (its own kit) or, from the Look & clothing row, for the
  // whole Day (the session's outfit lock) — DayClothingPicker, shared with Scene.
  const clothingPicker = (scope: 'slot' | 'day' = 'slot') => (
    <DayClothingPicker vm={clothingVm} scope={scope} accent={ACCENT} />
  );
  // The moments come first (owner brief 2026-12-11): once the short has moments, the idea box,
  // the plan bar, the held chips and the clothing row fold into one line (ShortSetupLine).
  const setup = useShortSetupDisclosure(
    shortHasMoments({ slots, stills, scriptMoments: shortMoments.moments.length })
  );
  // A note's Checks link (NoteText, ?advanced=checks): the setup and the drawer open at Checks.
  const showSetup = setup.show;
  useAdvancedChecksLink(
    useCallback(() => {
      showSetup();
      setAdvancedOpen(true);
    }, [showSetup])
  );
  const setupParts = shortSetupSummary({
    withIdea: true,
    moments: slots.length,
    time: shortTimeOf(slots),
    dayMood,
    people,
    fromScript: shortMoments.moments.length > 0,
    weather: dayWeather,
    quality: quality.preset,
    hasPlate,
    faceFinish,
    clothing: clothingView.day.summary,
  });

  return {
    setup,
    setupParts,
    description,
    vm,
    actions,
    activeEndPoseFor,
    activeSlot,
    activeSlotId,
    addCloseUps,
    addSoundToSilentClips,
    addVoiceToSlot,
    advancedId,
    advancedOpen,
    afterChecksStatus,
    allowCompanions,
    animateAllClips,
    animateAllDraft,
    animateAllOffersDraft,
    animateFilesMissing,
    animateSlot,
    animateTarget,
    applyCustomGarment,
    applyDayOutfitEverywhere,
    applyDayOutfitToSlot,
    applyFootwearPhoto,
    applyHandoffOutfitEverywhere,
    applySavedCustomGarment,
    assemblingFilm,
    autoReviewStills,
    batchPlan,
    bestEnginePerPose,
    bestOfTwoHardPoses,
    bestOfTwoStatus,
    boardView,
    bringBackSetAsideDay,
    busy,
    canAnimateAll,
    mainAction,
    canRedoPlan,
    canUndoPlan,
    cancelSoftAdvance,
    character,
    checkMarks,
    chooseDayLook,
    clearCustomGarment,
    clearEndPose,
    clipChecks,
    clothingPicker,
    clothingView,
    clothingVm,
    completedClipCount,
    completedShotCount,
    copied,
    cutCoachEligible,
    cutHref,
    cutProblems,
    cutReadiness,
    dayLength,
    dayMood,
    dayPhase,
    dayStatusLine,
    dayWeather,
    deepSlotDone,
    differingSlotIds,
    dismissHandoffNotice,
    dismissSetAsideDay,
    dressPlatePreviewUrl,
    dressPlateStatus,
    dropPreviousTake,
    dubDay,
    endPoseControl,
    endPoseReposingSlotId,
    endPoseStatus,
    endPoseSupportedFor,
    engineControls,
    error,
    extendRequestFor,
    extendResult,
    extendSlotClip,
    extending,
    faceFinish,
    faceFinishStatus,
    filmCutOptions,
    filmGuideHref,
    filmNeedsCast,
    filmStatus,
    filteredWardrobeOptions,
    firstCutCelebrate,
    firstFilmDone,
    fittingWardrobe,
    fixAreaTarget,
    fixAreaTargetForSlot,
    flaggedRetryCount,
    galleryFilmHref,
    garmentScanStatus,
    garmentUploading,
    goRoleplay,
    handoffKeptSlotIds,
    hasCustomGarment,
    hasPlate,
    identityBoost,
    intimateEnabled,
    intimateMix,
    shortFollow,
    answerShortFollow,
    dismissShortFollow,
    isolateBusy,
    isolatePending,
    isolateStatus,
    isolateSubject,
    keepPartnerAsCast,
    keepPreviousTake,
    keeperStandIn,
    leadNoun,
    leanChrome,
    leaveDayEvent,
    locations,
    looksWrongSlot,
    makeCastPlate,
    makePlateStatus,
    makeStandingPicture,
    newPartnerStandIn,
    openAsScene,
    openProgressLightbox,
    openSlotSheet,
    output,
    partnerCharacterId,
    partnerOptions,
    partnerOutfit,
    partnerSentFaceUrl,
    partnerStandInUrl,
    partnerTwoWomen,
    people,
    pickEndPoseStill,
    pickTwoTake,
    showWaitedTake,
    plate,
    platePreviewUrl,
    plateUploadError,
    plateUploading,
    poseGuideLine,
    poseGuidePreviews,
    poseMissRedo,
    poseMissViews,
    posePriority,
    poseRedoMarks,
    poseRedoStatus,
    posterBusy,
    previewSlotClip,
    progressLightbox,
    progressLightboxSlideChrome,
    progressLightboxSlotIds,
    quality,
    qualityLedger,
    qualityStatus,
    queueAll,
    queueBlockReason,
    queueBlocked,
    queueSlot,
    redoDressPlate,
    redoPlan,
    redoPlanLabel,
    redoPoseMisses,
    redoSlotSameSeed,
    remixNewOutfitDay,
    remixSameLookDay,
    remixThemeDay,
    removeSavedCustomGarment,
    renderOffline,
    reposeEndPose,
    rerollActiveSlotScene,
    rescanCustomGarment,
    resolveCutProblems,
    retryFlagged,
    sampleShots,
    sampleWatch,
    saveCurrentCustomGarment,
    saveFilmPoster,
    saveFilmToCast,
    season,
    seasonStatus,
    seasonStitching,
    seedDemoStills,
    selectDayWardrobe,
    selectSlotWardrobe,
    selectedModel,
    setActiveSlotId,
    setAdvancedOpen,
    setAnimateAllDraft,
    setAnimateFilesMissing,
    setAnimateTarget,
    setAsideDay,
    setAutoReviewStills,
    setBestEnginePerPose,
    setBestOfTwoHardPoses,
    setBoardView,
    setCheckMarks,
    setCopied,
    setDayLength,
    setDayMood,
    setDayWeather,
    setError,
    setFaceFinish,
    setFixAreaTarget,
    setIdentityBoost,
    setIntimatePlayful,
    setIsolateSubject,
    setOutput,
    setPartnerCharacterId,
    setPeople,
    setPoseMissRedo,
    setPosePriority,
    setProgressLightbox,
    setProgressLightboxSlotIds,
    setRedoPoseMisses,
    setSampleWatch,
    setSetupOpen,
    setSlotSheetOpen,
    setTwoTakesIntimate,
    setWideStills,
    setWidescreenFilm,
    setupOpen,
    setupVm,
    shareLastCut,
    shared,
    short,
    shortDialogue,
    shortMoments,
    shotRows,
    showCutCoach,
    showDemoEscape,
    showReelCut,
    showSampleEscape,
    shownQueueBlockReason,
    silentClipSlotIds,
    slotDiffers,
    slotMedia,
    slotSheetOpen,
    slotTotal,
    slots,
    softAdvance,
    startNewSeason,
    startTomorrow,
    stills,
    stitchSeason,
    suggestDayScenes,
    tomorrowAsked,
    toolSettings,
    twoTakesIntimate,
    twoTakesOrderStatus,
    undoPlan,
    undoPlanLabel,
    updateShared,
    updateSlot,
    updateSwitchesByHand,
    updateToolSettings,
    uploadCastPlate,
    voicingSlotId,
    wardrobeCategoryFilter,
    wardrobeLabelFor,
    wardrobeOptions,
    wardrobeReady,
    watchCastHref,
    watchPlaylist,
    wideStills,
    widescreenFilm,
    writeDayFromIdea,
    writingTomorrow,
  };
}

export type DayPlannerSectionsState = ReturnType<typeof useDayPlannerSectionsState>;
