'use client';

import Link from 'next/link';
import { useShortDialogue } from '@/components/day-planner/useShortDialogue';
import ShortMomentScene, { useShortMoments } from '@/components/day-planner/ShortMomentScene';
import { DayShortPanel, useDayShort } from '@/components/day-planner/DayShort';
import DayTemplatesMenu from '@/components/day-planner/DayTemplatesMenu';
import { applyDayTemplate } from '@/lib/day/day-templates';
import { CastMoodBoardMenu } from '@/components/character/CastMoodBoard';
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
import { clipUrlIsVideo } from '@/lib/clip/media-kind';
import { continueDayAsStoryHref } from '@/lib/day/story-seed';
import ClipEngineNote from '@/components/ClipEngineNote';
import CutProblemsDialog from '@/components/CutProblemsDialog';
import type { KeyedShot } from '@/lib/film/cut-plan';
import SharedToolControls from '@/components/SharedToolControls';
import ToolSetupBanner from '@/components/ToolSetupBanner';
import ScenePromptResultPanel from '@/components/scene-tool/ScenePromptResultPanel';
import ActionMenu, { ACTION_MENU_ITEM_CLASS } from '@/components/ui/ActionMenu';
import DaySheetsMenu from '@/components/day-planner/DaySheetsMenu';
import { dayMoodFlavor } from '@/lib/day/mood-flavor';
import { dayThemeOf } from '@/lib/day/themes';
import { Button, ButtonLink } from '@/components/ui/Button';
import DayIdeaRow from '@/components/day-planner/DayIdeaRow';
import { activeDayEvent } from '@/lib/day/event';
import { FieldError } from '@/components/ui/Field';
import type { ImageLightboxState } from '@/components/ui/ImageLightbox';
import type { FixAreaTarget } from '@/lib/edit/fix-area-client';
import {
  CollapsibleSection,
  SegmentedControl,
  ToolActionRow,
  ToolLayout,
  ToolSection,
} from '@/components/ui/ToolPageShell';
import { TOOL_SETUP_LABELS } from '@/lib/app/tool-page-chrome';
import { resolveQueueFailureGuideLabel } from '@/lib/queue/failure-playbook';
import {
  buildDayProgressLightboxState,
  daySessionStatusLine,
  daySlotProgressState,
  isDayAdultMood,
  normalizeDayIntimateMix,
  type DaySlotId,
  shortTimeOf,
  slotsAtTime,
} from '@/lib/day/planner';
import { dayQualityPresetLabel } from '@/lib/day/quality-preset';
import type { useDayPlannerToolOrchestration } from '@/hooks/useDayPlannerToolOrchestration';
import { useDayQualityPreset } from '@/hooks/day-planner/useDayQualityPreset';
import type { ImageLightboxSlideChrome } from '@/components/ui/image-lightbox/types';
import { useWardrobeGarmentThumbManifestGeneration } from '@/hooks/useWardrobeGarmentThumbManifest';
import { welcomeSampleFilmShots } from '@/lib/film/welcome-sample-film';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import dynamic from 'next/dynamic';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import FilmWatchPlayer from '@/components/FilmWatchPlayer';
import TaskRequirementsCard from '@/components/TaskRequirementsCardLazy';
import DayAdvancedDrawer, {
  DayQualityStatusLines,
} from '@/components/day-planner/DayAdvancedDrawer';
import DayEndPoseControl from '@/components/day-planner/DayEndPoseControl';
import DayPartnerRow from '@/components/day-planner/DayPartnerRow';
import DayPlanBar, { DayMoodHints } from '@/components/day-planner/DayPlanBar';
import DayPlayPhaseStrip from '@/components/day-planner/DayPlayPhaseStrip';
import DayRemixMenu from '@/components/day-planner/DayRemixMenu';
import DaySeriesPanel from '@/components/day-planner/DaySeriesPanel';
import DaySetupChip from '@/components/day-planner/DaySetupChip';
import DaySlotBoard from '@/components/day-planner/DaySlotBoard';
import DaySlotSheet from '@/components/day-planner/DaySlotSheet';
import { useDayOpenAsScene } from '@/hooks/day-planner/useDayOpenAsScene';
import DayClothingPicker, {
  type DayClothingPickerVm,
} from '@/components/day-planner/DayClothingPicker';
import DaySetupSheet, { type DaySetupSheetVm } from '@/components/day-planner/DaySetupSheet';
import DayOutfitRow, { dayClothingView } from '@/components/day-planner/DayOutfitRow';
import DayStatusStrip from '@/components/day-planner/DayStatusStrip';
import PlaySoftAdvanceBanner from '@/components/PlaySoftAdvanceBanner';
import PlayFilmFunnelChrome from '@/components/PlayFilmFunnelChrome';
import PlayGetStartedCard from '@/components/play/PlayGetStartedCard';
import { usePlaySoftAdvance } from '@/hooks/usePlaySoftAdvance';
import {
  hasCompletedFirstFilm,
  loadPlayMetrics,
  PLAY_METRICS_UPDATED_EVENT,
} from '@/lib/play/metrics';
import { deriveDayPhase } from '@/lib/play/step-machine';
import { useRenderBackend } from '@/lib/engine/render-backend-status';
import { shortShotRows } from '@/lib/day/short-shot-list';
import ShortShotList from './ShortShotList';
import { CUT_TIME_CHECKS } from '@/lib/film/delivery-check';

const FixAreaDialog = dynamic(() => import('@/components/fix-area/FixAreaDialog'), {
  ssr: false,
  loading: () => null,
});

const ImageLightbox = dynamic(() => import('@/components/ui/ImageLightbox'), {
  ssr: false,
  loading: () => null,
});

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
type Props = ViewModel & { description: string };

export default function DayPlannerToolSections({ description, ...vm }: Props) {
  useWardrobeGarmentThumbManifestGeneration();
  const {
    shared,
    toolSettings,
    updateShared,
    updateToolSettings,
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
  const quality = useDayQualityPreset({ shared, updateShared, toolSettings, updateToolSettings });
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
    const url = new URL(window.location.href);
    if (url.searchParams.get('tomorrow') !== '1') return;
    tomorrowAsked.current = true;
    url.searchParams.delete('tomorrow');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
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

  return (
    <>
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
        onResolve={action => void resolveCutProblems(action)}
      />
      <ToolLayout
        width="full"
        accent={ACCENT}
        title="Short"
        description={description}
        headerActions={
          <div className="flex flex-wrap items-center gap-2">
            <DaySetupChip
              character={character}
              hasPlate={hasPlate}
              onClick={() => setSetupOpen(true)}
            />
            <CastMoodBoardMenu character={character} testId="day-mood-board" />
            <DayTemplatesMenu
              slots={slots}
              dayMood={toolSettings.dayMood}
              moodLabel={dayThemeOf(dayMoodFlavor(toolSettings))?.label}
              disabled={busy}
              onUse={template =>
                updateToolSettings({
                  slots: applyDayTemplate(slots, template),
                  ...(template.dayMood
                    ? { dayMood: template.dayMood as typeof toolSettings.dayMood }
                    : {}),
                })
              }
            />
            <DaySheetsMenu
              character={character}
              slots={slots}
              stills={stills}
              moodLabel={dayThemeOf(dayMoodFlavor(toolSettings))?.label}
            />
          </div>
        }
        sidebarPersistKey="day"
        sidebar={engineControls}
        sidebarTitle={leanChrome ? false : undefined}
      >
        <ToolSetupBanner toolLabel={TOOL_SETUP_LABELS.day} />
        <PlayFilmFunnelChrome />
        <PlaySoftAdvanceBanner
          key={softAdvance?.nonce ?? 'idle'}
          target={softAdvance}
          onCancel={cancelSoftAdvance}
        />
        {!firstCutCelebrate ? (
          <div className="mb-3 space-y-2">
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
            className="rounded-[var(--radius-lg)] border border-[var(--tint-success-border)] bg-[var(--tint-success-bg)] px-4 py-3"
            data-testid="day-first-cut-celebrate"
          >
            <p className="type-overline text-[var(--tint-success-text)]">First film</p>
            <p className="type-heading mt-1 text-[var(--text-primary)]">You cut your first reel</p>
            <p className="type-caption mt-1 text-[var(--text-muted)]">
              {filmNeedsCast
                ? 'Save the cut to Cast first — then Watch or open Gallery.'
                : 'Watch on Cast, browse Gallery, or extend this character’s film with Story.'}
            </p>
            <ToolActionRow className="mt-3">
              {filmNeedsCast ? (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy || assemblingFilm}
                  onClick={saveFilmToCast}
                  data-testid="day-save-film-cast"
                >
                  Save film to Cast
                </Button>
              ) : null}
              {filmNeedsCast && !character ? (
                <ButtonLink
                  href="/characters"
                  size="sm"
                  variant="secondary"
                  data-testid="day-pick-cast"
                >
                  Pick Cast character
                </ButtonLink>
              ) : null}
              {character && !filmNeedsCast ? (
                <ButtonLink
                  href={watchCastHref}
                  size="sm"
                  variant="primary"
                  data-testid="day-first-cut-watch"
                >
                  Watch on Cast
                </ButtonLink>
              ) : null}
              {character && !filmNeedsCast ? (
                <ButtonLink
                  href={galleryFilmHref}
                  size="sm"
                  variant="secondary"
                  data-testid="day-first-cut-gallery"
                >
                  Open in Gallery
                </ButtonLink>
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                data-testid="day-first-cut-share"
                onClick={() => void shareLastCut()}
              >
                Share cut
              </Button>
              <Button
                size="sm"
                variant="secondary"
                loading={posterBusy}
                loadingLabel="Saving"
                data-testid="day-first-cut-poster"
                title="Save a poster frame from a finished still"
                onClick={() => void saveFilmPoster()}
              >
                Save poster
              </Button>
              {character ? (
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="day-first-cut-remix"
                  onClick={remixSameLookDay}
                >
                  Same look, new short
                </Button>
              ) : null}
              {character ? (
                <DayRemixMenu
                  testIdPrefix="day-first-cut"
                  onTomorrow={() => void startTomorrow()}
                  tomorrowBusy={writingTomorrow}
                  onNewOutfit={remixNewOutfitDay}
                  onTheme={remixThemeDay}
                />
              ) : null}
              {character ? (
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="day-first-cut-story"
                  onClick={() => {
                    cancelSoftAdvance();
                    goRoleplay();
                  }}
                >
                  Story unlocked
                </Button>
              ) : null}
            </ToolActionRow>
            {character ? (
              <p
                className="type-caption mt-2 text-[var(--text-muted)]"
                data-testid="day-story-unlock-hint"
              >
                Story is unlocked — optional beats that continue this character’s film.
              </p>
            ) : null}
          </div>
        ) : null}

        {/* No heading: the page title already says Day. */}
        <ToolSection data-testid="day-slot-board">
          {/* The few files this Day needs, one Download all (hidden when installed). */}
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
          {/* Where a Day starts: an idea (or a script) — first, as the page is read. */}
          <DayIdeaRow
            className="mb-3"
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
            // One script path (2026-11-06): a script is imported on Script, where every scene and line is
            // kept — not squeezed onto a Day's eight cards.
            <Link
              className="ui-text-link type-caption -mt-1 mb-3 inline-block"
              href={`/script?character=${encodeURIComponent(character.id)}&script=import`}
              data-testid="day-script-open"
            >
              Import a script… (on Script)
            </Link>
          ) : null}
          {/* The plan decides the board — chosen once, so it sits above the cards. */}
          <DayPlanBar
            className="mb-2"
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
          <div className="mb-3 space-y-1.5">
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
            <DayContinuityLocks
              locks={dayContinuityLocks({
                eventPlace: activeDayEvent(toolSettings.dayEvent, slots)?.place,
                cast: character,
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
            <DayMoodHints
              dayMood={dayMood}
              intimateMix={intimateMix}
              intimateEnabled={intimateEnabled}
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
              forFilm={short.link ? 'short' : undefined}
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
          </div>
          {advancedOpen ? (
            <DayAdvancedDrawer
              id={advancedId}
              className="mb-3"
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
              onNotesChange={next => updateToolSettings({ notes: next })}
            />
          ) : null}
          {advancedOpen ? (
            <div className="mb-3">
              <ClipEngineNote
                day
                twoPersonAdultPossible={
                  isDayAdultMood(dayMood) && normalizeDayIntimateMix(intimateMix) !== 'solo'
                }
              />
            </div>
          ) : null}
          {shotRows.length ? (
            <div
              className="mb-2 flex items-center gap-2"
              role="group"
              aria-label="Board view"
              data-testid="short-board-view"
            >
              <div className="ui-segmented">
                {(
                  [
                    ['cards', 'Cards'],
                    ['list', 'Shot list'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className="ui-segmented-item"
                    aria-pressed={boardView === value}
                    data-active={boardView === value ? 'true' : 'false'}
                    data-testid={`short-board-view-${value}`}
                    onClick={() => setBoardView(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {shotRows.length && boardView === 'list' ? (
            <ShortShotList rows={shotRows} castId={short.castId} />
          ) : (
            <DaySlotBoard
              slotFooter={slotId => (
                <ShortMomentScene
                  moment={shortMoments.bySlot[slotId]}
                  castId={short.castId}
                  leadSpeakers={shortMoments.leadSpeakers}
                  flagged={shortMoments.flagged}
                />
              )}
              castName={character?.name}
              castId={character?.id}
              leadNoun={leadNoun}
              slots={slots}
              stills={stills}
              activeSlotId={activeSlotId}
              busy={busy}
              queueBlocked={queueBlocked}
              onSelectSlot={setActiveSlotId}
              onEditSlot={openSlotSheet}
              onOpenStill={openProgressLightbox}
              onRetrySlot={slot => void queueSlot(slot, { byPlayer: true })}
              onAnimateSlot={slot => setAnimateTarget(slot)}
              onAddVoice={addVoiceToSlot}
              voicingSlotId={voicingSlotId}
              onExtendClip={extendSlotClip}
              extendRequestFor={extendRequestFor}
              extending={extending}
              extendResult={extendResult}
              onQueueSlot={slot => void queueSlot(slot, { byPlayer: true })}
              onRerollSlot={slot => {
                rerollActiveSlotScene({ slotId: slot.id });
              }}
              qualityLedger={qualityLedger}
              poseRedoMarks={poseRedoMarks}
              clipChecks={clipChecks}
              onPickTwoTake={pickTwoTake}
              onLooksWrong={slot => void looksWrongSlot(slot.id)}
              onFixArea={slot => setFixAreaTarget(fixAreaTargetForSlot(slot.id))}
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
          )}
          <DayShortPanel
            short={short}
            busy={busy}
            leadName={character?.name}
            hasPlate={hasPlate}
            outfit={{
              set: Boolean(shared.lockedWardrobeId?.trim() || hasCustomGarment),
              summary: clothingView.day.summary,
            }}
          />
          {/*
            One place for the next step (it was three: a Ready-to-cut box above the cards, buttons
            under them and the phase strip), kept in view while the cards are worked on.
          */}
          <div
            className="ui-sticky-surface sticky bottom-[calc(var(--bottom-dock-height,0px)+0.5rem)] z-20 mt-4 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] px-3 py-2 shadow-lg"
            data-sticky-bottom
            data-testid="day-action-bar"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1">
                {showCutCoach ? (
                  <div data-testid="day-cut-coach" role="status">
                    <p className="type-body font-medium text-[var(--text-primary)]">
                      Ready to cut · {completedShotCount} of {slotTotal} stills
                      {completedShotCount < slotTotal ? (
                        <span className="type-caption font-normal text-[var(--text-muted)]">
                          {' '}
                          — cut with what you have, or queue the rest
                        </span>
                      ) : null}
                    </p>
                    {/* What's checked and what's left out: one click away, so the bar stays one line
                        over the cards. */}
                    <details className="group/details" data-testid="day-cut-details">
                      <summary className="type-caption cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
                        Details
                      </summary>
                      <CutReadinessNotes
                        coverage={cutReadiness.coverage}
                        coverageTitle={`Checked when you cut: ${CUT_TIME_CHECKS}`}
                        notes={cutReadiness.notes}
                        testId="day-cut-readiness"
                      />
                    </details>
                    {silentClipSlotIds.length > 0 ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="mt-1"
                        disabled={assemblingFilm || Boolean(voicingSlotId)}
                        data-testid="day-cut-add-sound"
                        title="WAN clips have no sound — give each one LTX-2.5's room sound (and its line, if it has one), picture unchanged"
                        onClick={() => void addSoundToSilentClips()}
                      >
                        {voicingSlotId
                          ? 'Adding sound…'
                          : `Give the ${silentClipSlotIds.length} silent clip${silentClipSlotIds.length === 1 ? '' : 's'} sound`}
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <p
                    className="type-caption text-[var(--text-secondary)]"
                    data-testid="day-action-status"
                  >
                    {slotTotal ? `${completedShotCount} of ${slotTotal} stills` : 'No moments yet'}
                    {completedClipCount
                      ? ` · ${completedClipCount} clip${completedClipCount === 1 ? '' : 's'}`
                      : ''}
                  </p>
                )}
                {(batchPlan.queueLine && !queueBlocked) ||
                (batchPlan.animateLine && canAnimateAll) ? (
                  <p
                    className={`type-caption text-[var(--text-muted)] ${showCutCoach ? 'max-md:hidden' : ''}`}
                    data-testid="day-batch-plan"
                  >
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
                {animateFilesMissing && canAnimateAll && !renderOffline ? (
                  <p
                    className="type-caption text-[var(--tint-warning-text,var(--accent-text))]"
                    data-testid="day-animate-files-missing"
                  >
                    Animate needs a few ComfyUI files (listed in Reel). Cut film works without them.
                  </p>
                ) : null}
                {/* Offline or no Cast: said here, beside the buttons it holds back (a missing plate is
                    said once, by the card at the top). */}
                {renderOffline || (shownQueueBlockReason && !character) ? (
                  <p
                    className="type-caption text-[var(--tint-warning-text,var(--accent-text))]"
                    data-testid="day-queue-block-reason"
                  >
                    {shownQueueBlockReason}
                  </p>
                ) : null}
              </div>
              <ToolActionRow className="w-full sm:w-auto sm:shrink-0">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  data-testid="day-suggest"
                  title="Fill the setting and beat of every moment — edit them before rendering"
                  onClick={() => suggestDayScenes()}
                >
                  Suggest moments
                </Button>
                <Button
                  size="sm"
                  variant={dayPhase === 'animate' && canAnimateAll ? 'secondary' : 'primary'}
                  // Not while the short renders here: its run queues these moments itself.
                  disabled={busy || queueBlocked || short.runHere}
                  data-testid="day-queue-all"
                  onClick={() => void queueAll()}
                >
                  {busy
                    ? 'Queueing…'
                    : completedShotCount > 0
                      ? 'Quick stills for the rest'
                      : 'Quick stills'}
                </Button>
                {canAnimateAll && animateAllOffersDraft ? (
                  <div
                    data-testid="day-animate-all-size"
                    title="MiniMax-H3 clips: Draft renders at 768, about twice as fast — Full (1024) for the clips you keep"
                  >
                    <SegmentedControl
                      aria-label="Animate all size"
                      value={animateAllDraft ? 'draft' : 'full'}
                      onChange={value => setAnimateAllDraft(value === 'draft')}
                      options={[
                        { value: 'full', label: 'Full', testId: 'day-animate-all-size-full' },
                        {
                          value: 'draft',
                          label: 'Draft (768)',
                          testId: 'day-animate-all-size-draft',
                        },
                      ]}
                    />
                  </div>
                ) : null}
                {canAnimateAll ? (
                  <Button
                    size="sm"
                    variant={
                      dayPhase === 'animate' && !animateFilesMissing ? 'primary' : 'secondary'
                    }
                    disabled={busy || renderOffline}
                    data-testid="day-animate-all"
                    title={
                      animateFilesMissing
                        ? 'ComfyUI is missing files clips need — see the note in Reel'
                        : 'Animate every finished still into a clip — clips preferred, Cut works from stills alone'
                    }
                    onClick={() => void animateAllClips()}
                  >
                    Animate all
                  </Button>
                ) : null}
                {slots.some(slot => slot.line?.trim()) ? (
                  <DayDubControl
                    language={slots.find(slot => slot.lineLanguage)?.lineLanguage}
                    disabled={busy || renderOffline}
                    onDub={dubDay}
                  />
                ) : null}
                {flaggedRetryCount > 0 ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy || queueBlocked}
                    data-testid="day-retry-flagged"
                    title="Requeue every still and clip Auto-review flagged"
                    onClick={() => void retryFlagged()}
                  >
                    Retry {flaggedRetryCount} flagged
                  </Button>
                ) : null}
                {showDemoEscape ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    data-testid="day-demo-stills"
                    onClick={seedDemoStills}
                  >
                    Demo stills
                  </Button>
                ) : null}
                {completedShotCount > 0 && !firstCutCelebrate ? (
                  <ButtonLink
                    href={cutHref}
                    size="sm"
                    variant={
                      completedShotCount >= slotTotal || dayPhase === 'cut'
                        ? 'primary'
                        : 'secondary'
                    }
                    data-testid="day-cut-coach-cut"
                  >
                    Open Cut →
                  </ButtonLink>
                ) : null}
              </ToolActionRow>
            </div>
          </div>
        </ToolSection>

        <ToolSection
          title="Reel"
          description="Stills and clips land here as you Queue — watch them in order."
          data-testid="day-reel"
        >
          <TaskRequirementsCard
            task="Animate"
            testId="day-animate-requirements"
            onMissingChange={setAnimateFilesMissing}
            input={{ animate: true, adult: isDayAdultMood(dayMood) && intimateEnabled }}
          />
          <FilmWatchPlayer
            compact
            shots={sampleWatch ? sampleShots : watchPlaylist}
            onOpenShot={
              sampleWatch ? undefined : shot => shot.key && openProgressLightbox(shot.key)
            }
            emptyLabel="Render the short — its shots fill in here, in order."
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
            <ToolActionRow>
              {/* The sticky banner owns Cut while it shows; this is the way to it otherwise. */}
              {showReelCut ? (
                <ButtonLink href={cutHref} size="sm" variant="primary" data-testid="day-reel-cut">
                  Cut film →
                </ButtonLink>
              ) : null}
              {character && completedShotCount > 0 ? (
                <ButtonLink
                  href={continueDayAsStoryHref(character.id)}
                  size="sm"
                  variant="secondary"
                  data-testid="day-continue-story"
                >
                  Continue as a story
                </ButtonLink>
              ) : null}
              {showSampleEscape ? (
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="day-watch-sample-cut"
                  onClick={() => setSampleWatch(prev => !prev)}
                >
                  {sampleWatch ? 'Show my reel' : 'Watch sample cut'}
                </Button>
              ) : null}
            </ToolActionRow>
          ) : null}
          {filmStatus && !firstCutCelebrate ? (
            <div className="flex flex-wrap gap-2" data-testid="day-after-cut">
              {filmNeedsCast ? (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy || assemblingFilm}
                  onClick={saveFilmToCast}
                  data-testid="day-save-film-cast"
                >
                  Save film to Cast
                </Button>
              ) : null}
              {filmNeedsCast && !character ? (
                <ButtonLink
                  href="/characters"
                  size="sm"
                  variant="secondary"
                  data-testid="day-pick-cast"
                >
                  Pick Cast character
                </ButtonLink>
              ) : null}
              {character && !assemblingFilm ? (
                <ButtonLink
                  href={`/characters/${encodeURIComponent(character.id)}?media=films`}
                  size="sm"
                  variant={filmNeedsCast ? 'secondary' : 'primary'}
                  data-testid="day-open-cast-film"
                >
                  Watch on Cast
                </ButtonLink>
              ) : null}
              {character && !assemblingFilm ? (
                <DayRemixMenu
                  testIdPrefix="day-remix"
                  onTomorrow={() => void startTomorrow()}
                  tomorrowBusy={writingTomorrow}
                  onNewOutfit={remixNewOutfitDay}
                  onTheme={remixThemeDay}
                />
              ) : null}
              {character && !assemblingFilm ? (
                <ActionMenu label="After cut" testId="day-after-cut-menu">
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
                    title="Save a poster frame from a finished still"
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
                  {completedShotCount > 0 ? (
                    <ButtonLink
                      href={galleryFilmHref}
                      size="sm"
                      variant="ghost"
                      className="w-full !justify-start text-left"
                      data-testid="day-open-gallery"
                    >
                      Open in Gallery
                    </ButtonLink>
                  ) : null}
                  <ButtonLink
                    href={`/play?character=${encodeURIComponent(character.id)}`}
                    size="sm"
                    variant="ghost"
                    className="w-full !justify-start text-left"
                    data-testid="day-campaign-complete"
                  >
                    Back to Play
                  </ButtonLink>
                </ActionMenu>
              ) : null}
            </div>
          ) : null}
          {filmStatus ? (
            <p className="type-caption text-[var(--text-muted)]">{filmStatus}</p>
          ) : null}
          <DaySeriesPanel
            season={season}
            stitching={seasonStitching}
            status={seasonStatus}
            onStitch={() => void stitchSeason()}
            onNewSeason={startNewSeason}
          />
        </ToolSection>

        {!firstCutCelebrate ? (
          leanChrome ? (
            <CollapsibleSection
              title="More"
              summary="Outfit, Look, Story"
              defaultOpen={false}
              persistKey="day-more-links"
            >
              <ToolActionRow>
                {character ? (
                  <>
                    <ButtonLink
                      href={`/fitting?character=${encodeURIComponent(character.id)}${
                        fittingWardrobe ? `&wardrobe=${encodeURIComponent(fittingWardrobe)}` : ''
                      }`}
                      size="sm"
                      variant="ghost"
                    >
                      Open Outfit
                    </ButtonLink>
                  </>
                ) : null}
                <Button size="sm" variant="ghost" disabled={busy} onClick={goRoleplay}>
                  Optional: Story
                </Button>
              </ToolActionRow>
            </CollapsibleSection>
          ) : (
            <ToolActionRow>
              {character ? (
                <>
                  <ButtonLink
                    href={`/fitting?character=${encodeURIComponent(character.id)}${
                      fittingWardrobe ? `&wardrobe=${encodeURIComponent(fittingWardrobe)}` : ''
                    }`}
                    size="sm"
                    variant="ghost"
                  >
                    Open Outfit
                  </ButtonLink>
                </>
              ) : null}
              <Button size="sm" variant="ghost" disabled={busy} onClick={goRoleplay}>
                Optional: Story
              </Button>
            </ToolActionRow>
          )
        ) : null}
        {error ? (
          <div className="space-y-2">
            <FieldError>{error}</FieldError>
            <ToolActionRow>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                data-testid="day-error-demo-stills"
                onClick={seedDemoStills}
              >
                Use demo stills
              </Button>
              <Button
                size="sm"
                variant="secondary"
                data-testid="day-error-watch-sample"
                onClick={() => setSampleWatch(true)}
              >
                Watch sample cut
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                data-testid="day-error-retry-queue"
                onClick={() => void queueAll()}
              >
                Retry queue
              </Button>
              {filmGuideHref ? (
                <ButtonLink
                  href={filmGuideHref}
                  size="sm"
                  variant="ghost"
                  data-testid="film-failure-playbook-link"
                >
                  {resolveQueueFailureGuideLabel(filmGuideHref)}
                </ButtonLink>
              ) : null}
            </ToolActionRow>
          </div>
        ) : null}

        {!leanChrome ? (
          <ScenePromptResultPanel
            output={output}
            onOutputChange={setOutput}
            result={null}
            copied={copied}
            onCopy={() => {
              if (!output) {
                return;
              }
              void navigator.clipboard.writeText(output).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              });
            }}
            actions={actions}
            shared={shared}
            selectedComfyNode={selectedModel?.comfyNode ?? 'model'}
            hints={toolSettings.notes}
            queueLabel="Queue moment"
            onSendComfyUi={() => void queueSlot(activeSlot, { byPlayer: true })}
          />
        ) : null}
      </ToolLayout>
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
        onQueueSlot={() => void queueSlot(activeSlot, { byPlayer: true })}
        onAnimateSlot={() => setAnimateTarget(activeSlot)}
        groupOptions={partnerOptions.filter(option => option.id !== partnerCharacterId)}
        onAddCloseUps={() => void addCloseUps(activeSlot.id)}
        onOpenAsScene={openAsScene ? () => openAsScene(activeSlot.id) : undefined}
      />
      <DaySetupSheet vm={setupVm} open={setupOpen} onClose={() => setSetupOpen(false)} />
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
    </>
  );
}
