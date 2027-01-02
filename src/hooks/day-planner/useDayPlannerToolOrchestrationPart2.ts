'use client';

import { filmOfRemovedCastNote } from '@/lib/film/film-of-removed-cast';
import { type ClipCameraMove } from '@/lib/video/camera-move';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import {
  letGoSetAsideQuestion,
  NEWER_SET_ASIDE_NOTICE,
  setAsideUndoTarget,
} from '@/lib/day/short-loss-questions';
import { inSpokenLanguage, normalizeDubLanguage, requestDubLines } from '@/lib/day/dub';
import { holdJobCompletionEmail } from '@/lib/server/job-completion-email';
import { pronounceForCast } from '@/lib/cast/speech';
import { previouslyOnShots } from '@/lib/play/series';
import { stillIsWide, widenStillForFilm } from '@/lib/film/widen-client';
import { isH3Model } from '@/lib/engine/h3-renderer';
import { makeFilmAngles } from '@/lib/film/angles-client';
import { castVoiceOf } from '@/lib/cast/voice';
import {
  isNarrationStopped,
  renderNarrationLine,
  sayUnreadNarration,
} from '@/lib/film/narration-client';
import { applyDayNarration, type DayNarrationLine } from '@/lib/day/narration';
import { filmShapeOf } from '@/lib/video/resolution';
import {
  framedTalkingStill,
  talkingStillFraming,
  talkingStillFramingCheck,
  talkingStillBody,
  talkingStillBodyCheck,
} from '@/lib/clip/talking-clip-framing-client';
import { isLtx25Model, normalizeSpokenLine, talkingClipPrompt } from '@/lib/video/ltx25-renderer';
import { ensureCastVoiceClip } from '@/lib/cast/voice';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { planWords } from '@/lib/day/late-take';
import {
  keepShortInItsScript,
  landPlan,
  sayPlanNotLanded,
  startPlan,
} from '@/lib/day/late-take-client';
import { saveDayAsShort } from '@/lib/day/scene-links';
import { swapDayForCast } from '@/lib/day/cast-park';
import { mergeDubbedSlots } from '@/lib/day/dub-merge';
import { loadDayBoard, shortBoardOf, withStoredHiddenSlots } from '@/lib/day/day-board-client';
import { savedShotsReadable, swapSceneForCast, type SceneToolCache } from '@/lib/day/scenes';
import { useFootwearPhoto } from '@/hooks/useFootwearPhoto';
import { nextDayThread, planTomorrowSlots } from '@/lib/day/thread';
import {
  dayPremiseAvailable,
  requestDayPremiseBeats,
  type DayPremiseBeat,
} from '@/lib/day/premise';
import { sharedLlmRequestBody } from '@/lib/llm/request-options';
import { clearDayEventSlots, activeDayEvent } from '@/lib/day/event';
import { waitForGalleryPromptIds } from '@/lib/best-of-n/vision-queue';
import { resolveDayClipEngine } from '@/hooks/day-planner/useDayEndPose';
import { activeDayEndPose } from '@/lib/day/end-pose';
import { fetchComfyObjectInfoNodeTypesCached } from '@/lib/comfyui/object-info-cache';
import { resolveQueueInputImageFilename } from '@/lib/queue/input-image';
import { dayPartnerNoun } from '@/lib/day/partner';
import { applyCutShotEdits, cutPosterPick, type KeyedShot } from '@/lib/film/cut-plan';
import { bringBackSetAsideDayPatch, dayEpisodeSnapshot } from '@/lib/day/episode-snapshot';
import { dayPosterSubtitle, loadPlaySeriesStore, nextDayFilmTitleCard } from '@/lib/play/series';
import { runDayAnimate } from '@/hooks/day-planner/day-animate-run';
import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { changePageAddress } from '@/lib/app/page-address';
import { pushAppToast } from '@/lib/app/toast';
import {
  assembleAndStampFilm,
  downloadFilmBlob,
  shareFilmBlob,
  stampAssembledFilm,
} from '@/lib/film/character-film-assemble-lazy';
import { filmDownloadFilename } from '@/lib/film/character-film';
import { applyCharacterRecord, getCharacter, upsertCharacter } from '@/lib/character/os';
import { markOnboardingFirstFilmCut, markOnboardingFirstPlayCampaign } from '@/lib/play/onboarding';
import { isGuideMeOn } from '@/lib/play/guide-me';
import { adultWaitingIds } from '@/lib/adult/adult-appearance-gate';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import {
  dayStillShownImage,
  dayStillsBelongToCharacter,
  dayStillsCachePatch,
  dayWatchPlaylist,
  diversifyDaySlotScenes,
  ensureDaySlotsMatchMood,
  normalizeDaySlotStills,
  upsertDaySlotStill,
  daySlotDefaultLabel,
  type DaySlot,
  type DaySlotId,
  type DaySlotStill,
  normalizeDayMood,
} from '@/lib/day/planner';
import { buildDaySlotClipPrompt, defaultDayClipDirection } from '@/lib/day/clip-direction';
import { getComfyModelDefinition } from '@/lib/comfy-models/client';
import { stillPromptPeople } from '@/lib/still/clip-prompt';
import { readLineForClip } from '@/lib/cast/voice-read-client';
import { requestLineDeliveries } from '@/lib/film/line-delivery';
import {
  dayAnimateAllOffersDraft,
  DAY_CLIP_EXTRA_SECONDS,
  dayClipFrames,
  dayClipSeconds,
  normalizeDayClipExtraSeconds,
  type DayPendingDialogue,
} from '@/lib/day/clip-length';
import { spokenLineHeat } from '@/lib/audio/spoken-line';
import { loadLookPack, saveLookPack } from '@/lib/look/pack';
import { bumpPlayCampaignStep, completePlayCampaign } from '@/lib/play/campaign';
import { loadPlayMetrics } from '@/lib/play/metrics';
import { canEnterPlayStep, resolvePlayStepHref } from '@/lib/play/step-machine';
import { applyRemixDayFilmState, remixNewOutfitHref } from '@/lib/play/starter';
import { dayThemeById, type DayRemixKind } from '@/lib/play/remix';
import { recordDayFilmEpisode } from '@/lib/play/series';
import { exportFilmPoster, pickPosterStillUrl } from '@/lib/film/poster';
import { dayToolPathname, toMobileStudioHref } from '@/lib/app/mobile-studio';
import { markComfyQueueIntent } from '@/lib/comfyui/comfy-setup-intent';
import { planAppBurst } from '@/lib/comfyui/comfy-model-turn';
import { buildDemoDayStills } from '@/lib/film/welcome-sample-film';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { resolveFilmFailurePlaybook } from '@/lib/queue/failure-playbook';
import { syncSharedIdentityToCast } from '@/lib/look/outfit-plate';
import { applyCustomGarmentUpload } from '@/lib/fitting/custom-garment-apply';
import { clearDayVacationFaceBreakCache } from '@/lib/day/vacation-face-crop';
import {
  loadSavedFittingGarments,
  removeSavedFittingGarment,
  saveFittingGarment,
  updateSavedFittingGarmentDescription,
} from '@/lib/fitting/saved-garments';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import { collectIsolateSourceUrls } from '@/lib/edit/isolate-subject';
import { scanStillWithVision } from '@/lib/vision/still-scan-client';
import { resolveStillFileForVisionScan } from '@/lib/vision/scan-still';
import {
  DEFAULT_VIDEO_TOOL_CACHE,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
} from '@/lib/settings/cache';

import { DEFAULT_DAY_TOOL_CACHE, type DayToolCache } from '@/lib/play/settings';
import type { DayPlannerToolOrchestrationCore } from '@/hooks/day-planner/useDayPlannerToolOrchestrationCore';
import { filmResolutionForCutOptions } from '@/lib/video/resolution';
import {
  BoardLeft,
  sendWhileSame,
  type BoardStop,
  type PressedBoard,
  type TakeEnd,
} from '@/lib/day/pressed-board';
import { filmEncodeLabel } from '@/lib/video/encode-label';

/** The board's stills or its plate are another Cast's (or nobody's, from before they were named). */
function holdsAnotherCasts(
  day: DayToolCache,
  stills: readonly DaySlotStill[],
  castId: string
): boolean {
  const owner = day.stillsCharacterId?.trim() || '';
  if (stills.length > 0 && !dayStillsBelongToCharacter(owner, castId)) return true;
  const hasPlate = Boolean(
    day.plateImageUrl?.trim() || day.plateImageFilename?.trim() || day.plateIsolateSourceKey?.trim()
  );
  // The plate's own owner first (stamped when it was isolated); the stills' owner covers
  // plates from before that stamp existed.
  const plateOwner = day.plateCharacterId?.trim() || owner;
  return hasPlate && (plateOwner ? plateOwner !== castId : Boolean(castId));
}

export function useDayPlannerToolOrchestrationPart2(ctx: DayPlannerToolOrchestrationCore) {
  const {
    sceneMode,
    router,
    setBusy,
    setAssemblingFilm,
    setFilmStatus,
    setFilmNeedsCast,
    stillsRef,
    assembledFilmRef,
    mounted,
    shared,
    toolSettings,
    updateShared,
    rereadToolSettings,
    updateToolSettings,
    setError,
    setFilmGuideHref,
    activeSlotId,
    setActiveSlotId,
    assemblingFilm,
    filmCutOptions,
    setFilmCutOptions,
    slots,
    stills,
    watchPlaylist,
    activeSlot,
    character,
    isolatePending,
    isolateSubject,
    actions,
    updateSlot,
    latestSlotsRef,
    queueSlot,
    queueEventMoment,
    queueEventEnding,
    pressBoard,
    resolveSlotStillModel,
  } = ctx;

  const [firstCutCelebrate, setFirstCutCelebrate] = useState(false);
  const starterAutoQueueRef = useRef(false);
  const remixAppliedRef = useRef(false);
  /** Label of the themed remix the current Day came from — recorded on its season episode. */
  const dayThemeRef = useRef<string | undefined>(undefined);
  /** Gallery entry of the most recent stamped cut — the poster hangs off it. */
  const lastFilmEntryRef = useRef<string | undefined>(undefined);
  const [posterBusy, setPosterBusy] = useState(false);
  const autoCutRef = useRef(false);
  const pendingAutoCutRef = useRef(false);
  const prevCharacterIdRef = useRef<string | undefined>(undefined);
  /** The film asked for was the last Short's: the one that opens now isn't cut for it. */
  const dropAutoCut = useCallback(() => {
    pendingAutoCutRef.current = false;
    changePageAddress({ starter: undefined, autocut: undefined, autoqueue: undefined });
  }, []);

  // Day stills are cached by slot only — drop them when Cast changes (on this
  // page or elsewhere) so progress never keeps the previous character's face.
  useEffect(() => {
    if (!mounted) {
      return;
    }
    const nextId = shared.activeCharacterId?.trim() || '';
    const owner = toolSettings.stillsCharacterId?.trim() || '';
    const prevId = prevCharacterIdRef.current;
    const clearStills = (day: DayToolCache, dayOwner: string) => {
      // Park this Day under the Cast it belongs to; the active Cast's parked Day comes back.
      // Scene: the open scene is saved and the Cast's newest scene opens (day/scenes.ts). Shots
      // that can't be read (#782): none are saved, and the card keeps its words and still for its
      // own Cast, an edit not in its Shot yet with them (useScenePage says why). The plate goes.
      const { scenes } = toolSettings as SceneToolCache;
      const cardStays =
        sceneMode && !savedShotsReadable(scenes, loadSettingsCache().tools.scene?.scenes);
      const swapped = cardStays
        ? {}
        : sceneMode
          ? swapSceneForCast(
              toolSettings as SceneToolCache,
              nextId,
              Date.now(),
              adultWaitingIds(loadComfyGallery())
            )
          : // A Short parked as its short has it, with its link (cast-park.ts, 2026-11-13).
            swapDayForCast(shortBoardOf(day), dayOwner, nextId);
      if (!cardStays) stillsRef.current = swapped.stills ?? [];
      updateToolSettings({
        ...swapped,
        referenceIsolated: false,
        plateIsolateSourceKey: undefined,
        plateIsolateFailedKey: undefined,
        plateCharacterId: undefined,
        plateImageUrl: undefined,
        plateImageFilename: undefined,
        plateOriginalUrl: undefined,
        plateOriginalFilename: undefined,
      });
    };

    // Clear only what belongs to another Cast. A change of the active Cast is not enough: on a
    // fresh browser or a phone it goes from none to the real lead when the server copy arrives,
    // and clearing then wiped the stills just pulled (and saved the empty list back).
    if (prevId === undefined || prevId !== nextId) {
      prevCharacterIdRef.current = nextId;
      // (A link that opens its own Cast asks for that one's.)
      const linked = new URLSearchParams(window.location.search).get('character')?.trim();
      if (prevId && linked !== nextId) dropAutoCut();
      const forAnother = holdsAnotherCasts(toolSettings, stillsRef.current, nextId);
      if (forAnother) {
        assembledFilmRef.current = null;
        setFirstCutCelebrate(false);
        setFilmStatus(null);
        autoCutRef.current = false;
        pendingAutoCutRef.current = false;
      }
      if (sceneMode) {
        if (forAnother) clearStills(toolSettings, owner);
      } else if (forAnother || prevId !== undefined) {
        // Saving the Cast change puts the last Cast's Short away and opens this one's
        // (cast-change.ts). The page shows what was saved: changing it over again here, from the
        // page's own copy, put older copies back over every put-away Short.
        // Until it's read, only pictures known to be this Cast's.
        const saved = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
        stillsRef.current = dayStillsBelongToCharacter(saved.stillsCharacterId, nextId)
          ? normalizeDaySlotStills(saved.stills)
          : [];
        // The Cast change is saved in the same way, just before.
        scheduleAfterCommit(() => {
          // Another Cast was picked since: that one's is read.
          if (
            prevCharacterIdRef.current !== nextId ||
            (loadSettingsCache().shared.activeCharacterId?.trim() || '') !== nextId
          )
            return;
          const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
          // Older data: the saved board is still another Cast's. (As saved: a moment with no picture
          // reads as an empty one, which is nobody's.)
          if (holdsAnotherCasts(day, day.stills ?? [], nextId)) {
            clearStills(day, day.stillsCharacterId?.trim() || '');
            return;
          }
          stillsRef.current = normalizeDaySlotStills(day.stills);
          // On the page at once: a link's stills are asked for as soon as its Cast is open.
          flushSync(() => rereadToolSettings());
        });
      }
    }
  }, [
    assembledFilmRef,
    dropAutoCut,
    mounted,
    rereadToolSettings,
    sceneMode,
    setFilmStatus,
    shared.activeCharacterId,
    stillsRef,
    toolSettings,
    updateToolSettings,
  ]);

  /** Queues every moment's still. Whether its Short is still the open one when that is over. */
  const queueAll = useCallback(
    async (options?: { qualityProfile?: 'draft' | 'final' | 'max' }): Promise<boolean> => {
      setBusy(true);
      setError(null);
      // One "jobs finished" email for the whole Day, when its last still lands — not one per
      // still (the queue runs dry between slots while the next one is prepared).
      const releaseEmail = holdJobCompletionEmail('Your short', '/day');
      // One shared face crop for the whole Day — prevents per-slot identity float.
      clearDayVacationFaceBreakCache();
      try {
        // Fill blank Setting/Beat only — Suggest day (or manual edit) owns the plan.
        // Adult Solo/Duo still force-rerolls stale everyday leftover boards.
        const moodAligned = ensureDaySlotsMatchMood(slots, {
          dayMood: toolSettings.dayMood,
          intimateMix: toolSettings.intimateMix,
          allowCompanions: toolSettings.allowCompanions === true,
          keepSettings: sceneMode,
          dayLength: toolSettings.dayLength,
        });
        const diversified = diversifyDaySlotScenes(moodAligned.slots, {
          forceLocations: false,
          forceBeats: false,
          fillBeats: true,
          allowCompanions: toolSettings.allowCompanions === true,
          dayMood: toolSettings.dayMood,
          intimateMix: toolSettings.intimateMix,
          dayLength: toolSettings.dayLength,
        });
        const queueSlots = diversified.slots;
        if (moodAligned.changed || diversified.changed) {
          // queueSlot reads the latest slots before the next render.
          latestSlotsRef.current = queueSlots;
          updateToolSettings({
            slots: withStoredHiddenSlots(queueSlots, {
              sceneMode,
              castId: shared.activeCharacterId,
              scriptId: toolSettings.shortLink?.scriptId,
            }),
          });
        }
        const board = pressBoard();
        // One event: each moment is made from the one before, so they run in order and each
        // waits for the last. From the first moment without a still (all done: from the top);
        // a moment that fails stops the rest, which would be made from it.
        if (activeDayEvent(toolSettings.dayEvent, queueSlots)) {
          const firstOpen = queueSlots.findIndex(
            slot =>
              stillsRef.current.find(still => still.slotId === slot.id)?.status !== 'completed'
          );
          const rest = queueSlots.slice(Math.max(0, firstOpen));
          await board.inTurn(rest, 'moments', async slot => {
            const stop = await queueSlot(slot, {
              manageBusy: false,
              qualityProfile: options?.qualityProfile,
              byPlayer: true,
              loop: board,
              asked: queueSlots,
            });
            if (stop && stop !== 'failed') return stop;
            const promptId = stillsRef.current.find(still => still.slotId === slot.id)?.promptId;
            if (!promptId) return 'end';
            const [entry] = await waitForGalleryPromptIds([promptId], {
              timeoutMs: 20 * 60_000,
              pollMs: 3_000,
            });
            if (entry?.status !== 'completed') return 'end';
            // (Its still is on it. The next moment stops the loop.)
            if (!board.same()) return;
            // Moment 1 is a Day still, which follows its pose drawing more than its words (legs
            // out where the beat said cross-legged) — the next moments are edits that follow the
            // words, and clip 1 dissolved between the two. One edit of moment 1 to its own beat
            // makes it match the moments after it.
            if (slot.id === queueSlots[0]?.id) {
              const settled = await queueEventMoment(slot, slot, queueSlots);
              if (!settled) return 'end';
              const [settledEntry] = await waitForGalleryPromptIds([settled], {
                timeoutMs: 20 * 60_000,
                pollMs: 3_000,
              });
              if (settledEntry?.status !== 'completed') return 'end';
            }
            // The last moment's ending as its end picture: the last clip moves into it.
            if (slot.id === queueSlots.at(-1)?.id) await queueEventEnding(slot);
          });
          return board.same();
        }
        // Model-aware queue: a mixed Day (Rapid SFW clothed + NSFW nude stills, 2511 handing
        // nude stills to Rapid, 2.1 handing clothed duos to Rapid) runs each engine's stills
        // together instead of switching models between them.
        const engines = await Promise.all(
          queueSlots.map(async slot => ({
            id: slot.id,
            slot,
            model: await resolveSlotStillModel(slot)
              .then(resolved => resolved.queueModel)
              .catch(() => null),
          }))
        );
        const burst = await planAppBurst(engines);
        // Sequential submit — sendComfyUi is single-flight; Promise.all only queues morning
        // and marks the other Day slots as error.
        const asked = burst.submit.map(({ slot }) => slot);
        await board.inTurn(asked, 'moments', slot =>
          queueSlot(slot, {
            manageBusy: false,
            qualityProfile: options?.qualityProfile,
            byPlayer: true,
            loop: board,
            asked: queueSlots,
          })
        );
        return board.same();
      } finally {
        releaseEmail();
        setBusy(false);
      }
    },
    [
      latestSlotsRef,
      queueEventEnding,
      sceneMode,
      queueEventMoment,
      pressBoard,
      queueSlot,
      resolveSlotStillModel,
      slots,
      stillsRef,
      toolSettings.allowCompanions,
      toolSettings.dayEvent,
      toolSettings.dayMood,
      toolSettings.intimateMix,
      updateToolSettings,
      setBusy,
      setError,
    ]
  );

  // `queueAll` closes over `slots` and the Day mood from the render that created it. A remix
  // rewrites both and then wants to queue, so it must run the NEXT render's version — otherwise
  // the fresh plan is saved but the previous Day's beats (and mood) are what actually queue.
  const queueAllRef = useRef(queueAll);
  useEffect(() => {
    queueAllRef.current = queueAll;
  }, [queueAll]);

  /** The slot's still widened to 16:9 — made once per still and kept on it. */
  const wideStillUrl = useCallback(
    async (
      slotId: DaySlotId,
      imageUrl: string,
      board = pressBoard(true)
    ): Promise<string | null> => {
      const current = stillsRef.current.find(entry => entry.slotId === slotId);
      if (current?.wideUrl && current.wideFor === imageUrl) return current.wideUrl;
      // Shot 16:9 to begin with (16:9 stills): it starts the clip as it is.
      if (await stillIsWide(imageUrl)) return imageUrl;
      setFilmStatus('Widening the still to 16:9…');
      const wide = await widenStillForFilm({
        imageUrl,
        sendComfyUi: sendWhileSame(board, actions.sendComfyUi),
        model: shared.model,
        characterId: shared.activeCharacterId,
      }).catch(() => null);
      if (!wide || !board.same()) return null;
      const nextStills = upsertDaySlotStill(stillsRef.current, {
        slotId,
        wideUrl: wide,
        wideFor: imageUrl,
      });
      stillsRef.current = nextStills;
      updateToolSettings(dayStillsCachePatch(nextStills, shared.activeCharacterId));
      return wide;
    },
    [
      pressBoard,
      actions.sendComfyUi,
      shared.activeCharacterId,
      shared.model,
      stillsRef,
      updateToolSettings,
      setFilmStatus,
    ]
  );

  const animateSlot = useCallback(
    async (
      slot: DaySlot,
      options?: {
        manageBusy?: boolean;
        direction?: string;
        extraSeconds?: number;
        /** The camera move picked in the Animate sheet (camera-move.ts). */
        camera?: ClipCameraMove;
        /**
         * Longer (Animate sheet): continued in parts once this clip lands — LTX dialogue, or
         * MiniMax-H3 parts (H3 cuts to a new shot past its own ~5 s).
         */
        dialogue?: Pick<
          DayPendingDialogue,
          'targetSec' | 'lines' | 'beats' | 'partSeconds' | 'tones' | 'speakers' | 'scene'
        >;
        /**
         * A continuous take (day/continuous-take.ts): the clip starts on this frame of the shot
         * before's clip (`frameUrl`, a ComfyUI input) and ends on this slot's own still.
         */
        chain?: import('@/lib/day/continuous-take-client').ChainStart;
        /** Draft size (the Animate sheet): MiniMax-H3 renders the clip at 768, about 2× faster. */
        draft?: boolean;
        /**
         * Hold the shot (a run's drift redo, wordless, MiniMax-H3): the clip ends on its own still,
         * pinned as the last frame, whatever the framing. Live (2026-11-22): a still of her
         * mid-stride toward the lens walked her into it on 4 of 5 seeds, the words "stays as far
         * from the camera" on 5 of 5; pinned, all 5 held the shot and still moved.
         */
        holdShot?: boolean;
        /** Stopped by another Cast, Short or shot: not said here (a loop says it once). */
        quiet?: boolean;
      }
    ): Promise<{ voiceReadNote?: string; stillCheckNote?: string; end?: TakeEnd } | undefined> => {
      const manageBusy = options?.manageBusy !== false;
      const board = pressBoard(true);
      let onItsWay = false;
      /** Another one is open: nothing is stored on it. */
      const stopped = (error?: unknown): { end: BoardStop } | null => {
        if (board.same() && !(error instanceof BoardLeft)) return null;
        if (!options?.quiet) board.say(`new clip for ${slot.label}`, onItsWay);
        return { end: onItsWay ? 'not-kept' : 'not-queued' };
      };
      const still = stillsRef.current.find(entry => entry.slotId === slot.id);
      const imageUrl = still?.status === 'completed' ? still.imageUrl?.trim() : '';
      if (!imageUrl) {
        setError(
          `${slot.label} still isn’t ready yet — queue it first, wait for the thumbnail here, then Animate.`
        );
        return { end: 'failed' };
      }
      if (manageBusy) {
        setBusy(true);
      }
      setError(null);
      setActiveSlotId(slot.id);
      actions.resetStatuses();
      try {
        const {
          promptId,
          endImageFilename,
          endPoseNote,
          dialogue,
          clipChain,
          clipLine,
          voiceReadNote,
          stillCheckNote,
        } = await runDayAnimate({
          slot,
          still: still!,
          imageUrl,
          stills: stillsRef.current,
          slots,
          toolSettings,
          shared,
          character: character ?? undefined,
          lookup: id => getCharacter(id),
          ...(options ? { options } : {}),
          steps: {
            galleryEntry: id => loadComfyGallery().find(entry => entry.promptId === id),
            clipEngine: resolveDayClipEngine,
            videoTool: () => loadToolSettings('video', DEFAULT_VIDEO_TOOL_CACHE),
            nodeTypes: () => fetchComfyObjectInfoNodeTypesCached(),
            uploadInput: input => resolveQueueInputImageFilename(input),
            framing: talkingStillFraming,
            framingCheck: talkingStillFramingCheck,
            framedStill: async url => {
              const file = await framedTalkingStill(url);
              return file ? { inputImage: file } : null;
            },
            stillBody: talkingStillBody,
            stillBodyCheck: talkingStillBodyCheck,
            lineDeliveries: requestLineDeliveries,
            readLine: readLineForClip,
            ensureVoiceClip: castId => ensureCastVoiceClip(castId),
            wideStill: (slotId, url) => wideStillUrl(slotId, url, board),
            sendComfyUi: (prompt, queueOptions) =>
              sendWhileSame(board, actions.sendComfyUi)(prompt, undefined, undefined, queueOptions),
            syncIdentity: cast => {
              board.check();
              syncSharedIdentityToCast(cast);
            },
          },
        });
        onItsWay = Boolean(promptId);
        const stop = stopped();
        if (stop) return stop;
        // The card moved on to another take while this clip was being queued (a quick still, Make
        // the short): the clip is the old take's — it stays in the Gallery, not on the new still.
        const nowStill = stillsRef.current.find(entry => entry.slotId === slot.id);
        if (still?.promptId && nowStill?.promptId !== still.promptId) {
          setFilmStatus(
            `${slot.label} has a new still since — its clip of the last one is in the Gallery.`
          );
          return;
        }
        const nextStills = upsertDaySlotStill(stillsRef.current, {
          slotId: slot.id,
          clipPromptId: promptId,
          // A new clip is its own render: the last clip's (Make longer / Add voice) no longer
          // names it — Make longer read the old job and continued an H3 clip on LTX-2.5.
          clipRenderPromptId: undefined,
          clipStatus: promptId ? 'queued' : 'error',
          clipUrl: undefined,
          pendingDialogue: dialogue,
          // Which clip it continues (its take keeps it): none for a clip from its own still.
          clipChain,
          // The words it says (stale takes): a line changed since marks the clip.
          clipLine,
        });
        stillsRef.current = nextStills;
        updateToolSettings(dayStillsCachePatch(nextStills, shared.activeCharacterId));
        if (promptId) {
          setFilmStatus(
            `Queued ${slot.label.toLowerCase()} clip${
              endImageFilename ? ' (ending on its end pose)' : ''
            } — motion reel prefers clips when ready.${endPoseNote}${
              // Its line not read in the kept voice: said, never silent (issue #281).
              voiceReadNote ? ` ${voiceReadNote}.` : ''
            }${stillCheckNote ? ` ${stillCheckNote}` : ''}`
          );
        }
        // A run's What it did says it too (useSceneRun → animate-kept.ts).
        if (!promptId) return { end: 'failed' };
        if (!voiceReadNote && !stillCheckNote) return undefined;
        return {
          ...(voiceReadNote ? { voiceReadNote } : {}),
          ...(stillCheckNote ? { stillCheckNote } : {}),
        };
      } catch (err) {
        const stop = stopped(err);
        if (stop) return stop;
        setError(err instanceof Error ? err.message : 'Could not queue that clip.');
        const nextStills = upsertDaySlotStill(stillsRef.current, {
          slotId: slot.id,
          clipStatus: 'error',
          pendingDialogue: undefined,
        });
        stillsRef.current = nextStills;
        updateToolSettings(dayStillsCachePatch(nextStills, shared.activeCharacterId));
        return { end: 'failed' };
      } finally {
        if (manageBusy) {
          setBusy(false);
        }
      }
    },
    [
      toolSettings,
      shared,
      wideStillUrl,
      actions,
      pressBoard,
      character,
      slots,
      stillsRef,
      updateToolSettings,
      setActiveSlotId,
      setBusy,
      setError,
      setFilmStatus,
    ]
  );

  // Animate all's size (Full / Draft), kept between visits. Draft only changes MiniMax-H3 clips
  // (768 long side instead of 1024, about half the time); other engines render as before.
  const animateAllDraft = toolSettings.animateAllDraft === true;
  const setAnimateAllDraft = useCallback(
    (next: boolean) => updateToolSettings({ animateAllDraft: next }),
    [updateToolSettings]
  );
  // The choice is shown only when Animate all would send a clip to MiniMax-H3.
  const animateAllOffersDraft = dayAnimateAllOffersDraft(slots, toolSettings.stills ?? [], still =>
    resolveDayClipEngine({
      stillPromptId: still.promptId,
      dayMood: toolSettings.dayMood,
      sharedModel: shared.model,
    })
  );

  const animateAllClips = useCallback(async () => {
    const board = pressBoard(true);
    setBusy(true);
    setError(null);
    try {
      const pending = slots.filter(slot => {
        const still = stillsRef.current.find(entry => entry.slotId === slot.id);
        return still?.status === 'completed' && still.clipStatus !== 'completed';
      });
      // Model-aware queue: adult duo clips stay on WAN, the rest may be LTX — each engine's
      // clips run together.
      const burst = await planAppBurst(
        pending.map(slot => ({
          id: slot.id,
          slot,
          model: resolveDayClipEngine({
            stillPromptId: stillsRef.current.find(entry => entry.slotId === slot.id)?.promptId,
            dayMood: toolSettings.dayMood,
            sharedModel: shared.model,
          }),
        }))
      );
      // Sequential — same single-flight Comfy lock as queueAll.
      const asked = burst.submit.map(({ slot }) => slot);
      await board.inTurn(asked, 'clips', async slot => {
        const clip = await animateSlot(slot, {
          manageBusy: false,
          quiet: true,
          ...(animateAllDraft ? { draft: true } : {}),
        });
        return clip?.end;
      });
    } finally {
      setBusy(false);
    }
  }, [
    animateAllDraft,
    animateSlot,
    pressBoard,
    shared.model,
    slots,
    stillsRef,
    toolSettings.dayMood,
    setBusy,
    setError,
  ]);

  /**
   * Dub (day-dub.ts): every spoken line (and reply) translated, then each talking clip made
   * again with the line said in that language. `null` puts the original lines back. Returns
   * what happened, for the note.
   */
  const dubDay = useCallback(
    async (language: string | null): Promise<string> => {
      const target = normalizeDubLanguage(language ?? '');
      const spoken = slots.filter(slot =>
        normalizeSpokenLine(slot.lineOriginal || slot.line || slot.replyOriginal || slot.replyLine)
      );
      if (spoken.length === 0) throw new Error('No moment has a spoken line to dub.');
      const current = spoken.find(slot => slot.lineLanguage)?.lineLanguage;
      if ((target ?? null) === (current ?? null)) {
        return target ? `Already in ${target}.` : 'The lines are already as written.';
      }
      const wasDubbed = Boolean(current);
      const board = pressBoard(true);
      setBusy(true);
      setError(null);
      try {
        const sources = spoken.map(slot => {
          const alreadyDubbed = Boolean(slot.lineLanguage);
          return {
            line: normalizeSpokenLine(slot.lineOriginal || slot.line),
            reply: normalizeSpokenLine(slot.replyOriginal || slot.replyLine),
            dubLine: !alreadyDubbed || Boolean(normalizeSpokenLine(slot.line)),
            dubReply: !alreadyDubbed || Boolean(normalizeSpokenLine(slot.replyLine)),
          };
        });
        let changed: DaySlot[];
        if (!target) {
          changed = spoken.map((slot, index) => ({
            ...slot,
            line: sources[index]!.line || undefined,
            replyLine: sources[index]!.reply || undefined,
            lineLanguage: undefined,
            lineOriginal: undefined,
            replyOriginal: undefined,
          }));
        } else {
          const toTranslate = sources.flatMap(source => [
            ...(source.dubLine && source.line ? [source.line] : []),
            ...(source.dubReply && source.reply ? [source.reply] : []),
          ]);
          const translated = toTranslate.length
            ? await requestDubLines(
                toTranslate,
                target,
                sharedLlmRequestBody(loadSettingsCache().shared)
              )
            : [];
          let next = 0;
          changed = spoken.map((slot, index) => {
            const source = sources[index]!;
            const line =
              source.dubLine && source.line ? normalizeSpokenLine(translated[next++]) : '';
            const reply =
              source.dubReply && source.reply ? normalizeSpokenLine(translated[next++]) : '';
            return {
              ...slot,
              line: line || undefined,
              replyLine: reply || undefined,
              lineLanguage: target,
              lineOriginal: source.line || undefined,
              replyOriginal: source.reply || undefined,
            };
          });
        }
        if (!board.same()) {
          board.say('dub', false);
          return '';
        }
        const nextSlots = mergeDubbedSlots(latestSlotsRef.current, spoken, changed);
        latestSlotsRef.current = nextSlots;
        updateToolSettings({
          slots: withStoredHiddenSlots(nextSlots, {
            sceneMode,
            castId: shared.activeCharacterId,
            scriptId: toolSettings.shortLink?.scriptId,
          }),
        });
        let remade = 0;
        const appliedIds = new Set(
          changed
            .filter(dubbed => {
              const now = nextSlots.find(entry => entry.id === dubbed.id);
              return Boolean(
                now &&
                now.line === dubbed.line &&
                now.replyLine === dubbed.replyLine &&
                now.lineLanguage === dubbed.lineLanguage
              );
            })
            .map(entry => entry.id)
        );
        const talking = nextSlots.filter(
          slot =>
            appliedIds.has(slot.id) &&
            Boolean(normalizeSpokenLine(slot.line) || normalizeSpokenLine(slot.replyLine)) &&
            stillsRef.current.find(entry => entry.slotId === slot.id)?.status === 'completed'
        );
        await board.inTurn(talking, 'talking clips', async slot => {
          const clip = await animateSlot(slot, { manageBusy: false, quiet: true });
          if (!clip?.end) remade += 1;
          return clip?.end;
        });
        const lines = `${changed.length} line${changed.length === 1 ? '' : 's'}`;
        const clips = remade
          ? ` — ${remade} talking clip${remade === 1 ? '' : 's'} queued again`
          : ' — Animate the moments to hear them';
        const undoNote = wasDubbed ? ' Undo brings your changes back (not the clips).' : '';
        return target
          ? `${lines} in ${target}${clips}.${undoNote}`
          : `${lines} back as written${clips}.${undoNote}`;
      } finally {
        setBusy(false);
      }
    },
    [animateSlot, pressBoard, slots, stillsRef, updateToolSettings, setBusy, setError]
  );

  /** Close-ups of a slot's still (a face close-up and a detail), cut in right after it. */
  /** A close-up widened to 16:9 for a widescreen cut — made once and kept on the angle. */
  const wideAngleUrl = useCallback(
    async (slotId: DaySlotId, imageUrl: string, board: PressedBoard): Promise<string | null> => {
      const angles = stillsRef.current.find(entry => entry.slotId === slotId)?.angles ?? [];
      const angle = angles.find(entry => entry.imageUrl === imageUrl);
      if (!angle) return null;
      if (angle.wideUrl) return angle.wideUrl;
      const wide = await widenStillForFilm({
        imageUrl,
        sendComfyUi: sendWhileSame(board, actions.sendComfyUi),
        model: shared.model,
        characterId: shared.activeCharacterId,
      }).catch(() => null);
      if (!wide || !board.same()) return wide;
      const latest = stillsRef.current.find(entry => entry.slotId === slotId)?.angles ?? [];
      const nextStills = upsertDaySlotStill(stillsRef.current, {
        slotId,
        angles: latest.map(entry =>
          entry.imageUrl === imageUrl ? { ...entry, wideUrl: wide } : entry
        ),
      });
      stillsRef.current = nextStills;
      updateToolSettings(dayStillsCachePatch(nextStills, shared.activeCharacterId));
      return wide;
    },
    [actions.sendComfyUi, shared.activeCharacterId, shared.model, stillsRef, updateToolSettings]
  );

  const addCloseUps = useCallback(
    async (slotId: DaySlotId) => {
      const slot = slots.find(entry => entry.id === slotId);
      const still = stillsRef.current.find(entry => entry.slotId === slotId);
      const imageUrl = still?.status === 'completed' ? still.imageUrl?.trim() : '';
      if (!slot || !imageUrl) return;
      const board = pressBoard(true);
      const stopped = (queued: boolean) => {
        if (board.same()) return false;
        board.say(`close-ups of ${slot.label}`, queued);
        return true;
      };
      setFilmStatus(`Making close-ups of ${slot.label}…`);
      setBusy(true);
      try {
        const angles = await makeFilmAngles({
          imageUrl,
          moment: slot.sceneHints ?? '',
          manLead: dayPartnerNoun(character ?? {}) === 'man',
          sendComfyUi: sendWhileSame(board, actions.sendComfyUi),
          model: shared.model,
          characterId: shared.activeCharacterId,
          rating: normalizeDayMood(toolSettings.dayMood),
          repeatOf: still?.promptId,
        });
        if (stopped(angles.length > 0)) return;
        if (!angles.length) {
          setError('The close-ups did not finish — check the queue and try again.');
          return;
        }
        const nextStills = upsertDaySlotStill(stillsRef.current, {
          slotId,
          angles: angles.map(angle => ({ ...angle, for: imageUrl })),
        });
        stillsRef.current = nextStills;
        updateToolSettings(dayStillsCachePatch(nextStills, shared.activeCharacterId));
        setFilmStatus(
          `${slot.label}: ${angles.length} close-up${angles.length === 1 ? '' : 's'} added to the cut.`
        );
      } catch (err) {
        if (stopped(false)) return;
        setError(err instanceof Error ? err.message : 'Could not make the close-ups.');
        setFilmStatus(null);
      } finally {
        setBusy(false);
      }
    },
    [
      actions.sendComfyUi,
      pressBoard,
      character,
      shared.activeCharacterId,
      shared.model,
      slots,
      stillsRef,
      toolSettings.dayMood,
      updateToolSettings,
      setBusy,
      setError,
      setFilmStatus,
    ]
  );

  /** Record narration lines not yet rendered (Cut film, and the Cut preview's Record button). */
  const recordDayNarration = useCallback(
    async (lines: DayNarrationLine[], board = pressBoard(true)): Promise<string[]> => {
      const unread: string[] = [];
      for (const { slotId, label, line } of lines) {
        setFilmStatus(`Recording the narration for ${label}…`);
        const url = await renderNarrationLine({
          line,
          speaker: dayPartnerNoun(character ?? {}) === 'man' ? 'man' : 'woman',
          voiceSample: castVoiceOf(character?.id)?.sample,
        }).catch(error => {
          if (!isNarrationStopped(error)) unread.push(label);
          return undefined;
        });
        if (!board.same()) return [];
        if (!url) continue;
        const nextStills = upsertDaySlotStill(stillsRef.current, {
          slotId: slotId as DaySlotId,
          narrationUrl: url,
          narrationFor: line,
        });
        stillsRef.current = nextStills;
        updateToolSettings(dayStillsCachePatch(nextStills, shared.activeCharacterId));
      }
      return unread;
    },
    [character, pressBoard, setFilmStatus, shared.activeCharacterId, stillsRef, updateToolSettings]
  );

  const cutDayFilm = useCallback(
    async (options?: { excludeKeys?: string[] }) => {
      // The shot list (order, leave-outs, captions, holds), plus any shots left out at the
      // pre-cut check.
      // Capture everything belonging to this episode before the first await so opening another
      // Cast while it renders never mixes pictures into the episode (#1137).
      const startStills = stillsRef.current;
      const startSlots = slots;
      const startToolSettings = toolSettings;
      const startCharacter = character;
      const startTheme = dayThemeRef.current;
      const episodePosterUrl =
        startSlots
          .map(slot => dayStillShownImage(startStills.find(still => still.slotId === slot.id)))
          .find(url => url && !url.startsWith('data:')) || undefined;
      const episodePlaces = startSlots.map(slot => slot.location?.trim() ?? '').filter(Boolean);
      const episodeBeats = startSlots.map(slot => slot.sceneHints?.trim() ?? '').filter(Boolean);
      const episodeDay = dayEpisodeSnapshot({
        ...startToolSettings,
        slots: startSlots,
        stills: startStills,
      });
      const edits = filmCutOptions.shotEdits;
      const excluded = options?.excludeKeys ?? [];
      const shots = applyCutShotEdits(
        dayWatchPlaylist(stillsRef.current, slots) as KeyedShot[],
        excluded.length > 0
          ? {
              ...edits,
              shots: {
                ...edits?.shots,
                ...Object.fromEntries(
                  excluded.map(key => [key, { ...edits?.shots?.[key], include: false }])
                ),
              },
            }
          : edits
      );
      if (shots.length === 0) {
        setFilmGuideHref(null);
        setError('Queue and wait for at least one finished still before cutting a film.');
        return;
      }
      const name = character?.name?.trim() || 'day';
      const board = pressBoard(true);
      setAssemblingFilm(true);
      // Widescreen film: stills in a 16:9 cut are widened too (clips already start from one).
      if (toolSettings.widescreenFilm === true && filmShapeOf(filmCutOptions) === 'wide') {
        for (const [index, shot] of shots.entries()) {
          if (shot.kind !== 'still' || !shot.key) continue;
          // A close-up's key is "<slot>#face" / "<slot>#detail".
          const [slotKey, angleKind] = shot.key.split('#');
          const slotId = slotKey as DaySlotId;
          if (!slots.some(slot => slot.id === slotId)) continue;
          setFilmStatus(`Widening ${shot.title} to 16:9…`);
          const wide = angleKind
            ? await wideAngleUrl(slotId, shot.url, board)
            : await wideStillUrl(slotId, shot.url, board);
          if (wide) shots[index] = { ...shot, url: wide };
        }
      }
      // Narration: each slot's voice-over, rendered once per line and kept on the still (the
      // Cut preview records them the same way — recordDayNarration).
      const unreadNarration = await recordDayNarration(
        applyDayNarration(shots, slots, stillsRef.current).missing,
        board
      );
      // Its shots and narration are read from the open one.
      if (!board.same()) {
        board.say('film', false);
        setFilmStatus(null);
        setAssemblingFilm(false);
        return;
      }
      shots.splice(0, shots.length, ...applyDayNarration(shots, slots, stillsRef.current).shots);
      // "Previously on": a few shots of the season's last episode open this one.
      const recap =
        character && filmCutOptions.previouslyOn !== false
          ? previouslyOnShots(loadPlaySeriesStore(), character.id, name)
          : [];
      setError(null);
      setFilmGuideHref(null);
      setFilmNeedsCast(false);
      setFilmStatus('Checking shots…');
      try {
        const result = await assembleAndStampFilm({
          source: 'day',
          shots: recap.length ? [...(recap as KeyedShot[]), ...shots] : shots,
          characterId: character?.id ?? '',
          characterName: name,
          lookId: character?.activeLookId ?? shared.activeLookId,
          crossfadeSec: filmCutOptions.crossfadeSec,
          resolution: filmResolutionForCutOptions(filmCutOptions),
          audioBedUrl: filmCutOptions.audioBedUrl.trim() || undefined,
          musicLevel: filmCutOptions.musicLevel,
          voiceLevel: filmCutOptions.voiceLevel,
          stillMotion: filmCutOptions.stillMotion !== false,
          captions: filmCutOptions.titles === true,
          subtitles: filmCutOptions.subtitles !== false,
          // After a "Previously on" recap, the title card follows it.
          titleCard: filmCutOptions.titles
            ? {
                ...(character
                  ? nextDayFilmTitleCard(loadPlaySeriesStore(), character.id, name)
                  : { title: name }),
                ...(recap.length ? { afterShots: recap.length } : {}),
              }
            : null,
          length: filmCutOptions.length,
          beatSnap: filmCutOptions.beatSnap,
          onProgress: progress => setFilmStatus(progress.label),
        });
        sayUnreadNarration(unreadNarration, true);
        downloadFilmBlob(result.blob, result.filename);
        assembledFilmRef.current = {
          filename: result.filename,
          data: new Uint8Array(await result.blob.arrayBuffer()),
          cutRecipe: result.cutRecipe,
        };
        lastFilmEntryRef.current = result.entryId;
        if (startCharacter && result.persisted) {
          recordDayFilmEpisode({
            characterId: startCharacter.id,
            characterName: startCharacter.name,
            filename: result.filename,
            galleryEntryId: result.entryId,
            theme: startTheme,
            // For the season page: what this episode looked like and where it went (#1137).
            posterUrl: episodePosterUrl,
            places: episodePlaces,
            beats: episodeBeats,
            // The Day itself, so the Cast page can show it and open it again.
            day: episodeDay,
          });
          setFilmNeedsCast(false);
          setFilmStatus(
            `Saved ${result.filename} to ${startCharacter.name} (${filmEncodeLabel(result.encodePath)}${
              result.cutNotes.length ? ` · ${result.cutNotes.join(' · ')}` : ''
            }) and started the download.`
          );
        } else {
          setFilmNeedsCast(true);
          setFilmStatus(
            character
              ? `Downloaded ${result.filename} (${filmEncodeLabel(result.encodePath)}${
                  result.cutNotes.length ? ` · ${result.cutNotes.join(' · ')}` : ''
                }). Save to Cast to stamp a studio copy.`
              : `Downloaded ${result.filename} (${filmEncodeLabel(result.encodePath)}${
                  result.cutNotes.length ? ` · ${result.cutNotes.join(' · ')}` : ''
                }) unstamped. Save to Cast to attach this film.`
          );
          if (character && !result.persisted) {
            setError('Film downloaded — Save film to Cast to stamp it into Gallery.');
          }
        }
        markOnboardingFirstPlayCampaign();
        const firstCut = markOnboardingFirstFilmCut();
        void import('@/lib/server/local-observability').then(
          ({ noteFilmCutSourceMetric, noteSaveToCastMetric }) => {
            noteFilmCutSourceMetric('day');
            if (character && result.persisted) {
              noteSaveToCastMetric();
            }
          }
        );
        if (character) {
          completePlayCampaign({ characterId: character.id, stepId: 'day' });
        }
        // "Guide me through the steps" off: no celebrate screen — the film's own buttons
        // (Watch, Save to Cast, Story) are the next step.
        if (firstCut && isGuideMeOn()) {
          void import('@/lib/app/system-tray-celebrate').then(({ celebrateSystemTray }) => {
            celebrateSystemTray('job');
          });
          setFirstCutCelebrate(true);
          setFilmStatus(
            character
              ? `First film cut — watch it on Cast, then cut another short.`
              : `First film cut — pick a Cast lead to save it, or download above.`
          );
        }
        // Last, so the first film says it too.
        if (startCharacter && result.persisted && !getCharacter(startCharacter.id)) {
          setFilmStatus(filmOfRemovedCastNote(result.filename, startCharacter.name));
        }
      } catch (err) {
        const playbook = resolveFilmFailurePlaybook(
          err instanceof Error ? err.message : 'Could not assemble the film.'
        );
        setError(playbook.message);
        setFilmGuideHref(playbook.href ?? null);
        setFilmStatus(null);
      } finally {
        setAssemblingFilm(false);
      }
    },
    [
      character,
      filmCutOptions,
      shared.activeLookId,
      setFilmGuideHref,
      slots,
      toolSettings,
      wideAngleUrl,
      stillsRef,
      wideStillUrl,
      assembledFilmRef,
      pressBoard,
      recordDayNarration,
      setAssemblingFilm,
      setError,
      setFilmNeedsCast,
      setFilmStatus,
    ]
  );

  /**
   * What Animate would send for a slot, for the Animate sheet: the engine, and the prompt built
   * from a direction (the beat by default) the way Animate builds it. A talking slot speaks its
   * line instead (talkingClipPrompt), so the direction does not apply there.
   */
  const previewSlotClip = useCallback(
    (slot: DaySlot, direction?: string, extraSeconds?: number) => {
      const still = stillsRef.current.find(entry => entry.slotId === slot.id);
      const parentEntry = still?.promptId
        ? loadComfyGallery().find(entry => entry.promptId === still.promptId)
        : undefined;
      // Hers, or on a script's two-shot where only the partner speaks, his (partnerLine).
      const spokenLine = normalizeSpokenLine(slot.line) || normalizeSpokenLine(slot.partnerLine);
      const engine = resolveDayClipEngine({
        stillPromptId: still?.promptId,
        dayMood: toolSettings.dayMood,
        sharedModel: shared.model,
        speaking: Boolean(spokenLine),
      });
      const talking = Boolean(spokenLine) && isLtx25Model(engine);
      // Same length rule as animateSlot: talking / conversation clips start longer.
      const speaking = Boolean(spokenLine) && (isLtx25Model(engine) || isH3Model(engine));
      const conversation =
        speaking &&
        Boolean(normalizeSpokenLine(slot.replyLine)) &&
        stillPromptPeople(parentEntry?.prompt) >= 2;
      const lengthSeconds = DAY_CLIP_EXTRA_SECONDS.map(extraSeconds =>
        dayClipSeconds(dayClipFrames({ speaking, conversation, extraSeconds }), engine)
      );
      // Longer dialogue (extension parts that each say a line): one speaker on LTX-2.5, and not a
      // clip pinned to a last frame (an end pose / an event's next moment) — parts would run on
      // past it.
      const pinned = Boolean(
        activeDayEndPose(still) || activeDayEvent(toolSettings.dayEvent, slots)
      );
      const longDialogue = talking && !conversation && !pinned;
      // MiniMax-H3 past its own ~5 s cuts to a new shot: a longer H3 clip is the first clip
      // then H3 parts (not when pinned to a last frame — the parts would run on past it).
      // Two people talking too (M11 T21): each part says a line in its speaker's voice.
      const h3Chain = isH3Model(engine) && !pinned;
      const manLead = dayPartnerNoun(character ?? {}) === 'man';
      const prompt = talking
        ? inSpokenLanguage(
            talkingClipPrompt({
              setting: slot.location,
              line: pronounceForCast(spokenLine, shared.activeCharacterId),
              tone: slot.lineTone,
            }),
            slot.lineLanguage
          )
        : buildDaySlotClipPrompt({
            slot,
            direction,
            characterName: character?.name,
            dayMood: toolSettings.dayMood,
            stillPrompt: parentEntry?.prompt,
            manLead,
            durationSec: 4 + normalizeDayClipExtraSeconds(extraSeconds),
          });
      return {
        engine,
        engineLabel: isLtx25Model(engine)
          ? 'LTX-2.5'
          : (getComfyModelDefinition(engine)?.label ?? engine),
        talking,
        // MiniMax-H3 renders a longer clip with no spoken line silent (h3RendersSound) — only
        // still offered when pinned to a last frame; otherwise H3 grows in parts with sound.
        silentWhenLong: isH3Model(engine) && !spokenLine && !h3Chain,
        // MiniMax-H3 offers a draft size (768): about half the time, the same set and faces.
        ...(isH3Model(engine) ? { draftSize: true } : {}),
        ...(h3Chain ? { chainLength: { firstSec: lengthSeconds[0] ?? 5 } } : {}),
        // Two people in the still: each extra line can be the other person's.
        ...(h3Chain && stillPromptPeople(parentEntry?.prompt) >= 2 ? { twoPeople: true } : {}),
        prompt,
        ...(still?.status === 'completed' && still.imageUrl?.trim()
          ? { stillUrl: still.imageUrl.trim() }
          : {}),
        defaultDirection: defaultDayClipDirection(slot, character?.name),
        lengthSeconds,
        ...(longDialogue
          ? {
              talkLength: {
                firstSec: lengthSeconds[0] ?? 5,
                lead: manLead ? ('man' as const) : ('woman' as const),
                scene: slot.sceneHints?.trim() || still?.beatKey?.trim() || slot.label,
                setting: slot.location,
                when: slot.label,
                heat: spokenLineHeat(toolSettings.dayMood),
                castId: character?.id,
              },
            }
          : {}),
      };
    },
    [
      character,
      shared.activeCharacterId,
      shared.model,
      slots,
      stillsRef,
      toolSettings.dayEvent,
      toolSettings.dayMood,
    ]
  );

  // "Open this Day again" (Cast → Seasons) set the Day it replaced aside — offer it back.
  const setAsideDay = toolSettings.setAsideDay ?? null;
  const bringBackSetAsideDay = useCallback(() => {
    const patch = bringBackSetAsideDayPatch(toolSettings);
    if (!patch) return;
    dropAutoCut();
    stillsRef.current = patch.stills ?? [];
    updateToolSettings(patch);
  }, [dropAutoCut, stillsRef, toolSettings, updateToolSettings]);
  // The set-aside short as it is now, for an Undo that runs after later renders.
  const setAsideDayRef = useRef(toolSettings.setAsideDay);
  useEffect(() => {
    setAsideDayRef.current = toolSettings.setAsideDay;
  }, [toolSettings.setAsideDay]);
  // "Keep this one" lets go of the short set aside: at once, with Undo (the delete rule).
  const dismissSetAsideDay = useCallback(() => {
    const aside = toolSettings.setAsideDay;
    if (!aside) return;
    const stills = aside.stills?.filter(still => still.status === 'completed').length ?? 0;
    void loseWithUndo({
      act: () => {
        setAsideDayRef.current = undefined;
        updateToolSettings({ setAsideDay: undefined });
      },
      undo: () => {
        // Another short set aside since takes its place: don't overwrite it.
        if (setAsideUndoTarget(setAsideDayRef.current, aside) === 'newer') {
          pushAppToast({ text: NEWER_SET_ASIDE_NOTICE });
          return;
        }
        setAsideDayRef.current = aside;
        updateToolSettings({ setAsideDay: aside });
      },
      text: 'Let go of the short you had',
      ask: letGoSetAsideQuestion(stills),
    });
  }, [toolSettings.setAsideDay, updateToolSettings]);

  /** Save a poster frame from a finished still, matching the cut's aspect. */
  const saveFilmPoster = useCallback(async () => {
    // The shot picked as poster in the shot list (a clip: one of its frames), else a still.
    const picked = cutPosterPick(
      applyCutShotEdits(
        dayWatchPlaylist(stillsRef.current, slots) as KeyedShot[],
        filmCutOptions.shotEdits
      ),
      filmCutOptions.shotEdits
    );
    const posterUrl =
      picked && 'imageUrl' in picked
        ? picked.imageUrl
        : pickPosterStillUrl(slots, stillsRef.current, activeSlotId);
    if (!posterUrl && !picked) {
      setError('Queue and wait for at least one finished still before saving a poster.');
      return;
    }
    setPosterBusy(true);
    setError(null);
    setFilmStatus('Rendering poster…');
    try {
      const poster = await exportFilmPoster({
        ...(picked && 'videoUrl' in picked
          ? { videoFrame: { url: picked.videoUrl, timeSec: picked.timeSec } }
          : { imageUrl: posterUrl ?? undefined }),
        characterName: character?.name?.trim() || 'day',
        characterId: character?.id,
        lookId: character?.activeLookId,
        parentGalleryEntryId: lastFilmEntryRef.current,
        resolution: filmResolutionForCutOptions(filmCutOptions),
        // The episode was recorded at Cut, so the poster names the season it landed in.
        titleCard: filmCutOptions.titles
          ? {
              title: character?.name?.trim() || 'Short',
              subtitle: dayPosterSubtitle(character?.id),
            }
          : null,
      });
      downloadFilmBlob(poster.blob, poster.filename);
      setFilmStatus(
        poster.persisted
          ? `Saved ${poster.filename} (${poster.width}×${poster.height}) to Gallery and started the download.`
          : `Downloaded ${poster.filename} (${poster.width}×${poster.height}). Studio storage could not keep a copy.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the poster.');
      setFilmStatus(null);
    } finally {
      setPosterBusy(false);
    }
  }, [activeSlotId, character, filmCutOptions, slots, setError, setFilmStatus, stillsRef]);

  const saveFilmToCast = useCallback(() => {
    if (!character) {
      setError('Pick a Cast character before saving the film.');
      return;
    }
    const film = assembledFilmRef.current;
    upsertCharacter({
      ...character,
      name: character.name,
    });
    const next = getCharacter(character.id) ?? character;
    saveSharedSettings({
      ...loadSettingsCache().shared,
      ...applyCharacterRecord(next),
    });
    void import('@/lib/server/local-observability').then(({ noteSaveToCastMetric }) => {
      noteSaveToCastMetric();
    });
    if (!film?.data?.length) {
      setFilmNeedsCast(true);
      setError('Cut film again — the assembled reel is no longer in memory to stamp.');
      setFilmStatus(`Saved ${next.name} to Cast. Film stamp still needed.`);
      return;
    }
    void (async () => {
      const stamped = await stampAssembledFilm({
        blob: new Blob([film.data.slice()], { type: 'video/mp4' }),
        filename: film.filename || filmDownloadFilename(next.name),
        characterId: next.id,
        characterName: next.name,
        lookId: next.activeLookId,
        cutRecipe: film.cutRecipe,
      });
      if (!stamped.persisted) {
        setFilmNeedsCast(true);
        setError(
          stamped.reason === 'too-large'
            ? 'Film is too large for Gallery storage — download Share cut, or free space and Save again.'
            : 'Could not stamp the film into Gallery — try Save film to Cast again.'
        );
        setFilmStatus(`Saved ${next.name} to Cast. Film stamp pending.`);
        return;
      }
      setFilmNeedsCast(false);
      setError(null);
      setFilmStatus(`Saved ${next.name} to Cast and stamped ${film.filename}.`);
    })();
  }, [character, setError, setFilmNeedsCast, setFilmStatus, assembledFilmRef]);

  const goRoleplay = useCallback(() => {
    const gate = canEnterPlayStep('roleplay', {
      metrics: loadPlayMetrics(),
      campaign: character ? { characterId: character.id, stepIndex: 3 } : null,
    });
    if (!gate.ok) {
      setError(gate.reason ?? 'Finish a short — every still rendered — before opening Story.');
      return;
    }
    if (character) {
      saveSharedSettings({
        ...loadSettingsCache().shared,
        ...applyCharacterRecord(character),
      });
      bumpPlayCampaignStep({ characterId: character.id, stepId: 'roleplay' });
      const pack = loadLookPack();
      if (pack) {
        saveLookPack({ ...pack, characterId: character.id });
      }
      router.push(resolvePlayStepHref('roleplay', character.id, pack));
      return;
    }
    router.push('/story');
  }, [character, router, setError]);

  const seedDemoStills = useCallback(() => {
    const demo = buildDemoDayStills();
    stillsRef.current = normalizeDaySlotStills(demo);
    updateToolSettings(dayStillsCachePatch(stillsRef.current, shared.activeCharacterId));
    setFilmStatus('Demo stills loaded — cutting film…');
    setError(null);
    pendingAutoCutRef.current = true;
    void import('@/lib/server/local-observability').then(({ noteDemoDayStillsMetric }) => {
      noteDemoDayStillsMetric();
    });
  }, [setError, setFilmStatus, shared.activeCharacterId, updateToolSettings, stillsRef]);

  const shareLastCut = useCallback(async () => {
    const film = assembledFilmRef.current;
    if (!film) {
      setError('Cut a film first, then share or download.');
      return;
    }
    const bytes = new Uint8Array(film.data);
    const blob = new Blob([bytes], { type: 'video/mp4' });
    try {
      const shared = await shareFilmBlob(blob, film.filename);
      setFilmStatus(shared ? `Shared ${film.filename}.` : `Downloaded ${film.filename}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not share the film.');
    }
  }, [assembledFilmRef, setError, setFilmStatus]);

  /** The newest board a press made, while the page is open: only its stills are queued. */
  const newBoardRef = useRef<ReturnType<typeof pressBoard> | null>(null);
  const pageOpenRef = useRef(false);
  useEffect(() => {
    pageOpenRef.current = true;
    return () => {
      pageOpenRef.current = false;
    };
  }, []);
  /** Opens a new board (a press that makes one: Next short, Same look), and queues its stills. */
  /** `made`: null when it is on the page already. */
  const queueNewBoard = useCallback(
    (made: Parameters<typeof updateToolSettings>[0] | null, status: string) => {
      stillsRef.current = [];
      setFilmStatus(status);
      // On the page before its stills are asked for: they go by the board that is open there, and
      // one that changes after that is another Short to them (pressed-board.ts).
      if (made) flushSync(() => updateToolSettings(made));
      const board = pressBoard();
      newBoardRef.current = board;
      setFirstCutCelebrate(false);
      setError(null);
      autoCutRef.current = false;
      pendingAutoCutRef.current = false;
      starterAutoQueueRef.current = false;
      const over = () => setFilmStatus(now => (now === status ? null : now));
      // Next macrotask, so `queueAllRef` has the new board's slots and mood too.
      setTimeout(() => {
        // (Pressed again: that one queues.)
        if (!pageOpenRef.current || newBoardRef.current !== board) return;
        if (!board.same()) return over();
        void queueAllRef
          .current()
          .then(open => {
            // (Another Short is open by now: its film isn't this one's to cut.)
            if (open) pendingAutoCutRef.current = true;
          })
          .finally(over);
      }, 0);
    },
    [pressBoard, setError, setFilmStatus, stillsRef, updateToolSettings]
  );

  const runRemixDay = useCallback(
    (applyOptions: { kind?: DayRemixKind; themeId?: string | null }, status: string) => {
      if (!character?.id) {
        setError('Pick a Cast character before starting a new short.');
        return;
      }
      if (!keepShortInItsScript(character.id, character.name)) {
        setError(
          "The last change to this Short couldn't be saved in its script, so no new short was started. Try again in a moment."
        );
        return;
      }
      applyRemixDayFilmState(applyOptions);
      dayThemeRef.current = dayThemeById(applyOptions.themeId)?.label;
      const next = loadDayBoard();
      queueNewBoard(
        {
          // A new Day is a whole day again (One event ends with its Day).
          slots: next.dayEvent
            ? clearDayEventSlots(next.slots ?? [], daySlotDefaultLabel)
            : next.slots,
          dayEvent: undefined,
          dayMood: next.dayMood,
          ...dayStillsCachePatch([], undefined),
          notes: next.notes,
          lookNotesWaiting: undefined,
          // A short of its own (applyRemixDayFilmState).
          shortLink: undefined,
        },
        status
      );
    },
    [character, queueNewBoard, setError]
  );

  // Tomorrow: the next episode of this Cast's season, written to follow on from this Day.
  const [writingTomorrow, setWritingTomorrow] = useState(false);
  const castId = character?.id;
  const castName = character?.name ?? '';
  const startTomorrow = useCallback(async () => {
    if (!castId) {
      setError('Pick a Cast character before starting a new short.');
      return;
    }
    if (writingTomorrow) return;
    const thread = nextDayThread(toolSettings.dayThread, slots);
    const yesterday = thread?.yesterday ?? [];
    const target = startPlan(castId);
    let beats: DayPremiseBeat[] | null = null;
    setWritingTomorrow(true);
    if (dayPremiseAvailable(toolSettings.dayMood) && yesterday.length > 0) {
      setFilmStatus('Tomorrow — writing the next day…');
      try {
        beats = await requestDayPremiseBeats({
          premise: thread?.premise ?? '',
          slotIds: slots.map(slot => slot.id),
          companions: toolSettings.allowCompanions === true,
          previousBeats: yesterday,
          mood: normalizeDayMood(toolSettings.dayMood),
          llmBody: sharedLlmRequestBody(shared),
        });
      } catch {
        // LLM off or no usable beats: Day's own fresh picks below.
        beats = null;
      }
    } else {
      // Out of the effect that asks for it from Cut (?tomorrow=1): flushSync does nothing in one.
      await null;
    }
    // Off before the new short is on the page: it can be pressed again from then on.
    setWritingTomorrow(false);
    // On the page before its stills are asked for: they go by the words, event and mood there.
    const answer = flushSync(() =>
      landPlan(
        target,
        now => {
          const nextSlots = planTomorrowSlots(now.slots, {
            beats,
            yesterday,
            dayMood: toolSettings.dayMood,
            intimateMix: toolSettings.intimateMix,
            allowCompanions: toolSettings.allowCompanions === true,
          });
          return {
            slots: now.day.dayEvent
              ? clearDayEventSlots(nextSlots, daySlotDefaultLabel)
              : nextSlots,
            dayThread: thread,
            dayEvent: undefined,
            // A new short: the next day is not this one's script (kept in step both ways, it took the
            // old short's kept stills back and wrote the new moments over it). Its first edit — this —
            // makes the new one (useDayShortSync).
            shortLink: undefined,
            ...dayStillsCachePatch([], undefined),
          };
        },
        {
          title: Boolean(toolSettings.dayEvent || beats?.some(beat => beat.title)),
          time: Boolean(beats?.some(beat => beat.timeOfDay)),
        },
        () => keepShortInItsScript(castId, castName)
      )
    );
    if (answer !== 'written') {
      const words = beats ? planWords(beats) : undefined;
      sayPlanNotLanded(target, answer, "the next short wasn't kept", words);
      setFilmStatus(null);
      return;
    }
    if (!pageOpenRef.current) {
      // This page is gone: what it would send is the short before. Nor does it make this one its
      // script; without a script and a mark, a Cast change leaves a Short with no stills behind.
      const made = saveDayAsShort({ day: loadDayBoard(), castId, leadName: castName });
      if ('link' in made)
        landPlan(startPlan(castId), () => ({ shortLink: made.link, stillsCharacterId: castId }), {
          moments: [],
        });
      pushSystemTrayMessage({
        text: `${castName || 'This Cast'}'s next short is written, but its stills aren't made yet.`,
        href: '/day',
        actionLabel: 'Open Short',
        always: true,
        ttlMs: 0,
      });
      return;
    }
    const episode = nextDayFilmTitleCard(loadPlaySeriesStore(), castId, castName).subtitle;
    queueNewBoard(
      null,
      `${episode} — ${beats ? 'the next day, following on' : 'a fresh day'}; queueing stills…`
    );
  }, [
    castId,
    castName,
    queueNewBoard,
    setError,
    setFilmStatus,
    shared,
    slots,
    toolSettings.allowCompanions,
    toolSettings.dayEvent,
    toolSettings.dayMood,
    toolSettings.dayThread,
    toolSettings.intimateMix,
    writingTomorrow,
  ]);

  // Cut's "Start tomorrow in Short" (?tomorrow=1): write the next Short once on both desk and phone,
  // then drop the param so a reload starts nothing (#881). Shot (sceneMode) is left as it was.
  const tomorrowAsked = useRef(false);
  useEffect(() => {
    if (sceneMode || tomorrowAsked.current || !castId || typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('tomorrow') !== '1') return;
    tomorrowAsked.current = true;
    changePageAddress({ tomorrow: undefined });
    queueMicrotask(() => void startTomorrow());
  }, [castId, sceneMode, startTomorrow]);

  const remixSameLookDay = useCallback(() => {
    runRemixDay({}, 'Same look · new short — queueing fresh stills…');
  }, [runRemixDay]);

  /** Same look, but a themed Setting + Beat set (rainy day, workday, city trip, …). */
  const remixThemeDay = useCallback(
    (themeId: string) => {
      const theme = dayThemeById(themeId);
      if (!theme) {
        return;
      }
      runRemixDay(
        { kind: 'theme', themeId: theme.id },
        `${theme.label} day — queueing fresh stills…`
      );
    },
    [runRemixDay]
  );

  /** Same Day plan (Settings + Beats), new Outfit: clear stills and kits, then pick on Outfit. */
  const remixNewOutfitDay = useCallback(() => {
    if (!castId) {
      setError('Pick a Cast character before starting a new short.');
      return;
    }
    applyRemixDayFilmState({ kind: 'new-outfit' });
    const next = loadDayBoard();
    stillsRef.current = [];
    updateToolSettings({
      // A new Day is a whole day again (One event ends with its Day).
      slots: next.dayEvent ? clearDayEventSlots(next.slots ?? [], daySlotDefaultLabel) : next.slots,
      dayEvent: undefined,
      customGarmentImageUrl: undefined,
      customGarmentImageFilename: undefined,
      customGarmentDescription: undefined,
      ...dayStillsCachePatch([], undefined),
      notes: next.notes,
      lookNotesWaiting: undefined,
    });
    updateShared({ lockedWardrobeId: undefined });
    setFirstCutCelebrate(false);
    setError(null);
    autoCutRef.current = false;
    pendingAutoCutRef.current = false;
    starterAutoQueueRef.current = false;
    setFilmStatus('Same short · new outfit — pick a new Outfit, then Continue to Short.');
    const href = remixNewOutfitHref(castId, loadLookPack());
    router.push(dayToolPathname() === '/m/day' ? toMobileStudioHref(href) : href);
  }, [castId, router, setError, setFilmStatus, stillsRef, updateShared, updateToolSettings]);

  useEffect(() => {
    if (!mounted || remixAppliedRef.current || typeof window === 'undefined') {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get('remix') !== '1') {
      return;
    }
    remixAppliedRef.current = true;
    let cancelled = false;
    scheduleAfterCommit(() => {
      if (cancelled) {
        return;
      }
      const theme = dayThemeById(params.get('theme'));
      // Used up before anything is made: whatever comes next, a reload makes no new short.
      changePageAddress({ remix: undefined, theme: undefined, autocut: '1' });
      applyRemixDayFilmState(theme ? { kind: 'theme', themeId: theme.id } : undefined);
      dayThemeRef.current = theme?.label;
      const next = loadDayBoard();
      stillsRef.current = [];
      // On the page at once: its stills are asked for as soon as the address says so.
      flushSync(() =>
        updateToolSettings({
          // A new Day is a whole day again (One event ends with its Day).
          slots: next.dayEvent
            ? clearDayEventSlots(next.slots ?? [], daySlotDefaultLabel)
            : next.slots,
          dayEvent: undefined,
          dayMood: next.dayMood,
          ...dayStillsCachePatch([], undefined),
          notes: next.notes,
          lookNotesWaiting: undefined,
          // A short of its own (applyRemixDayFilmState).
          shortLink: undefined,
        })
      );
      setFirstCutCelebrate(false);
      setFilmStatus(
        theme
          ? `${theme.label} day — ready for fresh stills.`
          : 'Same look · new short — ready for fresh stills.'
      );
      autoCutRef.current = false;
    });
    return () => {
      cancelled = true;
    };
  }, [mounted, setFilmStatus, stillsRef, updateToolSettings]);

  useEffect(() => {
    if (!mounted || starterAutoQueueRef.current || typeof window === 'undefined') {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const jumpIn = params.get('starter') === '1' || params.get('autocut') === '1';
    // A new short asked for (remix=1) goes on the page first, which runs this again.
    if (!jumpIn || params.get('remix') === '1' || params.get('autoqueue') !== '1') {
      return;
    }
    // The link's Cast is still being opened: the stills let go of below would be the last one's.
    const linked = params.get('character')?.trim();
    if (linked && linked !== castId && getCharacter(linked)) {
      return;
    }
    // Wait for isolate-on-white so Image 1 is the cutout, not the busy Keep.
    if (isolateSubject && isolatePending) {
      return;
    }
    starterAutoQueueRef.current = true;
    const page = window.location.pathname;
    changePageAddress({ autoqueue: undefined });
    // Drop cached stills/clips before queueing so auto-cut cannot fire on the last film.
    stillsRef.current = [];
    updateToolSettings(dayStillsCachePatch([], undefined));
    autoCutRef.current = false;
    pendingAutoCutRef.current = false;
    markComfyQueueIntent();
    void (async () => {
      // (A Cast just opened has its own Short on the page by then.)
      await new Promise(done => setTimeout(done, 0));
      const board = pressBoard();
      let comfyOk = false;
      try {
        const response = await fetch('/api/health');
        const health = (await response.json()) as { comfyui?: { ok?: boolean } };
        comfyOk = Boolean(health.comfyui?.ok);
      } catch {
        comfyOk = false;
      }
      // Another Cast, Short or page is open by now: nothing was asked for there.
      if (!pageOpenRef.current || !board.same()) return;
      if (!comfyOk) {
        setFilmStatus(
          'ComfyUI is offline — tap Demo stills to practice Cut, or Heal from the banner.'
        );
        return;
      }
      void import('@/lib/server/local-observability').then(({ noteStarterDayQueueMetric }) => {
        noteStarterDayQueueMetric();
      });
      // As the page draws it now: the one this began with has the words of that moment.
      const open = await queueAllRef.current();
      // Not when another Short is open by now, its film is cut already, or another page is open.
      if (open && !autoCutRef.current) changePageAddress({ autocut: '1' }, page);
    })();
  }, [
    castId,
    isolatePending,
    isolateSubject,
    mounted,
    pressBoard,
    queueAll,
    setFilmStatus,
    stillsRef,
    updateToolSettings,
  ]);

  // Auto-cut when every Day still completes (starter / demo / remix / explicit autocut).
  useEffect(() => {
    if (!mounted || assemblingFilm || autoCutRef.current) {
      return;
    }
    const completed = stills.filter(entry => entry.status === 'completed' && entry.imageUrl).length;
    // (None in the ref: the last short's, let go by the effects above for a new one's.)
    if (completed < Math.max(1, slots.length) || stillsRef.current.length === 0) {
      return;
    }
    if (typeof window === 'undefined') {
      return;
    }
    // Until a new short or its stills have been asked for, those here are the last short's.
    const params = new URLSearchParams(window.location.search);
    if (params.get('remix') === '1' || params.get('autoqueue') === '1') {
      return;
    }
    // (The queueing of another Cast's Short can ask for its film late, with that Cast in the address.)
    const linked = params.get('character')?.trim();
    const shouldAutoCut =
      pendingAutoCutRef.current ||
      ((!linked || linked === shared.activeCharacterId) &&
        (params.get('starter') === '1' || params.get('autocut') === '1'));
    if (!shouldAutoCut) {
      return;
    }
    autoCutRef.current = true;
    pendingAutoCutRef.current = false;
    // Once: a reload doesn't cut the same short again.
    changePageAddress({ starter: undefined, autocut: undefined });
    void cutDayFilm();
  }, [slots, assemblingFilm, cutDayFilm, mounted, shared.activeCharacterId, stills, stillsRef]);

  const completedShotCount = watchPlaylist.length;
  const fittingWardrobe = (activeSlot.wardrobeId || shared.lockedWardrobeId || '').trim();

  const [garmentUploading, setGarmentUploading] = useState(false);
  const [garmentScanStatus, setGarmentScanStatus] = useState<string | null>(null);

  const scanCustomGarmentDescription = useCallback(
    async (image: File) => {
      setGarmentScanStatus('Scanning clothing with vision…');
      try {
        return await scanStillWithVision({
          image,
          purpose: 'fitting-garment',
          model: shared.model,
          detail: shared.detail,
          shared,
        });
      } finally {
        setGarmentScanStatus(null);
      }
    },
    [shared]
  );

  /** The Short's hidden moments stay as they are stored, outfit too (#841). */
  const keepHidden = useCallback(
    (shown: DaySlot[]) =>
      withStoredHiddenSlots(shown, {
        sceneMode,
        castId: shared.activeCharacterId,
        scriptId: toolSettings.shortLink?.scriptId,
      }),
    [sceneMode, shared.activeCharacterId, toolSettings.shortLink?.scriptId]
  );

  const clearDayKitLocks = useCallback(() => {
    updateShared({ lockedWardrobeId: undefined });
    updateToolSettings({
      slots: keepHidden(slots.map(slot => ({ ...slot, wardrobeId: undefined }))),
    });
  }, [keepHidden, slots, updateShared, updateToolSettings]);

  const applyFootwearPhoto = useFootwearPhoto({
    shared,
    lookId: character?.activeLookId,
    currentFootwear: toolSettings.footwear,
    currentImageUrl: toolSettings.footwearImageUrl,
    currentImageFilename: toolSettings.footwearImageFilename,
    sendComfyUi: (prompt, _a, _b, options) =>
      actions.sendComfyUi(prompt, undefined, undefined, options),
    onPatch: updateToolSettings,
    onError: setError,
  });

  const applyCustomGarment = useCallback(
    async (input: {
      file?: File | null;
      imageUrl?: string;
      filename?: string;
      asPackshot?: boolean;
    }) => {
      const board = pressBoard(true);
      const wardrobeAtStart = new Map(slots.map(slot => [slot.id, slot.wardrobeId]));
      setGarmentUploading(true);
      setGarmentScanStatus(null);
      setError(null);
      try {
        const result = await applyCustomGarmentUpload(input, {
          model: shared.model,
          characterId: shared.activeCharacterId,
          lookId: shared.activeLookId ?? character?.activeLookId,
          sendComfyUi: (prompt, _a, _b, options) =>
            actions.sendComfyUi(prompt, undefined, undefined, options),
          scanDescription: scanCustomGarmentDescription,
          onStatus: setGarmentScanStatus,
          onSoftError: setError,
        });
        if (!board.same()) {
          board.say('clothing photo', false);
          return;
        }
        const nextSlots = latestSlotsRef.current.map(slot =>
          wardrobeAtStart.has(slot.id) && slot.wardrobeId === wardrobeAtStart.get(slot.id)
            ? { ...slot, wardrobeId: undefined }
            : slot
        );
        latestSlotsRef.current = nextSlots;
        updateToolSettings({
          customGarmentImageFilename: result.filename,
          customGarmentImageUrl: result.previewUrl,
          customGarmentDescription: result.description,
          slots: keepHidden(nextSlots),
        });
        updateShared({ lockedWardrobeId: undefined });
        setFilmStatus(`Using clothing photo for the short's stills.`);
      } finally {
        setGarmentUploading(false);
        setGarmentScanStatus(null);
      }
    },
    [
      actions,
      character?.activeLookId,
      keepHidden,
      pressBoard,
      scanCustomGarmentDescription,
      setError,
      setFilmStatus,
      shared.activeCharacterId,
      shared.activeLookId,
      shared.model,
      slots,
      updateShared,
      updateToolSettings,
    ]
  );

  const clearCustomGarment = useCallback(() => {
    const previousUrl = toolSettings.customGarmentImageUrl?.trim();
    if (previousUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(previousUrl);
    }
    updateToolSettings({
      customGarmentImageUrl: undefined,
      customGarmentImageFilename: undefined,
      customGarmentDescription: undefined,
    });
    setGarmentScanStatus(null);
  }, [toolSettings.customGarmentImageUrl, updateToolSettings]);

  const rescanCustomGarment = useCallback(async () => {
    const preview = toolSettings.customGarmentImageUrl?.trim();
    const filename = toolSettings.customGarmentImageFilename?.trim();
    if (!preview && !filename) {
      throw new Error('Upload a clothing photo first.');
    }
    setGarmentUploading(true);
    setGarmentScanStatus('Loading clothing photo…');
    setError(null);
    try {
      const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
      const urls = collectIsolateSourceUrls({
        imageUrl: preview,
        filename,
        comfyUrl,
      });
      const file = await resolveStillFileForVisionScan({
        urls,
        fallbackName: filename || 'day-garment.png',
      });
      const description = await scanCustomGarmentDescription(file);
      if (!description?.trim()) {
        throw new Error('Vision returned an empty garment description. Try Rescan again.');
      }
      updateToolSettings({ customGarmentDescription: description.trim() });
      updateSavedFittingGarmentDescription(filename, description);
    } finally {
      setGarmentUploading(false);
      setGarmentScanStatus(null);
    }
  }, [
    scanCustomGarmentDescription,
    setError,
    toolSettings.customGarmentImageFilename,
    toolSettings.customGarmentImageUrl,
    updateToolSettings,
  ]);

  const saveCurrentCustomGarment = useCallback(() => {
    const filename = toolSettings.customGarmentImageFilename?.trim();
    if (!filename) {
      throw new Error('Upload a clothing photo first.');
    }
    const entry = saveFittingGarment({
      imageFilename: filename,
      imageUrl: toolSettings.customGarmentImageUrl,
      description: toolSettings.customGarmentDescription,
    });
    setFilmStatus(`Saved “${entry.label}” for later.`);
    return entry;
  }, [
    setFilmStatus,
    toolSettings.customGarmentDescription,
    toolSettings.customGarmentImageFilename,
    toolSettings.customGarmentImageUrl,
  ]);

  const applySavedCustomGarment = useCallback(
    (garmentId: string) => {
      const id = garmentId.trim();
      const entry = loadSavedFittingGarments().find(item => item.id === id);
      if (!entry) {
        throw new Error('That saved clothing photo is gone.');
      }
      const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
      const previewUrl =
        entry.imageUrl?.trim() ||
        collectIsolateSourceUrls({
          filename: entry.imageFilename,
          comfyUrl,
        }).find(url => url.includes('/api/comfyui/view?')) ||
        '';
      if (!previewUrl) {
        throw new Error('Could not resolve that saved clothing photo — re-upload it.');
      }
      updateToolSettings({
        customGarmentImageFilename: entry.imageFilename,
        customGarmentImageUrl: previewUrl,
        customGarmentDescription: entry.description,
        slots: keepHidden(slots.map(slot => ({ ...slot, wardrobeId: undefined }))),
      });
      updateShared({ lockedWardrobeId: undefined });
      setFilmStatus(`Using saved “${entry.label}”.`);
    },
    [keepHidden, setFilmStatus, slots, updateShared, updateToolSettings]
  );

  const removeSavedCustomGarment = useCallback((garmentId: string) => {
    removeSavedFittingGarment(garmentId);
  }, []);

  const selectSlotWardrobe = useCallback(
    (slotId: DaySlotId, wardrobeId: string | undefined) => {
      const id = wardrobeId?.trim() || undefined;
      const slot = slots.find(entry => entry.id === slotId);
      // Picked by hand in the slot's sheet: a new Day-wide outfit leaves it (day-outfit-scope).
      updateSlot(slotId, {
        wardrobeId: id,
        wardrobeAuto: undefined,
        outfitByHand: id || slot?.lookId ? true : undefined,
      });
      if (id) {
        const previousUrl = toolSettings.customGarmentImageUrl?.trim();
        if (previousUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(previousUrl);
        }
        updateToolSettings({
          customGarmentImageUrl: undefined,
          customGarmentImageFilename: undefined,
          customGarmentDescription: undefined,
        });
      }
    },
    [slots, toolSettings.customGarmentImageUrl, updateSlot, updateToolSettings]
  );

  return {
    previewSlotClip,
    setAsideDay,
    bringBackSetAsideDay,
    dismissSetAsideDay,
    queueAll,
    animateSlot,
    animateAllClips,
    animateAllDraft,
    setAnimateAllDraft,
    animateAllOffersDraft,
    dubDay,
    cutDayFilm,
    recordDayNarration,
    addCloseUps,
    saveFilmToCast,
    shareLastCut,
    saveFilmPoster,
    posterBusy,
    remixSameLookDay,
    remixThemeDay,
    remixNewOutfitDay,
    goRoleplay,
    seedDemoStills,
    firstCutCelebrate,
    startTomorrow,
    writingTomorrow,
    completedShotCount,
    fittingWardrobe,
    filmCutOptions,
    setFilmCutOptions,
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
    clearDayKitLocks,
  };
}
