'use client';

import { shortEmptyKitLabel } from '@/lib/app/ui-labels';
import { useAdvancedChecksLink } from '@/components/day-planner/useAdvancedChecksLink';
import { useLocations } from '@/components/location/useLocations';
import DayDubControl from '@/components/day-planner/DayDubControl';
import { useCommandActions } from '@/hooks/useCommandActions';
import { dayCommandActions } from '@/lib/play/command-actions';
import DayContinuityLocks from '@/components/day-planner/DayContinuityLocks';
import DaySetAsideBanner from '@/components/day-planner/DaySetAsideBanner';
import DayPlanUndo from '@/components/day-planner/DayPlanUndo';
import type { DaySlot } from '@/lib/day/planner';
import DayAnimateSheet from '@/components/day-planner/DayAnimateSheet';
import { dayAnimateOptions, dayAnimateSettingsPatch } from '@/lib/day/clip-length';
import { dayContinuityLocks } from '@/lib/day/continuity-locks';
import { useDayCutReadiness, useDayPlannerBatchPlan } from '@/hooks/useDayPlannerShotIdentity';
import CutReadinessNotes from '@/components/CutReadinessNotes';
import { applyCutShotEdits } from '@/lib/film/cut-plan';
import { useRenderBackend } from '@/lib/engine/render-backend-status';
import { clipUrlIsVideo } from '@/lib/clip/media-kind';
import DayEndPoseControl from '@/components/day-planner/DayEndPoseControl';
import PlateStanceNudge from '@/components/character/PlateStanceNudge';
import { continueDayAsStoryHref } from '@/lib/day/story-seed';
import type { KeyedShot } from '@/lib/film/cut-plan';
import CutProblemsDialog from '@/components/CutProblemsDialog';
import { useShortDialogue } from '@/components/day-planner/useShortDialogue';
import ShortMomentScene, {
  ShortClipFailedBadge,
  ShortStaleTakeBadge,
  ShortTwoVersionsBadge,
  useShortMoments,
} from '@/components/day-planner/ShortMomentScene';
import { DayShortPanel, useDayShort } from '@/components/day-planner/DayShort';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import CharacterOsPicker from '@/components/shared-tool-controls/CharacterOsPicker';
import FilmWatchPlayer from '@/components/FilmWatchPlayer';
import TaskRequirementsCard from '@/components/TaskRequirementsCardLazy';
import { ShortSceneSwitchesAsk } from '@/components/day-planner/ShortSceneSwitchesAsk';
import DayAdvancedDrawer, {
  DayQualityStatusLines,
} from '@/components/day-planner/DayAdvancedDrawer';
import DayPartnerRow from '@/components/day-planner/DayPartnerRow';
import ShortFollowNote from '@/components/day-planner/ShortFollowNote';
import DayPlanBar, { DayMoodHints } from '@/components/day-planner/DayPlanBar';
import DayRemixMenu from '@/components/day-planner/DayRemixMenu';
import DaySeriesPanel from '@/components/day-planner/DaySeriesPanel';
import DayPlayPhaseStrip from '@/components/day-planner/DayPlayPhaseStrip';
import DaySetupChip from '@/components/day-planner/DaySetupChip';
import DaySlotBoard from '@/components/day-planner/DaySlotBoard';
import DaySlotSheet from '@/components/day-planner/DaySlotSheet';
import { useDayOpenAsScene } from '@/hooks/day-planner/useDayOpenAsScene';
import DayOutfitRow, { dayClothingView } from '@/components/day-planner/DayOutfitRow';
import PlayGetStartedCard from '@/components/play/PlayGetStartedCard';
import UploadButton from '@/components/ui/UploadButton';
import DayStatusStrip from '@/components/day-planner/DayStatusStrip';
import PlaySoftAdvanceBanner from '@/components/PlaySoftAdvanceBanner';
import SharedToolControls from '@/components/SharedToolControls';
import ActionMenu, { ACTION_MENU_ITEM_CLASS } from '@/components/ui/ActionMenu';
import { Choice, MainButton, NavLink, StepButton, StepOrMain } from '@/components/ui/clickables';
import { animateAllReason, quickStillsReason } from '@/lib/day/short-action-reasons';
import DayIdeaRow from '@/components/day-planner/DayIdeaRow';
import ShortSetupLine, { useShortSetupDisclosure } from '@/components/day-planner/ShortSetupLine';
import { shortHasMoments, shortSetupSummary } from '@/lib/day/short-setup';
import { shortMainAction, shortRenderBusy, shortRunPart } from '@/lib/day/short-main-action';
import { activeDayEvent } from '@/lib/day/event';
import { ChipButton, FieldError } from '@/components/ui/Field';
import type { ImageLightboxState } from '@/components/ui/ImageLightbox';
import type { FixAreaTarget } from '@/lib/edit/fix-area-client';
import type { ImageLightboxSlideChrome } from '@/components/ui/image-lightbox/types';
import SideSheet from '@/components/ui/SideSheet';
import { CollapsibleSection } from '@/components/ui/ToolPageShell';
import ClothingPicker from '@/components/wardrobe/ClothingPickerLazy';
import { usePlaySoftAdvance } from '@/hooks/usePlaySoftAdvance';
import { useDayQualityPreset } from '@/hooks/day-planner/useDayQualityPreset';
import type { useDayPlannerToolOrchestration } from '@/hooks/useDayPlannerToolOrchestration';
import {
  buildDayProgressLightboxState,
  daySessionStatusLine,
  type DaySlotId,
  isDayAdultMood,
  shortTimeOf,
  slotsAtTime,
} from '@/lib/day/planner';
import { dayQualityPresetLabel } from '@/lib/day/quality-preset';
import { fittingSwipeNeighbor } from '@/lib/fitting/room';
import {
  resolveFilmFailurePlaybook,
  resolveQueueFailureGuideLabel,
} from '@/lib/queue/failure-playbook';
import { toMobileStudioHref } from '@/lib/app/mobile-studio';
import { welcomeSampleFilmShots } from '@/lib/film/welcome-sample-film';
import {
  countWardrobeOptionsForFilter,
  normalizeWardrobeCategoryFilter,
  wardrobeCategoryFilterOptions,
} from '@/lib/wardrobe/catalog-ui';
import { useWardrobeGarmentThumbManifestGeneration } from '@/hooks/useWardrobeGarmentThumbManifest';
import {
  buildWardrobeKitPickerDeck,
  resolveWardrobeGarmentThumbUrl,
} from '@/lib/wardrobe/garment-thumbs';
import {
  hasCompletedFirstFilm,
  loadPlayMetrics,
  PLAY_METRICS_UPDATED_EVENT,
} from '@/lib/play/metrics';
import { deriveDayPhase } from '@/lib/play/step-machine';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { CUT_TIME_CHECKS } from '@/lib/film/delivery-check';
import { followCastOutfitInSessions } from '@/lib/cast/plate-switch';

const FixAreaDialog = dynamic(() => import('@/components/fix-area/FixAreaDialog'), {
  ssr: false,
  loading: () => null,
});

const ImageLightbox = dynamic(() => import('@/components/ui/ImageLightbox'), {
  ssr: false,
  loading: () => null,
});

function subscribePlayMetrics(onStoreChange: () => void) {
  if (typeof window === 'undefined') {
    return () => undefined;
  }
  window.addEventListener(PLAY_METRICS_UPDATED_EVENT, onStoreChange);
  return () => window.removeEventListener(PLAY_METRICS_UPDATED_EVENT, onStoreChange);
}

type ViewModel = ReturnType<typeof useDayPlannerToolOrchestration>;

/**
 * Phone Day — the same sections as desk (plan bar, Advanced drawer, slot board, slot sheet,
 * Setup sheet) in a single column, with the phone's own cut card, reel and Engine fold.
 */
export default function MobileDayToolSections(vm: ViewModel) {
  useWardrobeGarmentThumbManifestGeneration();
  const {
    shared,
    toolSettings,
    updateShared,
    updateToolSettings,
    updateSwitchesByHand,
    error,
    setError,
    filmGuideHref,
    busy,
    activeSlotId,
    setActiveSlotId,
    assemblingFilm,
    filmCutOptions,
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
    silentClipSlotIds,
    addSoundToSilentClips,
    voicingSlotId,
    extendSlotClip,
    extendRequestFor,
    extending,
    extendResult,
    hasPlate,
    plate,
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
    dayMood,
    setDayMood,
    setIntimatePlayful,
    partnerCharacterId,
    partnerOptions,
    setPartnerCharacterId,
    partnerTwoWomen,
    leadNoun,
    slotMedia,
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
    completedShotCount,
    fittingWardrobe,
    firstCutCelebrate,
    shareLastCut,
    saveFilmPoster,
    posterBusy,
    remixSameLookDay,
    remixThemeDay,
    remixNewOutfitDay,
    startTomorrow,
    writingTomorrow,
    seedDemoStills,
    leanChrome,
    goRoleplay,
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
  const [progressLightbox, setProgressLightbox] = useState<ImageLightboxState | null>(null);
  const [fixAreaTarget, setFixAreaTarget] = useState<FixAreaTarget | null>(null);
  const [progressLightboxSlotIds, setProgressLightboxSlotIds] = useState<DaySlotId[]>([]);
  const [slotSheetOpen, setSlotSheetOpen] = useState(false);
  // Location records (M8): the Location picker, and the place a Setting photo is kept on.
  const locations = useLocations();
  const [setupOpen, setSetupOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedId = useId();
  const { softAdvance, cancelSoftAdvance } = usePlaySoftAdvance({ mobile: true });
  const sampleShots = useMemo(() => welcomeSampleFilmShots(), []);
  const quality = useDayQualityPreset({
    shared,
    updateShared,
    toolSettings,
    updateToolSettings: updateSwitchesByHand,
  });
  // The Day's short (DayShort.tsx): Make the short by Queue day, Its short above them.
  const short = useDayShort({
    character,
    toolSettings,
    slots,
    stills,
    updateDay: updateToolSettings,
  });
  const wardrobeKitDeck = useMemo(
    () => buildWardrobeKitPickerDeck(filteredWardrobeOptions, activeSlot.wardrobeId),
    [activeSlot.wardrobeId, filteredWardrobeOptions]
  );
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
  const renderOffline = useRenderBackend().state === 'offline';
  const [animateFilesMissing, setAnimateFilesMissing] = useState(false);
  const cutCoachEligible = completedShotCount > 0 && !firstCutCelebrate && !assemblingFilm;
  // In the page, never hidden: the old Hide setting is ignored.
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
  // Command palette while Day is open (Ctrl/⌘K with a keyboard): the same actions, gating and
  // handlers as desktop Day and this screen's Queue day / Animate all buttons.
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
  const showDemoEscape = completedShotCount === 0;
  const showSampleEscape = watchPlaylist.length === 0;
  const playbookHref =
    filmGuideHref ?? (error ? resolveFilmFailurePlaybook(error).href : undefined);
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
  // The one solid button (owner's item 4): by the short's state, as on the desk page
  // (short-main-action.ts).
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
  const batchPlan = useDayPlannerBatchPlan({ slots, stills, model: shared.model });
  const cutReadiness = useDayCutReadiness({
    slots,
    stills,
    shotKeys: applyCutShotEdits(watchPlaylist as KeyedShot[], filmCutOptions.shotEdits).map(
      shot => shot.key
    ),
    reviewOn: autoReviewStills,
  });
  // Animate opens a sheet: the engine, and the direction to edit (DayAnimateSheet).
  const [animateTarget, setAnimateTarget] = useState<DaySlot | null>(null);
  const galleryFilmHref = character
    ? toMobileStudioHref(`/gallery?character=${encodeURIComponent(character.id)}&derivedKind=film`)
    : toMobileStudioHref('/gallery');
  const watchCastHref = character
    ? toMobileStudioHref(`/characters/${encodeURIComponent(character.id)}?media=films`)
    : toMobileStudioHref('/characters');
  // What is worn, readable without opening a sheet: the whole Day's, and this slot's.
  const clothingView = dayClothingView({
    dayKitId: shared.lockedWardrobeId,
    slotKitId: activeSlot.wardrobeId,
    photoUrl: hasCustomGarment ? toolSettings.customGarmentImageUrl : null,
    footwear: toolSettings.footwear,
    footwearImageUrl: toolSettings.footwearImageUrl,
    labelFor: wardrobeLabelFor,
  });
  // The moments come first (2026-12-11): with moments, the plan bar, the held chips and the
  // clothing row fold into one line (the idea box sits under the cards here).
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

  const openSlotSheet = useCallback(
    (slotId: DaySlotId) => {
      setActiveSlotId(slotId);
      setSlotSheetOpen(true);
    },
    [setActiveSlotId]
  );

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
        void queueSlot(slot);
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

  // The Clothing picker for this slot (its own kit) or, from the Look & clothing row, for the
  // whole Day (the session's outfit lock). The photo and the shoes are the Day's either way.
  const clothingPicker = (scope: 'slot' | 'day' = 'slot') => {
    const dayScope = scope === 'day';
    const selectedKitId = dayScope ? shared.lockedWardrobeId : activeSlot.wardrobeId;
    const selectKit = (wardrobeId: string | undefined) =>
      dayScope ? selectDayWardrobe(wardrobeId) : selectSlotWardrobe(activeSlot.id, wardrobeId);
    return (
      <div data-testid={dayScope ? 'day-outfit-clothing' : 'day-clothing'}>
        <ClothingPicker
          accent="teal"
          busy={busy}
          testIdPrefix="day"
          emptyKitLabel={shortEmptyKitLabel(scope)}
          garment={{
            uploading: garmentUploading,
            scanStatus: garmentScanStatus,
            imageUrl: toolSettings.customGarmentImageUrl,
            imageFilename: toolSettings.customGarmentImageFilename,
            description: toolSettings.customGarmentDescription,
            onApply: applyCustomGarment,
            onClear: clearCustomGarment,
            onRescan: rescanCustomGarment,
            onSave: saveCurrentCustomGarment,
            onApplySaved: applySavedCustomGarment,
            onRemoveSaved: removeSavedCustomGarment,
            onDescriptionChange: value => updateToolSettings({ customGarmentDescription: value }),
          }}
          footwear={{
            value: toolSettings.footwear,
            imageUrl: toolSettings.footwearImageUrl,
            imageFilename: toolSettings.footwearImageFilename,
            onChange: patch => updateToolSettings(patch),
            onApplyPhoto: applyFootwearPhoto,
          }}
          kits={wardrobeKitDeck}
          kitsReady={wardrobeReady}
          selectedKitId={selectedKitId}
          kitSize="sm"
          kitPickerTestId={
            dayScope ? 'mobile-day-outfit-kit-picker' : 'mobile-day-wardrobe-kit-picker'
          }
          onSelectKit={wardrobeId => selectKit(wardrobeId)}
          onSwipeKit={delta => {
            const next = fittingSwipeNeighbor(wardrobeKitDeck, selectedKitId, delta);
            if (next) {
              selectKit(next.id);
            }
          }}
          onClearKit={() => selectKit(undefined)}
          resolveKitThumb={kit => ({ url: resolveWardrobeGarmentThumbUrl(kit.id) })}
          category={{
            value: wardrobeCategoryFilter,
            options: wardrobeCategoryFilterOptions().map(option => ({
              value: option.value,
              label: wardrobeReady
                ? `${option.label} (${countWardrobeOptionsForFilter(wardrobeOptions, option.value)})`
                : option.label,
            })),
            onChange: value =>
              updateToolSettings({
                wardrobeCategoryFilter: normalizeWardrobeCategoryFilter(value),
              }),
          }}
          onError={message => setError(message)}
        />
      </div>
    );
  };

  return (
    <div className="space-y-4" data-testid="mobile-day">
      <DayAnimateSheet
        key={animateTarget?.id ?? 'none'}
        slot={animateTarget}
        preview={previewSlotClip}
        initialExtraSeconds={toolSettings.dayClipExtraSeconds}
        initialTalkTotalSeconds={toolSettings.dayTalkTotalSeconds}
        busy={busy}
        onClose={() => setAnimateTarget(null)}
        onAnimate={(slot, choice) => {
          setAnimateTarget(null);
          const remember = dayAnimateSettingsPatch(choice, toolSettings);
          if (remember) updateToolSettings(remember);
          void animateSlot(slot, dayAnimateOptions(choice));
        }}
      />
      <CutProblemsDialog
        problems={cutProblems}
        // Day's own cut never offers "Use the still" (offerUseStill is Cut's).
        onResolve={action =>
          void resolveCutProblems(action === 'use-still' ? 'cut-anyway' : action)
        }
      />
      <div className="space-y-1">
        <div className="flex items-start justify-between gap-2">
          <h1 className="type-display text-2xl tracking-tight">Short</h1>
          <DaySetupChip
            character={character}
            hasPlate={hasPlate}
            className="max-w-[60%] text-xs"
            onClick={() => setSetupOpen(true)}
          />
        </div>
        <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
          A short film: plan the moments, render the stills, then cut it.
        </p>
      </div>

      <PlaySoftAdvanceBanner
        key={softAdvance?.nonce ?? 'idle'}
        target={softAdvance}
        onCancel={cancelSoftAdvance}
      />

      {!firstCutCelebrate ? (
        <div className="space-y-2">
          <DayPlayPhaseStrip
            activePhase={dayPhase ?? 'queue'}
            completedStills={completedShotCount}
            completedClips={completedClipCount}
            slotTotal={slotTotal}
            shots={short.progress ? { done: short.progress.done, of: short.progress.of } : null}
          />
          <PlayGetStartedCard
            hasCharacter={Boolean(character)}
            hasPlate={hasPlate}
            characterId={character?.id}
            mobile
            onOpenSetup={() => setSetupOpen(true)}
          />
          <DayStatusStrip
            statusLine={dayStatusLine}
            // The get-started card already says what's missing.
            queueBlockReason={character && hasPlate ? queueBlockReason : null}
            poseGuideLine={poseGuideLine}
            dressPlateStatus={dressPlateStatus}
            dressPlatePreviewUrl={dressPlatePreviewUrl}
            onRedoDressPlate={redoDressPlate}
            keeperStandIn={keeperStandIn}
            onMakeStandingPicture={makeStandingPicture}
            onOpenDressPlate={url =>
              setProgressLightbox({ images: [url], index: 0, title: 'Dressed plate' })
            }
            poseGuidePreviews={poseGuidePreviews}
          />
        </div>
      ) : null}

      {firstCutCelebrate ? (
        <div
          className="rounded-2xl border border-[var(--tint-success-border)] bg-[var(--tint-success-bg)] px-4 py-3"
          data-testid="day-first-cut-celebrate"
        >
          <p className="type-overline text-[var(--tint-success-text)]">First film</p>
          <p className="type-heading mt-1 text-[var(--text-primary)]">You cut your first reel</p>
          <p className="type-caption mt-1 text-[var(--text-muted)]">
            {filmNeedsCast
              ? 'Save the cut to Cast first — then Watch or open Gallery.'
              : 'Watch on Cast, browse Gallery, or extend this character’s film with Story.'}
          </p>
          <div className="mt-3 grid gap-2">
            {filmNeedsCast ? (
              <StepOrMain
                main={mainAction === 'first-cut'}
                className="w-full"
                busy={busy || assemblingFilm}
                onClick={saveFilmToCast}
                testId="day-save-film-cast"
              >
                Save film to Cast
              </StepOrMain>
            ) : null}
            {filmNeedsCast && !character ? (
              <NavLink href="/m" className="justify-self-center" testId="day-pick-cast">
                Pick Cast character
              </NavLink>
            ) : null}
            {character && !filmNeedsCast ? (
              mainAction === 'first-cut' ? (
                <MainButton href={watchCastHref} className="w-full" testId="day-first-cut-watch">
                  Watch on Cast
                </MainButton>
              ) : (
                <NavLink
                  href={watchCastHref}
                  className="justify-self-center"
                  testId="day-first-cut-watch"
                >
                  Watch on Cast
                </NavLink>
              )
            ) : null}
            {character && !filmNeedsCast ? (
              <NavLink
                href={galleryFilmHref}
                className="justify-self-center"
                testId="day-first-cut-gallery"
              >
                Open in Gallery
              </NavLink>
            ) : null}
            <StepButton
              className="w-full"
              testId="day-first-cut-share"
              onClick={() => void shareLastCut()}
            >
              Share cut
            </StepButton>
            <StepButton
              className="w-full"
              loading={posterBusy}
              loadingLabel="Saving"
              testId="day-first-cut-poster"
              onClick={() => void saveFilmPoster()}
            >
              Save poster
            </StepButton>
            {character ? (
              <StepButton
                className="w-full"
                testId="day-first-cut-remix"
                onClick={remixSameLookDay}
              >
                Same look, new short
              </StepButton>
            ) : null}
            {character ? (
              <DayRemixMenu
                stacked
                testIdPrefix="day-first-cut"
                onTomorrow={() => void startTomorrow()}
                tomorrowBusy={writingTomorrow}
                onNewOutfit={remixNewOutfitDay}
                onTheme={remixThemeDay}
              />
            ) : null}
            {character ? (
              <NavLink
                href="/story"
                className="justify-self-center"
                testId="day-first-cut-story"
                go={() => {
                  cancelSoftAdvance();
                  goRoleplay();
                }}
              >
                Story unlocked
              </NavLink>
            ) : null}
          </div>
        </div>
      ) : null}

      {showCutCoach ? (
        <div
          className="rounded-2xl border border-[var(--accent-border)] bg-[var(--bg-elevated)] px-4 py-3"
          data-testid="day-cut-coach"
          role="status"
        >
          <p className="type-heading text-[var(--text-primary)]">
            Ready to cut · {completedShotCount} of {slotTotal} stills
          </p>
          {completedShotCount < slotTotal ? (
            <p className="type-caption text-[var(--text-muted)]">
              Cut with what you have, or wait for the rest.
            </p>
          ) : null}
          <CutReadinessNotes
            coverage={cutReadiness.coverage}
            coverageTitle={`Checked when you cut: ${CUT_TIME_CHECKS}`}
            notes={cutReadiness.notes}
            testId="mobile-day-cut-readiness"
          />
          {silentClipSlotIds.length > 0 ? (
            <StepButton
              size="sm"
              className="mt-1"
              busy={assemblingFilm || Boolean(voicingSlotId)}
              testId="day-cut-add-sound"
              title="WAN clips have no sound — give each one LTX-2.5's room sound (and its line, if it has one), picture unchanged"
              onClick={() => void addSoundToSilentClips()}
            >
              {voicingSlotId
                ? 'Adding sound…'
                : `Give the ${silentClipSlotIds.length} silent clip${silentClipSlotIds.length === 1 ? '' : 's'} sound`}
            </StepButton>
          ) : null}
          <div className="mt-3 grid gap-2">
            {/* Cut is the film's own step: options, preview and the cut live there. */}
            {mainAction === 'open-cut' ? (
              <MainButton href="/m/cut?from=day" className="w-full" testId="day-cut-coach-cut">
                Open Cut →
              </MainButton>
            ) : (
              <NavLink
                href="/m/cut?from=day"
                className="justify-self-center"
                testId="day-cut-coach-cut"
              >
                Open Cut
              </NavLink>
            )}
            {completedShotCount < slotTotal ? (
              <StepButton
                busy={busy}
                disabledReason={quickStillsReason({
                  renderOffline,
                  queueBlockReason: shownQueueBlockReason,
                  runHere: false,
                })}
                className="w-full"
                testId="day-cut-coach-queue"
                onClick={() => void queueAll()}
              >
                Queue rest
              </StepButton>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="space-y-2" data-testid="day-slot-board">
        <TaskRequirementsCard
          task="This short"
          testId="day-task-requirements"
          input={{
            model: shared.model,
            adult: isDayAdultMood(dayMood) && intimateEnabled,
            faceFinish,
            autoReview: autoReviewStills,
          }}
        />
        <ShortSetupLine
          disclosure={setup}
          parts={shortSetupSummary({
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
          })}
        />
        <div {...setup.regionProps('plan', '')}>
          <DayPlanBar
            busy={busy}
            dayLength={dayLength}
            onDayLengthChange={setDayLength}
            fromScript={shortMoments.moments.length > 0}
            shortTime={shortTimeOf(slots)}
            onShortTimeChange={part => updateToolSettings({ slots: slotsAtTime(slots, part) })}
            dayMood={dayMood}
            onDayMoodChange={setDayMood}
            onIntimatePlayfulChange={setIntimatePlayful}
            intimateEnabled={intimateEnabled}
            people={people}
            onPeopleChange={setPeople}
            leadNoun={leadNoun}
            dayWeather={dayWeather}
            onDayWeatherChange={setDayWeather}
            qualityPreset={quality.preset}
            onQualityPresetChange={quality.setPreset}
            qualitySummary={quality.summary}
            advancedOpen={advancedOpen}
            onAdvancedToggle={() => setAdvancedOpen(open => !open)}
            advancedId={advancedId}
          />
        </div>
        <DayPlanUndo
          canUndo={canUndoPlan}
          canRedo={canRedoPlan}
          undoLabel={undoPlanLabel}
          redoLabel={redoPlanLabel}
          onUndo={undoPlan}
          onRedo={redoPlan}
        />
        <DaySetAsideBanner
          aside={setAsideDay}
          castId={character?.id}
          onBringBack={bringBackSetAsideDay}
          onDismiss={dismissSetAsideDay}
        />
        <div {...setup.regionProps('held', 'space-y-2')}>
          <DayContinuityLocks
            locks={dayContinuityLocks({
              eventPlace: activeDayEvent(toolSettings.dayEvent, slots)?.place,
              cast: character,
              locations,
              hasPlate,
              faceFinish,
              clothing: {
                summary: clothingView.day.summary,
                set: Boolean(shared.lockedWardrobeId?.trim() || hasCustomGarment),
              },
              differingSlots: differingSlotIds.length,
              slots,
              weather: dayWeather,
              fromScript: shortMoments.moments.length > 0,
            })}
          />
          <DayOutfitRow
            character={character}
            slots={slots}
            busy={busy}
            clothingSummary={clothingView.day.summary}
            clothingThumbs={clothingView.day.thumbs}
            differingSlotIds={differingSlotIds}
            handoffKeptSlotIds={handoffKeptSlotIds}
            onChooseLook={chooseDayLook}
            onUseForEverySlot={applyDayOutfitEverywhere}
            onUseHandoffEverywhere={applyHandoffOutfitEverywhere}
            onDismissHandoff={dismissHandoffNotice}
            renderClothingPicker={() => clothingPicker('day')}
          />
        </div>
        <DayMoodHints
          dayMood={dayMood}
          intimateMix={intimateMix}
          intimateEnabled={intimateEnabled}
          short
        />
        <ShortFollowNote
          follow={shortFollow}
          onAnswer={answerShortFollow}
          onDismiss={dismissShortFollow}
        />
        <DayPartnerRow
          busy={busy}
          dayMood={dayMood}
          people={people}
          partnerId={partnerCharacterId}
          partnerOptions={partnerOptions}
          onPartnerChange={setPartnerCharacterId}
          partnerTwoWomen={partnerTwoWomen}
          leadNoun={leadNoun}
          partnerStandInUrl={partnerStandInUrl}
          partnerSentFaceUrl={partnerSentFaceUrl}
          partnerOutfit={partnerOutfit}
          onNewPartnerStandIn={newPartnerStandIn}
          onKeepPartnerAsCast={keepPartnerAsCast}
        />
        <DayQualityStatusLines
          faceFinish={faceFinish}
          autoReviewStills={autoReviewStills}
          redoPoseMisses={redoPoseMisses}
          bestOfTwoHardPoses={bestOfTwoHardPoses}
          faceFinishStatus={faceFinishStatus}
          afterChecksStatus={afterChecksStatus}
          qualityStatus={qualityStatus}
          poseRedoStatus={poseRedoStatus}
          bestOfTwoStatus={bestOfTwoStatus}
          twoTakesIntimate={twoTakesIntimate}
          twoTakesOrderStatus={twoTakesOrderStatus}
        />
        <ShortSceneSwitchesAsk
          asks={vm.shortSwitches.asks}
          day={vm.shortSwitches.day}
          scene={vm.shortSwitches.scene}
          busy={busy}
          onPick={vm.shortSwitches.pick}
        />
        <div {...setup.regionProps('advanced', 'empty:hidden')}>
          {advancedOpen ? (
            <DayAdvancedDrawer
              id={advancedId}
              busy={busy}
              renderQuality={quality.renderQuality}
              onRenderQualityChange={quality.setRenderQuality}
              posePriority={posePriority}
              onPosePriorityChange={setPosePriority}
              identityBoost={identityBoost}
              onIdentityBoostChange={setIdentityBoost}
              faceFinish={faceFinish}
              onFaceFinishChange={setFaceFinish}
              checkMarks={checkMarks}
              onCheckMarksChange={setCheckMarks}
              widescreenFilm={widescreenFilm}
              onWidescreenFilmChange={setWidescreenFilm}
              wideStills={wideStills}
              onWideStillsChange={setWideStills}
              autoReviewStills={autoReviewStills}
              onAutoReviewStillsChange={setAutoReviewStills}
              redoPoseMisses={redoPoseMisses}
              onRedoPoseMissesChange={setRedoPoseMisses}
              poseMissRedo={poseMissRedo}
              onPoseMissRedoChange={setPoseMissRedo}
              bestOfTwoHardPoses={bestOfTwoHardPoses}
              onBestOfTwoHardPosesChange={setBestOfTwoHardPoses}
              twoTakesIntimate={twoTakesIntimate}
              onTwoTakesIntimateChange={setTwoTakesIntimate}
              bestEnginePerPose={bestEnginePerPose}
              onBestEnginePerPoseChange={setBestEnginePerPose}
              slots={slots}
              dayMood={dayMood}
              intimateEnabled={intimateEnabled}
              intimateMix={intimateMix}
              allowCompanions={allowCompanions}
              model={shared.model}
              onSlotsChange={next => updateToolSettings({ slots: next })}
              notes={toolSettings.notes ?? ''}
              onNotesChange={next => updateSwitchesByHand({ notes: next })}
            />
          ) : null}
        </div>
        <DaySlotBoard
          slotFooter={slotId => (
            <>
              <ShortTwoVersionsBadge moment={shortMoments.bySlot[slotId]} castId={short.castId} />
              <ShortStaleTakeBadge moment={shortMoments.bySlot[slotId]} castId={short.castId} />
              <ShortClipFailedBadge moment={shortMoments.bySlot[slotId]} castId={short.castId} />
              <ShortMomentScene
                moment={shortMoments.bySlot[slotId]}
                castId={short.castId}
                leadSpeakers={shortMoments.leadSpeakers}
                flagged={shortMoments.flagged}
              />
            </>
          )}
          castName={character?.name}
          castId={character?.id}
          leadNoun={leadNoun}
          slots={slots}
          stills={stills}
          activeSlotId={activeSlotId}
          busy={busy}
          queueBlocked={queueBlocked}
          compact
          onSelectSlot={setActiveSlotId}
          onEditSlot={openSlotSheet}
          onOpenStill={openProgressLightbox}
          onRetrySlot={slot => void queueSlot(slot)}
          onAnimateSlot={slot => setAnimateTarget(slot)}
          onAddVoice={addVoiceToSlot}
          voicingSlotId={voicingSlotId}
          onExtendClip={extendSlotClip}
          extendRequestFor={extendRequestFor}
          extending={extending}
          extendResult={extendResult}
          onQueueSlot={slot => void queueSlot(slot)}
          onRerollSlot={slot => {
            rerollActiveSlotScene({ slotId: slot.id });
          }}
          qualityLedger={qualityLedger}
          poseRedoMarks={poseRedoMarks}
          clipChecks={clipChecks}
          onPickTwoTake={pickTwoTake}
          onShowWaitedTake={showWaitedTake}
          onLooksWrong={slot => void looksWrongSlot(slot.id)}
          onFixArea={slot => setFixAreaTarget(fixAreaTargetForSlot(slot.id))}
          // The same finishing tools as desk (⋯ → Make it move: Copy moves, Direct a move…).
          mediaTools={{
            busy: slotMedia.busy,
            finish: slotMedia.finishSlotClip,
            realism: slotMedia.realismSlotClip,
            restyle: slotMedia.restyleSlotClip,
            moves: slotMedia.copyMovesToSlot,
            continueMoves: slotMedia.continueSlotClip,
            dance: slotMedia.danceSlot,
            lipSync: slotMedia.lipSyncSlot,
            relight: slotMedia.relightSlot,
            upscale: slotMedia.upscaleSlot,
            sketch: slotMedia.applySketchToSlot,
          }}
        />
        <DayIdeaRow
          dayMood={dayMood}
          busy={busy}
          slotCount={slots.length}
          onWrite={writeDayFromIdea}
          event={activeDayEvent(toolSettings.dayEvent, slots)}
          // One event is no longer offered for a new short (2026-11-22): a script scene does it (one
          // room a scene, continuous takes). A saved one keeps its banner and Back to a whole short.
          onLeaveEvent={leaveDayEvent}
          onSwitchToWholeDay={() => void suggestDayScenes()}
          castId={character?.id}
          dialogue={shortDialogue}
        />
        {character?.id ? (
          // One script path (2026-11-06): a script is imported on Scene, where every scene and line is
          // kept — not squeezed onto a Day's eight cards.
          <p className="type-caption mt-2">
            <NavLink
              href={`/script?character=${encodeURIComponent(character.id)}&script=import`}
              testId="day-script-open"
            >
              Import a script… (on Script)
            </NavLink>
          </p>
        ) : null}
        <DayShortPanel
          short={short}
          busy={busy}
          solidRunStart={mainAction === 'run-start'}
          leadName={character?.name}
          hasPlate={hasPlate}
          folded
          outfit={{
            set: Boolean(shared.lockedWardrobeId?.trim() || hasCustomGarment),
            summary: clothingView.day.summary,
          }}
        />
        <div className="grid gap-2" data-testid="day-queue-actions">
          {/* Can't apply: greyed with the reason on tap (clickable rule line 9). */}
          {
            <StepOrMain
              main={mainAction === 'quick-stills'}
              loading={busy}
              disabledReason={quickStillsReason({
                renderOffline,
                queueBlockReason: shownQueueBlockReason,
                runHere: short.runHere,
              })}
              testId="day-queue-all"
              onClick={() => void queueAll()}
              className="w-full"
            >
              {completedShotCount > 0 ? 'Quick stills for the rest' : 'Quick stills'}
            </StepOrMain>
          }
          {canAnimateAll && animateAllOffersDraft ? (
            <div data-testid="day-animate-all-size">
              <Choice
                aria-label="Animate all size"
                value={animateAllDraft ? 'draft' : 'full'}
                onChange={value => setAnimateAllDraft(value === 'draft')}
                options={[
                  { value: 'full', label: 'Full', testId: 'day-animate-all-size-full' },
                  { value: 'draft', label: 'Draft (768)', testId: 'day-animate-all-size-draft' },
                ]}
              />
            </div>
          ) : null}
          {/* Never hidden (line 9): with nothing to animate it says why. */}
          {
            <StepOrMain
              main={mainAction === 'animate-all'}
              busy={busy}
              disabledReason={animateAllReason({
                stills: completedShotCount,
                clips: completedClipCount,
                firstCut: firstCutCelebrate,
                assembling: assemblingFilm,
                renderOffline,
              })}
              testId="day-animate-all"
              onClick={() => void animateAllClips()}
              className="w-full"
            >
              Animate all
            </StepOrMain>
          }
          {slots.some(slot => slot.line?.trim()) ? (
            <DayDubControl
              language={slots.find(slot => slot.lineLanguage)?.lineLanguage}
              disabled={busy || renderOffline}
              onDub={dubDay}
            />
          ) : null}
          {/* How long the batch buttons would take here, behind what is queued (day-batch-plan). */}
          {(batchPlan.queueLine && !queueBlocked) || (batchPlan.animateLine && canAnimateAll) ? (
            <p className="type-caption text-[var(--text-muted)]" data-testid="day-batch-plan">
              {[
                batchPlan.queueLine && !queueBlocked
                  ? `${completedShotCount > 0 ? 'Quick stills for the rest' : 'Quick stills'}: ${batchPlan.queueLine}`
                  : '',
                batchPlan.animateLine && canAnimateAll
                  ? `Animate all: ${batchPlan.animateLine}${animateAllDraft && animateAllOffersDraft ? ' (timed from past clips; Draft makes H3 clips about twice as fast)' : ''}`
                  : '',
              ]
                .filter(Boolean)
                .join(' — ')}
            </p>
          ) : null}
          <StepButton
            busy={busy}
            testId="day-suggest"
            onClick={() => suggestDayScenes()}
            className="w-full"
          >
            Suggest moments
          </StepButton>
          {flaggedRetryCount > 0 ? (
            <StepButton
              busy={busy}
              disabledReason={
                renderOffline
                  ? 'ComfyUI is offline. Retry waits until it’s back.'
                  : shownQueueBlockReason || null
              }
              testId="day-retry-flagged"
              onClick={() => void retryFlagged()}
              className="w-full"
            >
              Retry {flaggedRetryCount} flagged
            </StepButton>
          ) : null}
          {showDemoEscape ? (
            <StepButton
              busy={busy}
              testId="day-demo-stills"
              onClick={seedDemoStills}
              className="w-full"
            >
              Demo stills
            </StepButton>
          ) : null}
        </div>
        {animateFilesMissing && canAnimateAll && !renderOffline ? (
          <p
            className="type-caption text-[var(--tint-warning-text,var(--accent-text))]"
            data-testid="day-animate-files-missing"
          >
            Animate needs a few ComfyUI files (listed in Reel). Cut film works without them.
          </p>
        ) : null}
      </div>

      <div className="space-y-2" data-testid="day-reel">
        <p className="type-caption text-[var(--text-muted)]">Reel</p>
        <TaskRequirementsCard
          task="Animate"
          testId="day-animate-requirements"
          onMissingChange={setAnimateFilesMissing}
          input={{ animate: true, adult: isDayAdultMood(dayMood) && intimateEnabled }}
        />
        <FilmWatchPlayer
          watchVariant="secondary"
          shots={sampleWatch ? sampleShots : watchPlaylist}
          onOpenShot={sampleWatch ? undefined : shot => shot.key && openProgressLightbox(shot.key)}
          emptyLabel="Queue day, then Cut film."
        />
        {sampleWatch ? (
          <p className="type-caption text-[var(--text-muted)]" data-testid="day-sample-cut-hint">
            Sample reel — queue your own short when Comfy is ready.
          </p>
        ) : null}
        {firstCutCelebrate ? (
          <p
            className="type-caption text-[var(--text-muted)]"
            data-testid="day-reel-celebrate-hint"
          >
            Use Save / Watch above when you are ready — the reel stays here to replay.
          </p>
        ) : null}
        {!firstCutCelebrate ? (
          <div className="grid gap-2">
            {!showCutCoach ? (
              mainAction === 'open-cut' ? (
                <MainButton href="/m/cut?from=day" className="w-full" testId="mobile-day-cut">
                  Open Cut →
                </MainButton>
              ) : (
                <NavLink
                  href="/m/cut?from=day"
                  className="justify-self-center"
                  testId="mobile-day-cut"
                >
                  Open Cut
                </NavLink>
              )
            ) : null}
            {character && completedShotCount > 0 ? (
              <NavLink
                href={toMobileStudioHref(continueDayAsStoryHref(character.id))}
                className="justify-self-center"
                testId="day-continue-story"
              >
                Continue as a story
              </NavLink>
            ) : null}
            {showSampleEscape ? (
              <StepButton
                className="w-full"
                testId="day-watch-sample-cut"
                onClick={() => setSampleWatch(prev => !prev)}
              >
                {sampleWatch ? 'Show my reel' : 'Watch sample cut'}
              </StepButton>
            ) : null}
          </div>
        ) : null}
        {filmStatus && !firstCutCelebrate ? (
          <div className="grid gap-2" data-testid="day-after-cut">
            {filmNeedsCast ? (
              <StepButton
                busy={busy || assemblingFilm}
                onClick={saveFilmToCast}
                className="w-full"
                testId="day-save-film-cast"
              >
                Save film to Cast
              </StepButton>
            ) : null}
            {character && !assemblingFilm ? (
              <>
                <NavLink
                  href={toMobileStudioHref(
                    `/characters/${encodeURIComponent(character.id)}?media=films`
                  )}
                  className="justify-self-center"
                  testId="day-open-cast-film"
                >
                  Watch on Cast
                </NavLink>
                <DayRemixMenu
                  stacked
                  testIdPrefix="day-remix"
                  onTomorrow={() => void startTomorrow()}
                  tomorrowBusy={writingTomorrow}
                  onNewOutfit={remixNewOutfitDay}
                  onTheme={remixThemeDay}
                />
                <ActionMenu
                  label="After cut"
                  align="left"
                  testId="day-after-cut-menu"
                  summaryClassName="ui-btn-ghost w-full justify-center text-sm"
                >
                  <button
                    type="button"
                    className={ACTION_MENU_ITEM_CLASS}
                    data-testid="day-share-cut"
                    onClick={() => void shareLastCut()}
                  >
                    Share cut
                  </button>
                  <button
                    type="button"
                    className={ACTION_MENU_ITEM_CLASS}
                    disabled={posterBusy}
                    data-testid="day-poster"
                    onClick={() => void saveFilmPoster()}
                  >
                    {posterBusy ? 'Saving poster…' : 'Save poster'}
                  </button>
                  <button
                    type="button"
                    className={ACTION_MENU_ITEM_CLASS}
                    data-testid="day-remix-day"
                    onClick={remixSameLookDay}
                  >
                    Same look, new short
                  </button>
                </ActionMenu>
              </>
            ) : null}
          </div>
        ) : null}
        {filmStatus ? <p className="type-caption text-[var(--text-muted)]">{filmStatus}</p> : null}
        <DaySeriesPanel
          stacked
          season={season}
          stitching={seasonStitching}
          status={seasonStatus}
          onStitch={() => void stitchSeason()}
          onNewSeason={startNewSeason}
        />
      </div>

      <CollapsibleSection
        title="Engine"
        summary="Model, detail, and workflow."
        defaultOpen={false}
        persistKey="mobile-day-engine"
      >
        <div data-testid="mobile-day-engine">
          <SharedToolControls
            shared={shared}
            onModelChange={model => updateShared({ model })}
            onDetailChange={detail => updateShared({ detail })}
            onWorkflowPresetChange={id => updateShared({ selectedWorkflowFileId: id })}
            showWardrobeOption={false}
            seedLlmWithIngredients={false}
            autoFixRules={shared.autoFixRules !== false}
            onAutoFixRulesChange={value => updateShared({ autoFixRules: value })}
            recommendFromText=""
            toolId="day"
            qualitySetBy={{
              label: dayQualityPresetLabel(quality.preset),
              hint: 'Change it in the plan bar above the board; Good / Best by hand under Advanced.',
            }}
            preferEditModels={hasPlate}
            onSharedSettingsChange={updateShared}
            variant="roleplay"
          />
        </div>
      </CollapsibleSection>

      {!firstCutCelebrate ? (
        leanChrome ? (
          <CollapsibleSection
            title="More"
            summary="Outfit, Look, Story"
            defaultOpen={false}
            persistKey="mobile-day-more-links"
          >
            <div className="grid gap-2">
              {character ? (
                <>
                  <NavLink
                    href={`/m/fitting?character=${encodeURIComponent(character.id)}${
                      fittingWardrobe ? `&wardrobe=${encodeURIComponent(fittingWardrobe)}` : ''
                    }`}
                    className="justify-self-center"
                  >
                    Open Outfit
                  </NavLink>
                </>
              ) : null}
              <NavLink
                href="/story"
                className="justify-self-center"
                disabledReason={busy ? 'Waits until the stills are queued.' : null}
                testId="day-after-cut-story"
                go={goRoleplay}
              >
                Story unlocked
              </NavLink>
            </div>
          </CollapsibleSection>
        ) : (
          <div className="grid gap-2">
            {character ? (
              <>
                <NavLink
                  href={`/m/fitting?character=${encodeURIComponent(character.id)}${
                    fittingWardrobe ? `&wardrobe=${encodeURIComponent(fittingWardrobe)}` : ''
                  }`}
                  className="justify-self-center"
                >
                  Open Outfit
                </NavLink>
                {firstFilmDone ? (
                  <NavLink
                    href="/story"
                    className="justify-self-center"
                    go={goRoleplay}
                    testId="mobile-day-story"
                  >
                    Story unlocked
                  </NavLink>
                ) : null}
              </>
            ) : null}
          </div>
        )
      ) : null}

      {error ? (
        <div className="space-y-2">
          <FieldError>{error}</FieldError>
          <div className="grid gap-2">
            <StepButton
              busy={busy}
              testId="day-error-demo-stills"
              onClick={seedDemoStills}
              className="w-full"
            >
              Use demo stills
            </StepButton>
            <StepButton
              testId="day-error-watch-sample"
              onClick={() => setSampleWatch(true)}
              className="w-full"
            >
              Watch sample cut
            </StepButton>
            <StepButton
              busy={busy}
              testId="day-error-retry-queue"
              onClick={() => void queueAll()}
              className="w-full"
            >
              Retry queue
            </StepButton>
            {playbookHref ? (
              <NavLink
                href={playbookHref}
                className="justify-self-center"
                testId="film-failure-playbook-link"
              >
                {resolveQueueFailureGuideLabel(playbookHref)}
              </NavLink>
            ) : null}
          </div>
        </div>
      ) : null}
      <DaySlotSheet
        locations={locations}
        open={slotSheetOpen}
        onClose={() => setSlotSheetOpen(false)}
        slot={activeSlot}
        slots={slots}
        stills={stills}
        onSelectSlot={setActiveSlotId}
        character={character}
        busy={busy}
        queueBlocked={queueBlocked}
        queueBlockReason={shownQueueBlockReason}
        dayMood={dayMood}
        intimateEnabled={intimateEnabled}
        intimateMix={intimateMix}
        allowCompanions={allowCompanions}
        model={shared.model}
        poseMiss={poseMissViews[activeSlot.id]}
        plateUrl={platePreviewUrl || plate?.imageUrl}
        updateSlot={updateSlot}
        clothingSummary={clothingView.slot.summary}
        clothingThumbs={clothingView.slot.thumbs}
        differsFromDay={slotDiffers(activeSlot)}
        onUseDayOutfit={() => applyDayOutfitToSlot(activeSlot.id)}
        renderClothingPicker={() => clothingPicker('slot')}
        onRedoSameSeed={() => void redoSlotSameSeed(activeSlot.id)}
        onKeepOldTake={() => keepPreviousTake(activeSlot.id)}
        onKeepNewTake={() => dropPreviousTake(activeSlot.id)}
        onPickTwoTake={keep => pickTwoTake(activeSlot.id, keep)}
        endPose={endPoseControl}
        onQueueSlot={() => void queueSlot(activeSlot)}
        onAnimateSlot={() => setAnimateTarget(activeSlot)}
        onAddCloseUps={() => void addCloseUps(activeSlot.id)}
        onOpenAsScene={openAsScene ? () => openAsScene(activeSlot.id) : undefined}
        compact
      />
      <SideSheet
        open={setupOpen}
        onClose={() => setSetupOpen(false)}
        title="Setup"
        description={
          hasPlate ? `${character?.name?.trim() || 'Cast'} · plate ready` : 'Character and plate.'
        }
        testId="day-setup-sheet"
      >
        <div className="day-character-section space-y-3">
          <div data-testid="day-character">
            <CharacterOsPicker
              onCastChange={followCastOutfitInSessions}
              shared={shared}
              hints={character?.hints}
              onApply={patch => {
                try {
                  updateShared(patch);
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Could not apply that character.');
                }
              }}
            />
          </div>
          <p className="type-caption text-[var(--text-muted)]">
            {hasPlate
              ? isolateSubject && isolatePending
                ? 'Isolating plate on white…'
                : 'Plate ready.'
              : 'No plate — upload one (it becomes the Cast’s plate) or Keep in Outfit.'}
          </p>
          {!hasPlate && character ? (
            <div className="flex flex-wrap gap-2">
              <UploadButton
                label={plateUploading ? 'Uploading…' : 'Upload plate'}
                variant="primary"
                disabled={busy || plateUploading}
                ariaLabel="Upload a plate for this Cast"
                testId="day-plate-upload"
                onFile={file => void uploadCastPlate(file)}
              />
            </div>
          ) : null}
          {plateUploadError ? (
            <p className="type-caption text-[var(--tint-danger-text)]">{plateUploadError}</p>
          ) : null}
          {hasPlate ? (
            <div className="flex flex-wrap gap-2">
              <ChipButton
                title="Cuts the person out onto white, so the photo’s room and clothes don’t leak into the shots"
                active={isolateSubject}
                disabled={busy || isolateBusy || !hasPlate}
                data-testid="day-plate-isolate"
                onClick={() => setIsolateSubject(!isolateSubject)}
              >
                Cut out background
              </ChipButton>
              {isolateStatus ? (
                <p
                  className="type-caption w-full text-[var(--text-muted)]"
                  data-testid="day-plate-isolate-status"
                >
                  {isolateStatus}
                </p>
              ) : null}
            </div>
          ) : null}
          {platePreviewUrl || plate?.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={platePreviewUrl || plate?.imageUrl}
              alt="Short plate"
              className="max-h-48 w-full rounded-xl border border-[var(--border-subtle)] object-contain"
              data-testid="mobile-day-plate-preview"
              data-source={plate?.source}
              data-isolated={plate?.isolated === true ? 'true' : 'false'}
            />
          ) : null}
          {hasPlate ? (
            <PlateStanceNudge characterId={shared.activeCharacterId} lookId={activeSlot.lookId} />
          ) : null}
        </div>
      </SideSheet>
      <ImageLightbox
        state={progressLightbox}
        onClose={() => {
          setProgressLightbox(null);
          setProgressLightboxSlotIds([]);
        }}
        onIndexChange={index => {
          const slotId = progressLightboxSlotIds[index];
          if (slotId) {
            setActiveSlotId(slotId);
          }
          setProgressLightbox(previous =>
            previous
              ? {
                  ...previous,
                  index,
                  title: previous.titles?.[index] ?? previous.title,
                }
              : previous
          );
        }}
        slideChrome={progressLightboxSlideChrome}
      />
      {fixAreaTarget ? (
        <FixAreaDialog target={fixAreaTarget} onClose={() => setFixAreaTarget(null)} />
      ) : null}
    </div>
  );
}
