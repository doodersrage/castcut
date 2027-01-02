'use client';

/**
 * Cut (/cut): the film's own step. The shots of this Day and of the current Story, read from
 * their saved state, in one shot list; Cut film assembles them the way Day and Story did on
 * their own pages — the pre-cut check, widened stills, narration, "Previously on", the title
 * card — and keeps the film on the Cast.
 */

import { normalizeJoinFrame } from '@/lib/film/join-frame';
import { cutSceneSelection } from '@/lib/film/cut-scene-selection';
import {
  countNoSpeech as countNoSpeechClips,
  noSpeechCuts,
  noSpeechKeysToAsk,
  type NoSpeechCount,
} from '@/lib/film/no-speech-count';
import { speakerKey } from '@/lib/day/script-cast';
import {
  aliasedCutEdits,
  aliasedCutKey,
  CUT_SCRIPTS_MODEL,
  cutIsEmpty,
  cutKeyAliases,
  cutSavedBeforeThisRelease,
  cutScriptShots,
} from '@/lib/film/cut-scripts';
import type { FilmChapter, FilmRange } from '@/lib/video/film-finish';
import { formatCutTimecode } from '@/lib/film/cut-preview';
import { cutMarkerChapters } from '@/lib/film/cut-markers';
import { normalizeFilmCredits } from '@/lib/video/polish';
import type { ShotSubtitleCue } from '@/lib/media/kind';
import { planReel, type ReelLength } from '@/lib/video/cut-reel';
import { requeueComfyJobFromEntry } from '@/lib/comfyui/requeue';
import { loadSettingsCache, loadToolSettings } from '@/lib/settings/cache';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { startClipExtend, waitForClipExtend } from '@/lib/clip/extend';
import type { CutGeneratedStatus } from '@/lib/video/cut-generate';
import { sharedLlmRequestBody } from '@/lib/llm/request-options';
import { spokenLineHeat } from '@/lib/audio/spoken-line';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type SetStateAction,
} from 'react';
import {
  DEFAULT_FILM_CUT_OPTIONS,
  type FilmCutOptionsValue,
} from '@/components/FilmCutOptionsControls';
import { useCutRenders } from '@/hooks/useCutRenders';
import { useCachedSettings } from '@/hooks/useCachedSettings';
import { registerShortPage } from '@/lib/day/late-take-client';
import { usePromptResultActions } from '@/hooks/usePromptResultActions';
import { BROWSER_STORAGE_HEALTH_EVENT } from '@/lib/storage/browser-storage';
import { castVoiceOf } from '@/lib/cast/voice';
import { type StillLine } from '@/lib/film/still-lines';
import {
  cutSpeakerOf,
  deliveryKeyOf,
  describedLineOf,
  describedLinesToRead,
  describeKeyOf as describeKeyOfLine,
  keptReadCut as keptReadCutOf,
  lineDeliveryAskOf,
  narrationKeyOf as narrationKeyOfLine,
  narrationLinesToRead,
  spokenLineNeeded,
  spokenLinesOf,
  spokenLinesToRead,
  spokenReadOf as spokenReadOfShot,
  type CutSpeakers,
  type SpokenReadContext,
} from '@/lib/film/cut-lines';
import { giveBaseVoices } from '@/lib/film/base-voices-client';
import {
  assembleAndStampFilm,
  downloadFilmBlob,
  queueCutFilmRender,
} from '@/lib/film/character-film-assemble-lazy';
import {
  applyCharacterRecord,
  getCharacter,
  subscribeCharacters,
  loadCharacters,
  looksOf,
  type CharacterRecord,
} from '@/lib/character/os';
import {
  isOldAddressNavigation,
  noteCastFromLink,
  notePersonPickedCast,
  waitForLinkedCast,
} from '@/lib/storage/linked-cast';
import { crossShotFindings, type RuleShot } from '@/lib/film/continuity-rules';
import { lookPlateDrifted } from '@/lib/character/look-plate-guard';
import {
  slotShotState,
  storyShotState,
  type ShotState,
  type ShotStateResolve,
} from '@/lib/film/shot-state';
import { getCachedClothingLabel, humanizeClothingId } from '@/lib/wardrobe/clothing-catalog-client';
import {
  COMFYUI_GALLERY_UPDATED_EVENT,
  filterComfyGalleryEntries,
  galleryEntryPrimaryMediaKind,
  galleryEntryPrimaryThumbUrl,
  galleryEntryPrimaryViewUrl,
  getGalleryCache,
  initGalleryStore,
  loadComfyGallery,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import { renderTextCard } from '@/lib/video/cut-text-card';
import {
  CUT_BRIDGE_FRAMES,
  CUT_BRIDGE_PROMPT,
  cutBridgeEngine,
  nextIncludedShot,
  cutBridgeJoinEdits,
  placeCutBridge,
  type CutBridgeStatus,
} from '@/lib/video/cut-bridge';
import { H3_REQUIRED_NODE } from '@/lib/engine/h3-renderer';
import {
  CUT_GENERATE_CLIP_FRAMES,
  CUT_GENERATE_NEGATIVE,
  cutGenerateCanvas,
  cutGenerateClipPrompt,
  cutGenerateStillPrompt,
  cutGeneratedTitle,
} from '@/lib/video/cut-generate';
import { cutGenerateModel } from '@/lib/queue/tool-model';
import { waitForGalleryPromptIds } from '@/lib/best-of-n/vision-queue';
import { fetchComfyObjectInfoNodeTypesCached } from '@/lib/comfyui/object-info-cache';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import { castVideoReferences } from '@/lib/character/plate';
import { isGalleryClipEntry } from '@/lib/story/roleplay-film';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import {
  readStoredCutHistory,
  restoreCutHistory,
  serializeCutHistory,
  writeStoredCutHistory,
} from '@/lib/film/cut-history';
import {
  activeCutSources,
  toggledCutSources,
  cutCopyKey,
  cutExtraShots,
  cutPieceExtra,
  cutEditStamp,
  CUT_VERSIONS_LIMIT,
  deleteCutVersionPatch,
  saveCutVersionsPatch,
  type CutExtra,
  type CutToolCache,
  CUT_SOURCES,
  cutRoomKey,
  cutRoomRecipeSource,
  cutRoomShots,
  cutRoomSourceShots,
  DEFAULT_CUT_TOOL_CACHE,
  splitCutRoomKey,
  cutShotCheckSubjects,
  type CutSource,
} from '@/lib/film/cut-room';
import { dayEpisodeSnapshot } from '@/lib/day/episode-snapshot';
import { applyDayNarration } from '@/lib/day/narration';
import { lineSoundsCut } from '@/lib/film/narration';
import { shortBoardOf } from '@/lib/day/day-board-client';
import { dayThemeOf } from '@/lib/day/themes';
import { dayMoodFlavor } from '@/lib/day/mood-flavor';
import { dayPartnerNoun } from '@/lib/day/partner';
import {
  dayStillShownImage,
  normalizeDaySlots,
  normalizeDaySlotStills,
  upsertDaySlotStill,
  type DaySlotId,
  type DaySlotStill,
} from '@/lib/day/planner';
import {
  sayNarrationNotKept,
  useKeepOnOwnShort,
  type NarrationNotKept,
} from '@/hooks/day-planner/useKeepOnOwnShort';
import { mergeDeliveryProblems } from '@/lib/film/delivery-check';
import { fitLineToClip } from '@/lib/audio/line-fit-client';
import { lineSpanCap, roomForSceneBreaks, tightLineTrim } from '@/lib/audio/line-fit';
import { SCENE_BREAK_SEC } from '@/lib/film/cut-media';
import { requestSpeechSpans, speechSpansToKeep } from '@/lib/film/speech-span-client';
import { ROOM_TONE_PREFIX } from '@/lib/film/room-tone';
import { checkCutDelivery } from '@/lib/film/delivery-check-client';
import {
  applyCutShotEdits,
  clipSpeed,
  type CutShotEdits,
  withShotSubtitle,
  orderedCutShots,
  cutShotProblems,
  type CutShotEdit,
  type CutShotProblem,
  type KeyedShot,
  trimClipsAtTheirCuts,
  CLIP_LINE_END_PAUSE_SEC,
  quietTalkingClips,
} from '@/lib/film/cut-plan';
import {
  isMissingFileReason,
  missingShotNotes,
  missingStillsThatFail,
  leftOutLossSec,
  type ClipFileFacts,
  plannedShotSec,
  withMissingShotsAsStills,
  type MissingShotOutcome,
} from '@/lib/film/cut-missing-export';
import type { CutProblemsAction } from '@/components/CutProblemsDialog';
import { lateCutClipFileLabel, withCutLateRender } from '@/lib/film/cut-late-result';
import {
  isNarrationStopped,
  queueLabelWithUnread,
  renderNarrationLine,
  renderSpokenLine,
  sayCutLineReport,
  sayUnreadNarration,
} from '@/lib/film/narration-client';
import { filmOfRemovedCastNote } from '@/lib/film/film-of-removed-cast';
import { reportCutLines, type CutLineReport } from '@/lib/film/cut-line-report';
import { stillIsWide, widenStillForFilm } from '@/lib/film/widen-client';
import { loadWideStills, rememberWideStill } from '@/lib/film/wide-stills';
import { loadReadLines, rememberReadLine } from '@/lib/film/read-lines';
import {
  fetchServerReadLines,
  fetchServerReadLinesOrThrow,
  keepReadLineEverywhere,
  keepServerReadLines,
  readLinesKept,
  readLinesOnServer,
  ReadLinesCountError,
  type LineToReadOnServer,
} from '@/lib/film/read-lines-client';
import { requestLineDeliveries, type LineDeliveryAsk } from '@/lib/film/line-delivery';
import { cutLineNotes } from '@/lib/film/line-delivery-cut';
import { isAssembledFilmEntry } from '@/lib/media/kind';
import { completePlayCampaign } from '@/lib/play/campaign';
import { markOnboardingFirstFilmCut, markOnboardingFirstPlayCampaign } from '@/lib/play/onboarding';
import { isGuideMeOn } from '@/lib/play/guide-me';
import {
  loadPlaySeriesStore,
  PLAY_SERIES_UPDATED_EVENT,
  nextDayFilmTitleCard,
  previouslyOnShots,
  recordDayFilmEpisode,
} from '@/lib/play/series';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_ROLEPLAY_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
} from '@/lib/play/settings';
import {
  keptTakeOf,
  normalizeSavedScenes,
  sceneCutShots,
  scenesTalkingClips,
  scriptScenesInOrder,
} from '@/lib/day/scenes';
import { previewTakeOf } from '@/lib/day/run-tier';
import { normalizeDayShortLink } from '@/lib/day/scene-links';
import {
  loadSceneScriptStore,
  syncSceneScriptsWithServer,
} from '@/lib/day/scene-script-store-client';
import { SCENE_SCRIPTS_CHANGED_EVENT } from '@/lib/day/scene-script-store';
import type { SavedScript } from '@/lib/day/scene-scripts';
import { coverageSummary, sceneCoverage } from '@/lib/day/script-coverage';
import { storyboard } from '@/lib/day/storyboard';
import { TEMP_MUSIC_CUE_PREFIX } from '@/lib/film/temp-music-client';
import { normalizeSceneRun } from '@/lib/day/scene-run';
import { useServerRunPending } from './day-planner/useServerRunPending';
import { parseScript } from '@/lib/script/parse';
import {
  cutAddedSceneList,
  cutAddedScenesTagged,
  cutOrderWithAfter,
  normalizeCutAddedScenes,
} from '@/lib/film/cut-added-scenes';
import { animaticShots } from '@/lib/film/animatic';
import {
  findingsForGalleryEntry,
  isFindingDismissed,
  sourceGoneFinding,
  type ContinuityFinding,
} from '@/lib/checks/findings';
import {
  decideFinding,
  findingDecisionMap,
  loadFindingDecisions,
  subscribeFindingDecisions,
  undecideFinding,
  type FindingDecision,
  type FindingDecisionKind,
} from '@/lib/checks/finding-decisions';
import { probeMediaDurationSec } from '@/lib/film/cut-media';
import { cutAuditionTakes } from '@/lib/film/cut-audition';
import { packageAsVersion, packageVersions } from '@/lib/film/cut-package';
import {
  applyExportProfile,
  cutHasSound,
  cutLoudnessTarget,
  exportSettingsLabel,
  verifyFilmOutput,
  type ExportProfileId,
} from '@/lib/film/export-profiles';
import type { FilmOutputProbe } from '@/lib/video/output-probe';
import {
  CUT_TRACK_LABELS,
  CUT_EFFECTS_MAX,
  canAddCutEffect,
  tooManyHeardEffectsMessage,
  withCutEffect,
  withMutedTracksLeftOut,
  withTrackMuted,
  type CutEffect,
  type CutTrack,
} from '@/lib/video/cut-sound';
import { checkMediaUrls } from '@/lib/film/cut-media-check';
import {
  missingCutMedia,
  relinkCutShot,
  type MediaUrlStatus,
  type RelinkMedia,
} from '@/lib/film/cut-missing';
import { awaitFullGalleryHydration } from '@/lib/gallery/db-store';
import {
  backToEarlierCutTake,
  cutSourceKeyOf,
  declineOfferedCutMedia,
  isSourcedCutKey,
  pinAllCutShots,
  pinEditedCutShots,
  pinnedCutShots,
  takeOfferedCutMedia,
  toggleCutShotPin,
} from '@/lib/film/cut-pins';
import { resolveFilmFailurePlaybook } from '@/lib/queue/failure-playbook';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { loadRoleplayLibrary } from '@/lib/story/roleplay-library';
import {
  STORY_CHECK_THRESHOLDS,
  storyFaceMatchLabel,
  storyPoseMatchLabel,
  storyRealismLabel,
} from '@/lib/story/roleplay-pose-check';
import { REALISM_MISS_REASON } from '@/lib/still/realism';
import {
  holdForNarration,
  holdForSpokenLine,
  storyVoiceOver,
  storyPreviouslyOnShots,
} from '@/lib/story/film';
import { resolveStoryFilmCast, storyFilmName } from '@/lib/story/film-cast';
import { filmResolutionForCutOptions, filmShapeOf } from '@/lib/video/resolution';
import { filmEngineNames } from '@/lib/video/content-credentials';
import { COMFY_MODEL_IDS, comfyModelLabel, type ComfyImageModel } from '@/lib/comfy-models';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { confirmLoss, loseWithUndo } from '@/components/ui/confirm-loss';
import {
  cutShortCheck,
  episodeWay,
  openShortPicturesNote,
  otherShortQuestion,
  withOpenShortPictures,
  type OtherShort,
} from '@/lib/film/cut-other-short';
import {
  cutAddedSceneTakeOutLoss,
  cutVersionDeleteQuestion,
  removeCutAddedSceneAt,
  restoreCutAddedSceneAt,
} from '@/lib/film/cut-loss';
import { browserRecordedFilmLeftOutNote } from '@/lib/video/cut-overlay';
import { filmEncodeLabel } from '@/lib/video/encode-label';

const EMPTY_GALLERY: ComfyGalleryEntry[] = [];

function subscribeGallery(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onStoreChange);
  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, onStoreChange);
  return () => {
    window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onStoreChange);
    window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, onStoreChange);
  };
}

/** Shots of one source with the source's own keys (the Day / Story helpers key by those). */
function unprefixed(shots: KeyedShot[]): KeyedShot[] {
  return shots.map(shot => ({ ...shot, key: splitCutRoomKey(shot.key).key }));
}

/** A script's shot not made yet, playing its animatic card (cut-scripts.ts: `script:<shot>`). */
export function isUnmadeCard(key: string): boolean {
  return splitCutRoomKey(key).source === 'script';
}

/** Where a talking clip says its line (POST /api/film/speech-spans), as kept. */
type LineSpan = { startSec: number; endSec: number; resumeSec?: number };

/**
 * Whether a missing clip's still loads, as the preview loads it (an image in the page): checked
 * before the film is built, so a still that is gone too is black instead of failing the film.
 */
function stillLoads(url: string): Promise<boolean> {
  return new Promise(resolve => {
    const image = new Image();
    const timer = window.setTimeout(() => resolve(false), 20_000);
    image.onload = () => {
      window.clearTimeout(timer);
      resolve(true);
    };
    image.onerror = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    image.src = url;
  });
}

/**
 * A take or longer copy that is ready, in the form Cut plays: made of the Short's, Story's or Shot's
 * own shot at its root, or a new take of a shot added on Cut as a clip of its own. Null for one Cut
 * can't play yet: a longer copy of an added shot, or one whose shot was taken out.
 */
function playableCutCopy(
  made: Extract<CutExtra, { kind: 'extended' }>,
  extras: readonly CutExtra[]
): CutExtra | null {
  const seen = new Set<string>();
  let { of } = made;
  let root = extras.find(extra => extra.key === of);
  while (root?.kind === 'copy' || root?.kind === 'extended') {
    if (seen.has(of)) return null;
    seen.add(of);
    of = root.of;
    root = extras.find(extra => extra.key === of);
  }
  if (!root) return isSourcedCutKey(of) && cutSourceKeyOf(of) === of ? { ...made, of } : null;
  if (!made.take || !made.promptId || !made.url) return null;
  if (root.kind !== 'media' && root.kind !== 'generated') return null;
  const [title, thumbUrl] =
    root.kind === 'media'
      ? [root.title, root.thumbUrl]
      : [cutGeneratedTitle(root.prompt), root.shotKind === 'clip' ? root.stillUrl : undefined];
  return {
    key: made.key,
    kind: 'media',
    title: `${title} (new take)`,
    url: made.url,
    shotKind: root.shotKind,
    ...(thumbUrl ? { thumbUrl } : {}),
    entryId: made.promptId,
  };
}

export function useCutRoom() {
  const cut = useCachedSettings('cut', DEFAULT_CUT_TOOL_CACHE);
  const day = useCachedSettings('day', DEFAULT_DAY_TOOL_CACHE);
  const { flushToolSettings: flushDay, rereadToolSettings: rereadDay } = day;
  // A Short's plan that ends while Cut is open shows here too, or Cut's next save would undo it.
  useEffect(() => registerShortPage({ flush: flushDay, show: rereadDay }), [flushDay, rereadDay]);
  const story = useCachedSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  // Scenes (day/scenes.ts): the active Cast's kept takes are Cut's third source.
  const sceneTool = useCachedSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const { shared } = cut;
  const mounted = cut.mounted && day.mounted && story.mounted && sceneTool.mounted;

  const actions = usePromptResultActions({
    tool: 'day',
    model: shared.model,
    detail: shared.detail,
    hints: '',
    autoFixRules: shared.autoFixRules !== false,
  });

  // The Short as its short has it (step 4c): a beat edited or a take kept on Script or Scene is
  // in the cut, though Short wasn't opened since.
  const board = useMemo(
    () => shortBoardOf(day.toolSettings, normalizeSavedScenes(sceneTool.toolSettings.scenes)),
    [day.toolSettings, sceneTool.toolSettings.scenes]
  );
  const slots = useMemo(() => normalizeDaySlots(board.slots), [board.slots]);
  const dayStills = useMemo(() => normalizeDaySlotStills(board.stills), [board.stills]);
  const beats: RoleplayStoryBeat[] = useMemo(
    () => story.toolSettings.story ?? [],
    [story.toolSettings.story]
  );
  // Day's stills change while the cut records narration / widens: the latest list, not a render's.
  const dayStillsRef = useRef<DaySlotStill[]>(dayStills);
  useEffect(() => {
    dayStillsRef.current = dayStills;
  }, [dayStills]);

  // A link for a Cast (Play's step chip: /cut?character=…) opens that Cast's film, as Day and
  // Scene do: it becomes the active Cast. Cut read only the active one, so the link showed
  // whichever Cast was active.
  // On a browser that never opened Castcut the Cast arrives from the server after the page:
  // the link waits for it (up to a minute) instead of quietly showing the active Cast.
  const linkedCast = useRef(false);
  const { updateShared } = cut;
  // Read when the link applies: the server's settings can change the active Cast first.
  const activeCastRef = useRef(shared.activeCharacterId);
  useEffect(() => {
    activeCastRef.current = shared.activeCharacterId;
  }, [shared.activeCharacterId]);
  useEffect(() => {
    if (!mounted || linkedCast.current) return;
    linkedCast.current = true;
    const id = new URLSearchParams(window.location.search).get('character')?.trim();
    if (!id || isOldAddressNavigation()) return;
    const apply = () => {
      const record = getCharacter(id);
      if (!record) return false;
      const cast = applyCharacterRecord(record);
      noteCastFromLink(cast);
      if (id !== activeCastRef.current?.trim()) {
        updateShared(cast);
      }
      return true;
    };
    if (apply()) return;
    return waitForLinkedCast({
      subscribe: subscribeCharacters,
      tryApply: apply,
    });
  }, [mounted, updateShared]);

  const sceneRun = useMemo(
    () => normalizeSceneRun(sceneTool.toolSettings.run),
    [sceneTool.toolSettings.run]
  );
  /** A server run's steps not yet taken in here (the Scene page takes them in). */
  const serverRunPending = useServerRunPending(sceneRun);
  const savedScenes = useMemo(
    () => normalizeSavedScenes(sceneTool.toolSettings.scenes),
    [sceneTool.toolSettings.scenes]
  );
  const sceneCastId = shared.activeCharacterId?.trim() || '';
  // The scripts (their own store): the animatic's, and the one the Scenes are cut from.
  const [storedScripts, setStoredScripts] = useState<SavedScript[]>([]);
  useEffect(() => {
    const read = () => setStoredScripts(loadSceneScriptStore().scripts);
    read();
    // Read again once the server's scripts are merged in: opened straight onto Cut, the
    // browser's copy could be empty at first, and the film opened on the Cast's name, not its
    // script's title (2026-11-17).
    void syncSceneScriptsWithServer().then(read);
    window.addEventListener(SCENE_SCRIPTS_CHANGED_EVENT, read);
    return () => window.removeEventListener(SCENE_SCRIPTS_CHANGED_EVENT, read);
  }, []);
  // The board's short (Short's link), when it is this Cast's: a script like any other in Cut.
  const dayShort = useMemo(
    () => normalizeDayShortLink(day.toolSettings.shortLink),
    [day.toolSettings.shortLink]
  );
  const shortScriptId = dayShort?.castId === sceneCastId ? dayShort.scriptId : undefined;
  // What the cut plays (Scene brief item 4, cut-scripts.ts): scripts, each in its own order (a
  // short is one), and the loose shots — a shot belongs to one script or none, so it is in once.
  // Kept per Cast (Cut's settings are shared). A Cast with none is a cut saved before this
  // release: it plays what v4.4.0 played — the same shots, order, pins — until its scripts are
  // changed (Docker data, 2026-12-03: a 59-shot cut had opened with one shot). One pure reading
  // (cut-scene-selection.ts), shared with the "no speech" count.
  const selection = useMemo(
    () =>
      cutSceneSelection({
        stored: cut.toolSettings,
        castId: sceneCastId,
        scripts: storedScripts,
        scenes: savedScenes,
        dayShort,
      }),
    [cut.toolSettings, dayShort, savedScenes, sceneCastId, storedScripts]
  );
  const {
    legacy,
    choice,
    pickedScripts,
    scenesScript,
    scenesAddedAll,
    scenesAdded,
    addedSceneIds,
    looseList,
    listed: listedScenes,
  } = selection;
  const scenesScriptId = scenesScript?.id ?? '';
  // The Gallery as it is now: a clip's checks (where it cuts away, a line said twice, talking when
  // it should not) shape its shot, and they land after the page opens — read once at mount, the
  // flagship's 5E played its words though marked quiet (2026-11-16).
  const gallery = useSyncExternalStore(subscribeGallery, getGalleryCache, () => EMPTY_GALLERY);
  // Tighten talking shots, in the shot list itself: applied only at render, the preview (and the
  // music and room tone placed from it) ran 4:20 against a 2:55 film (2026-11-17). Each talking
  // clip's speech, found once (remembered with the read lines).
  const tightLinesOn = cut.toolSettings.options?.tightLines === true;
  const sceneBreaksOn = cut.toolSettings.options?.sceneBreaks === true;
  const [speechSpanMap, setSpeechSpanMap] = useState<
    Record<string, { startSec: number; endSec: number; resumeSec?: number } | null>
  >({});
  const sceneShots = useMemo(() => {
    const cutAt = new Map(
      // Where it cuts away, or — a line it says again (the run's hearing) — just after the line.
      gallery.flatMap(entry => {
        const ends = [
          entry.playChecks?.clipCutAt,
          typeof entry.playChecks?.clipLineEnd === 'number'
            ? entry.playChecks.clipLineEnd + CLIP_LINE_END_PAUSE_SEC
            : undefined,
        ].filter((value): value is number => typeof value === 'number');
        return ends.length ? [[entry.promptId, Math.min(...ends)] as const] : [];
      })
    );
    const talks = new Map(
      gallery.flatMap(entry =>
        entry.playChecks?.clipTalks ? [[entry.promptId, entry.playChecks.clipTalksAt] as const] : []
      )
    );
    // A talking clip used anyway (To check): said on its take — a server run's clip has no
    // Gallery entry here. Where the Gallery heard it too, its own word stands.
    for (const [id, atSec] of scenesTalkingClips(savedScenes)) {
      if (!talks.has(id) || talks.get(id) === undefined) talks.set(id, atSec);
    }
    const listed = listedScenes;
    const shots = quietTalkingClips(
      trimClipsAtTheirCuts(listed, id => cutAt.get(id)),
      id => ({ talks: talks.has(id), atSec: talks.get(id) })
    );
    if (!tightLinesOn) return shots;
    const remembered = loadReadLines();
    const tightened = new Set<string>();
    const caps = new Map<string, number>();
    const tight = shots.map(shot => {
      if (shot.kind !== 'clip' || !shot.spoken?.trim() || !shot.url) return shot;
      const kept = remembered[`line-span-v4:${shot.url}`];
      const span =
        shot.url in speechSpanMap
          ? speechSpanMap[shot.url]!
          : kept && kept !== 'none'
            ? (JSON.parse(kept) as { startSec: number; endSec: number; resumeSec?: number })
            : null;
      const trim = tightLineTrim(span, shot);
      if (trim) tightened.add(shot.key);
      const cap = lineSpanCap(span);
      if (cap !== undefined) caps.set(shot.key, cap);
      return trim ? { ...shot, ...trim } : shot;
    });
    return sceneBreaksOn
      ? roomForSceneBreaks(
          tight,
          SCENE_BREAK_SEC,
          shot => tightened.has(shot.key),
          shot => caps.get(shot.key)
        )
      : tight;
  }, [gallery, listedScenes, savedScenes, sceneBreaksOn, speechSpanMap, tightLinesOn]);
  // The talking clips whose speech isn't known yet: found (POST /api/film/speech-spans), kept.
  useEffect(() => {
    if (!tightLinesOn) return;
    const talking = sceneShots.filter(
      shot =>
        shot.kind === 'clip' && shot.spoken?.trim() && shot.url && !(shot.url in speechSpanMap)
    );
    if (!talking.length) return;
    let cancelled = false;
    const spanKey = (url: string) => `line-span-v4:${url}`;
    void (async () => {
      // Kept on the server first (stage 1, narration lines), then in this browser.
      const server = await fetchServerReadLines(talking.map(shot => spanKey(shot.url)));
      if (cancelled) return;
      const remembered = loadReadLines();
      // Every kept span goes in the map (the server's first), so this runs once for them.
      const keptSpans = Object.fromEntries(
        talking.flatMap((shot): [string, LineSpan | null][] => {
          const kept = server[spanKey(shot.url)] || remembered[spanKey(shot.url)];
          if (!kept) return [];
          if (kept === 'none') return [[shot.url, null]];
          try {
            return [[shot.url, JSON.parse(kept) as LineSpan]];
          } catch {
            return []; // Unreadable: found again.
          }
        })
      );
      if (Object.keys(keptSpans).length) {
        setSpeechSpanMap(current => ({ ...current, ...keptSpans }));
      }
      const notKept = talking.filter(shot => !(shot.url in keptSpans));
      if (!notKept.length) return;
      // A clip whose file is missing isn't asked about: there is nothing to find a line in (#505).
      const fileStatus = await checkMediaUrls(notKept.map(shot => shot.url));
      if (cancelled) return;
      const unknown = notKept.filter(shot => fileStatus.get(shot.url) !== 'missing');
      if (!unknown.length) return;
      const spans = await requestSpeechSpans(
        unknown.map(shot => ({
          key: shot.url,
          url: shot.url,
          ...(shot.entryId ? { entryId: shot.entryId } : {}),
          ...(shot.spoken?.trim() ? { spoken: shot.spoken.trim() } : {}),
        }))
      );
      if (cancelled) return;
      // Only what the server answered is kept: a failed request or a clip it couldn't read keeps
      // nothing, so it is asked again next time (#505: it used to keep "none" for every clip).
      const answered = speechSpansToKeep(
        unknown.map(shot => shot.url),
        spans
      );
      const found: Record<string, string> = {};
      for (const [url, value] of Object.entries(answered)) {
        found[spanKey(url)] = value;
        rememberReadLine(spanKey(url), value);
      }
      void keepServerReadLines(found);
      if (!Object.keys(answered).length) return;
      setSpeechSpanMap(current => ({
        ...current,
        ...Object.fromEntries(Object.keys(answered).map(url => [url, spans?.[url] ?? null])),
      }));
    })();
    return () => {
      cancelled = true;
    };
  }, [sceneShots, speechSpanMap, tightLinesOn]);
  // Keys earlier cuts were made under, read as today's (cut-scripts.ts): an animatic card's as
  // its made Scene's, Short's moment's as the Scene its still came from. Nothing stored changes.
  const keyAliases = useMemo(
    () =>
      // A cut from before plays v4.4.0's keys, as its edits were stored.
      legacy
        ? new Map<string, string>()
        : cutKeyAliases({
            scripts: storedScripts.filter(script => script.castId === sceneCastId),
            scenes: savedScenes,
            ...(shortScriptId ? { board: { scriptId: shortScriptId, stills: dayStills } } : {}),
          }),
    [dayStills, legacy, savedScenes, sceneCastId, shortScriptId, storedScripts]
  );
  const aliased = useMemo(
    () =>
      aliasedCutEdits(
        {
          ...(cut.toolSettings.options?.shotEdits
            ? { shotEdits: cut.toolSettings.options.shotEdits }
            : {}),
          ...(cut.toolSettings.options?.matchToKey
            ? { matchToKey: cut.toolSettings.options.matchToKey }
            : {}),
          ...(cut.toolSettings.extras ? { extras: cut.toolSettings.extras } : {}),
        },
        keyAliases
      ),
    [cut.toolSettings.extras, cut.toolSettings.options, keyAliases]
  );
  /** Edits an earlier cut kept for a shot it played twice: the one kept, the others said. */
  const droppedEdits = aliased.dropped;
  const options: FilmCutOptionsValue = useMemo(
    () => ({
      ...DEFAULT_FILM_CUT_OPTIONS,
      ...cut.toolSettings.options,
      ...(aliased.shotEdits ? { shotEdits: aliased.shotEdits } : {}),
      ...(aliased.matchToKey ? { matchToKey: aliased.matchToKey } : {}),
    }),
    [aliased.matchToKey, aliased.shotEdits, cut.toolSettings.options]
  );
  // Text cards (added ones, the animatic's) are drawn in the cut's size.
  const resolution = filmResolutionForCutOptions(options);
  // The animatic (M9 T4): the Cast's scripts with planned shots; the picked one, else the latest.
  const animaticScripts = useMemo(
    () =>
      storedScripts
        .filter(script => script.castId === sceneCastId && script.shots?.length)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [sceneCastId, storedScripts]
  );
  const animaticScript =
    animaticScripts.find(script => script.id === cut.toolSettings.scriptId) ?? animaticScripts[0];
  // How far each script's planned shots have got, said in Cut too (S5 coverage, M3's "not done":
  // it was only in the Script section) — the latest three.
  const scriptCoverage = useMemo(
    () =>
      animaticScripts.slice(0, 3).flatMap(script => {
        const summary = coverageSummary(
          sceneCoverage(script.shots ?? [], savedScenes, cut.toolSettings)
        );
        return summary ? [{ id: script.id, name: script.name, summary }] : [];
      }),
    [animaticScripts, cut.toolSettings, savedScenes]
  );
  // A script's unfinished shots play as the animatic's cards (cut-scripts.ts): one card a
  // planned shot, its preview take when a Preview run drew one.
  const previewTakeShots = useMemo(
    () =>
      new Map(
        sceneCutShots(
          savedScenes
            .filter(scene => !keptTakeOf(scene))
            .flatMap(scene => {
              const preview = previewTakeOf(scene);
              return preview ? [{ ...scene, keptTakeId: preview.id }] : [];
            }),
          sceneCastId
        ).map(shot => [shot.key, shot] as const)
      ),
    [savedScenes, sceneCastId]
  );
  // The picked scripts' shots, in turn, each in its own order: a made shot as its kept take
  // (`scenes:<id>`), an unfinished one as its card (`script:<shot>`); then the loose shots.
  const scriptShots = useMemo(() => {
    const sceneOf = new Map(savedScenes.map(scene => [scene.id, scene]));
    const loose = new Set(looseList.map(scene => scene.id));
    const usedCards = new Set<string>();
    const out: KeyedShot[] = [];
    const people = loadCharacters();
    pickedScripts.forEach((script, index) => {
      const rows = storyboard({
        scenes: parseScript(script.source).scenes,
        shots: script.shots,
        made: savedScenes,
      });
      // Who says each card's line (Script brief item 4, the table read): the script's Who's who —
      // the lead, or a Cast member by name, so Read the lines finds their voice; else the cue.
      const castMap = script.castMap ?? {};
      const say = (shot: { speaker?: string }) => {
        const castId = shot.speaker ? castMap[speakerKey(shot.speaker)] : undefined;
        if (!castId) return null;
        if (castId === sceneCastId) return { lead: true as const };
        const member = people.find(entry => entry.id === castId);
        return member?.name ? { lead: false as const, name: member.name } : null;
      };
      const cards = new Map(
        animaticShots({
          rows,
          keptBySceneId: previewTakeShots,
          say,
          card: text => renderTextCard({ text: text.text, sub: text.sub, resolution }),
        }).map(shot => {
          // Two scripts with a shot of the same id: the second's card keyed apart (in once).
          const key = usedCards.has(shot.key) ? `${shot.key}@${script.id}` : shot.key;
          usedCards.add(key);
          return [shot.key, { ...shot, key }] as const;
        })
      );
      const made = sceneShots.filter(shot => {
        const scene = sceneOf.get(shot.key);
        // A loose shot (off its script's list, its script deleted) plays with the loose shots:
        // each shot is in the cut once.
        if (!scene || loose.has(scene.id)) return false;
        // One script's cut keeps the scenes added from others (after its own).
        return (
          scene.fromScript?.scriptId === script.id ||
          (index === 0 && pickedScripts.length === 1 && addedSceneIds.has(scene.id))
        );
      });
      out.push(...cutScriptShots({ rows, made, cards }));
    });
    // Then the loose shots, oldest first (cutLooseScenes).
    out.push(
      ...sceneShots
        .filter(shot => loose.has(shot.key))
        .map(shot => ({ ...shot, key: `scenes:${shot.key}` }))
    );
    return out;
  }, [
    addedSceneIds,
    looseList,
    pickedScripts,
    previewTakeShots,
    resolution,
    savedScenes,
    sceneCastId,
    sceneShots,
  ]);
  // Short's source is for a board with no short only: a short plays as its script.
  // A cut from before: the Script animatic as v4.4.0 played it (its picked, else latest, script —
  // made shots and unfinished ones' cards), only when that source is picked.
  const legacyAnimatic = useMemo(() => {
    if (!legacy || !animaticScript) return [];
    return animaticShots({
      rows: storyboard({
        scenes: parseScript(animaticScript.source).scenes,
        shots: animaticScript.shots,
        made: savedScenes,
      }),
      keptBySceneId: new Map([
        ...previewTakeShots,
        ...sceneShots.map(shot => [shot.key, shot] as const),
      ]),
      card: text => renderTextCard({ text: text.text, sub: text.sub, resolution }),
    });
  }, [animaticScript, legacy, previewTakeShots, resolution, savedScenes, sceneShots]);
  const bySource = useMemo(() => {
    if (legacy) {
      // As v4.4.0: Short's board, Story, the Scenes and the animatic, each its own source.
      return cutRoomSourceShots({
        day: { slots, stills: dayStills },
        story: beats,
        scenes: sceneShots,
        script: legacyAnimatic,
      });
    }
    const own = cutRoomSourceShots({
      day: shortScriptId ? null : { slots, stills: dayStills },
      story: beats,
    });
    return { ...own, scenes: scriptShots, script: [] };
  }, [beats, dayStills, legacy, legacyAnimatic, sceneShots, scriptShots, shortScriptId, slots]);
  // Picks as earlier releases stored them: the animatic, and Short on a board with a short,
  // are its script now — Scripts and shots (a cut from before: as v4.4.0 read them).
  const sources = useMemo(() => {
    if (legacy) return activeCutSources(cut.toolSettings.sources, bySource);
    const picked = cut.toolSettings.sources?.map(source =>
      source === 'script' || (source === 'day' && shortScriptId) ? ('scenes' as CutSource) : source
    );
    return activeCutSources(picked ? [...new Set(picked)] : undefined, bySource);
  }, [bySource, cut.toolSettings.sources, legacy, shortScriptId]);
  const extras = useMemo(() => aliased.extras ?? [], [aliased.extras]);
  // The script a Scenes-only cut is all from (its shots' sceneGroup is "scriptId|sceneId"): its
  // title is the film's, not the Cast's name ("Oriel" opened The Spare Key, 2026-11-17).
  const filmScriptName = useMemo(() => {
    if (scenesScript?.name?.trim()) return scenesScript.name.trim();
    if (sources.length !== 1 || sources[0] !== 'scenes') return undefined;
    const ids = new Set(
      sceneShots.flatMap(shot => (shot.sceneGroup ? [shot.sceneGroup.split('|')[0]!] : []))
    );
    if (ids.size !== 1) return undefined;
    const [id] = [...ids];
    return storedScripts.find(script => script.id === id)?.name?.trim() || undefined;
  }, [sceneShots, scenesScript, sources, storedScripts]);
  const added = useMemo(
    () =>
      cutExtraShots(
        extras,
        [...bySource.day, ...bySource.story, ...bySource.scenes, ...bySource.script],
        extra => renderTextCard({ text: extra.text, sub: extra.sub, resolution })
      ),
    [bySource, extras, resolution]
  );
  // Pinned shots play the media they were cut with (cut-pins.ts); a pinned scene shot whose
  // scene is gone (deleted, or its kept take let go) plays on, marked.
  const sourceShots = useMemo(
    () => cutRoomShots(bySource, sources, added),
    [added, bySource, sources]
  );
  const pinned = useMemo(() => {
    const picked = cut.toolSettings.sources;
    return pinnedCutShots({
      shots: sourceShots,
      edits: options.shotEdits,
      isSourceGone: sourceKey => {
        const { source, key } = splitCutRoomKey(sourceKey);
        // A planned shot gone from its script (an animatic card's pin): said, not silently lost
        // (a cut from before plays the animatic as v4.4.0 did: not gone).
        if (source === 'script') return !legacy;
        if (source !== 'scenes' || (picked && !picked.includes('scenes'))) return false;
        const scene = savedScenes.find(entry => entry.id === key);
        return !scene || (scene.castId === sceneCastId && !keptTakeOf(scene));
      },
    });
  }, [cut.toolSettings.sources, legacy, options.shotEdits, savedScenes, sceneCastId, sourceShots]);
  const shots = pinned.shots;
  const pinStates = pinned.states;
  const shotsRef = useRef(shots);
  useEffect(() => {
    shotsRef.current = shots;
  }, [shots]);

  const {
    updateToolSettings: writeCutSettings,
    flushToolSettings: flushCut,
    rereadToolSettings: rereadCut,
    updateStoredToolSettings: updateStoredCut,
  } = cut;
  // Every write that changes the live edit is stamped with when, and on which edit (M4 F1): an
  // edit another device made meanwhile is then kept as a version instead of being lost.
  const editedAtRef = useRef(cut.toolSettings.editedAt);
  useEffect(() => {
    editedAtRef.current = cut.toolSettings.editedAt;
  }, [cut.toolSettings.editedAt]);
  const cutSettingsRef = useRef(cut.toolSettings);
  useEffect(() => {
    cutSettingsRef.current = cut.toolSettings;
  }, [cut.toolSettings]);
  const castScriptsRef = useRef({ castId: sceneCastId, choice, scripts: storedScripts });
  useEffect(() => {
    castScriptsRef.current = { castId: sceneCastId, choice, scripts: storedScripts };
  }, [choice, sceneCastId, storedScripts]);
  /** A script pick made before its Cast or its scripts were known (a link, as Cut opens). */
  const pendingCastScripts = useRef<Pick<CutToolCache, 'scripts' | 'loose'> | null>(null);
  const updateCut = useCallback(
    (input: Partial<CutToolCache>) => {
      // Only a real change is an edit: arriving with ?from= rewrites the same sources, and a
      // visit must not look like the newest edit to another device's merge (H2).
      const current = cutSettingsRef.current;
      // Which scripts the cut plays is the open Cast's own (cut-scripts.ts cutCastChoice):
      // `scripts: undefined` puts it back to playing as before this release.
      let patch = input;
      if ('scripts' in input || 'loose' in input) {
        const { scripts, loose, ...rest } = input;
        const { castId: active, choice: now, scripts: known } = castScriptsRef.current;
        // A pick of scripts is their Cast's (the active one may not be switched yet).
        const owner = scripts?.length
          ? known.find(script => scripts.includes(script.id))?.castId
          : undefined;
        const castId = scripts?.length ? owner : active;
        if (!castId) {
          pendingCastScripts.current = {
            ...('scripts' in input ? { scripts } : {}),
            ...('loose' in input ? { loose } : {}),
          };
          patch = rest;
        } else {
          pendingCastScripts.current = null;
          const own = { ...(current.castScripts ?? {}) };
          if ('scripts' in input && scripts === undefined) delete own[castId];
          else
            own[castId] = {
              scripts: scripts ?? now.scripts,
              loose: loose ?? now.loose,
            };
          patch = { ...rest, castScripts: own };
        }
      }
      const changes = (
        ['options', 'extras', 'sources', 'scenesAdded', 'castScripts'] as const
      ).filter(
        key =>
          key in patch &&
          JSON.stringify(patch[key] ?? null) !== JSON.stringify(current[key] ?? null)
      );
      if (!changes.length) {
        const {
          options: _o,
          extras: _e,
          sources: _s,
          scenesAdded: _a,
          castScripts: _c,
          ...rest
        } = patch;
        if (Object.keys(rest).length) writeCutSettings(rest);
        return;
      }
      const stamp = cutEditStamp(editedAtRef.current);
      editedAtRef.current = stamp.editedAt;
      // A cut this release writes first is stamped: it never reads as one saved before.
      const model = cutSavedBeforeThisRelease(current) ? {} : { scriptsModel: CUT_SCRIPTS_MODEL };
      writeCutSettings({ ...patch, ...stamp, ...model });
    },
    [writeCutSettings]
  );
  /** A late render's result: saved at once, and told to the Cut page that is open (#828). */
  const writeLate = useCallback(
    (patch: Pick<CutToolCache, 'extras' | 'options'>) =>
      updateStoredCut(stored => {
        const stamp = cutEditStamp(stored.editedAt);
        editedAtRef.current = stamp.editedAt;
        const model = cutSavedBeforeThisRelease(stored) ? {} : { scriptsModel: CUT_SCRIPTS_MODEL };
        return { ...patch, ...stamp, ...model };
      }),
    [updateStoredCut]
  );
  // A pick made too early lands once its Cast and its scripts are known.
  useEffect(() => {
    const pending = pendingCastScripts.current;
    if (!pending || !sceneCastId) return;
    if (
      pending.scripts?.length &&
      !storedScripts.some(script => pending.scripts!.includes(script.id))
    )
      return;
    pendingCastScripts.current = null;
    updateCut(pending);
  }, [sceneCastId, storedScripts, updateCut]);
  // Undo / redo of the edit (options, shot list and added shots). Changes within a moment of each
  // other — typing a caption, a slider — are one step.
  type Snapshot = {
    options: FilmCutOptionsValue;
    extras: CutExtra[];
    /** Only of a step that also changed what the cut plays (useOpenShortPictures). */
    plays?: Pick<CutToolCache, 'castScripts' | 'sources'>;
  };
  const stateRef = useRef<Snapshot>({ options, extras });
  useEffect(() => {
    stateRef.current = { options, extras };
  }, [extras, options]);
  const history = useRef<{ past: Snapshot[]; future: Snapshot[]; at: number }>({
    past: [],
    future: [],
    at: 0,
  });
  const [historySize, setHistorySize] = useState({ past: 0, future: 0 });
  const noteHistory = () =>
    setHistorySize({ past: history.current.past.length, future: history.current.future.length });
  /** The edit now, with what the cut plays when the step to be taken changes that. */
  const stepBackTo = useCallback((withPlays: boolean): Snapshot => {
    const { castScripts = {}, sources: stored = [] } = cutSettingsRef.current;
    return {
      ...stateRef.current,
      ...(withPlays ? { plays: { castScripts, sources: stored } } : {}),
    };
  }, []);
  const commitEdit = useCallback(
    (next: Partial<Snapshot>, step = false, autoPin = true) => {
      // A shot an edit just shaped is pinned to the media it plays now (cut-pins.ts). Opening a
      // version is not an edit: its shots keep the pins (or none) they were saved with.
      if (autoPin && next.options) {
        const shotEdits = pinEditedCutShots(
          stateRef.current.options.shotEdits,
          next.options.shotEdits,
          shotsRef.current
        );
        if (shotEdits !== next.options.shotEdits)
          next = { ...next, options: { ...next.options, shotEdits } };
      }
      const h = history.current;
      const now = Date.now();
      // A discrete action (add, split, open a version…) is always its own step; quick changes
      // to the same controls (typing, a slider) merge.
      if (step || now - h.at > 700) {
        h.past.push(stepBackTo(Boolean(next.plays)));
        if (h.past.length > 80) h.past.shift();
      }
      h.at = step ? 0 : now;
      h.future = [];
      noteHistory();
      const { plays, ...edit } = next;
      stateRef.current = { ...stateRef.current, ...edit };
      updateCut({ ...edit, ...plays });
    },
    [stepBackTo, updateCut]
  );
  const setOptions = useCallback(
    (next: SetStateAction<FilmCutOptionsValue>) =>
      commitEdit({ options: typeof next === 'function' ? next(stateRef.current.options) : next }),
    [commitEdit]
  );
  const goTo = useCallback(
    ({ plays, ...edit }: Snapshot) => {
      history.current.at = 0;
      noteHistory();
      stateRef.current = edit;
      updateCut({ ...edit, ...plays });
    },
    [updateCut]
  );
  const undo = useCallback(() => {
    const h = history.current;
    const previous = h.past.pop();
    if (!previous) return;
    h.future.push(stepBackTo(Boolean(previous.plays)));
    goTo(previous);
  }, [goTo, stepBackTo]);
  const redo = useCallback(() => {
    const h = history.current;
    const next = h.future.pop();
    if (!next) return;
    h.past.push(stepBackTo(Boolean(next.plays)));
    goTo(next);
  }, [goTo, stepBackTo]);
  // Undo survives a reload (M4 F1, cut-history.ts): the steps come back when the edit is still
  // the one they lead to — checked as the stored edit loads, until this visit's first step.
  const historyRestoredRef = useRef(false);
  useEffect(() => {
    if (historyRestoredRef.current) return;
    const h = history.current;
    if (h.past.length || h.future.length) {
      historyRestoredRef.current = true;
      return;
    }
    const restored = restoreCutHistory<Snapshot>(readStoredCutHistory(), { options, extras });
    if (!restored) return;
    historyRestoredRef.current = true;
    h.past = restored.past;
    h.future = restored.future;
    h.at = 0;
    scheduleAfterCommit(() => setHistorySize({ past: h.past.length, future: h.future.length }));
  }, [extras, options]);
  // …and is kept for the tab as it changes.
  useEffect(() => {
    if (!historyRestoredRef.current && !historySize.past && !historySize.future) return;
    const timer = window.setTimeout(() => {
      const h = history.current;
      writeStoredCutHistory(
        h.past.length || h.future.length
          ? serializeCutHistory<Snapshot>({ options, extras }, h)
          : null
      );
    }, 400);
    return () => window.clearTimeout(timer);
  }, [extras, historySize, options]);

  /** The shot list's order as shown (every shot, left-out ones too). */
  const orderNow = () =>
    orderedCutShots(shots, stateRef.current.options.shotEdits).map(shot => shot.key);
  /** Put a new shot right after `after` in the order. */
  const orderWith = (keys: string[], key: string, after: string | null) => {
    const rest = keys.filter(entry => entry !== key);
    const at = after ? rest.indexOf(after) + 1 : rest.length;
    return [...rest.slice(0, at), key, ...rest.slice(at)];
  };
  const newKey = () => `x:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  /** A still or clip from the Gallery, at the end of the film. */
  const addMedia = useCallback(
    (entry: ComfyGalleryEntry) => {
      const url = galleryEntryPrimaryViewUrl(entry);
      if (!url) return;
      const clip = isGalleryClipEntry({
        ...entry,
        mediaKind: galleryEntryPrimaryMediaKind(entry),
      });
      const label = (entry.userTags?.[0] || entry.tool || 'Gallery').toString();
      commitEdit(
        {
          extras: [
            ...stateRef.current.extras,
            {
              key: newKey(),
              kind: 'media',
              title: `${label} ${clip ? 'clip' : 'still'}`,
              url,
              shotKind: clip ? 'clip' : 'still',
              ...(galleryEntryPrimaryThumbUrl(entry)
                ? { thumbUrl: galleryEntryPrimaryThumbUrl(entry)! }
                : {}),
              entryId: entry.id,
            },
          ],
        },
        true
      );
    },
    [commitEdit]
  );
  /** A text card after `after` (else at the end). */
  const addText = useCallback(
    (after: string | null, text = 'Your words here') => {
      const key = newKey();
      commitEdit(
        {
          extras: [...stateRef.current.extras, { key, kind: 'text', text }],
          options: {
            ...stateRef.current.options,
            shotEdits: {
              ...stateRef.current.options.shotEdits,
              order: orderWith(orderNow(), key, after),
            },
          },
        },
        true
      );
      return key;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commitEdit, shots]
  );
  const setText = useCallback(
    (key: string, text: string) =>
      commitEdit({
        extras: stateRef.current.extras.map(extra =>
          extra.key === key && extra.kind === 'text'
            ? { ...extra, text: text.slice(0, 160) }
            : extra
        ),
      }),
    [commitEdit]
  );
  /**
   * Freeze frame: the clip's frame at `atSec` (file seconds) as a still right after it, held
   * 2 s — the moment held before the film moves on.
   */
  const [freezeBusy, setFreezeBusy] = useState(false);
  const freezeFrame = useCallback(
    async (key: string, atSec: number) => {
      const shot = shots.find(entry => entry.key === key);
      if (!shot?.url || shot.kind !== 'clip') return;
      setFreezeBusy(true);
      setError(null);
      try {
        const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
        const response = await fetch('/api/cut/bridge-frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: shot.url, atSec: Math.max(0, atSec), comfyUrl }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          filename?: string;
          error?: string;
        };
        if (!response.ok || !data.filename) {
          throw new Error(data.error || 'Could not read that clip for a freeze frame.');
        }
        const url = `/api/comfyui/view?${new URLSearchParams({
          filename: data.filename,
          subfolder: '',
          type: 'input',
        }).toString()}`;
        const freezeKey = newKey();
        const edits = stateRef.current.options.shotEdits;
        commitEdit(
          {
            extras: [
              ...stateRef.current.extras,
              {
                key: freezeKey,
                kind: 'media',
                title: `${shot.title} · freeze`,
                url,
                shotKind: 'still',
              },
            ],
            options: {
              ...stateRef.current.options,
              shotEdits: {
                ...edits,
                order: orderWith(orderNow(), freezeKey, key),
                shots: {
                  ...edits?.shots,
                  // A freeze holds, no slow zoom, and cuts in hard (a held moment, not a fade).
                  [freezeKey]: { holdSec: 2, motion: 'none', transition: 'cut' },
                },
              },
            },
          },
          true
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Freeze frame failed.');
      } finally {
        setFreezeBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commitEdit, shots]
  );
  /** A key for a copy that no shot has, nor one that isn't shown. */
  const freeCopyKey = (
    key: string,
    keys: readonly string[],
    extras: readonly CutExtra[] = stateRef.current.extras
  ) => cutCopyKey(key, new Set([...keys, ...extras.map(extra => extra.key)]));
  const pieceOf = (key: string, copy: string) => cutPieceExtra(key, copy, stateRef.current.extras);
  /** The same shot again, right after it (its own hold / trim / caption from here on). */
  const duplicate = useCallback(
    (key: string) => {
      const keys = orderNow();
      const copy = freeCopyKey(key, keys);
      const edits = stateRef.current.options.shotEdits;
      commitEdit(
        {
          extras: [...stateRef.current.extras, pieceOf(key, copy)],
          options: {
            ...stateRef.current.options,
            shotEdits: {
              ...edits,
              order: orderWith(keys, copy, key),
              shots: { ...edits?.shots, [copy]: { ...edits?.shots?.[key] } },
            },
          },
        },
        true
      );
      return copy;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commitEdit, shots]
  );
  /** Split a clip at `atSec` (seconds into the file): it ends there, a copy plays from there. */
  const split = useCallback(
    /**
     * `after`: the second half's own settings too — a speed ramp is a split whose second half
     * plays at another speed, straight on from the same frame ("Slow from here").
     */
    (key: string, atSec: number, after?: Partial<CutShotEdit>) => {
      const keys = orderNow();
      const copy = freeCopyKey(key, keys);
      const edits = stateRef.current.options.shotEdits;
      const own = edits?.shots?.[key] ?? {};
      const at = Math.round(atSec * 10) / 10;
      commitEdit(
        {
          extras: [...stateRef.current.extras, pieceOf(key, copy)],
          options: {
            ...stateRef.current.options,
            shotEdits: {
              ...edits,
              order: orderWith(keys, copy, key),
              shots: {
                ...edits?.shots,
                [key]: { ...own, trimEndSec: at },
                [copy]: {
                  ...own,
                  trimStartSec: at,
                  // The second half comes straight in.
                  transition: 'cut',
                  ...after,
                },
              },
            },
          },
        },
        true
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commitEdit, shots]
  );
  /**
   * A speed ramp from the playhead (one undo step): the clip eases into `speed` — two half-second
   * pieces at in-between speeds, then the rest at `speed` — each piece straight on from the last
   * frame. Too little clip left for the ease: one split at `speed`.
   */
  const ramp = useCallback(
    (key: string, atSec: number, endSec: number, speed: number) => {
      const at = Math.round(atSec * 10) / 10;
      const step = 0.5;
      if (endSec - at < step * 3) {
        split(key, at, { speed });
        return;
      }
      let keys = orderNow();
      const edits = stateRef.current.options.shotEdits;
      const own = edits?.shots?.[key] ?? {};
      const ownSpeed = clipSpeed(own.speed);
      const pieces = [
        { from: at, to: at + step, speed: ownSpeed + (speed - ownSpeed) / 3 },
        { from: at + step, to: at + step * 2, speed: ownSpeed + ((speed - ownSpeed) * 2) / 3 },
        { from: at + step * 2, to: own.trimEndSec, speed },
      ];
      const extras = [...stateRef.current.extras];
      const shotEdits: NonNullable<CutShotEdits['shots']> = {
        ...edits?.shots,
        [key]: { ...own, trimEndSec: at },
      };
      let after = key;
      for (const piece of pieces) {
        const copy = freeCopyKey(key, keys, extras);
        extras.push(pieceOf(key, copy));
        keys = orderWith(keys, copy, after);
        shotEdits[copy] = {
          ...own,
          trimStartSec: Math.round(piece.from * 10) / 10,
          ...(piece.to !== undefined ? { trimEndSec: Math.round(piece.to * 10) / 10 } : {}),
          speed: Math.round(piece.speed * 100) / 100,
          transition: 'cut',
        };
        after = copy;
      }
      commitEdit(
        {
          extras,
          options: {
            ...stateRef.current.options,
            shotEdits: { ...edits, order: keys, shots: shotEdits },
          },
        },
        true
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commitEdit, shots, split]
  );
  /** Take an added shot (or copy) out of the film for good. */
  const removeAdded = useCallback(
    (key: string) => {
      const edits = stateRef.current.options.shotEdits;
      const { [key]: _gone, ...kept } = edits?.shots ?? {};
      void _gone;
      // A bridge out: the next shot comes in as it did before the bridge.
      const removed = stateRef.current.extras.find(extra => extra.key === key);
      const extras = stateRef.current.extras.filter(
        extra => extra.key !== key && !(extra.kind === 'copy' && extra.of === key)
      );
      const order = orderedCutShots(shots, edits).map(shot => shot.key);
      const plays = (shot: string) => edits?.shots?.[shot]?.include !== false;
      /** The shot a take or longer copy stood in for, when it comes back in. */
      let back: string | undefined;
      /** The added shot a new take stood in for: it stays left out. */
      let leftOut: KeyedShot | undefined;
      /** Shots one of which it may have stood in for: they stay left out. */
      let unclear: string[] = [];
      /** The one brought back by guess is named. */
      let guessed = false;
      if (removed?.kind === 'extended' && removed.status === 'ready') {
        const { of } = removed;
        const taken = (entry: string | undefined) =>
          stateRef.current.extras.some(
            extra =>
              extra.key === entry &&
              extra.kind === 'extended' &&
              extra.of === of &&
              extra.status === 'ready'
          );
        const all = stateRef.current.extras;
        const fileOf = (entry: string | undefined) => {
          const extra = all.find(one => one.key === entry);
          return extra?.kind === 'extended' ? extra.url : undefined;
        };
        /** Another piece of the same render (split or duplicated). */
        const samePiece = (a: string, b: string) => a !== b && fileOf(a) === fileOf(b);
        const isPiece = (entry: string) =>
          all.some(extra => taken(extra.key) && samePiece(extra.key, entry));
        // A take of a copy is stored as one of the source shot: the copy is the shot before it.
        // So is a take of one piece of a split take or longer copy.
        const standsInFor = (entry: string) => {
          let at = order.findIndex(one => one === entry || (taken(one) && samePiece(one, entry)));
          while (taken(order[at])) {
            const before = order[at]!;
            if (before !== entry && !samePiece(before, entry) && isPiece(before)) return before;
            at -= 1;
          }
          const copy = extras.find(extra => extra.key === order[at]);
          return copy?.kind === 'copy' && copy.of === of ? copy.key : of;
        };
        /** `base` and the takes and longer copies standing in for it, newest last. */
        const versionsOf = (base: string) => [
          base,
          ...extras.flatMap(extra =>
            taken(extra.key) && standsInFor(extra.key) === base ? [extra.key] : []
          ),
        ];
        /** `base`, a version of it, or a version of one of its pieces is in the film. */
        const filled = (base: string): boolean =>
          versionsOf(base).some(entry => plays(entry) || (entry !== base && filled(entry)));
        const base = standsInFor(key);
        // One left out already played in no shot's place.
        if (plays(key) && !filled(base)) {
          // A piece left out by hand stays out: what the whole render stood in for comes back.
          const versions = versionsOf(base).filter(entry => entry === base || !isPiece(entry));
          const before = versions.filter(entry => order.indexOf(entry) < order.indexOf(key));
          back = (before.length ? before : versions).at(-1);
        } else if (plays(key) && !isPiece(key)) {
          // Its guessed shot plays, so it may have been dragged away from the one it stood in for.
          const copies = extras.filter(extra => extra.kind === 'copy' && extra.of === of);
          const pieces = extras.filter(extra => taken(extra.key) && isPiece(extra.key));
          const unsure = plays(base) || pieces.length > 0;
          const out = [of, ...[...copies, ...pieces].map(piece => piece.key)].filter(
            entry => unsure && order.includes(entry) && !filled(entry)
          );
          guessed = out.length === 1;
          if (guessed) back = versionsOf(out[0]!).at(-1);
          else unclear = out;
        }
      } else if (removed?.kind === 'media' && removed.title.endsWith(' (new take)') && plays(key)) {
        // Known by its title only, and titles repeat: none is named when two have it.
        const of = removed.title.replace(/ \([^(]*\)$/, '');
        const again = shots.some(
          shot => shot.key !== key && shot.title === removed.title && plays(shot.key)
        );
        const named = shots.filter(
          shot => shot.title === of && extras.some(extra => extra.key === shot.key)
        );
        const only = named.length === 1 && !again ? named[0] : undefined;
        // Of a shot in pieces, the one right before it is the one it played for.
        const pieces = shots.filter(
          shot =>
            splitCutRoomKey(shot.key).source === 'added' &&
            shot.url !== removed.url &&
            shot.title.replace(/ \(copy\)$/, '') === of.replace(/ \(copy\)$/, '') &&
            shots.some(other => other.key !== shot.key && other.url === shot.url)
        );
        const out = pieces.filter(shot => !plays(shot.key)).map(shot => shot.key);
        const before = order[order.indexOf(key) - 1];
        if (before && out.includes(before)) back = before;
        else if (out.length) unclear = out;
        else if (only && !plays(only.key) && order.indexOf(only.key) < order.indexOf(key))
          leftOut = only;
      }
      const rest =
        removed?.kind === 'bridge' &&
        removed.status === 'ready' &&
        // (Another piece of it still leads into the next shot.)
        !extras.some(
          extra => extra.kind === 'bridge' && extra.url === removed.url && plays(extra.key)
        )
          ? cutBridgeJoinEdits(kept, removed.to, { ready: false, toWas: removed.toWas })
          : // A take or longer copy out: its newest other one, else the original, comes back in.
            back
            ? { ...kept, [back]: { ...kept[back], include: true } }
            : kept;
      commitEdit(
        {
          extras,
          options: {
            ...stateRef.current.options,
            shotEdits: {
              ...edits,
              order: edits?.order?.filter(entry => entry !== key),
              shots: rest,
            },
          },
        },
        true
      );
      if (leftOut)
        pushSystemTrayMessage({
          text: `“${leftOut.title}” stays left out of the film: the shot you removed played in its place.`,
          always: true,
        });
      const titled = (entry: string | undefined) =>
        `“${shots.find(shot => shot.key === entry)?.title}”`;
      if (guessed || unclear.length)
        pushSystemTrayMessage({
          text: guessed
            ? `${titled(back)} is back in the film, in place of the shot you removed.`
            : `Cut can’t tell which shot the one you removed played for, so ${unclear.map(titled).join(' and ')} stay left out of the film.`,
          always: true,
        });
    },
    [commitEdit, shots]
  );

  // Bridges (cut-bridge.ts): a generated clip from one shot's last frame into the next shot's
  // first. It renders in the background (~2–3 min on H3); the film uses it once it is ready.
  const [bridgeBusy, setBridgeBusy] = useState<string | null>(null);
  const waitingBridges = useRef(new Set<string>());
  /** A bridge's result, applied to the stored edit without an undo step (#828). */
  const settleBridge = useCallback(
    (key: string, patch: { status: CutBridgeStatus; url?: string }) => {
      flushCut();
      const stored = loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE);
      const outcome = withCutLateRender(stored, key, patch);
      if (!outcome) {
        if (patch.status === 'ready' && patch.url) {
          pushSystemTrayMessage({
            text: `A bridge finished, but it isn’t in the cut that is open. Its clip is ${lateCutClipFileLabel(patch.url)}.`,
            tone: 'warning',
            ttlMs: 0,
            always: true,
          });
        }
        return;
      }
      if (outcome.edit === stored) {
        rereadCut();
        return;
      }
      if (outcome.targetGone && patch.status === 'ready' && patch.url) {
        pushSystemTrayMessage({
          text: `A bridge finished, but the shot it leads into was removed. Its clip is ${lateCutClipFileLabel(patch.url)}.`,
          tone: 'warning',
          ttlMs: 0,
          always: true,
        });
      }
      stateRef.current = {
        ...stateRef.current,
        extras: outcome.edit.extras ?? [],
        options: outcome.edit.options ?? stateRef.current.options,
      };
      writeLate({ extras: outcome.edit.extras, options: outcome.edit.options });
    },
    [flushCut, rereadCut, writeLate]
  );
  const awaitBridge = useCallback(
    async (key: string, promptId: string) => {
      if (waitingBridges.current.has(key)) return;
      waitingBridges.current.add(key);
      try {
        const [entry] = await waitForGalleryPromptIds([promptId], {
          timeoutMs: 15 * 60_000,
          pollMs: 4_000,
        });
        const url = entry ? galleryEntryPrimaryViewUrl(entry)?.trim() : '';
        settleBridge(key, url ? { status: 'ready', url } : { status: 'failed' });
      } finally {
        waitingBridges.current.delete(key);
      }
    },
    [settleBridge]
  );
  // A bridge still rendering when the page was left: pick up its result.
  useEffect(() => {
    if (!cut.mounted) return;
    for (const extra of extras) {
      if (extra.kind === 'bridge' && extra.status === 'rendering' && extra.promptId) {
        void awaitBridge(extra.key, extra.promptId);
      }
    }
  }, [awaitBridge, cut.mounted, extras]);
  /** Bridge from `fromKey` into the next shot in the film: queue the clip, place it between. */
  const bridge = useCallback(
    async (fromKey: string) => {
      const edits = stateRef.current.options.shotEdits;
      const ordered = orderedCutShots(shots, edits).filter(
        shot =>
          !(
            shot.key.startsWith('x:') &&
            stateRef.current.extras.some(extra => extra.key === shot.key && extra.kind === 'bridge')
          )
      );
      const from = ordered.find(shot => shot.key === fromKey);
      const to = nextIncludedShot(
        ordered,
        fromKey,
        shot => edits?.shots?.[shot.key]?.include !== false
      );
      if (!from?.url || !to?.url) {
        setError('A bridge needs a shot after this one in the film.');
        return;
      }
      setError(null);
      setBridgeBusy(fromKey);
      setStatus(`Preparing a bridge from ${from.title} into ${to.title}…`);
      try {
        const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
        const frame = async (url: string, edge: 'first' | 'last') => {
          const response = await fetch('/api/cut/bridge-frame', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url, edge, comfyUrl }),
          });
          const data = (await response.json().catch(() => ({}))) as {
            filename?: string;
            frame?: number;
            fps?: number;
            error?: string;
          };
          if (!response.ok || !data.filename) {
            throw new Error(data.error || 'Could not read that shot for the bridge.');
          }
          return data;
        };
        const [startFrame, endFrame] = await Promise.all([
          frame(from.url, 'last'),
          frame(to.url, 'first'),
        ]);
        const start = startFrame.filename!;
        const end = endFrame.filename!;
        // The frame of `from` it starts on (the sharpest of its last), by index: Cut ends `from`
        // on it (film/join-frame.ts).
        const fromJoin =
          from.kind === 'clip' ? normalizeJoinFrame(startFrame.frame, startFrame.fps) : undefined;
        const nodeTypes = await fetchComfyObjectInfoNodeTypesCached().catch(() => null);
        const engine = cutBridgeEngine(nodeTypes, H3_REQUIRED_NODE);
        const promptId = await actions.sendComfyUi(CUT_BRIDGE_PROMPT, undefined, undefined, {
          queueTool: 'video',
          queueModel: engine,
          inputImageFilename: start,
          derivedKind: 'i2v',
          clipMode: 'i2v',
          qualityProfile: 'final',
          queueParamsBase: {
            videoFrames: CUT_BRIDGE_FRAMES,
            videoFps: 16,
            videoEndImageFilename: end,
          },
        });
        const id = typeof promptId === 'string' ? promptId.trim() : '';
        if (!id) throw new Error('ComfyUI did not take the bridge.');
        // One bridge per join: a new one replaces the old.
        const old = new Set(
          stateRef.current.extras.flatMap(extra =>
            extra.kind === 'bridge' && extra.from === from.key && extra.to === to.key
              ? [extra.key]
              : []
          )
        );
        const key = newKey();
        const placed = placeCutBridge({
          order: orderNow().filter(entry => !old.has(entry)),
          shots: edits?.shots,
          fromKey: from.key,
          toKey: to.key,
          bridgeKey: key,
        });
        commitEdit(
          {
            extras: [
              ...stateRef.current.extras.filter(extra => !old.has(extra.key)),
              {
                key,
                kind: 'bridge',
                from: from.key,
                to: to.key,
                status: 'rendering',
                promptId: id,
                engine,
                ...(fromJoin ? { fromFrame: fromJoin.frame, fromFps: fromJoin.fps } : {}),
                ...(edits?.shots?.[to.key]?.transition
                  ? { toWas: edits.shots[to.key]!.transition }
                  : {}),
              },
            ],
            options: {
              ...stateRef.current.options,
              shotEdits: {
                ...edits,
                order: placed.order,
                // Its generated sound would talk over the film: muted (the volume control
                // brings it back).
                shots: { ...placed.shots, [key]: { ...placed.shots[key], volume: 0 } },
              },
            },
          },
          true
        );
        setStatus(
          `Rendering a bridge from ${from.title} into ${to.title} on ${
            engine === 'minimax-h3' ? 'MiniMax-H3' : 'LTX-2.5'
          } — it joins the film when it’s ready (a few minutes).`
        );
        void awaitBridge(key, id);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not make the bridge.');
        setStatus(null);
      } finally {
        setBridgeBusy(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [actions.sendComfyUi, awaitBridge, commitEdit, shots]
  );
  // Generated shots (cut-generate.ts): a missing shot or B-roll from words — a picture in the
  // cut's shape, animated when a clip was asked for. Renders in the background like a bridge.
  const [generateBusy, setGenerateBusy] = useState(false);
  const waitingGenerated = useRef(new Set<string>());
  /** A generated shot's progress, written without an undo step (the render is not an edit). */
  const patchGenerated = useCallback(
    (key: string, patch: Partial<Extract<CutExtra, { kind: 'generated' }>>) => {
      const nextExtras = stateRef.current.extras.map(extra =>
        extra.key === key && extra.kind === 'generated' ? { ...extra, ...patch } : extra
      );
      stateRef.current = { ...stateRef.current, extras: nextExtras };
      updateCut({ extras: nextExtras });
    },
    [updateCut]
  );
  // A shot with the Cast (Phantom, video/phantom.ts): offered when this ComfyUI has it.
  const [phantomReady, setPhantomReady] = useState(false);
  useEffect(() => {
    let live = true;
    const comfyUrl = loadComfyUiSettings().apiUrl?.trim();
    void fetch(
      `/api/cut/phantom?ready=1${comfyUrl ? `&comfyUrl=${encodeURIComponent(comfyUrl)}` : ''}`,
      { credentials: 'same-origin' }
    )
      .then(response => (response.ok ? response.json() : null))
      .then((ready: { available?: boolean } | null) => {
        if (live) setPhantomReady(ready?.available === true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  /** The film's Cast and her pictures for a shot with her (the Day's lead, else the Scenes'). */
  const phantomCastFor = (): { name: string; references: string[]; look?: string } | null => {
    const cast =
      getCharacter(
        day.toolSettings.stillsCharacterId?.trim() || shared.activeCharacterId?.trim() || ''
      ) ?? getCharacter(sceneCastId);
    if (!cast) return null;
    const { face, body, look } = castVideoReferences(cast);
    const references = [face, body].filter((url): url is string => Boolean(url));
    if (!references.length) return null;
    return { name: cast.name || 'the Cast', references, ...(look ? { look } : {}) };
  };
  /** Follow a Phantom shot on ComfyUI until it is ready (or failed). */
  const awaitPhantom = useCallback(
    async (key: string, promptId: string) => {
      if (waitingGenerated.current.has(key)) return;
      waitingGenerated.current.add(key);
      const comfyUrl = loadComfyUiSettings().apiUrl?.trim();
      const query = new URLSearchParams({ promptId, ...(comfyUrl ? { comfyUrl } : {}) });
      try {
        const deadline = Date.now() + 30 * 60_000;
        while (Date.now() < deadline) {
          const response = await fetch(`/api/cut/phantom?${query.toString()}`, {
            credentials: 'same-origin',
          }).catch(() => null);
          const state = (await response?.json().catch(() => null)) as {
            status?: string;
            url?: string;
          } | null;
          if (state?.status === 'ready' && state.url) {
            patchGenerated(key, { status: 'ready', url: state.url });
            return;
          }
          if (state?.status === 'failed') {
            patchGenerated(key, { status: 'failed' });
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 5_000));
        }
        patchGenerated(key, { status: 'failed' });
      } finally {
        waitingGenerated.current.delete(key);
      }
    },
    [patchGenerated]
  );
  /** Animate a generated picture (image to video on the bridge engine); the new prompt id. */
  const queueGeneratedClip = useCallback(
    async (prompt: string, stillUrl: string) => {
      const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
      const response = await fetch('/api/cut/bridge-frame', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: stillUrl, edge: 'first', comfyUrl }),
      });
      const data = (await response.json().catch(() => ({}))) as { filename?: string };
      if (!response.ok || !data.filename) return null;
      const nodeTypes = await fetchComfyObjectInfoNodeTypesCached().catch(() => null);
      const engine = cutBridgeEngine(nodeTypes, H3_REQUIRED_NODE);
      const promptId = await actions.sendComfyUi(
        cutGenerateClipPrompt(prompt),
        undefined,
        undefined,
        {
          queueTool: 'video',
          queueModel: engine,
          inputImageFilename: data.filename,
          derivedKind: 'i2v',
          clipMode: 'i2v',
          qualityProfile: 'final',
          queueParamsBase: { videoFrames: CUT_GENERATE_CLIP_FRAMES, videoFps: 16 },
        }
      );
      const id = typeof promptId === 'string' ? promptId.trim() : '';
      return id ? { id, engine } : null;
    },
    [actions]
  );
  const awaitGenerated = useCallback(
    async (key: string, promptId: string) => {
      if (waitingGenerated.current.has(key)) return;
      waitingGenerated.current.add(key);
      try {
        const [entry] = await waitForGalleryPromptIds([promptId], {
          timeoutMs: 15 * 60_000,
          pollMs: 4_000,
        });
        const url = entry ? galleryEntryPrimaryViewUrl(entry)?.trim() : '';
        const extra = stateRef.current.extras.find(item => item.key === key);
        if (!extra || extra.kind !== 'generated') return;
        if (!url) {
          patchGenerated(key, { status: 'failed' });
          return;
        }
        if (extra.shotKind === 'clip' && extra.stage !== 'clip') {
          // The picture is in: now its motion.
          const queued = await queueGeneratedClip(extra.prompt, url).catch(() => null);
          if (!queued) {
            patchGenerated(key, { status: 'failed', stillUrl: url });
            return;
          }
          patchGenerated(key, {
            stage: 'clip',
            stillUrl: url,
            promptId: queued.id,
            engine: queued.engine,
          });
          waitingGenerated.current.delete(key);
          void awaitGenerated(key, queued.id);
          return;
        }
        patchGenerated(key, { status: 'ready', url });
      } finally {
        waitingGenerated.current.delete(key);
      }
    },
    [patchGenerated, queueGeneratedClip]
  );
  // A generated shot still rendering when the page was left: pick up its result.
  useEffect(() => {
    if (!cut.mounted) return;
    for (const extra of extras) {
      if (extra.kind === 'generated' && extra.status === 'rendering' && extra.promptId) {
        void (extra.engine === 'phantom' ? awaitPhantom : awaitGenerated)(
          extra.key,
          extra.promptId
        );
      }
    }
  }, [awaitGenerated, awaitPhantom, cut.mounted, extras]);
  /** Generate a shot from words, placed after `afterKey` (the end of the film when null). */
  const generateShot = useCallback(
    async (input: {
      prompt: string;
      shotKind: 'still' | 'clip';
      afterKey: string | null;
      /** With the film's Cast (Phantom): a clip of her from her pictures. */
      withCast?: boolean;
    }) => {
      const words = input.prompt.trim();
      if (!words) return;
      setError(null);
      setGenerateBusy(true);
      try {
        const castShot = input.withCast ? phantomCastFor() : null;
        if (input.withCast && !castShot)
          throw new Error('The Cast has no pictures to make the shot from.');
        if (castShot) {
          const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
          const response = await fetch('/api/cut/phantom', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({
              words,
              references: castShot.references,
              shape: filmShapeOf(stateRef.current.options),
              castName: castShot.name,
              look: castShot.look,
              comfyUrl,
            }),
          });
          const data = (await response.json().catch(() => ({}))) as {
            promptId?: string;
            error?: string;
          };
          if (!response.ok || !data.promptId) {
            throw new Error(data.error ?? 'ComfyUI did not take the shot.');
          }
          const key = newKey();
          const edits = stateRef.current.options.shotEdits;
          commitEdit(
            {
              extras: [
                ...stateRef.current.extras,
                {
                  key,
                  kind: 'generated',
                  prompt: words,
                  shotKind: 'clip',
                  status: 'rendering',
                  stage: 'clip',
                  promptId: data.promptId,
                  engine: 'phantom',
                },
              ],
              options: {
                ...stateRef.current.options,
                shotEdits: {
                  ...edits,
                  order: orderWith(orderNow(), key, input.afterKey),
                  // Phantom makes no sound worth keeping: muted, like other generated clips.
                  shots: { ...edits?.shots, [key]: { volume: 0 } },
                },
              },
            },
            true
          );
          setStatus(
            `Rendering a shot of ${castShot.name} from her pictures — it joins the film when it’s ready (about two minutes).`
          );
          void awaitPhantom(key, data.promptId);
          return;
        }
        const canvas = cutGenerateCanvas(filmShapeOf(stateRef.current.options));
        const promptId = await actions.sendComfyUi(cutGenerateStillPrompt(words), null, undefined, {
          queueTool: 'image',
          queueModel: cutGenerateModel(shared.model),
          // From words alone there is no picture to size the latent from: the film's frame.
          queueParamsBase: {
            width: String(canvas.width),
            height: String(canvas.height),
            lockLatentSize: 'true',
          },
          explicitNegative: CUT_GENERATE_NEGATIVE,
          identityLock: false,
          queueHints: '',
          qualityProfile: 'final',
        });
        const id = typeof promptId === 'string' ? promptId.trim() : '';
        if (!id) throw new Error('ComfyUI did not take the shot.');
        const key = newKey();
        const edits = stateRef.current.options.shotEdits;
        commitEdit(
          {
            extras: [
              ...stateRef.current.extras,
              {
                key,
                kind: 'generated',
                prompt: words,
                shotKind: input.shotKind,
                status: 'rendering',
                stage: 'still',
                promptId: id,
              },
            ],
            options: {
              ...stateRef.current.options,
              shotEdits: {
                ...edits,
                order: orderWith(orderNow(), key, input.afterKey),
                // A generated clip's own sound would be noise in the film: muted.
                ...(input.shotKind === 'clip'
                  ? { shots: { ...edits?.shots, [key]: { volume: 0 } } }
                  : {}),
              },
            },
          },
          true
        );
        setStatus(
          input.shotKind === 'clip'
            ? 'Rendering the shot, then its motion — it joins the film when it’s ready (a few minutes).'
            : 'Rendering the shot — it joins the film when it’s ready.'
        );
        void awaitGenerated(key, id);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not generate the shot.');
      } finally {
        setGenerateBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [actions.sendComfyUi, awaitGenerated, awaitPhantom, commitEdit, shared.model]
  );
  // Make longer (clip-extend-server.ts): the clip carried on by `bySec`, in the background. The
  // longer copy stands in for the original once it is ready (the original is left out then).
  const [extendBusy, setExtendBusy] = useState<string | null>(null);
  /** The last cut's subtitles (.srt), for a download beside the film. */
  const [lastSubtitles, setLastSubtitles] = useState<{ srt: string; filename: string } | null>(
    null
  );
  /** The last cut's chapters as written into the file (file seconds), for a description. */
  const [lastChapters, setLastChapters] = useState<FilmChapter[] | null>(null);
  const waitingExtends = useRef(new Set<string>());
  const settleExtend = useCallback(
    (key: string, patch: { status: CutGeneratedStatus; url?: string }) => {
      flushCut();
      const stored = loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE);
      const found = stored.extras?.find(extra => extra.key === key && extra.kind === 'extended');
      const outcome = withCutLateRender(stored, key, patch, {
        playableCopy: (settled, list) => playableCutCopy(settled, list),
      });
      if (!outcome) {
        if (patch.status === 'ready' && patch.url) {
          pushSystemTrayMessage({
            text: `A longer copy or new take finished, but it isn’t in the cut that is open. Its clip is ${lateCutClipFileLabel(patch.url)}.`,
            tone: 'warning',
            ttlMs: 0,
            always: true,
          });
        }
        return;
      }
      if (outcome.edit === stored) {
        rereadCut();
        return;
      }
      if (outcome.unplayable && patch.status === 'ready') {
        const label = found && found.kind === 'extended' && found.take ? 'new take' : 'longer copy';
        pushSystemTrayMessage({
          text: `The ${label} is ready, but Cut can’t play it yet. The film stays as it was. Its file is ${lateCutClipFileLabel(patch.url)}.`,
          tone: 'warning',
          ttlMs: 0,
          always: true,
        });
      } else if (outcome.targetGone && patch.status === 'ready' && patch.url) {
        pushSystemTrayMessage({
          text: `A longer copy or take finished after its shot was removed. It stays removed; its clip is ${lateCutClipFileLabel(patch.url)}.`,
          tone: 'warning',
          ttlMs: 0,
          always: true,
        });
      }
      stateRef.current = {
        ...stateRef.current,
        extras: outcome.edit.extras ?? [],
        options: outcome.edit.options ?? stateRef.current.options,
      };
      writeLate({ extras: outcome.edit.extras, options: outcome.edit.options });
    },
    [flushCut, rereadCut, writeLate]
  );
  const awaitExtend = useCallback(
    async (key: string, jobId: string) => {
      if (waitingExtends.current.has(key)) return;
      waitingExtends.current.add(key);
      try {
        const job = await waitForClipExtend(jobId, { pollMs: 5_000 });
        settleExtend(key, job.url ? { status: 'ready', url: job.url } : { status: 'failed' });
      } catch {
        settleExtend(key, { status: 'failed' });
      } finally {
        waitingExtends.current.delete(key);
      }
    },
    [settleExtend]
  );
  const awaitTake = useCallback(
    async (key: string, promptId: string) => {
      if (waitingExtends.current.has(key)) return;
      waitingExtends.current.add(key);
      try {
        const [entry] = await waitForGalleryPromptIds([promptId], {
          timeoutMs: 15 * 60_000,
          pollMs: 4_000,
        });
        const url = entry ? galleryEntryPrimaryViewUrl(entry)?.trim() : '';
        settleExtend(key, url ? { status: 'ready', url } : { status: 'failed' });
      } finally {
        waitingExtends.current.delete(key);
      }
    },
    [settleExtend]
  );
  // An extension or new take still running when the page was left: pick it up (an extension is
  // lost on a server restart).
  useEffect(() => {
    if (!cut.mounted) return;
    for (const extra of extras) {
      if (extra.kind !== 'extended' || extra.status !== 'rendering') continue;
      if (extra.take && extra.promptId) void awaitTake(extra.key, extra.promptId);
      else if (extra.jobId) void awaitExtend(extra.key, extra.jobId);
    }
  }, [awaitExtend, awaitTake, cut.mounted, extras]);
  /** A new take of a shot: its own render again with a new seed; stands in when ready. */
  const [takeBusy, setTakeBusy] = useState<string | null>(null);
  const newTake = useCallback(
    async (key: string) => {
      const shot = shots.find(entry => entry.key === key);
      // A take of a take re-renders the original's render.
      const promptId = shot?.entryId?.trim();
      if (!shot || !promptId) {
        setError('Only a shot rendered here (Short, Story or Generate) can take a new take.');
        return;
      }
      setError(null);
      setTakeBusy(key);
      try {
        const [entry] = await waitForGalleryPromptIds([promptId], {
          timeoutMs: 6_000,
          pollMs: 1_500,
        });
        if (!entry)
          throw new Error('Could not find how this shot was made (it is not in the Gallery).');
        const queued = await requeueComfyJobFromEntry(entry, { newSeed: true });
        if (!queued.ok || !queued.promptId) {
          throw new Error(
            ('error' in queued && queued.error) || 'ComfyUI did not take the new take.'
          );
        }
        const takeKey = newKey();
        const edits = stateRef.current.options.shotEdits;
        commitEdit(
          {
            extras: [
              ...stateRef.current.extras.filter(
                extra =>
                  !(extra.kind === 'extended' && extra.of === key && extra.status !== 'ready')
              ),
              {
                key: takeKey,
                kind: 'extended',
                of: key,
                bySec: 0,
                take: true,
                status: 'rendering',
                promptId: queued.promptId,
              },
            ],
            options: {
              ...stateRef.current.options,
              shotEdits: { ...edits, order: orderWith(orderNow(), takeKey, key) },
            },
          },
          true
        );
        setStatus(
          `Rendering a new take of ${shot.title} — it takes the shot’s place when it’s ready.`
        );
        void awaitTake(takeKey, queued.promptId);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not start a new take.');
      } finally {
        setTakeBusy(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [awaitTake, commitEdit, shots]
  );
  /** Make a clip `bySec` seconds longer (it carries on in the same shot). */
  const extendClip = useCallback(
    async (key: string, bySec: number) => {
      const shot = shots.find(entry => entry.key === key);
      if (!shot?.url || shot.kind !== 'clip') return;
      const asked = { key: '', kind: 'extended', of: key, bySec, status: 'ready' } as const;
      if (!playableCutCopy(asked, stateRef.current.extras)) {
        setError('“Make longer” doesn’t work yet on a shot you added on Cut.');
        return;
      }
      // A longer copy of a longer copy extends the original's longer copy (its own url).
      setError(null);
      setExtendBusy(key);
      try {
        // A Day clip: its own scene and render (WAN clips replay their graph); others carry on
        // on LTX-2.5 from their last frames.
        const still = dayStillsRef.current.find(entry => entry.clipUrl?.trim() === shot.url);
        const slot = still ? slots.find(entry => entry.id === still.slotId) : undefined;
        const job = await startClipExtend(
          {
            clipUrl: shot.url,
            clipPromptId: still ? (still.clipRenderPromptId ?? still.clipPromptId) : undefined,
            scene: slot?.sceneHints?.trim() || still?.beatKey?.trim() || shot.caption || shot.title,
            setting: slot?.location,
            heat: still ? spokenLineHeat(dayMoodFlavor(day.toolSettings)) : 'clean',
            extendBySec: bySec,
            lead:
              getCharacter(
                day.toolSettings.stillsCharacterId?.trim() || shared.activeCharacterId?.trim() || ''
              )?.traits?.sex === 'man'
                ? 'man'
                : 'woman',
          },
          sharedLlmRequestBody(loadSettingsCache().shared)
        );
        const extKey = newKey();
        const edits = stateRef.current.options.shotEdits;
        commitEdit(
          {
            extras: [
              ...stateRef.current.extras.filter(
                extra =>
                  !(extra.kind === 'extended' && extra.of === key && extra.status !== 'ready')
              ),
              { key: extKey, kind: 'extended', of: key, bySec, status: 'rendering', jobId: job.id },
            ],
            options: {
              ...stateRef.current.options,
              shotEdits: { ...edits, order: orderWith(orderNow(), extKey, key) },
            },
          },
          true
        );
        setStatus(
          `Making ${shot.title} ${bySec} s longer — it takes the clip’s place when it’s ready (a few minutes).`
        );
        void awaitExtend(extKey, job.id);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not make the clip longer.');
      } finally {
        setExtendBusy(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [awaitExtend, commitEdit, day.toolSettings, shared.activeCharacterId, shots, slots]
  );
  // Versions: the whole edit (sources, added shots, options) under a name.
  const versions = useMemo(() => cut.toolSettings.versions ?? [], [cut.toolSettings.versions]);
  /** Every shot of the edit pinned to what it plays now (a version saved, the film rendered). */
  const pinEveryShot = useCallback(() => {
    const before = stateRef.current.options;
    const shotEdits = pinAllCutShots(before.shotEdits, shotsRef.current);
    if (shotEdits === before.shotEdits) return before;
    const options = { ...before, shotEdits };
    commitEdit({ options }, true, false);
    return options;
  }, [commitEdit]);
  const saveVersion = useCallback(
    (name: string) => {
      const options = pinEveryShot();
      updateCut(
        saveCutVersionsPatch(cut.toolSettings, [
          {
            id: `v${Date.now().toString(36)}`,
            name: name || `Version ${(cut.toolSettings.versions?.length ?? 0) + 1}`,
            savedAt: Date.now(),
            sources: cut.toolSettings.sources,
            // A cut from before keeps none: reopened, it plays as before.
            scripts: legacy ? undefined : choice.scripts,
            loose: legacy ? undefined : choice.loose,
            extras: stateRef.current.extras,
            options,
          },
        ])
      );
    },
    [choice, cut.toolSettings, legacy, pinEveryShot, updateCut]
  );
  /**
   * Make a reel (cut-reel.ts): the full edit saved as "Full cut", then the edit turned into a
   * vertical 15 / 30 / 60 s reel (faces followed, hard cuts, subtitles, on the beat with music),
   * saved as "Reel · N s". `durations` are the clips' lengths, by key (from the monitor).
   */
  const makeReel = useCallback(
    /**
     * `trailer` (Part 18 R6): the same pick of shots across the film, as a trailer — the film's
     * own shape, the title card, soft crossfades, and a closing card ("Coming soon", or the
     * credits you wrote).
     */
    (
      seconds: ReelLength,
      durations: ReadonlyMap<string, number>,
      kind: 'reel' | 'trailer' = 'reel'
    ) => {
      // Both versions it saves keep the media they were made with.
      pinEveryShot();
      const before = stateRef.current;
      const edits = before.options.shotEdits;
      const ordered = orderedCutShots(shots, edits);
      const plan = planReel<NonNullable<NonNullable<typeof edits>['shots']>[string]>({
        targetSec: seconds,
        shots: ordered.map(shot => ({
          key: shot.key,
          kind: shot.kind === 'clip' ? 'clip' : 'still',
          durationSec: durations.get(shot.key) ?? null,
          edit: edits?.shots?.[shot.key],
        })),
      });
      if (plan.keys.length === 0) {
        setError('Every shot is left out — put some back in before making a reel.');
        return;
      }
      const picked = new Set(plan.keys);
      const trailer = kind === 'trailer';
      const options: FilmCutOptionsValue = {
        ...before.options,
        ...(trailer
          ? {
              titles: true,
              crossfadeSec: 0.4,
              credits: before.options.credits?.trim() ? before.options.credits : 'Coming soon',
            }
          : {
              shape: 'vertical' as const,
              vertical: true,
              followFaces: true,
              subtitles: true,
              titles: false,
              crossfadeSec: 0,
            }),
        length: 'shots',
        beatSnap: Boolean(before.options.audioBedUrl.trim()),
        shotEdits: {
          ...edits,
          order: [...plan.keys, ...ordered.map(shot => shot.key).filter(key => !picked.has(key))],
          shots: { ...edits?.shots, ...plan.edits },
        },
      };
      const stamp = Date.now();
      const full = {
        id: `v${stamp.toString(36)}f`,
        name: 'Full cut',
        savedAt: stamp,
        sources: cut.toolSettings.sources,
        scripts: legacy ? undefined : choice.scripts,
        loose: legacy ? undefined : choice.loose,
        extras: before.extras,
        options: before.options,
      };
      const reel = {
        id: `v${stamp.toString(36)}r`,
        name: trailer ? `Trailer · ${seconds} s` : `Reel · ${seconds} s`,
        savedAt: stamp + 1,
        sources: cut.toolSettings.sources,
        scripts: legacy ? undefined : choice.scripts,
        loose: legacy ? undefined : choice.loose,
        extras: before.extras,
        options,
      };
      commitEdit({ options }, true, false);
      updateCut(saveCutVersionsPatch(cut.toolSettings, [full, reel]));
      setStatus(
        `Made a ${seconds} s ${trailer ? 'trailer' : 'reel'} from ${plan.keys.length} shots — the full cut is saved as a version.`
      );
    },
    [choice, commitEdit, cut.toolSettings, legacy, pinEveryShot, shots, updateCut]
  );
  /** Open a version: it becomes the edit (undo goes back to what was there). */
  const openVersion = useCallback(
    (id: string) => {
      const version = cut.toolSettings.versions?.find(entry => entry.id === id);
      if (!version) return;
      commitEdit(
        {
          options: { ...DEFAULT_FILM_CUT_OPTIONS, ...version.options },
          extras: version.extras ?? [],
        },
        true,
        false
      );
      // Its scripts as saved; a version from before kept none: it plays as it did then.
      updateCut({
        sources: version.sources,
        scripts: version.scripts,
        ...(version.scripts ? { loose: version.loose !== false } : {}),
      });
    },
    [commitEdit, cut.toolSettings.versions, updateCut]
  );
  const deleteVersion = useCallback(
    async (id: string) => {
      const version = cut.toolSettings.versions?.find(entry => entry.id === id);
      // A saved version is a whole cut (shots, order, extras) with no undo once it goes.
      if (!(await confirmLoss(cutVersionDeleteQuestion(version)))) {
        return;
      }
      updateCut(deleteCutVersionPatch(cut.toolSettings, id));
    },
    [cut.toolSettings, updateCut]
  );
  /**
   * A pinned shot's source offers another take: use it here (`everywhere`: on this shot's copies
   * too), or keep the one it has. Saved versions keep theirs.
   */
  const takeOffered = useCallback(
    async (key: string, everywhere = false) => {
      const state = pinStates[key];
      if (state?.state !== 'new-take') return;
      const offered = state.offered;
      // A trim stays when it fits the new clip (M4 F2): its length is read first.
      const trimmed = Object.entries(stateRef.current.options.shotEdits?.shots ?? {}).some(
        ([entry, edit]) =>
          cutSourceKeyOf(entry) === cutSourceKeyOf(key) &&
          (edit?.trimStartSec !== undefined || edit?.trimEndSec !== undefined)
      );
      const offeredDurationSec =
        trimmed && offered.kind === 'clip'
          ? await probeMediaDurationSec(offered.url, 'video')
          : null;
      const now = stateRef.current.options;
      const result = takeOfferedCutMedia(now.shotEdits, key, offered, {
        everywhere,
        offeredDurationSec,
      });
      commitEdit({ options: { ...now, shotEdits: result.edits } }, true, false);
      const outcomes = Object.values(result.trims);
      const trimNote = outcomes.includes('reset')
        ? ' — its trim was reset (it was set for the old clip and doesn’t fit this one)'
        : outcomes.includes('clamped')
          ? ' — its trim was kept, its end moved to the new clip’s end'
          : outcomes.includes('kept')
            ? ' — its trim was kept (it fits the new clip)'
            : '';
      setStatus(
        `${offered.title || 'The shot'} uses the new take${
          result.keys.length > 1 ? ` (${result.keys.length} shots)` : ''
        }${trimNote}. Back to the earlier take puts it back.`
      );
    },
    [commitEdit, pinStates]
  );
  // Missing media (M4 F3): every shot's file checked (a byte each, cut-media-check.ts), and the
  // Gallery read once it has fully loaded, so nothing is called removed before it has.
  const [mediaCheck, setMediaCheck] = useState<{
    status: ReadonlyMap<string, MediaUrlStatus>;
    galleryIds: ReadonlySet<string> | null;
    checking: boolean;
  }>({ status: new Map(), galleryIds: null, checking: false });
  const readMediaCheck = useCallback(async (fresh: boolean) => {
    const urls = shotsRef.current.map(shot => shot.url).filter(Boolean);
    const [status] = await Promise.all([
      checkMediaUrls(urls, { fresh }),
      awaitFullGalleryHydration(),
    ]);
    const galleryIds = new Set(
      loadComfyGallery().flatMap(entry => [entry.id, entry.promptId].filter(Boolean) as string[])
    );
    return { status, galleryIds, checking: false };
  }, []);
  const mediaUrlsKey = useMemo(() => shots.map(shot => shot.url).join('\n'), [shots]);
  useEffect(() => {
    let cancelled = false;
    void readMediaCheck(false).then(next => {
      if (!cancelled) setMediaCheck(next);
    });
    return () => {
      cancelled = true;
    };
  }, [mediaUrlsKey, readMediaCheck]);
  const recheckMedia = useCallback(async () => {
    setMediaCheck(previous => ({ ...previous, checking: true }));
    setMediaCheck(await readMediaCheck(true));
  }, [readMediaCheck]);
  const missingMedia = useMemo(
    () =>
      missingCutMedia({
        shots,
        states: pinStates,
        urlStatus: mediaCheck.status,
        ...(mediaCheck.galleryIds
          ? { galleryHas: (id: string) => mediaCheck.galleryIds!.has(id) }
          : {}),
      }),
    [mediaCheck, pinStates, shots]
  );
  /** Other takes of a shot's source to relink to (a Scene's takes), newest first. */
  const relinkTakesFor = useCallback(
    (key: string): RelinkMedia[] => {
      const { source, key: id } = splitCutRoomKey(cutSourceKeyOf(key));
      if (source !== 'scenes') return [];
      const scene = savedScenes.find(entry => entry.id === id);
      return (scene?.takes ?? [])
        .filter(take => take.imageUrl || take.clipUrl)
        .map(take => ({
          url: (take.clipUrl || take.imageUrl)!,
          kind: take.clipUrl ? ('clip' as const) : ('still' as const),
          entryId: take.promptId,
          thumbUrl: take.imageUrl,
          title: scene?.name,
        }))
        .reverse();
    },
    [savedScenes]
  );
  /**
   * Point a shot at other media (a Gallery render, another take): undoable, and Back works.
   * `statusText` replaces the usual status line (a take kept from an audition says which).
   */
  const relink = useCallback(
    async (key: string, media: RelinkMedia, statusText?: string): Promise<boolean> => {
      const durationSec =
        media.kind === 'clip' ? await probeMediaDurationSec(media.url, 'video') : null;
      const before = stateRef.current;
      const result = relinkCutShot(
        { edits: before.options.shotEdits, extras: before.extras },
        key,
        media,
        { durationSec, current: shotsRef.current.find(shot => shot.key === key) }
      );
      if (!result.changed) return false;
      commitEdit(
        { options: { ...before.options, shotEdits: result.edits }, extras: result.extras },
        true,
        false
      );
      setStatus(
        statusText ?? 'Relinked — the shot plays the new media. Undo puts the old one back.'
      );
      return true;
    },
    [commitEdit]
  );
  /**
   * The takes to audition on a shot (cut-audition.ts): the one it plays first, then its Scene's
   * other takes and the takes it had before.
   */
  const auditionTakesFor = useCallback(
    (key: string): RelinkMedia[] => {
      const current = shotsRef.current.find(shot => shot.key === key);
      if (!current?.url) return [];
      const { source, key: id } = splitCutRoomKey(cutSourceKeyOf(key));
      const scene = source === 'scenes' ? savedScenes.find(entry => entry.id === id) : undefined;
      const pin = stateRef.current.options.shotEdits?.shots?.[key]?.pin;
      return cutAuditionTakes({
        current,
        ...(scene ? { sceneTakes: scene.takes } : {}),
        ...(pin ? { pin } : {}),
      });
    },
    [savedScenes]
  );
  const relinkFromGallery = useCallback(
    async (key: string, entry: ComfyGalleryEntry) => {
      const url = galleryEntryPrimaryViewUrl(entry);
      if (!url) return;
      const thumbUrl = galleryEntryPrimaryThumbUrl(entry);
      await relink(key, {
        url,
        kind: isGalleryClipEntry({ ...entry, mediaKind: galleryEntryPrimaryMediaKind(entry) })
          ? 'clip'
          : 'still',
        entryId: entry.id,
        ...(thumbUrl ? { thumbUrl } : {}),
      });
    },
    [relink]
  );
  /**
   * A shot's subtitle as set in Cut (M4 F5): text ('' = none) and where in the shot it shows;
   * an empty set goes back to the line or narration.
   */
  const setShotSubtitle = useCallback(
    (
      key: string,
      set: { text?: string; fromSec?: number; toSec?: number; cues?: ShotSubtitleCue[] }
    ) => {
      const now = stateRef.current.options;
      commitEdit({
        options: { ...now, shotEdits: withShotSubtitle(now.shotEdits, key, set) },
      });
    },
    [commitEdit]
  );
  /** An imported .srt's subtitles on their shots, as one step (undoable). */
  const applySrtSubtitles = useCallback(
    (
      matches: ReadonlyArray<{
        key: string;
        text: string;
        fromSec: number;
        toSec: number;
        cues?: ShotSubtitleCue[];
      }>
    ) => {
      const now = stateRef.current.options;
      const shotEdits = matches.reduce(
        (edits, match) =>
          withShotSubtitle(edits, match.key, {
            text: match.text,
            fromSec: match.fromSec,
            toSec: match.toSec,
            // Each of the file's cues kept at its time (M10 T3).
            ...(match.cues?.length ? { cues: match.cues } : {}),
          }),
        now.shotEdits
      );
      commitEdit({ options: { ...now, shotEdits } }, true);
      setStatus(
        `Subtitles from the file are on ${matches.length} shot${matches.length === 1 ? '' : 's'} — Undo takes them back.`
      );
    },
    [commitEdit]
  );
  // Export (M4 F6): the server's encoder and free space for the preflight, the profile, and the
  // finished file read back after each cut.
  const [encodeServer, setEncodeServer] = useState<{
    available: boolean;
    freeBytes: number | null;
  } | null>(null);
  const readEncodeServer = useCallback(async () => {
    try {
      const response = await fetch('/api/film/assemble', { credentials: 'same-origin' });
      if (!response.ok) return null;
      const body = (await response.json()) as { available?: boolean; freeBytes?: number | null };
      return {
        available: body.available === true,
        freeBytes: typeof body.freeBytes === 'number' ? body.freeBytes : null,
      };
    } catch {
      return null;
    }
  }, []);
  useEffect(() => {
    let cancelled = false;
    void readEncodeServer().then(info => {
      if (!cancelled) setEncodeServer(info);
    });
    return () => {
      cancelled = true;
    };
  }, [readEncodeServer]);
  const [lastOutput, setLastOutput] = useState<{
    probe?: FilmOutputProbe;
    options: FilmCutOptionsValue;
    wantsSound: boolean;
  } | null>(null);
  const outputChecks = useMemo(
    () =>
      lastOutput
        ? verifyFilmOutput({
            probe: lastOutput.probe,
            options: lastOutput.options,
            wantsSound: lastOutput.wantsSound,
          })
        : null,
    [lastOutput]
  );
  const applyProfile = useCallback(
    (id: ExportProfileId) => {
      commitEdit({ options: applyExportProfile(stateRef.current.options, id) }, true);
    },
    [commitEdit]
  );
  /** Mute a sound track (M4 F4): silent in the monitor, left out of the encode; undoable. */
  const setTrackMuted = useCallback(
    (track: CutTrack, muted: boolean) => {
      const now = stateRef.current.options;
      commitEdit(
        { options: { ...now, sound: withTrackMuted(now.sound, track, muted) } },
        true,
        false
      );
    },
    [commitEdit]
  );
  /**
   * The effects track (M10 T4): add a placed sound, change one (time, level, mute) or remove it
   * (patch null). Adding and removing are their own steps; a slider's changes merge.
   */
  const setEffect = useCallback(
    (id: string, patch: Partial<CutEffect> | null, step = false) => {
      const now = stateRef.current.options;
      if (patch !== null && !canAddCutEffect(now.sound, id)) {
        setError(
          `This cut already has ${CUT_EFFECTS_MAX} sounds, the limit. Remove one before adding another.`
        );
        return;
      }
      commitEdit({ options: { ...now, sound: withCutEffect(now.sound, id, patch) } }, step, false);
    },
    [commitEdit]
  );
  /** Music by scene's earlier cues taken off (they are made again, not stacked). */
  // Room tone by scene's beds (room-tone.ts), made again: the old ones go.
  const clearRoomTones = useCallback(() => {
    const now = stateRef.current.options;
    const effects = now.sound?.effects ?? [];
    const kept = effects.filter(effect => !effect.id.startsWith(ROOM_TONE_PREFIX));
    if (kept.length === effects.length) return;
    commitEdit({ options: { ...now, sound: { ...now.sound, effects: kept } } }, true, false);
  }, [commitEdit]);
  const clearTempMusicCues = useCallback(() => {
    const now = stateRef.current.options;
    const effects = now.sound?.effects ?? [];
    const kept = effects.filter(effect => !effect.id.startsWith(TEMP_MUSIC_CUE_PREFIX));
    if (kept.length === effects.length) return;
    commitEdit({ options: { ...now, sound: { ...now.sound, effects: kept } } }, true, false);
  }, [commitEdit]);
  /**
   * Package the cut (M4 F7): every shot pinned to what it plays first (as a version is), then
   * the cut, its versions and — full — its media, in one .zip to import elsewhere.
   */
  const [packaging, setPackaging] = useState(false);
  const packageCut = useCallback(
    async (full: boolean, name: string, castName?: string) => {
      setPackaging(true);
      setError(null);
      try {
        const options = pinEveryShot();
        const { buildCutPackage } = await import('@/lib/film/cut-package-client');
        // Cut on one short's Scenes, with its media: the short travels too (format 2) — its
        // script, Scenes and takes, board and Cast — so it opens on another install as it is.
        const scriptId = scenesScript?.id;
        const packed =
          full && scriptId
            ? await (await import('@/lib/film/short-package-client')).packShort(scriptId)
            : null;
        const built = await buildCutPackage({
          ...(packed ? { short: packed.short } : {}),
          cut: {
            ...(cut.toolSettings.sources ? { sources: cut.toolSettings.sources } : {}),
            extras: stateRef.current.extras,
            options,
            ...(cut.toolSettings.versions?.length ? { versions: cut.toolSettings.versions } : {}),
          },
          name,
          ...(castName ? { castName } : {}),
          full,
        });
        const safe = name.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'cut';
        downloadFilmBlob(built.blob, `${safe}.castcut.zip`);
        setStatus(
          [
            full
              ? `Packaged the cut${packed ? ` and its short, “${packed.short.script.name}” (${packed.short.scenes.length} shot${packed.short.scenes.length === 1 ? '' : 's'}, ${packed.short.cast.length} Cast)` : ''} with ${built.packed} media file${built.packed === 1 ? '' : 's'}${
                  built.unreadable.length
                    ? ` — ${built.unreadable.length} couldn’t be read and travel as addresses only`
                    : ''
                }.`
              : `Packaged the cut (light: ${built.media} media address${built.media === 1 ? '' : 'es'}, no files).`,
            packed?.castMissing.length
              ? `${packed.castMissing.length} of its Cast isn’t on this device and stays out.`
              : '',
            packed?.pictureMissing ? 'A Cast picture couldn’t be read.' : '',
          ]
            .filter(Boolean)
            .join(' ')
        );
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not package the cut.');
      } finally {
        setPackaging(false);
      }
    },
    [scenesScript?.id, cut.toolSettings.sources, cut.toolSettings.versions, pinEveryShot]
  );
  /** Import a package as versions of this Cut — the live edit, and yours, are left alone. */
  const importPackage = useCallback(
    async (file: File) => {
      setPackaging(true);
      setError(null);
      try {
        const { importCutPackage } = await import('@/lib/film/cut-package-client');
        const imported = await importCutPackage(file);
        if (!imported.ok) {
          setError(imported.error);
          return;
        }
        const { manifest, kept, reused, stored, inlined, missing } = imported.result;
        let packaged = imported.result.cut;
        const now = Date.now();
        if ((cut.toolSettings.versions?.length ?? 0) >= CUT_VERSIONS_LIMIT) {
          setError(
            `Versions are full (${CUT_VERSIONS_LIMIT}) — delete one to import “${manifest.name}”.`
          );
          return;
        }
        // The short it carries (format 2), added beside what's here first; the cut then points
        // at its Scenes by the ids they have here.
        let restored: import('@/lib/film/short-package-client').ShortRestore | null = null;
        if (imported.result.short) {
          const { restoreShortPackage } = await import('@/lib/film/short-package-client');
          const { remapPackageIds } = await import('@/lib/film/short-package');
          restored = await restoreShortPackage(imported.result.short);
          packaged = remapPackageIds(packaged, restored.ids);
        }
        const main = packageAsVersion(manifest, packaged, now);
        // Saving keeps 12 versions: an import never pushes yours out.
        const yours = cut.toolSettings.versions?.length ?? 0;
        const theirs = packageVersions(manifest, packaged.versions, now);
        const added = theirs.slice(0, CUT_VERSIONS_LIMIT - yours - 1);
        // Its short's Scenes on Cut when its lead is the Cast here; else the status says whose.
        // With no Cast picked here (a restore on a new machine: V5 walkthrough, 2026-12-16), its
        // lead becomes the Cast — Cut has no Cast menu, and "pick … as the Cast" led nowhere.
        const leadRecord =
          restored && !sceneCastId && restored.leadId ? getCharacter(restored.leadId) : null;
        if (leadRecord) {
          notePersonPickedCast();
          updateShared(applyCharacterRecord(leadRecord));
        }
        // The cut plays the short only when the cut here is empty: one already made here stays as
        // it was, byte for byte (the reviewer, 2026-12-16) — the short is then under Versions.
        const takeCut = Boolean(leadRecord) && cutIsEmpty(cut.toolSettings);
        const showShort =
          restored && (restored.leadId === sceneCastId || (Boolean(leadRecord) && takeCut));
        // As setScenesScript: added scenes from before entries said which cut keep the old one.
        const tagged = showShort
          ? cutAddedScenesTagged(scenesAddedAll, scenesScriptId || undefined)
          : scenesAddedAll;
        updateCut({
          ...saveCutVersionsPatch(cut.toolSettings, [...added].reverse().concat(main)),
          ...(showShort ? { scenesScriptId: restored!.scriptId } : {}),
          // Its lead just picked: the cut plays the short alone, as setScenesScript picks one
          // (else it said it plays "as it did before this release").
          ...(takeCut ? { scripts: [restored!.scriptId], loose: false } : {}),
          ...(JSON.stringify(tagged) !== JSON.stringify(scenesAddedAll)
            ? { scenesAdded: tagged }
            : {}),
        });
        setStatus(
          [
            restored
              ? `Imported the short “${restored.scriptName}” (${restored.scenes} shot${restored.scenes === 1 ? '' : 's'}${
                  restored.castAdded.length ? `; Cast added: ${restored.castAdded.join(', ')}` : ''
                })${leadRecord ? ` — ${leadRecord.name} is the Cast here now` : showShort ? '' : ` — pick ${restored.leadName || 'its lead'} as the Cast to see it`}, and its cut as a version — open it under Versions.`
              : `Imported “${manifest.name}” as a version${added.length ? ` (with ${added.length} of its own)` : ''} — open it under Versions.`,
            restored?.takesNotStored
              ? `${restored.takesNotStored} take${restored.takesNotStored === 1 ? '' : 's'} couldn’t be stored on this server (no data folder: set PROMPT_DATA_DIR) — the shots come without ${restored.takesNotStored === 1 ? 'it' : 'them'}; the imported version plays them.`
              : '',
            restored?.board === 'parked'
              ? `Its Short board is ${restored.leadName || 'its lead'}’s: it opens when ${restored.leadName || 'the lead'} is picked on Short.`
              : restored?.board === 'live'
                ? 'Its Short board is on Short.'
                : restored?.board === 'kept-yours'
                  ? `${restored.leadName || 'Its lead'} has a Short board here already — kept; the short is on Script, Shot and Cut.`
                  : '',
            restored?.pictureErrors.length
              ? `Cast pictures not set up: ${restored.pictureErrors.join('; ')}`
              : '',
            [
              stored ? `${stored} file${stored === 1 ? '' : 's'} stored here` : '',
              reused ? `${reused} already here` : '',
              inlined ? `${inlined} kept in the cut itself (no file storage on this server)` : '',
              kept ? `${kept} found at ${kept === 1 ? 'its' : 'their'} address` : '',
            ]
              .filter(Boolean)
              .join(', '),
            missing.length
              ? `${missing.length} not found — Missing media lists them when you open it`
              : '',
            theirs.length > added.length
              ? `${theirs.length - added.length} of its versions left out (${CUT_VERSIONS_LIMIT} at most)`
              : '',
          ]
            .filter(Boolean)
            .join(' · ')
        );
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not import the package.');
      } finally {
        setPackaging(false);
      }
    },
    [cut.toolSettings, scenesAddedAll, scenesScriptId, sceneCastId, updateCut, updateShared]
  );
  /** "Back to the earlier take": the take and trim the shot had before Use it here. */
  const backToEarlierTake = useCallback(
    (key: string) => {
      const now = stateRef.current.options;
      const shotEdits = backToEarlierCutTake(now.shotEdits, key);
      if (shotEdits === now.shotEdits) return;
      commitEdit({ options: { ...now, shotEdits } }, true, false);
      setStatus('Back to the earlier take, with the trim it had.');
    },
    [commitEdit]
  );
  const keepPinned = useCallback(
    (key: string) => {
      const state = pinStates[key];
      if (state?.state !== 'new-take') return;
      const now = stateRef.current.options;
      commitEdit(
        {
          options: {
            ...now,
            shotEdits: declineOfferedCutMedia(now.shotEdits, key, state.offered.url),
          },
        },
        true,
        false
      );
    },
    [commitEdit, pinStates]
  );
  /** Pin a shot to what it plays now, or let it follow its source again. */
  const togglePin = useCallback(
    (key: string) => {
      const shot = shotsRef.current.find(entry => entry.key === key);
      if (!shot) return;
      const now = stateRef.current.options;
      commitEdit(
        { options: { ...now, shotEdits: toggleCutShotPin(now.shotEdits, shot) } },
        true,
        false
      );
    },
    [commitEdit]
  );
  const isAdded = useCallback((key: string) => extras.some(extra => extra.key === key), [extras]);

  /**
   * Arriving from Short / Story (`?from=`): that source alone, when it has shots. Short with a
   * short plays as its script (Scene brief item 4): that script alone.
   */
  const pickOnly = useCallback(
    (source: CutSource) => {
      if (source === 'day' && shortScriptId) {
        updateCut({ sources: ['scenes'], scripts: [shortScriptId], loose: false });
        return;
      }
      if (bySource[source].length > 0) updateCut({ sources: [source] });
    },
    [bySource, shortScriptId, updateCut]
  );
  // A script's animatic, picked from its storyboard (M9 T4): the script alone — its made shots
  // and its unfinished ones' cards, before its shots have loaded too.
  const pickAnimatic = useCallback(
    (scriptId?: string) =>
      updateCut({
        sources: ['scenes'],
        ...(scriptId ? { scriptId, scripts: [scriptId], loose: false } : {}),
      }),
    [updateCut]
  );
  /** A script in or out of the cut: in, it plays after the ones there (in the order added). */
  const toggleScript = useCallback(
    (scriptId: string) => {
      const now = choice.scripts;
      const scripts = now.includes(scriptId)
        ? now.filter(id => id !== scriptId)
        : [...now, scriptId];
      updateCut({
        scripts,
        loose: choice.loose,
        ...(sources.includes('scenes') ? {} : { sources: [...sources, 'scenes' as CutSource] }),
      });
    },
    [choice.loose, choice.scripts, sources, updateCut]
  );
  /** The shots made on Shot with no script, in or out (after the scripts). */
  const toggleLoose = useCallback(
    () => updateCut({ scripts: choice.scripts, loose: !choice.loose }),
    [choice.loose, choice.scripts, updateCut]
  );
  const toggleSource = useCallback(
    (source: CutSource) => {
      // At least one source; the animatic alone (cut-room.ts toggledCutSources).
      const next = toggledCutSources(sources, source);
      if (next !== sources) updateCut({ sources: next });
    },
    [sources, updateCut]
  );

  // Whose film: the Day's lead when the Day is in it, else the Story's Cast.
  const dayCast = getCharacter(
    day.toolSettings.stillsCharacterId?.trim() || shared.activeCharacterId?.trim() || ''
  );
  const storyName = storyFilmName(story.toolSettings);
  // Scenes are the active Cast's.
  const sceneCast = getCharacter(sceneCastId);

  /** Day narration recorded so far over the Day shots (the preview plays those). */
  const previewShots = useMemo(() => {
    const narrated = applyDayNarration(unprefixed(bySource.day), slots, dayStills).shots;
    const byKey = new Map(narrated.map(shot => [cutRoomKey('day', shot.key), shot]));
    return shots.map(shot => {
      const done = byKey.get(shot.key);
      if (!done) return shot;
      // The voice-over is the slot's; the media is the shot's own (a pinned shot plays its pin).
      const { thumbUrl: _thumb, entryId: _entry, ...narration } = done;
      return {
        ...narration,
        key: shot.key,
        url: shot.url,
        kind: shot.kind,
        ...(shot.thumbUrl ? { thumbUrl: shot.thumbUrl } : {}),
        ...(shot.entryId ? { entryId: shot.entryId } : {}),
      };
    });
  }, [bySource.day, dayStills, shots, slots]);
  const missingDayNarration = useMemo(
    () =>
      sources.includes('day')
        ? applyDayNarration(unprefixed(bySource.day), slots, dayStills).missing
        : [],
    [bySource.day, dayStills, slots, sources]
  );

  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guideHref, setGuideHref] = useState<string | null>(null);
  const [assembling, setAssembling] = useState(false);
  const [checking, setChecking] = useState(false);
  const [problems, setProblems] = useState<CutShotProblem[] | null>(null);
  /** The last delivery check's clip lengths and sound tracks (the Leave out note's join plan). */
  const clipFactsRef = useRef<ReadonlyMap<string, ClipFileFacts>>(new Map());
  const [lastFilmEntryId, setLastFilmEntryId] = useState<string | undefined>(undefined);
  /** The last cut, for what comes next (watch it, tomorrow's Day, a Story). */
  const [cutDone, setCutDone] = useState<{
    castId?: string;
    withDay: boolean;
    withStory: boolean;
    persisted: boolean;
  } | null>(null);
  const storyNarrationCache = useRef(new Map<string, string>());
  // Lines read before — this cut, or a cut before it (read-lines.ts): reused, not read again.
  // Kept on the server first, then in this browser (stage 1, narration lines); the same key is
  // the same read in both, so a film cut again plays the same lines.
  const readLinesBefore = (keys: readonly string[]) =>
    readLinesKept(storyNarrationCache.current, keys);
  const readLineBefore = async (key: string): Promise<string | undefined> =>
    (await readLinesKept(storyNarrationCache.current, [key]))[key];
  const keepReadLine = (key: string, url: string) =>
    keepReadLineEverywhere(storyNarrationCache.current, key, url);
  const wideCache = useRef(new Map<string, string>());

  const { updateToolSettings: updateDay } = day;
  const keepOnOwnShort = useKeepOnOwnShort({
    castId: shared.activeCharacterId,
    mark: day.toolSettings.stillsCharacterId,
    slots,
    stillsRef: dayStillsRef,
    update: updateDay,
  });
  /**
   * Reads the Short's narration lines not read yet, each kept on that Short. Gives its stills with
   * them, the moments whose line couldn't be read, and those whose line isn't on the Short.
   */
  const readDayNarration = useCallback(
    async (stills: DaySlotStill[]) => {
      const unread: string[] = [];
      const notKept: NarrationNotKept[] = [];
      const lines = applyDayNarration(unprefixed(bySource.day), slots, stills).missing;
      for (const { slotId, label, line } of lines) {
        setStatus(`Recording the narration for ${label}…`);
        const url = await renderNarrationLine({
          line,
          speaker: dayPartnerNoun(dayCast ?? {}) === 'man' ? 'man' : 'woman',
          voiceSample: castVoiceOf(dayCast?.id)?.sample,
        }).catch(error => {
          if (!isNarrationStopped(error)) unread.push(label);
          return undefined;
        });
        if (!url) continue;
        const read = { narrationUrl: url, narrationFor: line };
        stills = upsertDaySlotStill(stills, { ...read, slotId: slotId as DaySlotId });
        const why = keepOnOwnShort(slotId as DaySlotId, (_, slot) =>
          slot.narration?.trim() === line ? read : null
        );
        if (why) notKept.push({ label, why });
      }
      setStatus(null);
      return { stills, unread, notKept };
    },
    [bySource.day, dayCast, keepOnOwnShort, slots]
  );
  const recordDayNarration = useCallback(async () => {
    const { unread, notKept } = await readDayNarration(dayStillsRef.current);
    sayUnreadNarration(unread, false);
    sayNarrationNotKept(shared.activeCharacterId, notKept, false);
  }, [readDayNarration, shared.activeCharacterId]);

  /**
   * What each shot says happens, in words — its Day slot's beat and place, its Story scene, its
   * Scene's beat — for foley suggestions (foley.ts). A copy reads its original's words.
   */
  const shotBeatText = useMemo(() => {
    const beatByKey = new Map(beats.map(beat => [`${beat.id}@${beat.at}`, beat]));
    const out: Record<string, string> = {};
    for (const shot of previewShots) {
      const { source, key } = splitCutRoomKey(shot.key.replace(/~\d+$/, ''));
      const base = key.split('#')[0]!;
      let text = '';
      if (source === 'day') {
        const slot = slots.find(entry => entry.id === base);
        text = [slot?.sceneHints, slot?.location].filter(Boolean).join(' · ');
      } else if (source === 'story') {
        const beat = beatByKey.get(base);
        text = [beat?.title, beat?.blurb].filter(Boolean).join(' · ');
      } else if (source === 'scenes') {
        const scene = savedScenes.find(entry => entry.id === base);
        text = [scene?.slot.sceneHints, scene?.slot.location].filter(Boolean).join(' · ');
      }
      out[shot.key] = text || shot.caption || shot.title;
    }
    return out;
  }, [beats, previewShots, savedScenes, slots]);
  /** The shots Cut film reads a voice-over over, as it picks them (recorded yet or not). */
  const narratedKeys = useMemo(() => {
    const beatByKey = new Map(beats.map(beat => [`${beat.id}@${beat.at}`, beat]));
    const read = new Set(
      options.readLines === true ? spokenLinesOf(previewShots).map(({ shot }) => shot.key) : []
    );
    const keys = previewShots.filter(shot => {
      const { source, key } = splitCutRoomKey(shot.key.replace(/~\d+$/, ''));
      const beat = source === 'day' ? undefined : beatByKey.get(key);
      const slot = source === 'day' ? slots.find(entry => entry.id === key) : undefined;
      return (
        Boolean(slot?.narration?.trim()) ||
        Boolean(beat && storyVoiceOver(beat, options.narrate === true)) ||
        read.has(shot.key) ||
        (options.audioDescription === true &&
          Boolean(describedLineOf(shot, shotBeatText[shot.key])))
      );
    });
    return new Set(keys.map(shot => shot.key.replace(/~\d+$/, '')));
  }, [
    beats,
    options.audioDescription,
    options.narrate,
    options.readLines,
    previewShots,
    shotBeatText,
    slots,
  ]);

  const renders = useCutRenders();
  const refreshRenders = renders.refresh;
  // Whose pictures the cut's Short shots show, when the open Short isn't theirs (#852). Every
  // Cast's Shorts are looked at: the cut plays whichever is on the board.
  const [seasons, setSeasons] = useState(() => loadPlaySeriesStore().series);
  useEffect(() => {
    const read = () => setSeasons(loadPlaySeriesStore().series);
    read();
    window.addEventListener(PLAY_SERIES_UPDATED_EVENT, read);
    return () => window.removeEventListener(PLAY_SERIES_UPDATED_EVENT, read);
  }, []);
  /** The open Short's script, when the cut doesn't play it. */
  const shortNotInCut =
    shortScriptId && !choice.scripts.includes(shortScriptId) ? shortScriptId : undefined;
  const dayCastId =
    day.toolSettings.stillsCharacterId?.trim() || shared.activeCharacterId?.trim() || '';
  const shortCheck = useMemo(() => {
    const { setAsideDay, parkedDays, shortLink } = day.toolSettings;
    const stored = cut.toolSettings.sources;
    const others: OtherShort[] = [
      ...seasons.flatMap(season =>
        season.episodes.flatMap((episode, index) =>
          episode.day
            ? [
                {
                  ...episode.day,
                  castId: season.characterId,
                  name: `${season.title}, episode ${index + 1}`,
                  way: episodeWay({
                    day: board,
                    castId: season.characterId,
                    activeCastId: shared.activeCharacterId?.trim() ?? '',
                    snapshot: episode.day,
                    name: `${season.title}, episode ${index + 1}`,
                  }),
                },
              ]
            : []
        )
      ),
      ...(setAsideDay
        ? [
            {
              ...setAsideDay,
              name: 'the Short kept aside',
              // Short offers it back to its own Cast.
              ...(setAsideDay.castId === shared.activeCharacterId?.trim()
                ? { way: { label: 'Go to Short', href: '/day' } }
                : {}),
            },
          ]
        : []),
      ...Object.entries(parkedDays ?? {}).map(([castId, parked]) => ({
        ...parked,
        castId,
        name: `${getCharacter(castId)?.name?.trim() || 'another Cast'}’s Short`,
      })),
    ].map(other => {
      // One linked to a short is stored slim: its words are its Shots'.
      const whole = shortBoardOf(other, savedScenes);
      return { ...whole, slots: normalizeDaySlots(whole.slots) };
    });
    const inCut = new Set(shots.map(shot => shot.key));
    return cutShortCheck({
      edits: cut.toolSettings.options?.shotEdits?.shots,
      playing: key => {
        const now = aliasedCutKey(key, keyAliases);
        return inCut.has(now) ? options.shotEdits?.shots?.[now]?.pin : null;
      },
      open: {
        castId: dayCastId,
        cast: getCharacter(dayCastId)?.name?.trim(),
        slots,
        stills: dayStills,
        shortLink,
      },
      others,
      scenes: savedScenes,
      shortPicked: !stored?.length || stored.includes('day'),
      plays: applyCutShotEdits(shots, options.shotEdits).length > 0,
      canUseOpen: Boolean(shortNotInCut) && dayStills.some(still => still.imageUrl),
    });
  }, [
    board,
    cut.toolSettings.options,
    cut.toolSettings.sources,
    day.toolSettings,
    dayCastId,
    dayStills,
    keyAliases,
    options.shotEdits,
    savedScenes,
    seasons,
    shared.activeCharacterId,
    shortNotInCut,
    shots,
    slots,
  ]);
  /** "Use the open Short's pictures": one step, on this cut only (saved versions keep theirs). */
  const useOpenShort = useCallback(async () => {
    const today = (stored: string) => aliasedCutKey(stored, keyAliases);
    const { notOpen = [], cantPlay = [], nothingPlays } = shortCheck;
    const use = await Promise.all(
      notOpen.flatMap(stored => {
        const key = today(stored);
        const offered = sourceShots.find(shot => shot.key === key);
        if (!offered) return [];
        const { trimStartSec, trimEndSec } = stateRef.current.options.shotEdits?.shots?.[key] ?? {};
        const trimmed = trimStartSec !== undefined || trimEndSec !== undefined;
        return [
          (async () => ({
            key,
            offered,
            // A trim stays when it fits the new clip: its length is read first.
            offeredDurationSec:
              trimmed && offered.kind === 'clip'
                ? await probeMediaDurationSec(offered.url, 'video')
                : null,
          }))(),
        ];
      })
    );
    const now = stateRef.current.options;
    const shotEdits = withOpenShortPictures(now.shotEdits, use, cantPlay.map(today));
    // Nothing plays: the open Short isn't in the cut yet.
    const brought = nothingPlays ? shortNotInCut : undefined;
    commitEdit(
      {
        options: { ...now, shotEdits },
        ...(brought
          ? {
              plays: {
                castScripts: {
                  ...cutSettingsRef.current.castScripts,
                  [sceneCastId]: { scripts: [...choice.scripts, brought], loose: choice.loose },
                },
                sources: sources.includes('scenes')
                  ? cutSettingsRef.current.sources
                  : [...sources, 'scenes' as CutSource],
              },
            }
          : {}),
      },
      true,
      false
    );
    setStatus(
      openShortPicturesNote(brought ? dayStills.filter(still => still.imageUrl).length : use.length)
    );
  }, [
    choice,
    commitEdit,
    dayStills,
    keyAliases,
    sceneCastId,
    shortCheck,
    shortNotInCut,
    sourceShots,
    sources,
  ]);
  /** What the last yes was to: that film isn't asked about again while Cut stays open. */
  const saidYesTo = useRef('');
  /** Asked before every film and editor's project made with another Short's pictures. */
  const askAboutShort = useCallback(
    async (
      into: Parameters<typeof otherShortQuestion>[1],
      film?: KeyedShot[]
    ): Promise<boolean> => {
      const question = otherShortQuestion(shortCheck, into);
      if (!question) return true;
      // The other Short's shots may be left out of this film (the problems dialog).
      const { notOpen } = shortCheck;
      if (film && notOpen?.length) {
        const theirs = new Set(notOpen.map(key => aliasedCutKey(key, keyAliases)));
        if (!film.some(shot => theirs.has(shot.key))) return true;
      }
      const about =
        film && JSON.stringify([question.body, dayCastId, slots, film.map(shot => shot.url)]);
      if (about && about === saidYesTo.current) return true;
      const yes = await confirmAction({ ...question, testId: 'cut-other-short-dialog' });
      if (yes && about) saidYesTo.current = about;
      return yes;
    },
    [dayCastId, keyAliases, shortCheck, slots]
  );
  /** Whether a render takes the animatic cards (cutNow). */
  const cardsRendered = useCallback(
    (over: FilmCutOptionsValue) =>
      over.animaticCards === true || (legacy && sources.includes('script')),
    [legacy, sources]
  );
  const cutNow = useCallback(
    /** `part`: just that part of the film (monitor seconds) — a review copy, not kept. */
    async (
      excludeKeys: string[] = [],
      part?: FilmRange,
      master = false,
      /** The options for this render only (a queued profile); the cut keeps its own. */
      over?: FilmCutOptionsValue,
      /** Line it up in the render queue (on the server) under this name, instead of cutting now. */
      queueAs?: string,
      /**
       * Shots whose file is missing (cut-missing-export.ts): `stillKeys` render their planned
       * frames from their still (black without one); `leftOut` were left out, as chosen — both
       * said in the export notes.
       */
      missing?: {
        stillKeys?: readonly string[];
        leftOut?: MissingShotOutcome[];
        /** How much shorter the film is, new joins counted (leftOutLossSec). */
        leftOutSec?: number;
        /** Shots whose sound couldn't be checked: the loss is "about". */
        leftOutUnsure?: number[];
        /** Lines are read or tightened in this cut: the loss is "about" (missingShotNotes). */
        leftOutLinesChanged?: boolean;
      }
    ) => {
      // Muted tracks (M4 F4) are left out of the encode, and the status says so.
      const { options: cutOptions, left: mutedLeft } = withMutedTracksLeftOut(
        over ?? options,
        shots.filter(shot => shot.kind === 'clip').map(shot => shot.key)
      );
      const edits = cutOptions.shotEdits;
      const pickedAll = applyCutShotEdits(
        shots,
        excludeKeys.length > 0
          ? {
              ...edits,
              shots: {
                ...edits?.shots,
                ...Object.fromEntries(
                  excludeKeys.map(key => [key, { ...edits?.shots?.[key], include: false }])
                ),
              },
            }
          : edits
      );
      // A script's shots not made yet (their animatic cards) stay out of the film unless an
      // animatic is asked for (a cut from before that picked the animatic plays it, as then).
      const picked = cardsRendered(cutOptions)
        ? pickedAll
        : pickedAll.filter(shot => !isUnmadeCard(shot.key));
      if (picked.length === 0) {
        setError(
          shortCheck.nothingPlays
            ? shortCheck.nothingPlays
            : pickedAll.length
              ? 'Every shot in it is a card for a shot not made yet — make them, or turn on Render unmade shots as cards for an animatic.'
              : 'Every shot is left out — put one back in the shot list.'
        );
        return;
      }
      const episode = sources.includes('day') && !part && !master && !over;
      if (!(await askAboutShort(queueAs ? 'queue' : episode ? 'episode' : 'film', picked))) return;
      const missingNotes: string[] = [];
      // Shots whose file is gone, rendered from their still (or black) below.
      const missingSet = new Set(missing?.stillKeys ?? []);
      // The film keeps the media it is rendered with: a re-cut brings the same shots back.
      const inFilm = new Set(picked.map(shot => shot.key));
      const now = stateRef.current.options;
      const pinnedEdits = pinAllCutShots(
        now.shotEdits,
        shotsRef.current.filter(shot => inFilm.has(shot.key))
      );
      // A part (a review copy), a master or a queued render pins nothing: the cut stays as it is.
      // Nor does one with another Short's pictures: the open Short's among them, once kept, would
      // make the cut look like the open Short's, and the next film wouldn't be asked about.
      const mixed = Boolean(shortCheck.otherWords);
      if (!part && !master && !over && !mixed && pinnedEdits !== now.shotEdits) {
        commitEdit({ options: { ...now, shotEdits: pinnedEdits } }, true, false);
      }
      const withDay = sources.includes('day');
      const withStory = sources.includes('story');
      const storyCast = withStory ? resolveStoryFilmCast(story.toolSettings, storyName) : undefined;
      // Whose film: the Day's lead, else the Story's Cast, else the Cast the scenes are of.
      const cast: CharacterRecord | undefined = withDay
        ? dayCast
        : withStory
          ? storyCast
          : sceneCast;
      const name = cast?.name?.trim() || (withDay ? 'day' : withStory ? storyName : 'scenes');
      setAssembling(true);
      setError(null);
      setGuideHref(null);
      const tooManySounds = tooManyHeardEffectsMessage(cutOptions.sound);
      if (tooManySounds) {
        setError(tooManySounds);
        setAssembling(false);
        return false;
      }
      let notKept: NarrationNotKept[] = [];
      try {
        // The stills `shots` was made from: a newer one, or another Cast's Short, can be on the
        // page by now (#1137). The same picture and clip: as stored now, with narration read since.
        let filmStills = dayStills.map(
          still =>
            dayStillsRef.current.find(
              now =>
                now.slotId === still.slotId &&
                now.imageUrl === still.imageUrl &&
                now.clipUrl === still.clipUrl
            ) ?? still
        );
        // Widescreen stills: Day's "widescreen film" setting or the Widen option.
        const widen =
          filmShapeOf(cutOptions) === 'wide' &&
          ((withDay && day.toolSettings.widescreenFilm === true) || cutOptions.widen === true);
        if (widen) {
          for (const [index, shot] of picked.entries()) {
            if (shot.kind !== 'still') continue;
            const { source, key } = splitCutRoomKey(shot.key);
            const dayStill =
              source === 'day' && !key.includes('#')
                ? filmStills.find(entry => entry.slotId === key)
                : undefined;
            let wide: string | undefined =
              dayStill?.wideUrl && dayStill.wideFor === shot.url
                ? dayStill.wideUrl
                : (wideCache.current.get(shot.url) ?? loadWideStills()[shot.url]);
            // Shot 16:9 to begin with (16:9 stills): it is the wide picture — remembered as its own.
            if (!wide && (await stillIsWide(shot.url))) {
              wide = shot.url;
              wideCache.current.set(shot.url, wide);
              if (!dayStill) rememberWideStill(shot.url, wide);
            }
            if (!wide) {
              setStatus(`Widening ${shot.title} to 16:9…`);
              wide =
                (await widenStillForFilm({
                  imageUrl: shot.url,
                  sendComfyUi: actions.sendComfyUi,
                  model: shared.model,
                  characterId: cast?.id,
                }).catch(() => null)) ?? undefined;
              if (wide) {
                wideCache.current.set(shot.url, wide);
                // Kept for the next cut (a long episode widens each still once).
                // (Not on a moment with another picture: an older version's, another Short's.)
                const made = { wideUrl: wide, wideFor: shot.url };
                const isIts = (still?: DaySlotStill) =>
                  still?.imageUrl === shot.url || dayStillShownImage(still) === shot.url;
                if (dayStill && isIts(dayStill)) {
                  filmStills = upsertDaySlotStill(filmStills, { ...made, slotId: dayStill.slotId });
                }
                const why =
                  dayStill &&
                  keepOnOwnShort(dayStill.slotId, still => (isIts(still) ? made : null));
                if (!dayStill || (why && why !== 'unreadable')) rememberWideStill(shot.url, wide);
              }
            }
            if (wide) picked[index] = { ...shot, url: wide };
          }
        }
        // Narration: Day slots' voice-over (recorded once, kept on the still); Story scenes'
        // written narration, or every scene's first sentence with Narrate on.
        const read = withDay ? await readDayNarration(filmStills) : null;
        filmStills = read?.stills ?? filmStills;
        notKept = read?.notKept ?? [];
        let unreadNarration = read?.unread ?? [];
        const narrated = applyDayNarration(
          unprefixed(picked.filter(shot => splitCutRoomKey(shot.key).source === 'day')),
          slots,
          filmStills
        );
        const dayNarrated = new Map(
          narrated.shots.map(shot => [cutRoomKey('day', shot.key), shot])
        );
        // (Every moment's line is read: one left out of this film isn't missed in it.)
        unreadNarration = unreadNarration.filter(label =>
          narrated.missing.some(line => line.label === label)
        );
        // The lines this cut still needs read, read by the server (stage 1, narration lines): one
        // at a time, each kept there as it finishes, so a page closed halfway loses none. What it
        // couldn't read — or a server that can't take them — the loops below read here, as before.
        const justRead = new Set<string>();
        const readOnServer = async (
          lines: LineToReadOnServer[],
          doing: string,
          needed = (line: LineToReadOnServer, known: Record<string, string>) => !known[line.key]
        ) => {
          const unique = [...new Map(lines.map(line => [line.key, line])).values()];
          if (!unique.length) return;
          const known = await readLinesBefore(
            unique.flatMap(line => (line.secsKey ? [line.key, line.secsKey] : [line.key]))
          );
          const ask = unique.filter(line => needed(line, known));
          if (!ask.length) return;
          const read = await readLinesOnServer(ask, filmScriptName || name, (done, total) =>
            setStatus(`${doing}: ${done} of ${total} on the server…`)
          );
          for (const [key, value] of Object.entries(read ?? {})) {
            storyNarrationCache.current.set(key, value);
            justRead.add(key);
          }
        };
        const beatByKey = new Map(beats.map(beat => [`${beat.id}@${beat.at}`, beat]));
        const narrateAll = cutOptions.narrate === true;
        const storyMan = getCharacter(storyCast?.id ?? '')?.traits?.sex === 'man';
        const storyLineOf = (shot: (typeof picked)[number]): string => {
          const { source, key } = splitCutRoomKey(shot.key);
          if (source === 'day') return '';
          const beat = beatByKey.get(key);
          return beat ? storyVoiceOver(beat, narrateAll) : '';
        };
        const narrationKeyOf = (line: string) => narrationKeyOfLine(line, storyMan);
        await readOnServer(
          narrationLinesToRead(picked, storyLineOf, storyMan),
          'Recording the narration'
        );
        for (const [index, shot] of picked.entries()) {
          if (splitCutRoomKey(shot.key).source === 'day') {
            const done = dayNarrated.get(shot.key);
            if (done) picked[index] = { ...done, key: shot.key };
            continue;
          }
          const line = storyLineOf(shot);
          if (!line) continue;
          const narrationKey = narrationKeyOf(line);
          let url = await readLineBefore(narrationKey);
          if (!url) {
            setStatus(`Recording the narration for ${shot.title}…`);
            url = await renderNarrationLine({
              line,
              speaker: storyMan ? 'man' : 'woman',
            }).catch(error => {
              if (!isNarrationStopped(error) && !unreadNarration.includes(shot.title))
                unreadNarration.push(shot.title);
              return undefined;
            });
            if (url) keepReadLine(narrationKey, url);
          }
          if (url)
            picked[index] = {
              ...holdForNarration(shot, line),
              narrationUrl: url,
              narrationText: line,
            };
        }
        /** Cast members given a base voice for this cut (the status line says so). */
        const gaveVoices: string[] = [];
        // Lines that came back too short for their words (a voice cut off): named to listen to.
        const cutShortLines: string[] = [];
        // Lines of a name Cut can't read, or read in another voice: said once the film is made.
        let lineReport: CutLineReport | undefined;
        // Read the lines on stills (Part 19): a still's line in its speaker's voice — the lead's
        // own, the other person's by name from the Cast — and the still held for it.
        if (cutOptions.readLines === true) {
          const people = loadCharacters();
          const leadId = cast?.id;
          const speakers: CutSpeakers = {
            lead: leadId ? getCharacter(leadId) : undefined,
            people,
          };
          const speakerOf = (said: StillLine) => cutSpeakerOf(said, speakers);
          lineReport = reportCutLines(picked, people);
          // A Cast member with no voice gets a base voice first — one introduction line on their
          // own seed, kept as their voice like an audition — or every line is someone new.
          const unvoiced = new Map<string, NonNullable<ReturnType<typeof speakerOf>>>();
          for (const { said } of spokenLinesOf(picked)) {
            const who = speakerOf(said);
            if (who && !castVoiceOf(who.id)) unvoiced.set(who.id, who);
          }
          gaveVoices.push(
            ...(await giveBaseVoices([...unvoiced.values()], who =>
              setStatus(`Giving ${who.name} a voice…`)
            ))
          );
          // How each line is said (line-delivery.ts): the script's note above it and the shot's
          // moment, turned by the LLM into a short delivery the voice engine reads it with —
          // without one every line came out flat. Remembered, so cutting again asks nothing.
          const spokenLines = spokenLinesOf(picked);
          const deliveries: Record<string, string> = {};
          const deliveryKey = deliveryKeyOf;
          const { notes, adult } = cutLineNotes(
            spokenLines.map(({ shot, said }) => ({ key: shot.key, text: said.text }))
          );
          const asks: LineDeliveryAsk[] = [];
          const deliveredBefore = await readLinesBefore(
            spokenLines.map(({ shot, said }) => deliveryKey(shot.key, said.text))
          );
          for (const { shot, said } of spokenLines) {
            const known = deliveredBefore[deliveryKey(shot.key, said.text)];
            if (known) {
              deliveries[shot.key] = known;
              continue;
            }
            asks.push(
              lineDeliveryAskOf({
                shot,
                said,
                who: speakerOf(said),
                castName: cast?.name,
                note: notes[shot.key],
              })
            );
          }
          if (asks.length) {
            setStatus(`Directing ${asks.length} line${asks.length === 1 ? '' : 's'}…`);
            const got = await requestLineDeliveries(
              asks,
              sharedLlmRequestBody(loadSettingsCache().shared),
              { adult }
            );
            for (const ask of asks) {
              const delivery = got[ask.id];
              if (!delivery) continue;
              deliveries[ask.id] = delivery;
              keepReadLine(deliveryKey(ask.id, ask.text), delivery);
            }
          }
          const spokenContext: SpokenReadContext = {
            speakerOf,
            voiceOf: id => castVoiceOf(id),
            deliveries,
            castSex: cast?.traits?.sex,
          };
          const spokenReadOf = (shot: (typeof picked)[number]) =>
            spokenReadOfShot(shot, spokenContext);
          // A kept read too short for its words is read again (the server tries another seed);
          // one read for this cut is taken as it came, as a read on the page was.
          const keptReadCut = (text: string, key: string, known: Record<string, string>) =>
            keptReadCutOf(text, key, known, justRead);
          await readOnServer(
            spokenLinesToRead(picked, spokenContext),
            'Reading the lines',
            (line, known) => spokenLineNeeded(line, known, justRead)
          );
          for (const [index, shot] of picked.entries()) {
            const spoken = spokenReadOf(shot);
            if (!spoken) continue;
            const { said, cacheKey, input } = spoken;
            const before = await readLinesBefore([cacheKey, `secs:${cacheKey}`]);
            let url: string | undefined = before[cacheKey];
            let seconds = Number(before[`secs:${cacheKey}`]) || undefined;
            if (url && keptReadCut(said.text, cacheKey, before)) url = undefined;
            if (!url) {
              setStatus(`Reading ${shot.title}’s line…`);
              const read = await renderSpokenLine(input).catch(error => {
                if (!isNarrationStopped(error) && !unreadNarration.includes(shot.title))
                  unreadNarration.push(shot.title);
                return undefined;
              });
              url = read?.url;
              seconds = read?.seconds;
              if (url) keepReadLine(cacheKey, url);
              if (url && seconds) keepReadLine(`secs:${cacheKey}`, String(seconds));
            }
            if (url && lineSoundsCut(said.text, seconds)) cutShortLines.push(shot.title);
            if (url) {
              picked[index] = {
                // Held for the line as read and a short pick-up, as dialogue plays.
                ...holdForSpokenLine(shot, said.text, seconds),
                narrationUrl: url,
                narrationText: said.text,
              };
            }
          }
        }
        // Tightened talking shots: each talking clip from just before its line to just after it —
        // ~5 s clips round a 1–2 s line left the flagship's exchanges standing about (2026-11-16).
        if (cutOptions.tightLines === true) {
          const tightenedKeys = new Set<string>();
          const capOfKey = new Map<string, number>();
          // A missing clip (rendered from its still, below) isn't asked for: its file is gone,
          // and a 'none' kept for its address would stop tightening if the file came back.
          const talking = picked.flatMap((shot, index) =>
            shot.kind === 'clip' && shot.spoken?.trim() && shot.url && !missingSet.has(shot.key)
              ? [
                  {
                    index,
                    key: `${index}`,
                    url: shot.url,
                    entryId: shot.entryId,
                    spoken: shot.spoken.trim(),
                  },
                ]
              : []
          );
          const spanKey = (url: string) => `line-span-v4:${url}`;
          const spansBefore = await readLinesBefore(talking.map(entry => spanKey(entry.url)));
          const unknown = talking.filter(entry => !spansBefore[spanKey(entry.url)]);
          if (unknown.length) {
            setStatus(
              `Finding the lines in ${unknown.length} talking clip${unknown.length === 1 ? '' : 's'}…`
            );
            const spans = await requestSpeechSpans(
              unknown.map(({ key, url, entryId, spoken }) => ({
                key,
                url,
                ...(entryId ? { entryId } : {}),
                spoken,
              }))
            );
            // Only what the server answered is kept (#505): a clip with no answer is cut whole
            // this time and asked again next time.
            const answered = speechSpansToKeep(
              unknown.map(entry => entry.key),
              spans
            );
            for (const entry of unknown) {
              const value = answered[entry.key];
              if (value === undefined) continue;
              keepReadLine(spanKey(entry.url), value);
              spansBefore[spanKey(entry.url)] = value;
            }
          }
          for (const entry of talking) {
            const kept = spansBefore[spanKey(entry.url)];
            const span =
              kept && kept !== 'none'
                ? (JSON.parse(kept) as { startSec: number; endSec: number; resumeSec?: number })
                : null;
            const shot = picked[entry.index]!;
            const trim = tightLineTrim(span, shot);
            if (trim) {
              picked[entry.index] = { ...shot, ...trim };
              tightenedKeys.add(shot.key);
            }
            const cap = lineSpanCap(span);
            if (cap !== undefined) capOfKey.set(shot.key, cap);
          }
          // A scene's last line is given the dip as well, as the preview gives it: rendered
          // without it, the dip's fade took the flagship's "I'm thinking." and "It's the wind."
          // (2026-11-18).
          if (cutOptions.sceneBreaks === true) {
            const roomy = roomForSceneBreaks(
              picked,
              SCENE_BREAK_SEC,
              shot => tightenedKeys.has(shot.key),
              shot => capOfKey.get(shot.key)
            );
            roomy.forEach((shot, index) => {
              picked[index] = shot;
            });
          }
        }
        // The kept voice on talking clips: a MiniMax-H3 clip said its line as the voice engine
        // read it (videoVoiceRead); that reading, fitted to where the clip says it, takes the
        // clip's own voice's place — one voice for each speaker across the film (2026-11-16).
        if (cutOptions.clipVoices === true) {
          const gallery = loadComfyGallery();
          for (const [index, shot] of picked.entries()) {
            const spoken = shot.spoken?.trim();
            if (shot.kind !== 'clip' || shot.narrationUrl || !spoken || !shot.entryId) continue;
            // A missing clip has no file to fit its line to (it renders from its still).
            if (missingSet.has(shot.key)) continue;
            const entry = gallery.find(
              item => item.id === shot.entryId || item.promptId === shot.entryId
            );
            const readFile = entry?.queueParams?.videoVoiceRead?.trim();
            if (!readFile) continue;
            const fitKey = `fit:${shot.url}:${readFile}`;
            let url = await readLineBefore(fitKey);
            if (!url) {
              setStatus(`Fitting ${shot.title}’s line in its kept voice…`);
              url = await fitLineToClip({
                clipUrl: shot.url,
                entryId: entry?.id,
                readFile,
                comfyUrl: entry?.comfyUrl,
              });
              if (url) keepReadLine(fitKey, url);
            }
            if (url)
              picked[index] = { ...shot, narrationUrl: url, narrationText: spoken, volume: 0 };
          }
        }
        // An audio-described version (Part 18 R7): every shot with nothing said gets a short
        // description of what is seen, read in the other voice — so it is never taken for her.
        if (cutOptions.audioDescription === true) {
          const leadMan =
            (withDay ? dayCast : storyCast)?.traits?.sex === 'man' || (!withDay && storyMan);
          const describedOf = (shot: (typeof picked)[number]) =>
            describedLineOf(shot, shotBeatText[shot.key]);
          const describeKeyOf = (line: string) => describeKeyOfLine(line, leadMan);
          await readOnServer(
            describedLinesToRead(picked, key => shotBeatText[key], leadMan),
            'Describing the shots'
          );
          for (const [index, shot] of picked.entries()) {
            const line = describedOf(shot);
            if (!line) continue;
            const describeKey = describeKeyOf(line);
            let url = await readLineBefore(describeKey);
            if (!url) {
              setStatus(`Describing ${shot.title}…`);
              url = await renderNarrationLine({
                line,
                speaker: leadMan ? 'woman' : 'man',
              }).catch(error => {
                if (!isNarrationStopped(error) && !unreadNarration.includes(shot.title))
                  unreadNarration.push(shot.title);
                return undefined;
              });
              if (url) keepReadLine(describeKey, url);
            }
            if (url) {
              picked[index] = {
                ...holdForNarration(shot, line),
                narrationUrl: url,
                narrationText: line,
              };
            }
          }
        }
        // "Previously on": the season's last Day episode, else the Cast's last Story.
        // A part is timed as the monitor shows the cut: no recap in front of it.
        const recap =
          !part && cast && cutOptions.previouslyOn !== false
            ? withDay
              ? previouslyOnShots(loadPlaySeriesStore(), cast.id, name)
              : storyPreviouslyOnShots(loadRoleplayLibrary(), {
                  castId: cast.id,
                  currentSessionId: story.toolSettings.activeSessionId,
                  name,
                })
            : [];
        // A missing shot renders its planned frames from its still (or black), so the shots after
        // it keep their place, their subtitles and their music; the notes say so.
        if (missingSet.size) {
          const listKeys = applyCutShotEdits(shots, cutOptions.shotEdits).map(shot => shot.key);
          // A still that won't load either is black, not a failed film (#504 review).
          const stillFails = await missingStillsThatFail(picked, missingSet, stillLoads);
          const swapped = withMissingShotsAsStills(
            picked,
            missingSet,
            key => listKeys.indexOf(key) + 1,
            stillFails
          );
          picked.splice(0, picked.length, ...swapped.shots);
          missingNotes.push(...missingShotNotes({ stills: swapped.stills, black: swapped.black }));
        }
        if (missing?.leftOut?.length) {
          missingNotes.push(
            ...missingShotNotes({
              leftOut: missing.leftOut,
              leftOutSec: missing.leftOutSec,
              leftOutUnsure: missing.leftOutUnsure,
              leftOutLinesChanged: missing.leftOutLinesChanged,
            })
          );
        }
        setStatus('Checking shots…');
        const assembleInput: Parameters<typeof assembleAndStampFilm>[0] = {
          source: cutRoomRecipeSource(sources),
          shots: recap.length ? [...(recap as KeyedShot[]), ...picked] : picked,
          characterId: cast?.id ?? '',
          characterName: name,
          lookId: cast?.activeLookId ?? shared.activeLookId,
          crossfadeSec: cutOptions.crossfadeSec,
          ...(cutOptions.sceneBreaks ? { sceneBreaks: true } : {}),
          resolution: filmResolutionForCutOptions(cutOptions),
          audioBedUrl: cutOptions.audioBedUrl.trim() || undefined,
          musicLevel: cutOptions.musicLevel,
          voiceLevel: cutOptions.voiceLevel,
          look: cutOptions.look,
          lookStrength: cutOptions.lookStrength,
          matchShots: cutOptions.matchShots !== false,
          followFaces: cutOptions.followFaces !== false,
          smoothMotion: cutOptions.smoothMotion === true,
          sharpen: cutOptions.sharpen === true,
          logo: cutOptions.logoUrl?.trim()
            ? { url: cutOptions.logoUrl.trim(), corner: cutOptions.logoCorner ?? 'br' }
            : undefined,
          sound: cutOptions.sound ?? undefined,
          stillMotion: cutOptions.stillMotion !== false,
          captions: cutOptions.titles === true,
          subtitles: cutOptions.subtitles !== false,
          subtitleStyle: cutOptions.subtitleStyle,
          titleCard:
            cutOptions.titles || cutOptions.openingTitle
              ? {
                  ...(withDay && cast
                    ? nextDayFilmTitleCard(loadPlaySeriesStore(), cast.id, name)
                    : // A script's own title ("The Spare Key"), not the Cast's (2026-11-17).
                      { title: filmScriptName || name, subtitle: 'A Castcut story' }),
                  ...(recap.length ? { afterShots: recap.length } : {}),
                }
              : null,
          length: cutOptions.length,
          beatSnap: cutOptions.beatSnap,
          // Chapter markers (Notes → Your markers), moved past the recap on the server.
          chapters: cutMarkerChapters(cutOptions.markers),
          leadShots: recap.length,
          ...(cutOptions.stems === true ? { stems: true } : {}),
          ...(cutOptions.subtitleTrack === true ? { subtitleTrack: true } : {}),
          // Content Credentials (C2PA, on unless turned off): made with AI, in Castcut, by these.
          ...(cutOptions.contentCredentials !== false
            ? {
                contentCredentials: {
                  engines: filmEngineNames(picked, loadComfyGallery(), model =>
                    COMFY_MODEL_IDS.has(model) ? comfyModelLabel(model as ComfyImageModel) : null
                  ),
                },
              }
            : {}),
          ...(cutOptions.lut ? { lut: cutOptions.lut } : {}),
          // A master is never a review copy.
          ...(cutOptions.reviewBurnIn === true && !master ? { reviewBurnIn: true } : {}),
          // "Match the others to this shot": its place in what is rendered (after a recap).
          ...(cutOptions.matchToKey && picked.some(shot => shot.key === cutOptions.matchToKey)
            ? {
                matchTo:
                  recap.length + picked.findIndex(shot => shot.key === cutOptions.matchToKey),
              }
            : {}),
          ...(normalizeFilmCredits(cutOptions.credits).length
            ? { credits: normalizeFilmCredits(cutOptions.credits) }
            : {}),
          // The profile's loudness target, met in the render (unset = on).
          ...(cutOptions.normalizeLoudness !== false
            ? {
                loudness: {
                  lufs: cutLoudnessTarget(cutOptions).lufs,
                  peakDbtp: cutLoudnessTarget(cutOptions).peakDbtp,
                },
              }
            : {}),
          ...(part ? { range: part } : {}),
          ...(master ? { master: true } : {}),
          ...(over ? { keep: false } : {}),
          onProgress: progress => setStatus(progress.label),
        };
        if (queueAs) {
          await queueCutFilmRender({
            ...assembleInput,
            label: queueLabelWithUnread(queueAs, unreadNarration),
          });
          sayUnreadNarration(unreadNarration, true);
          sayCutLineReport(lineReport);
          sayNarrationNotKept(shared.activeCharacterId, notKept, true);
          setStatus(
            `${queueAs} is in the render queue — it renders on the server, so this page can be closed; it waits there to download.`
          );
          void refreshRenders();
          return true;
        }
        const result = await assembleAndStampFilm(assembleInput);
        sayUnreadNarration(unreadNarration, true);
        sayCutLineReport(lineReport);
        sayNarrationNotKept(shared.activeCharacterId, notKept, true);
        downloadFilmBlob(result.blob, result.filename);
        if (result.stemsZip) {
          downloadFilmBlob(
            result.stemsZip,
            result.filename.replace(/\.[a-z0-9]+$/i, '') + '-stems.zip'
          );
        }
        setLastChapters(result.chapters ?? null);
        // Which profile it was made with, or its own settings said (V5 walkthrough, #481).
        const madeWith = exportSettingsLabel(cutOptions);
        if (over && !master && !part) {
          setStatus(
            `Downloaded ${result.filename} — a queued render, not kept on the Cast. Made with ${madeWith}.`
          );
          return true;
        }
        if (master && !part) {
          setStatus(
            `Downloaded ${result.filename} — the ProRes 422 HQ master (24-bit sound), not kept on the Cast.`
          );
          return true;
        }
        if (part) {
          setStatus(
            `Downloaded ${result.filename} — ${formatCutTimecode(part.fromSec)} to ${formatCutTimecode(part.toSec)}, a review copy (not kept on the Cast).`
          );
          return true;
        }
        setLastFilmEntryId(result.entryId);
        setLastOutput({
          ...(result.outputProbe ? { probe: result.outputProbe } : {}),
          options: cutOptions,
          wantsSound: cutHasSound(cutOptions, picked),
        });
        void readEncodeServer().then(setEncodeServer);
        setLastSubtitles(
          result.subtitlesSrt
            ? {
                srt: result.subtitlesSrt,
                filename: result.filename.replace(/\.[a-z0-9]+$/i, '') + '.srt',
              }
            : null
        );
        // A Day in the film is an episode of the Cast's season (the Cast page and recaps).
        if (withDay && cast && result.persisted) {
          recordDayFilmEpisode({
            characterId: cast.id,
            characterName: cast.name,
            filename: result.filename,
            galleryEntryId: result.entryId,
            theme: dayThemeOf(dayMoodFlavor(day.toolSettings))?.label,
            posterUrl:
              slots
                .map(slot => dayStillShownImage(filmStills.find(still => still.slotId === slot.id)))
                .find(url => url && !url.startsWith('data:')) || undefined,
            places: slots.map(slot => slot.location?.trim() ?? '').filter(Boolean),
            beats: slots.map(slot => slot.sceneHints?.trim() ?? '').filter(Boolean),
            day: dayEpisodeSnapshot({
              ...day.toolSettings,
              slots,
              stills: filmStills,
            }),
          });
        }
        const notes = [
          ...result.cutNotes,
          ...(gaveVoices.length
            ? [`gave ${gaveVoices.join(' and ')} a voice (change it in Cast → Voice)`]
            : []),
          ...(cutShortLines.length
            ? [
                `listen to ${cutShortLines.slice(0, 3).join(', ')}${cutShortLines.length > 3 ? ` and ${cutShortLines.length - 3} more` : ''}: its line may be cut off`,
              ]
            : []),
          ...(result.contentCredentials
            ? [
                result.contentCredentials.signed
                  ? 'signed with Content Credentials'
                  : `not signed: ${result.contentCredentials.note ?? 'Content Credentials failed'}`,
              ]
            : []),
          ...(mutedLeft.length
            ? [
                `left out (muted): ${mutedLeft.map(track => CUT_TRACK_LABELS[track].toLowerCase()).join(', ')}`,
              ]
            : []),
        ]
          .map(note => ` · ${note}`)
          .join('');
        // The missing shots' notes, then "Made with {profile}." last (#495).
        const missingTail = missingNotes.length ? ` ${missingNotes.join(' ')}` : '';
        const browserLeftOut =
          result.encodePath !== 'server'
            ? browserRecordedFilmLeftOutNote({
                hasOverlays: picked.some(shot =>
                  Boolean(cutOptions.shotEdits?.shots?.[shot.key]?.pipUrl?.trim())
                ),
                hasLogo: Boolean(cutOptions.logoUrl?.trim()),
              })
            : null;
        const statusNotes = browserLeftOut
          ? `${notes}${notes ? ' · ' : ' · '}${browserLeftOut}`
          : notes;
        // Not kept with a Cast chosen says why, not "pick a Cast" (M6 D16).
        setStatus(
          cast && result.persisted && !getCharacter(cast.id)
            ? `${filmOfRemovedCastNote(result.filename, cast.name)}${missingTail} Made with ${madeWith}.`
            : cast && result.persisted
              ? `Saved ${result.filename} to ${cast.name} (${filmEncodeLabel(result.encodePath)}${statusNotes}) and started the download.${missingTail} Made with ${madeWith}.`
              : !cast
                ? `Downloaded ${result.filename} (${filmEncodeLabel(result.encodePath)}${statusNotes}) — pick a Cast lead on Short or Story to keep films on the Cast.${missingTail} Made with ${madeWith}.`
                : result.reason === 'too-large'
                  ? `Downloaded ${result.filename} (${filmEncodeLabel(result.encodePath)}${statusNotes}) — too large to keep on ${cast.name}; keep the downloaded file.${missingTail} Made with ${madeWith}.`
                  : `Downloaded ${result.filename} (${filmEncodeLabel(result.encodePath)}${statusNotes}) — it couldn’t be kept on ${cast.name} (server storage); keep the downloaded file.${missingTail} Made with ${madeWith}.`
        );
        markOnboardingFirstPlayCampaign();
        // The first-cut burst is the guide's ("Guide me through the steps", guide-me.ts).
        if (markOnboardingFirstFilmCut() && isGuideMeOn()) {
          void import('@/lib/app/system-tray-celebrate').then(({ celebrateSystemTray }) => {
            celebrateSystemTray('job');
          });
        }
        setCutDone({
          castId: cast?.id,
          withDay,
          withStory: sources.includes('story'),
          persisted: result.persisted,
        });
        // A film kept on the Cast counts as Save to Cast (issue #289).
        const keptOnCast = Boolean(cast && result.persisted);
        void import('@/lib/server/local-observability').then(({ noteCutFilmMetrics }) => {
          noteCutFilmMetrics({ sources, keptOnCast });
        });
        if (cast) {
          for (const source of sources) {
            if (source === 'scenes') continue;
            completePlayCampaign({
              characterId: cast.id,
              stepId: source === 'day' ? 'day' : 'roleplay',
            });
          }
        }
        return true;
      } catch (err) {
        sayNarrationNotKept(shared.activeCharacterId, notKept, false);
        const playbook = resolveFilmFailurePlaybook(
          err instanceof Error ? err.message : 'Could not assemble the film.'
        );
        setError(playbook.message);
        setGuideHref(playbook.href ?? null);
        setStatus(null);
      } finally {
        setAssembling(false);
      }
    },
    [
      shotBeatText,
      actions.sendComfyUi,
      beats,
      cardsRendered,
      commitEdit,
      day.toolSettings,
      dayCast,
      dayStills,
      options,
      readEncodeServer,
      readDayNarration,
      keepOnOwnShort,
      shared.activeCharacterId,
      sceneCast,
      askAboutShort,
      shortCheck,
      filmScriptName,
      shared.activeLookId,
      shared.model,
      shots,
      slots,
      sources,
      story.toolSettings,
      storyName,
      refreshRenders,
    ]
  );

  /**
   * The render queue: exports lined up — a profile's version, the ProRes master, an
   * audio-described one — each a snapshot of the cut as it is now, rendered on the server one
   * after another (useCutRenders), the page open or not. Hand-off files, not kept on the Cast.
   */
  const enqueueRender = useCallback(
    (item: {
      label: string;
      profile?: ExportProfileId;
      master?: boolean;
      part?: FilmRange;
      /** Options for this render only (an audio-described version). */
      extra?: Partial<FilmCutOptionsValue>;
    }) => {
      const now = stateRef.current.options;
      void cutNow(
        [],
        item.part,
        item.master === true,
        { ...(item.profile ? applyExportProfile(now, item.profile) : now), ...item.extra },
        item.label
      );
    },
    [cutNow]
  );

  /** Cut film: the pre-cut check first (flagged / missed stills, then the files themselves). */
  const cutFilm = useCallback(async () => {
    const picked = applyCutShotEdits(shots, options.shotEdits);
    const gallery = loadComfyGallery();
    const beatByKey = new Map(beats.map(beat => [`${beat.id}@${beat.at}`, beat]));
    // Findings you dismissed (C2) don't stop the cut.
    const decided = findingDecisionMap(loadFindingDecisions());
    const checksOf = (promptId: string | undefined) => {
      const checks = promptId
        ? gallery.find(entry => entry.promptId === promptId)?.playChecks
        : undefined;
      return {
        flagged: [],
        ...checks,
        ...(isFindingDismissed(decided, promptId, 'pose-miss') ? { poseMiss: false } : {}),
        ...(isFindingDismissed(decided, promptId, 'face-miss') ? { faceMiss: false } : {}),
      };
    };
    const found = cutShotProblems(picked, shot => {
      const { source, key } = splitCutRoomKey(shot.key);
      // A pinned shot is checked as the take it plays, not its source's current one (R5).
      const pin = options.shotEdits?.shots?.[shot.key]?.pin;
      const pinnedEntry = pin?.entryId
        ? gallery.find(entry => entry.promptId === pin.entryId || entry.id === pin.entryId)
        : undefined;
      if (pinnedEntry && (source === 'day' || source === 'scenes')) {
        return checksOf(pinnedEntry.promptId);
      }
      if (source === 'day') {
        const still = dayStillsRef.current.find(entry => entry.slotId === key);
        return checksOf(still?.promptId);
      }
      if (source === 'scenes') {
        // The kept take's own checks (its gallery entry).
        const take = savedScenes.find(scene => scene.id === key);
        return checksOf(take?.takes.find(entry => entry.id === take.keptTakeId)?.promptId);
      }
      const beat = beatByKey.get(key);
      if (!beat) return null;
      const pose = storyPoseMatchLabel(beat, STORY_CHECK_THRESHOLDS.minPose);
      const face = storyFaceMatchLabel(beat, {
        miss: STORY_CHECK_THRESHOLDS.minFace,
        warn: STORY_CHECK_THRESHOLDS.warnFace,
      });
      return {
        flagged: [
          ...(beat.stillStatus === 'error' ? ['the still failed'] : []),
          ...(storyRealismLabel(beat) ? [REALISM_MISS_REASON] : []),
        ],
        ...(pose?.miss && !isFindingDismissed(decided, beat.promptId, 'pose-miss')
          ? { poseMiss: true, pose: beat.poseMatch?.score }
          : {}),
        ...(face?.miss && !isFindingDismissed(decided, beat.promptId, 'face-miss')
          ? { faceMiss: true, face: beat.faceMatch?.similarity }
          : {}),
      };
    });
    setChecking(true);
    const delivery = await checkCutDelivery(picked, shot => {
      const { source, key } = splitCutRoomKey(shot.key);
      if (source === 'scenes') {
        return Boolean(savedScenes.find(scene => scene.id === key)?.slot.line?.trim());
      }
      return source === 'day'
        ? Boolean(slots.find(slot => slot.id === key)?.line?.trim())
        : Boolean(beatByKey.get(key)?.line?.trim());
    }).finally(() => setChecking(false));
    clipFactsRef.current = delivery?.clipFacts ?? new Map();
    const all = mergeDeliveryProblems(found, picked, delivery?.reasons);
    if (all.length > 0) {
      setProblems(all);
      return;
    }
    setProblems(null);
    await cutNow();
  }, [beats, cutNow, options.shotEdits, savedScenes, shots, slots]);

  /** The check's answer. Redo sends you to the shots' page (its Retry flagged redoes them). */
  /** A shot in the check's problems is a clip whose file is missing: "Use the still" is offered. */
  const problemsMissingClip = useMemo(() => {
    if (!problems?.length) return false;
    const listed = applyCutShotEdits(shots, options.shotEdits);
    return problems.some(
      problem =>
        problem.reasons.some(isMissingFileReason) &&
        listed.find(shot => shot.key === problem.key)?.kind === 'clip'
    );
  }, [options.shotEdits, problems, shots]);

  /**
   * The read-only "no speech" count (speech-recheck review, 2026-12-17): the clips Tight lines
   * keeps as "no speech" on the server and in this browser, the cuts (the current cut and saved
   * versions, per Cast) whose talking clips use one, and the stores' rows against their caps.
   * Writes nothing.
   */
  const countNoSpeech = useCallback(async (): Promise<NoSpeechCount> => {
    const response = await fetch('/api/film/read-lines/no-speech', {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) throw new ReadLinesCountError(response.status);
    const server = (await response.json()) as {
      available?: unknown;
      noSpeech?: unknown;
      rows?: unknown;
      cap?: unknown;
    };
    const available = server.available === true;
    const cuts = noSpeechCuts({
      stored: cut.toolSettings,
      activeCastId: sceneCastId,
      scripts: storedScripts,
      scenes: savedScenes,
      dayShort,
      day: { slots, stills: dayStills },
      story: beats,
    });
    const browserLines = loadReadLines();
    // Each clip's value as Cut sees it: the server's (asked by address), else this browser's.
    const serverValues = available
      ? await fetchServerReadLinesOrThrow(noSpeechKeysToAsk(cuts, browserLines))
      : {};
    return countNoSpeechClips({
      server: {
        available,
        noSpeech: typeof server.noSpeech === 'number' ? server.noSpeech : 0,
        rows: typeof server.rows === 'number' ? server.rows : 0,
        cap: typeof server.cap === 'number' ? server.cap : 0,
      },
      serverValues,
      browserLines,
      cuts,
    });
  }, [
    beats,
    cut.toolSettings,
    dayShort,
    dayStills,
    savedScenes,
    sceneCastId,
    slots,
    storedScripts,
  ]);

  const resolveProblems = useCallback(
    async (action: CutProblemsAction): Promise<string | null> => {
      const current = problems ?? [];
      setProblems(null);
      // Shots whose file is gone: "Use the still" and "Cut anyway" render them from their still.
      const missingKeys = current
        .filter(problem => problem.reasons.some(isMissingFileReason))
        .map(problem => problem.key);
      if (action === 'leave-out') {
        // Their planned length, for the note: a still's hold, a clip's planned piece.
        const listed = applyCutShotEdits(shots, options.shotEdits);
        const listKeys = listed.map(shot => shot.key);
        const missing = new Set(missingKeys);
        const leftOut: MissingShotOutcome[] = [];
        for (const problem of current) {
          const shot = listed.find(entry => entry.key === problem.key);
          if (!shot) continue;
          const clipSec =
            shot.kind === 'clip' && !missing.has(shot.key)
              ? await probeMediaDurationSec(shot.url, 'video').catch(() => null)
              : null;
          leftOut.push({
            number: listKeys.indexOf(shot.key) + 1,
            sec: plannedShotSec(shot, clipSec ?? null),
          });
        }
        const loss = leftOutLossSec({
          shots: listed,
          leftKeys: new Set(current.map(problem => problem.key)),
          missingKeys: missing,
          facts: clipFactsRef.current,
          crossfadeSec: options.crossfadeSec,
        });
        await cutNow(
          current.map(problem => problem.key),
          undefined,
          false,
          undefined,
          undefined,
          {
            leftOut,
            // The export's own join plan on the cut before and after (a new clip–clip join counted).
            leftOutSec: loss.sec,
            leftOutUnsure: loss.unsureKeys.map(key => listKeys.indexOf(key) + 1),
            // These change shots' lengths after the plan: the note gives "about" own frames.
            leftOutLinesChanged:
              options.readLines === true ||
              options.tightLines === true ||
              options.sceneBreaks === true ||
              options.audioDescription === true,
          }
        );
      } else if (action === 'cut-anyway' || action === 'use-still') {
        await cutNow([], undefined, false, undefined, undefined, { stillKeys: missingKeys });
      } else if (action === 'retry') {
        const first = current[0] ? splitCutRoomKey(current[0].key).source : sources[0];
        return CUT_SOURCES.find(entry => entry.id === first)?.href ?? '/day';
      }
      return null;
    },
    [
      cutNow,
      options.audioDescription,
      options.crossfadeSec,
      options.readLines,
      options.sceneBreaks,
      options.shotEdits,
      options.tightLines,
      problems,
      shots,
      sources,
    ]
  );

  // The Cast's films (newest first) — re-cut, export or share them here.
  useEffect(() => {
    void initGalleryStore();
  }, []);

  // Who, look, clothing, place, time, things and line per shot (M2 C3), from each source.
  const shotStates = useMemo(() => {
    const resolve: ShotStateResolve = {
      castName: id => (id?.trim() ? getCharacter(id.trim())?.name : undefined),
      lookName: (id, lookId) => {
        const cast = id?.trim() ? getCharacter(id.trim()) : undefined;
        if (!cast) return undefined;
        const looks = looksOf(cast);
        return (looks.find(look => look.id === (lookId || cast.activeLookId)) ?? looks[0])?.name;
      },
      kitLabel: id => getCachedClothingLabel(id) ?? humanizeClothingId(id),
      activeLookId: id => {
        const cast = id?.trim() ? getCharacter(id.trim()) : undefined;
        return cast ? (cast.activeLookId ?? looksOf(cast)[0]?.id) : undefined;
      },
      props: id => (id?.trim() ? getCharacter(id.trim())?.props : undefined),
    };
    const dayCastId =
      day.toolSettings.stillsCharacterId?.trim() || shared.activeCharacterId?.trim() || undefined;
    const dayOutfit = {
      wardrobeId: shared.lockedWardrobeId,
      customGarmentImageUrl: day.toolSettings.customGarmentImageUrl,
      customGarmentDescription: day.toolSettings.customGarmentDescription,
      footwear: day.toolSettings.footwear,
    };
    const storyCastId = resolveStoryFilmCast(story.toolSettings, storyName, false)?.id;
    const beatByKey = new Map(beats.map(beat => [`${beat.id}@${beat.at}`, beat]));
    const out: Record<string, ShotState> = {};
    for (const shot of previewShots) {
      const { source, key } = splitCutRoomKey(shot.key.replace(/~\d+$/, ''));
      if (source === 'day') {
        const slot = slots.find(entry => entry.id === key);
        if (slot) {
          out[shot.key] = slotShotState(
            {
              slot,
              castId: dayCastId,
              partnerCharacterId: day.toolSettings.partnerCharacterId,
              outfit: dayOutfit,
            },
            resolve
          );
        }
      } else if (source === 'scenes') {
        const scene = savedScenes.find(entry => entry.id === key);
        if (scene) {
          out[shot.key] = slotShotState(
            {
              slot: scene.slot,
              castId: scene.castId,
              partnerCharacterId: scene.partnerCharacterId,
              outfit: { wardrobeId: shared.lockedWardrobeId, ...scene.outfit },
            },
            resolve
          );
        }
      } else if (source === 'story') {
        const beat = beatByKey.get(key);
        if (beat) {
          out[shot.key] = storyShotState(
            beat,
            {
              castId: storyCastId,
              outfit: {
                wardrobeId: story.toolSettings.wardrobeId,
                customGarmentImageUrl: story.toolSettings.customGarmentImageUrl,
                customGarmentDescription: story.toolSettings.customGarmentDescription,
                footwear: story.toolSettings.footwear,
              },
            },
            resolve
          );
        }
      }
    }
    return out;
  }, [
    beats,
    day.toolSettings,
    previewShots,
    savedScenes,
    shared.activeCharacterId,
    shared.lockedWardrobeId,
    slots,
    story.toolSettings,
    storyName,
  ]);

  // Continuity (M2 C2): what the checks found on the film's shots, and your decisions about it.
  const [decisions, setDecisions] = useState<FindingDecision[]>([]);
  useEffect(() => {
    setDecisions(loadFindingDecisions());
    return subscribeFindingDecisions(() => setDecisions(loadFindingDecisions()));
  }, []);
  const continuity = useMemo(() => {
    const decided = findingDecisionMap(decisions);
    const byPrompt = new Map(gallery.map(entry => [entry.promptId, entry]));
    const byId = new Map(gallery.map(entry => [entry.id, entry]));
    // Cross-shot rules (M2 C4), on the included shots in film order.
    const lookNameOf = (castId: string | undefined, lookId: string | undefined) => {
      const cast = castId ? getCharacter(castId) : undefined;
      return cast && lookId ? looksOf(cast).find(look => look.id === lookId)?.name : undefined;
    };
    const ruleShots: RuleShot[] = orderedCutShots(previewShots, options.shotEdits)
      .filter(shot => options.shotEdits?.shots?.[shot.key]?.include !== false)
      .flatMap(shot => {
        const state = shotStates[shot.key];
        if (!state) return [];
        const entryId = shot.entryId?.trim();
        const entry = entryId ? (byPrompt.get(entryId) ?? byId.get(entryId)) : undefined;
        const renderedLookId = entry?.lookId?.trim() || undefined;
        return [
          {
            key: shot.key,
            title: shot.title,
            state,
            ...(renderedLookId
              ? {
                  renderedLookId,
                  renderedLookName: lookNameOf(entry?.characterId ?? state.castId, renderedLookId),
                }
              : {}),
            ...(shot.thumbUrl || shot.kind === 'still'
              ? { pictureUrl: shot.thumbUrl || shot.url }
              : {}),
          },
        ];
      });
    const cross = new Map<string, ContinuityFinding[]>();
    for (const item of crossShotFindings(ruleShots, {
      lookDrifted: (castId, lookId) => {
        const cast = getCharacter(castId);
        const look = cast ? looksOf(cast).find(entry => entry.id === lookId) : undefined;
        return look ? lookPlateDrifted(look) : false;
      },
    })) {
      cross.set(item.shotKey, [...(cross.get(item.shotKey) ?? []), item.finding]);
    }
    const out: Array<{
      finding: ContinuityFinding;
      shotKey: string;
      shotTitle: string;
      decision?: FindingDecision;
    }> = [];
    for (const shot of previewShots) {
      if (options.shotEdits?.shots?.[shot.key]?.include === false) continue;
      const picture = shot.thumbUrl || (shot.kind === 'still' ? shot.url : undefined);
      // A clip's still (Day's slot, Story's beat) carries the face and pose checks.
      const subjects = cutShotCheckSubjects({
        key: shot.key,
        entryId: shot.entryId,
        pinned: Boolean(options.shotEdits?.shots?.[shot.key]?.pin),
        dayStills,
        beats,
      });
      const seen = new Set<string>();
      const findings: ContinuityFinding[] = [];
      for (const subject of subjects) {
        const entry = byPrompt.get(subject) ?? byId.get(subject);
        if (!entry) continue;
        for (const finding of findingsForGalleryEntry(entry, { imageUrl: picture })) {
          if (!seen.has(finding.id)) {
            seen.add(finding.id);
            findings.push(finding);
          }
        }
      }
      if (pinStates[shot.key]?.state === 'source-gone') {
        findings.push(sourceGoneFinding(shot.key, picture));
      }
      if (cross.has(shot.key)) findings.push(...cross.get(shot.key)!);
      for (const finding of findings) {
        out.push({
          finding,
          shotKey: shot.key,
          shotTitle: shot.title,
          ...(decided.get(finding.id) ? { decision: decided.get(finding.id) } : {}),
        });
      }
    }
    return out;
  }, [
    beats,
    dayStills,
    decisions,
    gallery,
    options.shotEdits,
    pinStates,
    previewShots,
    shotStates,
  ]);
  const decide = useCallback((id: string, kind: FindingDecisionKind | null, note?: string) => {
    if (kind) decideFinding(id, kind, note);
    else undecideFinding(id);
  }, []);
  const storyCastId = useMemo(
    () => resolveStoryFilmCast(story.toolSettings, storyName, false)?.id,
    [story.toolSettings, storyName]
  );
  const filmCastId = sources.includes('day')
    ? dayCast?.id
    : sources.includes('story')
      ? storyCastId
      : sceneCast?.id;
  const films = useMemo(
    () =>
      filmCastId
        ? filterComfyGalleryEntries(gallery, { characterId: filmCastId })
            .filter(entry => isAssembledFilmEntry(entry))
            .reverse()
        : [],
    [filmCastId, gallery]
  );
  /** The Cast's finished stills and clips (not films) — what Add from Gallery offers. */
  const castMedia = useMemo(
    () =>
      filmCastId
        ? filterComfyGalleryEntries(gallery, { characterId: filmCastId })
            .filter(
              entry =>
                entry.status === 'completed' &&
                !isAssembledFilmEntry(entry) &&
                Boolean(galleryEntryPrimaryViewUrl(entry))
            )
            .reverse()
            .slice(0, 160)
        : [],
    [filmCastId, gallery]
  );

  // Step 5e: what can be added (the Cast's other scripts, scene by scene, those with a Scene),
  // what has been, and adding one after a shot of this cut.
  const addableScripts = useMemo(() => {
    if (!scenesScript) return [];
    return storedScripts
      .filter(script => script.castId === sceneCastId && script.id !== scenesScript.id)
      .map(script => {
        const mine = scriptScenesInOrder(savedScenes, script);
        const scenesOf = parseScript(script.source).scenes.flatMap(scene => {
          const first = mine.find(entry => entry.fromScript?.sceneId === scene.id);
          return first
            ? [{ sceneId: first.id, heading: scene.heading || scene.place || 'A scene' }]
            : [];
        });
        return { id: script.id, name: script.name, scenes: scenesOf };
      })
      .filter(script => script.scenes.length > 0);
  }, [savedScenes, sceneCastId, scenesScript, storedScripts]);
  const scenesAddedView = useMemo(
    () =>
      scenesAdded.map(entry => {
        const script = storedScripts.find(candidate => candidate.id === entry.scriptId);
        const shown = cutAddedSceneList({
          added: [entry],
          scenes: savedScenes,
          scripts: storedScripts,
        });
        const headings = script
          ? parseScript(script.source)
              .scenes.filter(scene => shown.some(shot => shot.fromScript?.sceneId === scene.id))
              .map(scene => scene.heading)
          : [];
        return {
          scriptName: script?.name ?? 'A script no longer here',
          headings,
          shots: shown.length,
        };
      }),
    [savedScenes, scenesAdded, storedScripts]
  );
  const addScenesAfter = useCallback(
    (scriptId: string, sceneIds: string[], afterKey: string | null) => {
      const entry = {
        scriptId,
        sceneIds,
        ...(scenesScriptId ? { toScriptId: scenesScriptId } : {}),
      };
      const added = normalizeCutAddedScenes([...scenesAddedAll, entry]);
      if (added.length === scenesAddedAll.length) return;
      // Their shots (those with a kept take), placed after the chosen one; later ones follow.
      const keys = sceneCutShots(
        cutAddedSceneList({ added: [entry], scenes: savedScenes, scripts: storedScripts }),
        sceneCastId,
        3,
        true
      ).map(shot => cutRoomKey('scenes', shot.key));
      // Into this script's Scenes cut: picked now if it wasn't (an episode with no shots of its
      // own yet couldn't be — its Scenes were "no shots yet" until these came in).
      updateCut({
        scenesAdded: added,
        ...(sources.includes('scenes') ? {} : { sources: ['scenes' as CutSource] }),
      });
      if (keys.length) {
        const shown = orderedCutShots(shotsRef.current, options.shotEdits).map(shot => shot.key);
        commitEdit(
          {
            options: {
              ...options,
              shotEdits: { ...options.shotEdits, order: cutOrderWithAfter(shown, keys, afterKey) },
            },
          },
          true
        );
      }
    },
    [
      commitEdit,
      options,
      sceneCastId,
      savedScenes,
      scenesAddedAll,
      scenesScriptId,
      sources,
      storedScripts,
      updateCut,
    ]
  );
  // Where an added scene can go: after one of this cut's own scenes (its last shot as shown).
  const addAfterChoices = useMemo(() => {
    if (!scenesScript) return [];
    const shown = orderedCutShots(shots, options.shotEdits).map(shot => shot.key);
    const own = scriptScenesInOrder(savedScenes, scenesScript);
    return parseScript(scenesScript.source).scenes.flatMap(scene => {
      const keys = own
        .filter(entry => entry.fromScript?.sceneId === scene.id)
        .map(entry => cutRoomKey('scenes', entry.id));
      const last = [...shown].reverse().find(key => keys.includes(key));
      return last ? [{ heading: scene.heading || scene.place || 'A scene', afterKey: last }] : [];
    });
  }, [options.shotEdits, savedScenes, scenesScript, shots]);
  const removeAddedScenes = useCallback(
    (index: number) => {
      const gone = scenesAdded[index];
      if (!gone) return;
      const { index: removedIndex } = removeCutAddedSceneAt(scenesAddedAll, gone);
      if (removedIndex < 0) return;
      const view = scenesAddedView[index];
      const currentAll = () => normalizeCutAddedScenes(cutSettingsRef.current.scenesAdded);
      void loseWithUndo({
        act: () => updateCut({ scenesAdded: removeCutAddedSceneAt(currentAll(), gone).next }),
        undo: () =>
          updateCut({ scenesAdded: restoreCutAddedSceneAt(currentAll(), gone, removedIndex) }),
        ...cutAddedSceneTakeOutLoss({
          scriptName: view?.scriptName ?? 'another script',
          shots: view?.shots ?? 0,
        }),
      });
    },
    [scenesAdded, scenesAddedAll, scenesAddedView, updateCut]
  );

  return {
    mounted,
    shared,
    serverRunPending,
    sources,
    toggleSource,
    animaticScripts,
    animaticScriptId: animaticScript?.id,
    pickAnimatic,
    setAnimaticScript: (scriptId: string) => updateCut({ scriptId }),
    /** Scenes cut from one script only (its name), or every kept Scene of the Cast (null). */
    scenesScript: scenesScript ? { id: scenesScript.id, name: scenesScript.name } : null,
    setScenesScript: (scriptId: string | null) => {
      const next = scriptId ?? undefined;
      if (
        (next ?? '') === scenesScriptId &&
        (next ? choice.scripts.length === 1 && !choice.loose : legacy)
      )
        return;
      // Added scenes from before entries said which cut: the cut's script until now.
      const tagged = cutAddedScenesTagged(scenesAddedAll, scenesScriptId || undefined);
      updateCut({
        scenesScriptId: next,
        // One script alone (an episode's, a short's cut), else what earlier releases stored.
        scripts: next ? [next] : undefined,
        loose: next ? false : undefined,
        ...(JSON.stringify(tagged) !== JSON.stringify(scenesAddedAll)
          ? { scenesAdded: tagged }
          : {}),
      });
    },
    scenesAdded: scenesAddedView,
    addableScripts,
    addScenesAfter,
    addAfterChoices,
    removeAddedScenes,
    pickOnly,
    /** Scripts and loose shots (Scene brief item 4): what the cut plays, and the Cast's scripts. */
    cutChoice: choice,
    /** A cut saved before this release: it plays as v4.4.0 did until its scripts are changed. */
    cutLegacy: legacy,
    /** Whether Cut film renders the unmade shots' cards (an animatic). */
    cutCardsRendered: cardsRendered(options),
    castScripts: storedScripts.filter(script => script.castId === sceneCastId),
    toggleScript,
    toggleLoose,
    droppedEdits,
    shortCheck,
    askAboutShort,
    useOpenShortPictures: useOpenShort,
    shortScriptId,
    bySource,
    shots,
    previewShots,
    narratedKeys,
    pinStates,
    shotStates,
    shotBeatText,
    continuity,
    decide,
    takeOffered,
    backToEarlierTake,
    scriptCoverage,
    // Generate a shot with the Cast: offered when ComfyUI has Phantom and she has pictures.
    generateWithCast: phantomReady
      ? phantomCastFor()
        ? { name: phantomCastFor()!.name }
        : null
      : null,
    missingMedia,
    mediaChecking: mediaCheck.checking,
    recheckMedia,
    relinkTakesFor,
    relink,
    auditionTakesFor,
    relinkFromGallery,
    setTrackMuted,
    setEffect,
    clearTempMusicCues,
    clearRoomTones,
    packaging,
    packageCut,
    importPackage,
    encodeServer,
    outputChecks,
    applyProfile,
    setShotSubtitle,
    applySrtSubtitles,
    keepPinned,
    togglePin,
    options,
    setOptions,
    extras,
    addMedia,
    addText,
    freezeFrame,
    freezeBusy,
    setText,
    duplicate,
    split,
    removeAdded,
    isAdded,
    bridge,
    bridgeBusy,
    generateShot,
    generateBusy,
    extendClip,
    extendBusy,
    lastSubtitles,
    lastChapters,
    cutPart: (part: FilmRange) => cutNow([], part),
    cutMaster: () => cutNow([], undefined, true),
    /** The options the last film was rendered with (this session) — "changed since". */
    lastCutOptions: lastOutput?.options ?? null,
    renderQueue: renders.renders,
    renderKeepMs: renders.keepMs,
    enqueueRender,
    removeQueuedRender: renders.remove,
    clearFinishedRenders: renders.clearFinished,
    ramp,
    newTake,
    takeBusy,
    versions,
    saveVersion,
    makeReel,
    openVersion,
    deleteVersion,
    undo,
    redo,
    canUndo: historySize.past > 0,
    canRedo: historySize.future > 0,
    missingDayNarration,
    recordDayNarration,
    dayCast,
    dayStills,
    storyName,
    sceneCast,
    dayMood: dayMoodFlavor(day.toolSettings),
    storyTone: story.toolSettings.tone,
    cutFilm,
    assembling,
    checking,
    problems,
    countNoSpeech,
    problemsMissingClip,
    resolveProblems,
    status,
    /** Put a line in the status (a timeline slip or roll says what it did, or why it can't). */
    note: setStatus,
    error,
    guideHref,
    lastFilmEntryId,
    cutDone,
    films,
    castMedia,
    /** The Cast whose film this is (pictures dropped on the timeline are theirs). */
    filmCastId,
  };
}
