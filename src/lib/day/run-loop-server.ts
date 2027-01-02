/**
 * A Scene run rendered by the server (FINISHING_PLAN Phase 3, step 8): the page's run loop
 * (useSceneRun) on the run's working copy, with the same pure steps — the next Scene
 * (nextRunStep), its take (runServerTake), its landing (the job watcher's status), its filing on
 * the Scene (serverRunWriteBack), its checks, the best take kept or the Scene tried again
 * (bestSceneTake, episodeRedoWhy), the outcome recorded (withRunOutcome). What changes is sent
 * to the page as patches: the Scene as the server has it, the run's record, the takes' gallery
 * entries with their checks (Scenes stay the page's; it merges them).
 *
 * No duplicates after a restart (the server's or ComfyUI's): the take in flight is in the run's
 * record (`current.promptId`) before anything waits on it, and a run picked up again waits for
 * that job instead of queueing another — the job watcher follows it if ComfyUI queued it again.
 *
 * Each take is finished and checked as on the page before it is filed and judged: her marks
 * (repaired on a miss), Face finish, the checks (run-checks-server.ts) and Auto-review
 * (run-review-server.ts). Stills only for now: no Animate (an episode run's clips stay the
 * page's).
 */
import { queueTakeToComfyUi } from '../comfyui/queue-take-server';
import { decideOomRetry } from '../queue/oom-retry';
import {
  formatQueueQualityProfileLabel,
  normalizeQueueQualityProfile,
  type QueueQualityProfile,
} from '../queue/quality-profile';
import type { RunFreeVram } from './run-free-vram';
import { runCheckLlmNote } from './run-check-llm-server';
import { runComfyNote } from './run-comfy-address-server';
import { runPackFallbacksSaid, withRunPackFallbacks } from './run-pack-fallbacks';
import { comfyOutputViewUrl } from '@/lib/comfyui/job-wait-server';
import { COMFY_PROMPT_LOST_MESSAGE, type ComfyPromptStatus } from '@/lib/comfyui/status';
import type { GalleryPlayChecks } from '@/lib/gallery/comfyui-gallery-entry';
import {
  bestSceneTake,
  countKeptTake,
  episodeKeptNote,
  episodeRedoWhy,
  keptTakeToCheck,
  takeUncheckedReasons,
} from './episode-run';
import {
  keptCleanDetail,
  keptToCheckDetail,
  takeAddresses,
  withRunHeldTakes,
  takesRunKept,
  withRunKeptStillHeld,
  type TakesHeld,
} from './keep-held';
import {
  uncheckedEntry,
  uncheckedFromMessage,
  withPlayChecks,
  type CheckNotRun,
} from '../gallery/play-checks';
import { previewChainNote } from './continuous-take';
import { normalizeRunRecheckQueue, recheckEntryOf, type RunRecheckQueue } from './run-recheck';
import { llmFailureReason, type LlmFallbackReason } from '../llm/fallback-tally';
import { normalizeDaySlotStills, upsertDaySlotStill } from './planner';
import type { RunBundle } from './run-bundle';
import { runDeliveriesNote, unusedDeliveryNote, type RunDeliveries } from './run-deliveries-server';
import {
  runServerTake,
  runTakeState,
  type RunTakeState,
  type ServerTakeDeps,
  type ServerTakeRecords,
  type ServerTakeReport,
  type TakeReviewHints,
} from './run-take-server';
import type { ServerTakeReview } from './run-review-server';
import type { MarksRepairOutcome } from './run-checks-server';
import { clipOutputOf, type ServerAnimateResult } from './run-animate-server';
import {
  runCheckPosesMissingNote,
  serverPoseCheckApplies,
  withPoseRedoQueued,
  type ServerPoseCheck,
} from './run-pose-check-server';
import type { PoseCheckRedo } from './pose-check';
import type { PoseRedoLedger } from './pose-redo';
import {
  isVoiceClipsNotMadeLine,
  voiceClipPreparedLine,
  voiceClipsNotMadeLine,
} from '@/lib/cast/voice-words';
import type { DayAnimateOptions } from '@/hooks/day-planner/day-animate-run';
import type { ChainStart } from './continuous-take-client';
import {
  animateKeptWithChecks,
  CLIP_TALKED_FLAG,
  clipFailedReason,
  clipFailedText,
  type ClipFailedCause,
  type ClipFailure,
  type ClipHearingVerdict,
  type ClipLanded,
  type KeptClip,
  withVoiceNote,
} from './animate-kept';
import { normalizeSpokenLine } from '../video/ltx25-renderer';
import { keptTakeNeedsClip } from './scene-run';
import {
  alsoLoadedNote,
  clipOomKey,
  isComfyOutOfMemory,
  withOomAlsoLoaded,
  withOomFailure,
  withOomSettled,
} from './run-oom';

/** The run's own models an unload freed (run-hold-server.ts RunOomFree). */
function freedOf(result: unknown): string[] {
  const list = (result as { freed?: unknown } | null | undefined)?.freed;
  return Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string') : [];
}

/** A take tried again lower after it ran out of memory: "Best → Good (out of memory)". */
export function oomLoweredNote(
  from: QueueQualityProfile | undefined,
  to: QueueQualityProfile
): string {
  return `${formatQueueQualityProfileLabel(from)} → ${formatQueueQualityProfileLabel(to)} (out of memory)`;
}

/** The other models an out-of-memory unload left loaded (freeRunLoadedLlm's `alsoLoaded`). */
function alsoLoadedOf(result: unknown): string[] {
  const list = (result as { alsoLoaded?: unknown } | null | undefined)?.alsoLoaded;
  return Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string') : [];
}
import type { DaySlotStill } from './planner';
import {
  isWorkflowNotFoundCountLine,
  workflowNotFoundCountLine,
  workflowNotFoundName,
} from '../comfyui/workflow-not-found';
import { recordSlotDecision, type SlotQualityLedger } from '../play/slot-quality';
import {
  nextRunStep,
  pausedNotQueued,
  runMasterCuts,
  runTakesPerShot,
  runTakesTaken,
  withRunClipFailed,
  withRunLog,
  withRunOutcome,
  withRunPairTake,
  withRunRedo,
  withRunStaleKept,
  type SceneRun,
} from './scene-run';
import { keptAsYours, keptStaleOfYours, keptStaleStays, masterCutMadeFrom } from './take-made-from';
import {
  SCENE_TAKE_NOTE_MAX,
  keepSceneTake,
  keptTakeOf,
  runSceneFromSaved,
  serverRunWriteBack,
  sceneSlotOf,
  setSceneTakeNotes,
  upsertScene,
  type RunSentCopy,
  type SavedScene,
  type SavedScenesNow,
} from './scenes';
import { runTierEngine } from './run-tier';
import {
  sceneScriptSides,
  screenSideKey,
  screenSideOfTake,
  slotIsTwoShot,
  slotLooksOffFrame,
  withScreenSideRead,
} from './screen-sides';
import {
  normalizeSceneRunBase,
  resolveRenderingTakes,
  sceneRevised,
  sceneRunBaseOf,
  sceneWorkingPatch,
  takeClipRejected,
  withTakeClipFailed,
  withTakeClipRejected,
  type SceneRunBase,
  type SceneToolCache,
} from './scenes';
import { adultCheckNeeded } from '../adult/adult-check-needed';
import {
  adultGateCouldNotRun,
  adultGateWaitingLine,
  adultGateWhy,
  adultGateWithheldMessage,
  type AdultGateCause,
  type AdultGateDecision,
} from '../adult/adult-appearance-gate';
import type { GalleryAdultCheck } from '../gallery/adult-check';
import type { NudityRead } from '../adult/nudity-classifier';
import {
  REFUSED_BEFORE_WHY,
  serverClipAdultMark,
  serverClipNotCheckedDetail,
  type ServerClipAdultVerdict,
} from './run-clip-adult';
import { dayMoodMustStayClothed } from '../wardrobe/clothed-coverage';
import { anatomyCastFromPrompt, type AnatomyAsk } from '../adult/anatomy-check';
import { dayPlayedMood } from './still-prompt';
import { ROOM_NOT_COMPARED } from './room-reference';

/** A take's gallery entry as the page registers it, and its checks. */
export type RunPatchTake = {
  promptId: string;
  sceneId: string;
  status: 'completed' | 'error';
  imageUrl?: string;
  prompt?: string;
  model?: string;
  comfyUrl?: string;
  playChecks?: GalleryPlayChecks;
  /** The adult-appearance gate's verdict on an adult-mood take (withheld: hidden for good). */
  adultCheck?: Omit<GalleryAdultCheck, 'at'>;
  /** What the queue changed in the take's graph (ServerTakeReport.queueNotes): its Gallery entry's. */
  queueNotes?: string[];
  /**
   * A clip the run made (2026-12-08): filed in the page's Gallery as a page run's clip is — a
   * video made from its still (`stillPromptId`), with what it was queued with and its checks (its
   * hearing and drift: Cut reads clipTalks, clipLineEnd by the clip's id). Absent: a still.
   */
  kind?: 'clip';
  stillPromptId?: string;
  queueParams?: Record<string, string | number | boolean>;
  /** The clip's output, so the entry is filed finished without asking ComfyUI again. */
  images?: Array<{ filename: string; subfolder: string; type: string }>;
  /**
   * What the page records for this take when it files it (settings-parity C9), as its own steps
   * would have: the outfit worn (Cast home's wardrobe) and the pose × engine take. Absent: none.
   */
  outfitWorn?: NonNullable<ServerTakeRecords['outfitWorn']>[number];
  poseQueued?: NonNullable<ServerTakeRecords['poseQueued']>;
};

/** A take patch's records, from its server take's report: this job's only (a pair's are two). */
function takeRecordsOf(
  report: { records?: ServerTakeRecords } | null | undefined,
  promptId: string
): Pick<RunPatchTake, 'outfitWorn' | 'poseQueued'> {
  const outfitWorn = report?.records?.outfitWorn?.find(entry => entry.promptId === promptId);
  const poseQueued = report?.records?.poseQueued?.filter(entry => entry.takeId === promptId);
  return {
    ...(outfitWorn ? { outfitWorn } : {}),
    ...(poseQueued?.length ? { poseQueued } : {}),
  };
}

/** A run's "queued" line: the job, then what the queue changed in its graph, if anything. */
function queuedDetail(
  promptId: string,
  report: { queueNotes?: string[] } | null | undefined
): string {
  return report?.queueNotes?.length ? `${promptId} — ${report.queueNotes.join(' ')}` : promptId;
}

/** A take patch's `queueNotes`, from its server take's report (nothing when it has none). */
function queueNotesOf(report: { queueNotes?: string[] } | null | undefined): {
  queueNotes?: string[];
} {
  return report?.queueNotes?.length ? { queueNotes: [...report.queueNotes] } : {};
}

/** What the page applies from a server run (in order): the Scene, the run, the takes. */
/** What the partner's face finish did: the finished picture (when kept), their score, a note. */
export type PartnerFinishOutcome = {
  imageUrl?: string;
  /** 0–1, as the lead's face score. */
  similarity?: number;
  note?: string;
} | null;

export type RunPatch = {
  run: SceneRun;
  scene?: SavedScene;
  /**
   * With `scene` (Scene revision design, step 4): the shot the run last sent of that Scene — or,
   * for its first, the shot it was put in from the page with. The page reads its own copy against
   * it (scenes.ts sceneFromServerRun): its edit since then is kept, never written over. With
   * `own` (2026-12-07), the same for its name, kept take and take notes, ratings and reviews.
   * Absent in patches written before (the Scene taken whole, as then); `own` absent: those
   * fields taken from the run's Scene.
   */
  sceneBase?: SceneRunBase;
  takes?: RunPatchTake[];
  /** The script's stand-ins and rooms, when a take made one. */
  scriptPartners?: unknown;
  scriptRooms?: unknown;
  /** The scenes' screen direction, when a kept two-person take read one (screen-sides.ts). */
  scriptSides?: unknown;
};

/** The server's state of a run: its working copy and the checks of its takes. */
export type ServerRunState = RunTakeState & {
  checks: Record<string, GalleryPlayChecks>;
  /**
   * Scenes being rendered again because the adult-appearance gate withheld their take: what the
   * one redo is for (the stronger age line, or the coverage line on a clothed-mood still).
   */
  gateRedo?: Record<string, AdultGateCause>;
  /**
   * Auto-review (run-review-server.ts): its ledger per Scene (redos taken, one for looking
   * computer-made) and what the next take of a Scene is told after a redo verdict.
   */
  review?: { ledger: SlotQualityLedger; hints: Record<string, TakeReviewHints> };
  /** Each take's still prompt as queued (a clip reads it: its engine, its words). */
  takePrompts?: Record<string, string>;
  /**
   * The clips made since the page was last sent them (RunPatch.takes, kind 'clip'): sent with
   * their checks once those are in (after the clip's hearing and drift).
   */
  clipTakes?: RunPatchTake[];
  /** How each line is said, written before the first take (run-deliveries-server.ts). */
  deliveries?: RunDeliveries;
  /**
   * The takes whose checks couldn't run, with what each check reads (run-recheck.ts): run again
   * once the run is over and the LLM is free (run-recheck-server.ts), and pruned as they are.
   */
  recheck?: RunRecheckQueue;
  /**
   * Per Scene, the shot (and own fields' fingerprints) last sent to the page (RunPatch.sceneBase;
   * Scene revision design, step 4).
   * Missing (a run saved before): each Scene's shot as the run has it when it goes on.
   */
  sentShots?: Record<string, SceneRunBase>;
  /**
   * Per Scene, the take the run last made a clip for (3b): a take you kept after that, with no
   * clip, is animated too while the run goes on. Missing (a run saved before 2026-12-07): none.
   */
  animated?: Record<string, string>;
  /**
   * Two takes (the owner's rule, 2026-12-14): per take, the second take queued right behind it
   * from the same shot. Both are waited for, checked and filed; dropped once the pair settles.
   */
  secondTakes?: Record<string, string>;
  /** Scenes whose next take is a pair again: neither of the first could be shown (one redo). */
  pairRedo?: Record<string, true>;
  /**
   * Check poses (Auto-review off; run-pose-check-server.ts): per Scene, the last take it redid
   * and that redo's take — once per take, as the page's ledger (pose-redo.ts).
   */
  poseRedo?: PoseRedoLedger;
};

/** A landed take through the adult check and its checks (runSceneRunOnServer's landTake). */
type TakeLanding =
  | {
      kind: 'passed';
      take: RunPatchTake;
      reviewed: ServerTakeReview | null;
      /** Check poses asked for a redo (Auto-review off). */
      posed?: { redo: PoseCheckRedo; line: string } | null;
    }
  | {
      kind: 'withheld';
      decision: AdultGateDecision;
      cause: AdultGateCause;
      take: RunPatchTake;
    }
  /** Its adult check gave no answer: off the card, asked again by the Gallery, not made again. */
  | { kind: 'waits'; reason: string; take: RunPatchTake };

/** One take of a pair (Two takes): through its checks, or failed in ComfyUI. */
type PairTake = TakeLanding | { kind: 'failed'; why: string; take: RunPatchTake };

export type ServerRunDeps = ServerTakeDeps & {
  /**
   * A take held in the adult register under the run's owner while the run checks it ('pending'
   * from landing), or withheld by its gate (run-clip-adult-server.ts serverTakeHold). Throws when
   * the hold can't be written. Unset: nothing is recorded.
   */
  holdTake?: (take: { promptId: string; imageUrl: string }, hold: 'pending' | 'withheld') => void;
  /**
   * With `holdTake`: a take that passed let go, all of its files or none (serverTakePassed).
   * 'withheld' when one was refused before: they stay held. Throws when it can't be told or
   * written.
   */
  takePassed?: (take: {
    promptId: string;
    imageUrls: readonly string[];
  }) => Promise<'withheld' | undefined>;
  /**
   * Is the job recorded as the run's owner's (the owner rule, comfy-file-owners.ts)? Written
   * again when missing; false when it can't be — said in What it did. Unset: not checked.
   */
  jobOwnerRecorded?: (promptId: string) => boolean;
  /** A take that landed, checked: face, outfit, marks (run-checks-server.ts). */
  checkTake: (input: {
    promptId: string;
    imageUrl: string;
    sceneId: string;
    /** What the take decided (none for a take picked up after a restart: it goes unchecked). */
    report?: ServerTakeReport;
    state: ServerRunState;
    bundle: RunBundle;
    /** Her marks were checked (and repaired) before it was filed: not again. */
    marksDone?: boolean;
  }) => Promise<GalleryPlayChecks | undefined>;
  /**
   * What a take's room is compared with (roomReferenceOf): `'none'` is said in What it did, once a
   * shot. Unset: nothing said.
   */
  roomToCompare?: (state: ServerRunState, sceneId: string) => { url: string } | 'none' | null;
  /**
   * Auto-review of a landed take, when the run's settings have it on (run-review-server.ts).
   * Unset: not reviewed (as on a page with it off).
   */
  reviewTake?: (input: {
    imageUrl: string;
    sceneId: string;
    report: ServerTakeReport;
    state: ServerRunState;
    bundle: RunBundle;
  }) => Promise<ServerTakeReview | null>;
  /**
   * Check poses with Auto-review off (run-pose-check-server.ts checkPoseOnServer), on the takes
   * the page's gate lets through (serverPoseCheckApplies). Unset: not checked.
   */
  checkPose?: (input: {
    imageUrl: string;
    sceneId: string;
    promptId: string;
    report: ServerTakeReport;
    state: ServerRunState;
  }) => Promise<ServerPoseCheck>;
  /**
   * The review-set harness (#111, CASTCUT_REVIEW_LOG): each take as filed or withheld, with what
   * its marks repair found. Unset (every install's run): nothing is recorded.
   */
  recordReviewTake?: (input: {
    take: RunPatchTake;
    sceneId: string;
    scene?: string;
    second: boolean;
    report?: ServerTakeReport;
    marks?: 'pass' | 'miss' | 'could-not-check';
  }) => void;
  /**
   * A kept take's clip queued (run-animate-server.ts runServerAnimate). Unset: the run doesn't
   * animate (the page animates the kept takes, as before).
   */
  animate?: (input: {
    sceneId: string;
    state: ServerRunState;
    bundle: RunBundle;
    options?: DayAnimateOptions;
  }) => Promise<ServerAnimateResult>;
  /**
   * How each line its clips say is said, asked of the LLM before the first take renders
   * (run-deliveries-server.ts). Unset: each clip asks for its own line, as before.
   */
  prepareDeliveries?: (bundle: RunBundle, run: SceneRun | undefined) => Promise<RunDeliveries>;
  /** A continuous take's start: the shot before's last frame (continuous-take.ts). */
  chainStart?: (
    scene: SavedScene,
    scenes: readonly SavedScene[]
  ) => Promise<ChainStart | undefined>;
  /**
   * A covered moment's shot cut from its wide and given its detail back (scene-master-server.ts
   * cutShotFromMaster): its picture, or why not — `noDetail` when the master has no Qwen-Image 2.1
   * settings (named, never cut soft). Unset: every shot is rendered on its own.
   */
  cutFromMaster?: (input: {
    masterUrl: string;
    /** The wide's Gallery entry (its take's id). */
    masterEntryId?: string;
    cut: { who: 'both' | 'lead' | 'partner'; shot: 'waist' | 'head' };
    /** The shot's name (the Queue page's Interrupt question names its cut's jobs by it). */
    shot?: string;
  }) => Promise<{
    imageUrl?: string;
    reason?: string;
    noDetail?: boolean;
    /** Stopped in ComfyUI (Interrupt queue): the run pauses there, the shot not rendered at once. */
    interrupted?: boolean;
  }>;
  /** Does the clip say its line (or nothing): ClipHearing as the page reads it. */
  hearClip?: (kept: KeptClip, line: string, partner: boolean) => Promise<ClipHearingVerdict>;
  /** Does the clip stay on its shot (`{ unchecked: why }`: it couldn't be looked at). */
  clipDrift?: (
    kept: KeptClip
  ) => Promise<{ drifted: boolean; reasons: string[] } | CheckNotRun | null>;
  /**
   * Her marks checked and, on a miss, repaired before the take is filed (run-checks-server.ts
   * repairServerMarks). Unset: checked with the rest, unrepaired (a miss redoes the Scene).
   */
  repairMarks?: (input: {
    imageUrl: string;
    report: ServerTakeReport;
    /**
     * The take goes to the adult check next (its mood or words): it is held until then, so its
     * marks are read on the server's own LLM only (held-picture-llm-server.ts).
     */
    adultCheckAhead?: boolean;
  }) => Promise<MarksRepairOutcome>;
  /**
   * The lead's face finished against the Cast's face crop, when the run's settings have Face
   * finish on (as useDayFaceFinish). Unset: left as it landed.
   */
  finishLead?: (input: {
    imageUrl: string;
    report: ServerTakeReport;
  }) => Promise<{ imageUrl?: string; note?: string } | null>;
  /**
   * The partner's face on a two-person take, finished against the crop they were sent
   * (partner-finish-server.ts). Unset: the take is left as it landed.
   */
  finishPartner?: (input: {
    imageUrl: string;
    report: ServerTakeReport;
  }) => Promise<PartnerFinishOutcome>;
  /**
   * The adult-appearance gate (adult-appearance-gate.ts) on an adult-mood take, as the page runs
   * it (useDayAdultGate). Unset: every adult take is withheld (none is kept unchecked).
   */
  adultGate?: (input: {
    imageUrl: string;
    clothed: boolean;
    strongTake: boolean;
    coveredTake: boolean;
    /** This take was already the redo for a still with no scene (still-backdrop.ts). */
    backdropTake?: boolean;
    /** The moment's place (a place meant to be white is never "no scene"). */
    place?: string;
    /** A nude still: the anatomy question too, with the cast when its prompt says (anatomy-check.ts). */
    anatomy?: AnatomyAsk | null;
    /** This take is already the anatomy redo. */
    anatomyTake?: boolean;
  }) => Promise<AdultGateDecision>;
  /**
   * The picture check (nudity-classifier.ts) on a take its words and mood didn't send to the
   * gate: 'adult' or 'unknown' sends it through the gate above. Unset (the check switched off):
   * only the words and mood decide.
   */
  pictureCheck?: (input: { imageUrl: string }) => Promise<NudityRead>;
  /**
   * The adult register's mark on a still (sqlite/adult-held.ts): pending, withheld or unchecked
   * when it may not leave, else null. A held still is not animated (2026-12-08). `unreadable`:
   * the record could not be read — held, and What it did says so; a throw counts as that too.
   * Asked of every take before a run keeps one, too (keep-held.ts).
   */
  stillHeld: (still: {
    promptId?: string;
    url?: string;
  }) => string | { state: string; unreadable?: true } | null;
  /**
   * A still the run waits for is put to the server's own check (run-clip-adult-server.ts
   * askServerStillCheck): `stillHeld` only reads. Lets nothing go itself. Unset: not asked.
   */
  askStillCheck?: (still: { promptId?: string; url?: string }) => void;
  /**
   * Did the page or a run pass this take (its Gallery row on the server)? Asked for one the held
   * list has waiting, before it is kept (keep-held.ts). Unset or throwing: no.
   */
  passedInGallery?: (promptId: string) => boolean;
  /**
   * Is the server's own confirmation all this kept take still waits for, as the run ends: its
   * check's yes is stored for every picture of it? Then it isn't listed to check; it stays held
   * (adult-release-server.ts onlyConfirmationLeft). `silent` is one for
   * the run's end: two reads ComfyUI didn't answer, and it is asked no more. Unset or throwing: no.
   */
  onlyConfirmationLeft?: (
    take: { promptId: string; urls: string[] },
    silent: { count: number }
  ) => Promise<boolean>;
  /**
   * A clip landed (run-clip-adult-server.ts): linked to its still (held while the still is, now
   * or later) and read by the picture check — held, withheld by its gate, or clear. Unset: neither.
   */
  clipLanded?: (input: {
    still: { promptId?: string; url?: string };
    clip: {
      file: { filename: string; subfolder: string; type: string };
      promptId: string;
      url: string;
    };
  }) => Promise<ServerClipAdultVerdict>;
  /**
   * The Scenes as last saved (3b, run-saved-scenes-server.ts): each Scene is re-read from them
   * before the run renders or animates it, so it renders the current shot and animates the take
   * you keep. Null: none written since the run's bundle (it keeps its own copy). Unset: never
   * re-read (as before).
   */
  savedScenes?: () => SavedScenesNow | null;
  /**
   * Settings → Free VRAM after Max (audit B9): what the run's frees and skips count so far
   * (run-free-vram-server.ts), put on its record for What it did with each update.
   */
  freeVramCounts?: () => RunFreeVram | null;
  /**
   * The Castcut pack calls that failed since this pass of the run started, by kind
   * (castcut/routes-server.ts collectCastcutFallbacks): said in What it did (#606).
   */
  packFallbacks?: () => ReadonlyMap<string, number>;
  /** Where the run's state and patches are kept (sqlite/scene-run-patches.ts). */
  saveState: (state: ServerRunState) => void;
  appendPatch: (patch: RunPatch) => void;
  /** The job's status (the watcher's: a job queued again or forgotten is followed). */
  jobStatus: (promptId: string) => Promise<ComfyPromptStatus>;
  /**
   * A job ComfyUI lost (it restarted, its queue was cleared), queued again once from the graph
   * it was sent (the job watcher's requeueLostJob): its new id, or null. The run keeps waiting
   * on the first id (the watcher's status follows it).
   */
  requeueLost?: (promptId: string, sceneId: string) => Promise<string | null>;
  /** A take's job queued, and landed: kept for the job watcher (it follows and re-queues it). */
  onJob?: (
    event: 'queued' | 'landed',
    promptId: string,
    sceneId: string,
    status?: ComfyPromptStatus
  ) => void;
  /**
   * A take or clip ComfyUI ran out of GPU memory on: unload the same-machine LLM before it is
   * tried once more (run-oom.ts). Unset: it fails as before.
   */
  freeLlmForOom?: () => Promise<unknown>;
  /** Stop asked (Pause on the page, the lease lost): the run stops before its next step. */
  shouldStop?: () => string | null;
  now?: () => number;
  /** How long between tries to queue a lost take again (ComfyUI still starting). */
  lostRetryMs?: number;
  /** How long before a take that wasn't queued is tried again (ComfyUI restarting). */
  notQueuedRetryMs?: number;
  /** How long a take may render, and how often it is asked about. */
  renderTimeoutMs?: number;
  pollMs?: number;
  /** How long ComfyUI may not answer at all, a take in flight, before the run pauses. */
  unresponsiveMs?: number;
};

const RENDER_TIMEOUT_MS = 20 * 60_000;
/** Copies of a Scene the run remembers sending (the page may be this many behind). */
const SENT_COPIES_KEPT = 8;
/** The note on a take rendered while another version of its shot waited for your choice. */
export const VERSION_WAITING_TAKE_NOTE =
  'Rendered the saved version; another version is waiting for your choice';
/**
 * ComfyUI not answering at all (every status call timing out) this long, a take of the run's in
 * flight: it has hung — the run pauses and says so, instead of waiting out the render timeout
 * (2026-11-19: frozen mid-preview, its HTTP queue full, 0% CPU). A healthy ComfyUI went at most
 * 24 s without answering over s25's 75 min (loading models).
 */
export const COMFY_UNRESPONSIVE_MS = 3 * 60_000;

/** Why a run paused on a hung ComfyUI (its take stays in flight; Resume waits for it again). */
export function comfyUnresponsiveReason(minutes: number): string {
  return `ComfyUI stopped answering (${minutes} min) — restart it, then Resume: the take in flight is queued again.`;
}
/** Tries to queue a lost take again before it is called failed. */
const LOST_REQUEUE_TRIES = 6;

/** The stop reason that ends the run (Cancel) rather than pausing it. */
/** The Scene without this job's take (the adult check withheld it). */
function withoutSceneTake(tool: SceneToolCache, sceneId: string, promptId: string): SceneToolCache {
  const scenes = tool.scenes?.map(scene => {
    if (scene.id !== sceneId) return scene;
    const takes = scene.takes.filter(take => (take.promptId ?? take.id) !== promptId);
    // Removed for good: the card's still (and its earlier take) would file it again otherwise.
    const removedTakeIds = [...new Set([...(scene.removedTakeIds ?? []), promptId])];
    const kept = takes.some(take => take.id === scene.keptTakeId);
    const { keptTakeId: _gone, ...rest } = scene;
    return sceneRevised(
      scene,
      kept ? { ...scene, takes, removedTakeIds } : { ...rest, takes, removedTakeIds }
    );
  });
  return scenes ? { ...tool, scenes } : tool;
}

/** The Scene's take of this job marked a preview (run-tier.ts). */
function markPreviewTake(tool: SceneToolCache, sceneId: string, promptId: string): SceneToolCache {
  const scenes = tool.scenes?.map(scene =>
    scene.id !== sceneId
      ? scene
      : sceneRevised(scene, {
          ...scene,
          takes: scene.takes.map(take =>
            (take.promptId ?? take.id) === promptId ? { ...take, tier: 'preview' as const } : take
          ),
        })
  );
  return scenes ? { ...tool, scenes } : tool;
}

/** What Auto-review told the next take of this Scene (its nudge, layout, words-only). */
function takeReviewHints(state: ServerRunState, sceneId: string): TakeReviewHints | undefined {
  const hints = state.review?.hints[sceneId];
  if (!hints || !state.review) return hints;
  // Told once, as the page's refs are: the layout count stays, the nudge and words go.
  state.review.hints[sceneId] = hints.poseVariant ? { poseVariant: hints.poseVariant } : {};
  return hints;
}

export const SERVER_RUN_CANCELLED = 'Cancelled';
const stoppedState = (why: string) => (why === SERVER_RUN_CANCELLED ? 'cancelled' : 'paused');

/** A saved run state's sent shots read back: each a base record, the rest dropped. */
function sentShotsOf(value: object): Record<string, SceneRunBase> {
  const out: Record<string, SceneRunBase> = {};
  for (const [sceneId, entry] of Object.entries(value)) {
    const base = normalizeSceneRunBase(entry);
    if (base && base.sceneId === sceneId) out[sceneId] = base;
  }
  return out;
}

/** A saved run state's Check poses ledger read back: entries with a missed take, the rest dropped. */
function poseRedoLedgerOf(value: object): PoseRedoLedger {
  const out: PoseRedoLedger = {};
  for (const [sceneId, raw] of Object.entries(value)) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.missedTake !== 'string' || !entry.missedTake) continue;
    const reason =
      entry.reason === 'pose' || entry.reason === 'realism' || entry.reason === 'ground-sit'
        ? entry.reason
        : undefined;
    out[sceneId] = {
      missedTake: entry.missedTake,
      ...(typeof entry.redoTake === 'string' && entry.redoTake ? { redoTake: entry.redoTake } : {}),
      ...(reason ? { reason } : {}),
    };
  }
  return out;
}

/** A saved run state's id map read back (clips made: Scene → take; second takes: take → take). */
function stringMapOf(value: object): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && Boolean(entry[1])
    )
  );
}

/**
 * The working copy the server saved is of another start of this run id: "Animate the kept takes"
 * and "Animate the previews" prepare the finished run again under its id (scene-run.ts), and the
 * page starts it with a new startedAt. Resuming that copy would resume the run that already
 * ended — done at once, with its old outcomes, nothing made (#215). The start is the bundle's own
 * startedAt (run-bundle.ts): the run inside the bundle is the page's stored copy, still as
 * prepared, with none. A Resume of the same start (a pause, a restart) sends the startedAt its
 * copy was saved with. Without one on either side (a bundle or a run from before) it resumes.
 */
export function savedRunIsAnotherStart(bundle: RunBundle, saved: unknown): boolean {
  const savedRun = (saved as { sceneTool?: { run?: { startedAt?: unknown } } } | null | undefined)
    ?.sceneTool?.run;
  if (typeof savedRun?.startedAt !== 'number' || typeof bundle.startedAt !== 'number') return false;
  return savedRun.startedAt !== bundle.startedAt;
}

/** A state built from the bundle carries the bundle's start, so a later Resume matches it. */
function withBundleStart(state: ServerRunState, bundle: RunBundle): ServerRunState {
  const run = state.sceneTool.run;
  if (!run || typeof bundle.startedAt !== 'number') return state;
  return {
    ...state,
    sceneTool: { ...state.sceneTool, run: { ...run, startedAt: bundle.startedAt } },
  };
}

export function serverRunState(bundle: RunBundle, saved?: unknown): ServerRunState | null {
  if (savedRunIsAnotherStart(bundle, saved)) return anotherStartState(bundle, saved);
  const restored = saved as Partial<ServerRunState> | null | undefined;
  if (restored?.sceneTool && Array.isArray(restored.patches)) {
    return {
      sceneTool: restored.sceneTool,
      patches: [],
      checks: restored.checks ?? {},
      ...(restored.gateRedo ? { gateRedo: restored.gateRedo } : {}),
      ...(restored.review ? { review: restored.review } : {}),
      ...(restored.takePrompts ? { takePrompts: restored.takePrompts } : {}),
      ...(Array.isArray(restored.clipTakes) ? { clipTakes: restored.clipTakes } : {}),
      ...(restored.deliveries ? { deliveries: restored.deliveries } : {}),
      ...(restored.recheck ? { recheck: normalizeRunRecheckQueue(restored.recheck) } : {}),
      ...(restored.sentShots && typeof restored.sentShots === 'object'
        ? { sentShots: sentShotsOf(restored.sentShots) }
        : {}),
      ...(restored.animated && typeof restored.animated === 'object'
        ? { animated: stringMapOf(restored.animated) }
        : {}),
      ...(restored.secondTakes && typeof restored.secondTakes === 'object'
        ? { secondTakes: stringMapOf(restored.secondTakes) }
        : {}),
      ...(restored.poseRedo && typeof restored.poseRedo === 'object'
        ? { poseRedo: poseRedoLedgerOf(restored.poseRedo) }
        : {}),
      ...(restored.pairRedo && typeof restored.pairRedo === 'object'
        ? {
            pairRedo: Object.fromEntries(
              Object.entries(restored.pairRedo)
                .filter(([, on]) => on === true)
                .map(([id]) => [id, true as const])
            ),
          }
        : {}),
    } as ServerRunState;
  }
  if (!bundle.page) return null;
  return withBundleStart({ ...runTakeState(bundle.page), checks: {} }, bundle);
}

/**
 * Another start under the run's id: the run as sent, plus what the earlier start left to check
 * again (its re-check queue, and the checks those takes have so far), so its end queues them
 * with its own. The earlier start's re-check record goes: this run's end writes its own.
 */
function anotherStartState(bundle: RunBundle, saved: unknown): ServerRunState | null {
  if (!bundle.page) return null;
  const fresh: ServerRunState = withBundleStart(
    { ...runTakeState(bundle.page), checks: {} },
    bundle
  );
  const run = fresh.sceneTool.run;
  if (run?.recheck) {
    const { recheck: _earlier, ...rest } = run;
    fresh.sceneTool = { ...fresh.sceneTool, run: rest };
  }
  const old = saved as Partial<ServerRunState>;
  // The earlier start's still prompts (audit A6): "Animate the kept takes" animates takes it made,
  // and a clip's engine and words are read from its still's prompt — as the page reads it from
  // the Gallery. Without them an adult two-person still went to LTX instead of WAN, and a clothed
  // solo, close-up or talking take lost its prompt-based choice.
  if (old.takePrompts && typeof old.takePrompts === 'object') {
    const prompts = stringMapOf(old.takePrompts);
    if (Object.keys(prompts).length) fresh.takePrompts = prompts;
  }
  const queue = normalizeRunRecheckQueue(old.recheck);
  if (Object.keys(queue).length) {
    fresh.recheck = queue;
    for (const promptId of Object.keys(queue)) {
      const checks = old.checks?.[promptId];
      if (checks) fresh.checks[promptId] = checks;
    }
  }
  return fresh;
}

/**
 * Does a server-run take need the adult check (adult-check-needed.ts)? The Scene's mood as
 * played, or adult words in the prompt the server sent. A place-only shot (nobody in it) is
 * asked only when its own words are adult.
 */
export function serverTakeNeedsAdultCheck(input: {
  mood: string | null | undefined;
  prompt: string | null | undefined;
  placeOnly?: boolean;
}): boolean {
  if (input.placeOnly) return adultCheckNeeded({ prompt: input.prompt });
  return adultCheckNeeded({ mood: input.mood, prompt: input.prompt });
}

/** How often, and how many times, a run that is through its shots looks at a still's check again. */
const STILL_CHECK_POLL_MS = 5_000;
const STILL_CHECK_POLLS = 36;

/** Render a run's Scenes until it is done, paused or stopped; its last record. */
export async function runSceneRunOnServer(
  bundle: RunBundle,
  state: ServerRunState,
  deps: ServerRunDeps
): Promise<SceneRun | null> {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(done => setTimeout(done, ms)));
  const runOf = () => state.sceneTool.run as SceneRun | undefined;
  /** Per take being retried out of memory: the other models still loaded on the LLM server. */
  const oomAlsoLoaded = new Map<string, string[]>();
  // Settings → Auto-retry on out of memory, as the run's settings kept it (audit B8): off, a take
  // or clip out of memory fails as any failed one does — no LLM unloaded, no retry.
  const freeLlmForOom =
    bundle.queue?.shared.autoRetryOnOom === false ? undefined : deps.freeLlmForOom;
  // The profile each take went out at (the request's own, after the VRAM guard), and the one a
  // take out of memory is tried again at: Settings → Retry at lower quality, decided as the page
  // decides it (oom-retry.ts decideOomRetry) — inside the one unload-and-retry above (audit B8).
  const queuedProfile = new Map<string, QueueQualityProfile>();
  const oomRetryAt = new Map<string, { profile: 'draft' | 'final' | 'max'; note: string }>();
  const sendTake = deps.queue ?? queueTakeToComfyUi;
  deps = {
    ...deps,
    queue: async (body, prompt, access) => {
      const result = await sendTake(body, prompt, access);
      const id = (result as { promptId?: string } | null)?.promptId;
      const profile = (body as { comfy?: { queueQualityProfile?: string } } | null)?.comfy
        ?.queueQualityProfile;
      if (id && profile) queuedProfile.set(id, normalizeQueueQualityProfile(profile));
      return result;
    },
  };
  const setRun = (run: SceneRun) => {
    state.sceneTool = { ...state.sceneTool, run };
  };
  const sceneOf = (sceneId: string) => state.sceneTool.scenes?.find(scene => scene.id === sceneId);
  /**
   * A clip that failed, never silent (the user's rule, 2026-12-08): its take marked "Clip failed,
   * showing the still" with why, and the run's record of it for What it did — or both cleared
   * (`reason` undefined) once a clip lands on the take.
   */
  const markClipFailed = (sceneId: string, takeId: string | undefined, reason?: string) => {
    const scene = sceneOf(sceneId);
    if (scene) {
      const next = withTakeClipFailed(scene, takeId, reason);
      if (next !== scene) {
        state.sceneTool = {
          ...state.sceneTool,
          scenes: (state.sceneTool.scenes ?? []).map(entry =>
            entry.id === sceneId ? next : entry
          ),
        };
      }
    }
    const run = runOf();
    if (run) {
      setRun(
        withRunClipFailed(
          run,
          sceneId,
          reason ? { ...(takeId ? { takeId } : {}), reason, at: now() } : null
        )
      );
    }
  };
  // What the page has of each Scene's shot: what was last sent, else the run's copy as it goes on
  // (put in from the page; anything it changed since was sent with the Scene).
  if (!state.sentShots) {
    state.sentShots = Object.fromEntries(
      (state.sceneTool.scenes ?? []).map(scene => [scene.id, sceneRunBaseOf(scene)])
    );
  }
  /**
   * The copies of each Scene the run sent the page (or started with), newest last: a saved Scene
   * is read against the newest it has taken in (3b, scenes.ts runSceneFromSaved). Kept for this
   * pass only — picked up again, the run starts from what it last sent.
   */
  const sentCopies = new Map<string, RunSentCopy[]>();
  const rememberSent = (scene: SavedScene, base: SceneRunBase) => {
    const take = scene.takes.at(-1)?.id;
    const copies = [...(sentCopies.get(scene.id) ?? []), { ...(take ? { take } : {}), base }];
    sentCopies.set(scene.id, copies.slice(-SENT_COPIES_KEPT));
  };
  for (const scene of state.sceneTool.scenes ?? []) {
    const base = state.sentShots[scene.id];
    if (base) rememberSent(scene, base);
  }
  // Takes that went out on the system workflow because the user's wasn't found (B5): counted
  // once per job, said in What it did (the take says it too).
  const missingWorkflowJobs = new Map<string, Set<string>>();
  const countMissingWorkflow = (takes: RunPatch['takes']) => {
    let changed = false;
    for (const take of takes ?? []) {
      for (const note of take.queueNotes ?? []) {
        const name = workflowNotFoundName(note);
        if (name === null || !take.promptId) continue;
        const jobs = missingWorkflowJobs.get(name) ?? new Set<string>();
        if (!jobs.has(take.promptId)) {
          jobs.add(take.promptId);
          missingWorkflowJobs.set(name, jobs);
          changed = true;
        }
      }
    }
    if (!changed) return;
    const latest = runOf();
    if (!latest) return;
    const lines = [...missingWorkflowJobs].map(([name, jobs]) =>
      workflowNotFoundCountLine(name, jobs.size)
    );
    setRun({
      ...latest,
      planNotes: [
        ...(latest.planNotes ?? []).filter(line => !isWorkflowNotFoundCountLine(line)),
        ...lines,
      ],
    });
  };
  /**
   * Castcut pack calls that failed: one line, counted by kind (#606). What the run's line said
   * when this pass started (before a restart) is read once, and this pass's failures added to it.
   */
  const packFallbacksBefore = runPackFallbacksSaid(runOf()?.planNotes ?? []);
  const notePackFallbacks = () => {
    const latest = runOf();
    if (!latest || !deps.packFallbacks) return;
    const planNotes = withRunPackFallbacks(
      latest.planNotes ?? [],
      packFallbacksBefore,
      deps.packFallbacks()
    );
    if (planNotes) setRun({ ...latest, planNotes });
  };
  const emit = (extra: Omit<RunPatch, 'run' | 'sceneBase'> = {}) => {
    const freeVram = deps.freeVramCounts?.();
    if (freeVram && runOf()) setRun({ ...runOf()!, freeVram });
    countMissingWorkflow(extra.takes);
    notePackFallbacks();
    const run = runOf();
    if (!run) return;
    // The Scene with the shot the page had of it from the run: the page keeps its own edit since.
    let sceneBase: SceneRunBase | undefined;
    if (extra.scene) {
      const sent = (state.sentShots ??= {});
      sceneBase = sent[extra.scene.id] ?? sceneRunBaseOf(extra.scene);
      sent[extra.scene.id] = sceneRunBaseOf(extra.scene);
      rememberSent(extra.scene, sent[extra.scene.id]!);
    }
    // Stand-ins and rooms the take made ride along with what it changed.
    const made = state.patches.reduce<Record<string, unknown>>((out, patch) => {
      if ('scriptPartners' in patch) out.scriptPartners = patch.scriptPartners;
      if ('scriptRooms' in patch) out.scriptRooms = patch.scriptRooms;
      if ('scriptSides' in patch) out.scriptSides = patch.scriptSides;
      return out;
    }, {});
    state.patches = [];
    deps.appendPatch({ run, ...made, ...extra, ...(sceneBase ? { sceneBase } : {}) });
    deps.saveState(state);
  };
  const save = () => deps.saveState(state);

  /**
   * A Scene re-read from the saved Scenes before the run renders or animates it (3b, the user's
   * rule 2026-12-07: "shots not yet started render from the current Scene"; "before animating, the
   * run re-reads which take is kept"): scenes.ts runSceneFromSaved — your shot, name, kept take
   * and notes since the run last sent it; its takes, clips and checks kept. The copy then counts
   * as sent (it is no run edit when the page reads the run's next update). `deleted`: the Scene
   * was deleted (the caller drops it). Read once per saved copy (its stamp); never a Scene with a
   * take in flight (that take renders the shot it was queued with).
   */
  const savedStamp = new Map<string, number>();
  /** Scenes whose take is being rendered while a version waits for your choice: noted on it. */
  const waitingFor = new Set<string>();
  const refreshScene = (sceneId: string): 'same' | 'changed' | 'deleted' => {
    if (!deps.savedScenes) return 'same';
    let saved: SavedScenesNow | null;
    try {
      saved = deps.savedScenes();
    } catch {
      return 'same';
    }
    if (!saved || savedStamp.get(sceneId) === saved.stamp) return 'same';
    // On the card: what it holds is filed first (as opening another Scene would), so the card's
    // copy is never written back over the Scene re-read.
    const onCard = state.sceneTool.activeSceneId === sceneId;
    if (onCard) state.sceneTool = serverRunWriteBack(state.sceneTool, now());
    const mine = sceneOf(sceneId);
    if (!mine) return 'same';
    savedStamp.set(sceneId, saved.stamp);
    const read = runSceneFromSaved(mine, saved, sentCopies.get(sceneId) ?? [], now());
    if (!read.scene) return 'deleted';
    // A version waiting for your choice: the saved one renders; said on the shot and in What it did.
    if (read.versionWaiting) {
      waitingFor.add(sceneId);
      const run = runOf()!;
      if (run.versionWaiting?.[sceneId] === undefined) {
        setRun({ ...run, versionWaiting: { ...(run.versionWaiting ?? {}), [sceneId]: now() } });
      }
    } else {
      waitingFor.delete(sceneId);
    }
    // Sides you set by hand for a script scene (Short's swap) stand for its shots the run renders.
    const handSides = Object.entries(sceneScriptSides(saved.scriptSides)).filter(
      ([, side]) => side.set
    );
    if (handSides.length) {
      const sides = {
        ...sceneScriptSides(state.sceneTool.scriptSides),
        ...Object.fromEntries(handSides),
      };
      if (JSON.stringify(sides) !== JSON.stringify(state.sceneTool.scriptSides ?? {})) {
        state.sceneTool = { ...state.sceneTool, scriptSides: sides };
      }
    }
    if (read.scene === mine) {
      save();
      return 'same';
    }
    state.sceneTool = {
      ...state.sceneTool,
      scenes: upsertScene(state.sceneTool.scenes ?? [], read.scene),
    };
    const stored = sceneOf(sceneId)!;
    if (onCard)
      state.sceneTool = {
        ...state.sceneTool,
        ...sceneWorkingPatch(stored, state.sceneTool, 'all'),
      };
    const base = sceneRunBaseOf(stored);
    state.sentShots = { ...(state.sentShots ?? {}), [sceneId]: base };
    rememberSent(stored, base);
    save();
    return 'changed';
  };
  /** Its take (or the one queued ahead) is rendering: its shot isn't re-read under it. */
  const takeInFlight = (sceneId: string) => {
    const run = runOf()!;
    return (
      (run.current?.sceneId === sceneId && Boolean(run.current.promptId)) ||
      (run.ahead?.sceneId === sceneId && Boolean(run.ahead.promptId))
    );
  };
  /** A Scene deleted since the run started: out of the run's copy, not rendered, said so. */
  const skipDeleted = (sceneId: string, name: string) => {
    const { [sceneId]: _sent, ...sentRest } = state.sentShots ?? {};
    state.sentShots = sentRest;
    state.sceneTool = {
      ...state.sceneTool,
      scenes: (state.sceneTool.scenes ?? []).filter(scene => scene.id !== sceneId),
    };
    const before = runOf()!;
    const skipped = withRunOutcome(
      before,
      sceneId,
      'skipped',
      `${name}: deleted, not rendered`,
      now()
    );
    // (A take in flight for another Scene stays the run's.)
    setRun(before.current ? { ...skipped, current: before.current } : skipped);
  };

  /** The kept take's clip as the Scene has it now. */
  const keptClipOf = (sceneId: string): KeptClip => {
    const scene = sceneOf(sceneId);
    const kept = scene?.takes.find(take => take.id === scene.keptTakeId);
    return kept ? { clipUrl: kept.clipUrl, clipPromptId: kept.clipPromptId } : null;
  };
  // The Shots whose clip has said it was chosen without the still's words (once each, A6b).
  const stillWordsSaid = new Set<string>();
  const stillCheckSaid = new Set<string>();
  /** Animate a Scene's kept take on the server, as the page's run does (animate-kept.ts). */
  /**
   * A clip made of the still `card` puts on the card (its kept take, or a preview), queued and
   * waited for, and filed on that take (serverRunWriteBack). Why not when it didn't queue or land
   * (one short reason per cause, animate-kept.ts clipFailedReason): never silent (2026-12-08).
   */
  // Voice clips a run cut for itself, and talking clips not made for want of one (B11): said in
  // What it did once per Cast, the not-made count by distinct scene.
  const voiceNotMadeScenes = new Map<string, Set<string>>();
  const noteVoiceClips = (sceneId: string, result: ServerAnimateResult) => {
    const lines = [...(runOf()!.planNotes ?? [])];
    for (const { who } of result.voiceClipsPrepared ?? []) {
      const line = voiceClipPreparedLine(who);
      if (!lines.includes(line)) lines.push(line);
    }
    const notMade = result.voiceClipNotMade;
    if (notMade) {
      const scenes = voiceNotMadeScenes.get(notMade.castId) ?? new Set<string>();
      scenes.add(sceneId);
      voiceNotMadeScenes.set(notMade.castId, scenes);
      const line = voiceClipsNotMadeLine(notMade.who, scenes.size, notMade.reason);
      const at = lines.findIndex(existing => isVoiceClipsNotMadeLine(existing, notMade.who));
      if (at >= 0) lines[at] = line;
      else lines.push(line);
    }
    const before = runOf()!.planNotes ?? [];
    if (lines.length !== before.length || lines.some((line, i) => line !== before[i])) {
      setRun({ ...runOf()!, planNotes: lines });
    }
  };
  /** A still the run waits for, put to the server's own check (asking lets nothing go). */
  const askCheck = (refs: readonly { promptId?: string; url?: string }[]) => {
    for (const ref of refs) deps.askStillCheck?.(ref);
  };
  const clipOfCard = async (
    sceneId: string,
    name: string,
    card: SavedScene,
    options: DayAnimateOptions,
    log: (event: 'redo' | 'animated' | 'flagged', detail: string) => void,
    /** Filled with what the queued try had to say (its line not read in the kept voice, #281). */
    said?: { voiceNote?: string }
  ): Promise<true | ClipFailure> => {
    const failed = (cause: ClipFailedCause, detail?: string): ClipFailure => ({
      ok: false,
      reason: clipFailedReason(cause, detail),
    });
    if (!deps.animate) return failed('no-animate');
    // The take on the card (as the page opens a Scene): the still the clip is filed on.
    const working = sceneWorkingPatch(card, state.sceneTool, 'all');
    state.sceneTool = { ...state.sceneTool, ...working, activeSceneId: sceneId };
    const marked = (patch: Partial<DaySlotStill>) => {
      const still = activeStill(state);
      if (!still) return;
      state.sceneTool = {
        ...state.sceneTool,
        stills: upsertDaySlotStill(state.sceneTool.stills, { ...still, ...patch }),
      };
    };
    // The still it is made from: a still held for the adult check is not animated (2026-12-08),
    // and the clip is linked to it (held while it is) when it lands.
    const fromStill = activeStill(state);
    const stillRef = {
      ...(fromStill?.promptId ? { promptId: fromStill.promptId } : {}),
      ...(fromStill?.imageUrl ? { url: fromStill.imageUrl } : {}),
    };
    if (deps.stillHeld && (stillRef.promptId || stillRef.url)) {
      // A check that throws, or a record that can't be read, holds it (What it did says why).
      let held: ReturnType<typeof deps.stillHeld>;
      try {
        held = deps.stillHeld(stillRef);
      } catch {
        held = { state: 'pending', unreadable: true };
      }
      if (held && typeof held === 'object' && held.unreadable) return failed('adult-unreadable');
      if (held) {
        if ((typeof held === 'object' ? held.state : held) !== 'withheld') askCheck([stillRef]);
        return failed('adult-held');
      }
    }
    // A clip ComfyUI ran out of memory on: the LLM unloaded, tried once more (run-oom.ts).
    const oomKey = clipOomKey(sceneId);
    const settled = (landedOk: boolean) => setRun(withOomSettled(runOf()!, oomKey, landedOk));
    for (;;) {
      const queued = await deps
        .animate({ sceneId, state, bundle, options: { manageBusy: false, ...options } })
        .catch((error): ServerAnimateResult => ({
          endPoseNote: '',
          error: error instanceof Error ? error.message : 'not queued',
        }));
      noteVoiceClips(sceneId, queued);
      if (!queued.promptId) {
        settled(false);
        if (deps.shouldStop?.()) return failed('stopped');
        log('redo', `${name}: its clip didn't queue${queued.error ? ` — ${queued.error}` : ''}`);
        return failed('not-queued', queued.error);
      }
      const clipPromptId = queued.promptId;
      // Not in the kept voice (voiceReadNote), or a delivery written for a clip that can't take
      // one (issue #281): said in What it did.
      if (said) {
        said.voiceNote =
          queued.voiceReadNote ??
          unusedDeliveryNote(queued.deliveryUnfit, state.deliveries?.byLine, card.slot) ??
          undefined;
      }
      // Its engine and words chosen without the still's words: said once for the Shot (A6b).
      if (queued.stillWordsNote && !stillWordsSaid.has(sceneId)) {
        stillWordsSaid.add(sceneId);
        log('animated', `${name}: ${queued.stillWordsNote}`);
      }
      // Face framing or pose check could not run: said once for the Shot (#993).
      if (queued.stillCheckNote && !stillCheckSaid.has(sceneId)) {
        stillCheckSaid.add(sceneId);
        log('animated', `${name}: ${queued.stillCheckNote}`);
      }
      // Filed in the page's Gallery as a page run's clip is (sent with its checks: clipTakesOut).
      const stillPromptId = activeStill(state)?.promptId;
      const clipTake = (status: 'completed' | 'error', extra: Partial<RunPatchTake> = {}) => {
        state.clipTakes = [
          ...(state.clipTakes ?? []).filter(entry => entry.promptId !== clipPromptId),
          {
            promptId: clipPromptId,
            sceneId,
            status,
            kind: 'clip',
            prompt: queued.queued?.prompt ?? '',
            ...(queued.queued?.model ? { model: queued.queued.model } : {}),
            ...(queued.queued?.queueParams ? { queueParams: queued.queued.queueParams } : {}),
            ...(queued.queued?.queueNotes?.length ? { queueNotes: queued.queued.queueNotes } : {}),
            ...(stillPromptId ? { stillPromptId } : {}),
            ...extra,
          },
        ];
      };
      marked({
        clipPromptId,
        clipRenderPromptId: undefined,
        clipStatus: 'queued',
        clipUrl: undefined,
        ...(queued.dialogue ? { pendingDialogue: queued.dialogue } : {}),
        clipChain: queued.clipChain,
        // The words it says, from the run's copy of the shot (stale takes).
        clipLine: queued.clipLine,
      });
      save();
      const landed = await waitForJob(clipPromptId, sceneId, deps, sleep, now, () => undefined);
      if (landed === 'stopped' || landed === 'unresponsive' || landed.status !== 'completed') {
        marked({ clipStatus: 'error' });
        if (typeof landed === 'object') clipTake('error', { comfyUrl: landed.comfyUrl });
        if (
          typeof landed === 'object' &&
          freeLlmForOom &&
          isComfyOutOfMemory(landed.statusMessage)
        ) {
          const counted = withOomFailure(runOf()!, oomKey);
          setRun(counted.run);
          if (counted.retry && !deps.shouldStop?.()) {
            log(
              'redo',
              `${name}: ComfyUI ran out of memory on its clip — the LLM was unloaded and the clip tried once more`
            );
            oomAlsoLoaded.set(oomKey, alsoLoadedOf(await freeLlmForOom().catch(() => undefined)));
            continue;
          }
          // Its retry ran out of memory again: other models loaded (never unloaded by the run) said.
          const also = oomAlsoLoaded.get(oomKey) ?? [];
          if (also.length) {
            setRun(
              withRunLog(withOomAlsoLoaded(runOf()!, also), {
                at: now(),
                sceneId,
                event: 'failed',
                detail: `${name}: its clip ran ${alsoLoadedNote(also)}`,
              })
            );
          }
          settled(false);
          save();
          return failed('out-of-memory', 'tried again with the LLM unloaded');
        }
        settled(false);
        if (landed === 'stopped') return failed('stopped');
        if (landed === 'unresponsive') return failed('unresponsive');
        if (isComfyOutOfMemory(landed.statusMessage)) return failed('out-of-memory');
        return landed.statusMessage === 'it timed out'
          ? failed('timed-out')
          : failed('comfy-error', landed.statusMessage);
      }
      const output = clipOutputOf(landed.images);
      const clipUrl = output
        ? comfyOutputViewUrl({ images: [output], comfyUrl: landed.comfyUrl })
        : null;
      if (!clipUrl) {
        marked({ clipStatus: 'error' });
        clipTake('error', { comfyUrl: landed.comfyUrl });
        settled(false);
        return failed('no-output');
      }
      settled(true);
      // Its adult check (run-clip-adult-server.ts), before the take shows it: withheld — never
      // put on the take, the still shown; held — on the take for its owner, kept from leaving,
      // said. Either way its Gallery entry carries the verdict and its still's mark now
      // (serverClipAdultMark): filed unmarked, the Gallery showed and copied it, and its push
      // took the server's hold off (2026-12-08).
      let verdict: ServerClipAdultVerdict | null = null;
      if (deps.clipLanded && output) {
        verdict = await deps
          .clipLanded({
            still: stillRef,
            clip: { file: output, promptId: clipPromptId, url: clipUrl },
          })
          .catch((): ServerClipAdultVerdict => ({
            state: 'pending',
            reason: 'held for the adult check: its check failed',
          }));
      }
      let stillNow: string | null = null;
      if (deps.stillHeld && (stillRef.promptId || stillRef.url)) {
        try {
          const got = deps.stillHeld(stillRef);
          // A record that can't be read comes back as { state: 'pending', unreadable }: held.
          stillNow = got && typeof got === 'object' ? got.state || 'pending' : got;
        } catch {
          // Its still's mark couldn't be read: held, never let out unchecked (fail closed) — the
          // Gallery's re-check looks at it (serverClipAdultMark: pending, sweep).
          stillNow = 'pending';
        }
      }
      const adultCheck = serverClipAdultMark(verdict, stillNow);
      clipTake('completed', {
        comfyUrl: landed.comfyUrl,
        ...(output ? { images: [output] } : {}),
        ...(adultCheck ? { adultCheck } : {}),
      });
      if (verdict?.state === 'withheld') {
        marked({ clipStatus: 'error' });
        return failed('adult-withheld', verdict.reason);
      }
      // Its still was withheld while it rendered: withheld for good with it — never on the take
      // (it could never play), and the shot says why (2026-12-08: the clip's Gallery entry is
      // never listed, so the shot is the one place its reason shows).
      if (stillNow === 'withheld') {
        marked({ clipStatus: 'error' });
        return failed('adult-withheld', 'its still was withheld');
      }
      // Its check could not finish: held, and said — with why — never left "Checking…".
      const notChecked = verdict ? serverClipNotCheckedDetail(name, verdict) : null;
      if (notChecked) log('flagged', notChecked);
      marked({ clipStatus: 'completed', clipUrl });
      state.sceneTool = serverRunWriteBack(state.sceneTool, now());
      emit({ scene: sceneOf(sceneId) });
      return true;
    }
  };

  /**
   * The clips made since last sent, with their checks as they are now (state.checks: its hearing,
   * drift, where Cut ends it) — for the page's Gallery, as a page run files its own (2026-12-08).
   */
  const clipTakesOut = (): RunPatchTake[] => {
    const out = (state.clipTakes ?? []).map(entry => {
      const checks = state.checks[entry.promptId];
      return checks ? { ...entry, playChecks: checks } : entry;
    });
    state.clipTakes = [];
    return out;
  };
  const withClipTakes = (extra: Omit<RunPatch, 'run' | 'sceneBase'>) => {
    const takes = clipTakesOut();
    return takes.length ? { ...extra, takes: [...(extra.takes ?? []), ...takes] } : extra;
  };

  /**
   * Animate the previews (a Preview run made again, animatePreviewsRun): this Scene's preview
   * animated at the Draft size on the server, filed on the preview take — never kept.
   */
  const animatePreview = async (sceneId: string, takeId: string, name: string) => {
    const scene = sceneOf(sceneId);
    const preview = scene?.takes.find(take => take.id === takeId);
    if (!scene || !preview) return false;
    // The preview on the card: no kept take, the preview the newest (sceneWorkingPatch shows it).
    const { keptTakeId: _kept, ...rest } = scene;
    const card: SavedScene = {
      ...rest,
      takes: [...scene.takes.filter(take => take.id !== takeId), preview],
    };
    const log = (event: 'redo' | 'animated' | 'flagged', detail: string) => {
      setRun(withRunLog(runOf()!, { at: now(), sceneId, event, detail }));
      save();
    };
    const result = await clipOfCard(sceneId, name, card, { draft: true }, log);
    markClipFailed(sceneId, takeId, result === true ? undefined : result.reason);
    // A marked continuous take: its preview can't chain (no kept clip before it), and says so.
    const note = result === true ? previewChainNote(scene, state.sceneTool.scenes ?? []) : null;
    if (note) log('animated', note);
    if (state.clipTakes?.length) emit(withClipTakes({ scene: sceneOf(sceneId) }));
    return result;
  };

  /**
   * What each Scene's kept take was counted unchecked for in the run's checkTally (episode keep),
   * so its clip's drift left unchecked turns it, never counts it twice. Lost on a restart: a
   * Scene counted before it is taken as counted clean.
   */
  const keptUncheckedFor = new Map<string, LlmFallbackReason[]>();
  /**
   * Clips not made (or not made again) only because their still was waiting for its adult check
   * just then, by Scene: the run goes on with its other shots and makes each once the check lets
   * its still go. Each once. `clipUrl`: the clip it has meanwhile (one that was to be made again).
   * `flagged`: what To check said of the Scene before. `approved`: you had approved the take then.
   */
  const clipWaits = new Map<
    string,
    { takeId: string; clipUrl?: string; flagged?: string; approved?: boolean }
  >();
  const clipWaited = new Set<string>();
  let clipWaitPolls = 0;
  /** The first clip whose still was let go; 'waits' while one may still be. */
  const clipWaitDone = (): { sceneId: string; flagged?: string } | 'waits' | null => {
    let waits = false;
    for (const [sceneId, { takeId, clipUrl, flagged }] of clipWaits) {
      const scene = sceneOf(sceneId);
      const take = scene?.takes.find(entry => entry.id === takeId);
      // Gone, another take kept, or a clip made since: nothing owed any more.
      if (!take || scene?.keptTakeId !== takeId || (take.clipUrl && take.clipUrl !== clipUrl)) {
        clipWaits.delete(sceneId);
        continue;
      }
      const held = heldNow(take);
      if (held === 'clear') return { sceneId, flagged };
      if (held === 'waits' || held === 'passed-waits') {
        waits = true;
        const promptId = take.promptId ?? take.id;
        askCheck([{ promptId }, ...takeAddresses(take).map(url => ({ url }))]);
      } else clipWaits.delete(sceneId);
    }
    return waits ? 'waits' : null;
  };
  const animateKept = async (sceneId: string, name: string) => {
    const flaggedBefore = runOf()!.flagged?.[sceneId];
    let stillWaited = false;
    // The take this clip is made for (3b): a take you keep after this is animated too.
    const animating = sceneOf(sceneId)?.keptTakeId;
    if (animating) state.animated = { ...(state.animated ?? {}), [sceneId]: animating };
    const log = (event: 'redo' | 'animated' | 'flagged', detail: string) => {
      setRun(withRunLog(runOf()!, { at: now(), sceneId, event, detail }));
      save();
    };
    const animateOnce = async (
      direction?: string,
      holdShot?: boolean
    ): Promise<true | ClipFailure | ClipLanded> => {
      const scene = sceneOf(sceneId);
      if (!scene) return { ok: false, reason: clipFailedReason('unknown', 'the shot is gone') };
      if (!deps.animate) return { ok: false, reason: clipFailedReason('no-animate') };
      const chain = deps.chainStart
        ? await deps.chainStart(scene, state.sceneTool.scenes ?? [scene]).catch(() => undefined)
        : undefined;
      // Its line not read in the kept voice: What it did says so, as the page's run does (#281).
      const said: { voiceNote?: string } = {};
      const result = await clipOfCard(
        sceneId,
        name,
        scene,
        {
          ...(direction ? { direction } : {}),
          ...(chain ? { chain } : {}),
          ...(holdShot && !chain ? { holdShot: true } : {}),
        },
        log,
        said
      );
      stillWaited = result !== true && result.reason === clipFailedReason('adult-held');
      return withVoiceNote(result, said.voiceNote);
    };
    const scene = sceneOf(sceneId);
    const ownLine = normalizeSpokenLine(scene?.slot.line);
    const line = ownLine || normalizeSpokenLine(scene?.slot.partnerLine);
    const outcome = await animateKeptWithChecks({
      name,
      line,
      partner: !ownLine && Boolean(line),
      steps: {
        animateOnce,
        kept: () => keptClipOf(sceneId),
        hear: (kept, said, partner) =>
          deps.hearClip ? deps.hearClip(kept, said, partner) : Promise.resolve(null),
        drift: kept => (deps.clipDrift ? deps.clipDrift(kept) : Promise.resolve(null)),
        recordChecks: (clipId, checks) => {
          state.checks[clipId] = withPlayChecks(state.checks[clipId], checks, now());
        },
        log,
      },
    });
    // Its clip's drift couldn't be checked: the take counts as kept unchecked (What it did).
    const counted = keptUncheckedFor.get(sceneId) ?? [];
    if (outcome.unchecked) keptUncheckedFor.set(sceneId, [...counted, outcome.unchecked.unchecked]);
    // Its clip failed: marked on the take it was made for and kept for What it did; landed: cleared.
    markClipFailed(sceneId, animating, outcome.ok ? undefined : outcome.clipFailed);
    // Talked on every try with no line: set aside on its take, the still shown (2026-12-08) — the
    // page gets it with the Scene (emit below) and the flag with the run.
    const talked = sceneOf(sceneId);
    if (outcome.rejected && talked) {
      const next = withTakeClipRejected(talked, animating, outcome.rejected, now());
      if (next !== talked) {
        state.sceneTool = {
          ...state.sceneTool,
          scenes: (state.sceneTool.scenes ?? []).map(entry =>
            entry.id === sceneId ? next : entry
          ),
        };
      }
    }
    const marked = runOf()!;
    const tallied = outcome.unchecked
      ? { ...marked, ...countKeptTake(marked, [outcome.unchecked.unchecked], counted) }
      : marked;
    setRun(
      withRunLog(
        outcome.flag
          ? {
              ...tallied,
              flagged: {
                ...(tallied.flagged ?? {}),
                [sceneId]: [tallied.flagged?.[sceneId], outcome.flag].filter(Boolean).join('; '),
              },
            }
          : tallied,
        { at: now(), sceneId, event: outcome.event, detail: outcome.detail }
      )
    );
    if (stillWaited && animating && !clipWaited.has(`${sceneId}\u0000${animating}`)) {
      const waiting = sceneOf(sceneId)?.takes.find(take => take.id === animating);
      clipWaits.set(sceneId, {
        takeId: animating,
        ...(waiting?.clipUrl ? { clipUrl: waiting.clipUrl } : {}),
        ...(waiting?.review === 'approved' ? { approved: true } : {}),
        ...(flaggedBefore ? { flagged: flaggedBefore } : {}),
      });
    }
    // Its clips with their checks (heard, drift): the page files them in its Gallery.
    emit(withClipTakes({ scene: sceneOf(sceneId) }));
  };

  /**
   * A kept take's animate counted. Landed only with its clip on the kept take; else failed, with
   * why (never silent). A clip set aside (talked on every try) landed: the still is shown, and it
   * is on To check.
   */
  const recordClipOutcome = (sceneId: string, name: string) => {
    const animated = sceneOf(sceneId);
    const keptTake = animated?.takes.find(take => take.id === animated.keptTakeId);
    const keptClip = keptTake?.clipUrl;
    const setAside = takeClipRejected(keptTake);
    const failedWhy = runOf()!.clipFailed?.[sceneId]?.reason;
    setRun(
      withRunOutcome(
        runOf()!,
        sceneId,
        keptClip || setAside ? 'landed' : 'failed',
        keptClip
          ? `${name}: animated`
          : setAside
            ? `${name}: ${CLIP_TALKED_FLAG} — showing the still`
            : `${name}: ${clipFailedText(failedWhy ?? clipFailedReason('unknown'))}`,
        now()
      )
    );
  };

  /**
   * A take you kept, with no clip, on a Scene the run already made a clip for (3b, the user's rule
   * 2026-12-07: "if the run already animated its own take before I chose mine, keep that clip on
   * its take and make one for mine; say so in 'What it did'"): re-read while the run goes on, never
   * with a take in flight (its clip would take the card). Each take tried once.
   */
  const clipOwedTried = new Set<string>();
  const keptClipOwed = (): { sceneId: string; runTake: string } | null => {
    const run = runOf()!;
    if (!deps.animate || !deps.savedScenes || !run.auto?.keep || !run.auto.animate) return null;
    if (run.current?.promptId || run.ahead?.promptId) return null;
    for (const [sceneId, runTake] of Object.entries(state.animated ?? {})) {
      const read = refreshScene(sceneId);
      if (read === 'deleted') {
        // Done with already: only out of the run's copy (never sent again).
        const { [sceneId]: _gone, ...rest } = state.animated ?? {};
        state.animated = rest;
        state.sceneTool = {
          ...state.sceneTool,
          scenes: (state.sceneTool.scenes ?? []).filter(scene => scene.id !== sceneId),
        };
        save();
        continue;
      }
      const scene = sceneOf(sceneId);
      const kept = scene?.keptTakeId;
      if (!scene || !kept || kept === runTake || clipOwedTried.has(`${sceneId}\u0000${kept}`))
        continue;
      if (
        !keptTakeNeedsClip(run, scene, state.sceneTool.scenes ?? [scene], { serverAnimates: true })
      )
        continue;
      return { sceneId, runTake };
    }
    return null;
  };

  /**
   * A Preview's next take, queued while `currentScene`'s renders: recorded as the run's `ahead`
   * before it is sent and with its job once queued. Not queued (ComfyUI said no): dropped — the
   * loop queues that Scene in turn.
   */
  /**
   * What each take queued ahead was rendered from (its prompt, settings, references), by job: the
   * checks need it once it becomes the current take. Without it every Final take queued ahead went
   * unchecked (s26, 2026-11-19: 42 of 43 "not checked"). Lost on a restart, as a take picked up
   * mid-render always was.
   */
  const aheadReports = new Map<string, ServerTakeReport>();
  /**
   * Two takes (intimate stills): the take runDayTake queued right behind this one, remembered with
   * the run's state so a restart waits for both. Each lands, is checked and is filed on its own.
   */
  /** Takes whose owner couldn't be recorded (said in What it did, counted). */
  let ownerUnrecorded = 0;
  /** A queued take's owner checked: one that couldn't be recorded is said, never only logged. */
  const checkJobOwner = (promptId: string, sceneId: string) => {
    if (!deps.jobOwnerRecorded || deps.jobOwnerRecorded(promptId)) return;
    ownerUnrecorded += 1;
    const note = `Owner: ${ownerUnrecorded} take${ownerUnrecorded === 1 ? '' : 's'} couldn’t be recorded as yours — each stays held until its check passes, and the administrator may see it after that.`;
    const latest = runOf()!;
    setRun(
      withRunLog(
        {
          ...latest,
          planNotes: [
            note,
            ...(latest.planNotes ?? []).filter(line => !line.startsWith('Owner: ')),
          ],
        },
        {
          at: now(),
          sceneId,
          event: 'flagged',
          detail: `${sceneOf(sceneId)?.name ?? 'A shot'}: whose take ${promptId} is couldn’t be recorded`,
        }
      )
    );
  };
  const rememberSecondTake = (first: string, sceneId: string) => {
    checkJobOwner(first, sceneId);
    // The pair's redo is queued (as a pair or not): the next redo of the Shot is one take.
    if (state.pairRedo?.[sceneId]) {
      const { [sceneId]: _queued, ...rest } = state.pairRedo;
      state.pairRedo = rest;
    }
    const still = activeStill(state);
    const second = still?.twoTakes?.promptId?.trim();
    if (!second || second === first || still?.promptId !== first) return;
    state.secondTakes = { ...(state.secondTakes ?? {}), [first]: second };
    checkJobOwner(second, sceneId);
    deps.onJob?.('queued', second, sceneId);
    // The second take counts as a take of its own against the run's take limit.
    setRun(withRunPairTake(runOf()!, sceneId));
  };
  /**
   * A Shot's first take in this run (Two takes makes a pair of it), or the pair rendered once more
   * because neither of the first could be shown. Any other redo is one take (the owner's rule,
   * 2026-12-14), ranked with the Shot's takes.
   */
  const firstTake = (sceneId: string) =>
    !runOf()?.attempts?.[sceneId] || state.pairRedo?.[sceneId] === true;
  /**
   * One take or a pair: a pair only for a first take, and only while the take limit has room for
   * both (a pair counts two). Left one take by the limit: said in What it did.
   */
  const oneTakeFor = (sceneId: string, asRun: SceneRun) => {
    if (!firstTake(sceneId)) return true;
    if (runTakesTaken(asRun) + 2 <= asRun.maxTakes) return false;
    const shot = sceneOf(sceneId);
    const pairs = shot
      ? runTakesPerShot({
          twoTakesIntimate: state.sceneTool.twoTakesIntimate === true,
          intimateEnabled: bundle.settings.intimateEnabled === true,
        })(shot) === 2
      : false;
    if (pairs) {
      setRun(
        withRunLog(runOf()!, {
          at: now(),
          sceneId,
          event: 'queued',
          detail: `${shot!.name}: one take, not two — the take limit has room for one`,
        })
      );
    }
    return true;
  };
  /**
   * A take held in the adult register (deps.holdTake) under its owner while the run checks it —
   * 'pending' from landing, then 'withheld' or let go (letTakeGo) by its own verdict — so no route
   * sends it to anyone else before its check. False when the hold couldn't be written (logged):
   * the take is then never shown.
   */
  const takeHoldBroken = new Set<string>();
  /** The redo line the pair being checked was queued with (read once, before either verdict). */
  let pairGateRedo: AdultGateCause | undefined;
  /** Takes that passed but whose hold couldn't be let go (said in What it did, counted). */
  let heldAfterPass = 0;
  /** Takes this run's own adult check passed. */
  const passedHere = new Set<string>();
  /** The adult check's list on a take, right before one is kept (keep-held.ts). */
  const heldNow: TakesHeld = take => {
    const promptId = take.promptId ?? take.id;
    if (!deps.stillHeld) return 'unread';
    let waits = false;
    try {
      const urls = takeAddresses(take);
      // One with no address: by its job alone.
      for (const url of urls.length ? urls : [undefined]) {
        const got = deps.stillHeld({ promptId, ...(url ? { url } : {}) });
        if (got && typeof got === 'object' && got.unreadable) return 'unread';
        const state = got && typeof got === 'object' ? got.state : got;
        if (state === 'withheld') return 'withheld';
        waits ||= Boolean(state);
      }
      if (!waits) return 'clear';
      return passedHere.has(promptId) || deps.passedInGallery?.(promptId)
        ? 'passed-waits'
        : 'waits';
    } catch {
      return 'unread';
    }
  };
  /** The takes this run kept that wait for nothing but the server's confirmation (their ids). */
  const keptOnlyToConfirm = async (run: SceneRun, scenes: SavedScene[]): Promise<Set<string>> => {
    const settled = new Set<string>();
    const silent = { count: 0 };
    for (const { take } of takesRunKept(run, scenes)) {
      const held = heldNow(take);
      if (held !== 'waits' && held !== 'passed-waits') continue;
      const asked = { promptId: take.promptId ?? take.id, urls: takeAddresses(take) };
      if (await deps.onlyConfirmationLeft?.(asked, silent).catch(() => false)) settled.add(take.id);
    }
    return settled;
  };
  const takeHold = (
    promptId: string,
    urls: readonly string[],
    hold: 'pending' | 'withheld'
  ): boolean => {
    if (!deps.holdTake) return true;
    try {
      for (const imageUrl of new Set(urls)) deps.holdTake({ promptId, imageUrl }, hold);
      return true;
    } catch (error) {
      console.error(`[scene-run] a take (${promptId}) could not be held:`, error);
      return false;
    }
  };
  /** A take that passed let go: 'refused' when any of its files was refused before. */
  const letTakeGo = async (
    promptId: string,
    urls: readonly string[]
  ): Promise<'gone' | 'refused' | 'failed'> => {
    if (!deps.holdTake) return 'gone';
    try {
      if (!deps.takePassed) throw new Error('nothing here can let it go');
      const left = await deps.takePassed({ promptId, imageUrls: [...new Set(urls)] });
      return left === 'withheld' ? 'refused' : 'gone';
    } catch (error) {
      console.error(`[scene-run] a take (${promptId}) could not be let go:`, error);
      return 'failed';
    }
  };
  /**
   * Two takes: the second take settled on the card's pair (when the card still shows it) and on
   * its Scene — filed once it passed the adult check, else marked failed or withheld, never filed.
   */
  /** A take whose check gave no answer: on its Scene's list at the check, not among its takes. */
  const listWaiting = (sceneId: string, promptId: string) => {
    state.sceneTool = {
      ...state.sceneTool,
      scenes: state.sceneTool.scenes?.map(entry =>
        entry.id === sceneId
          ? resolveRenderingTakes(
              entry.renderingTakeIds?.includes(promptId)
                ? entry
                : { ...entry, renderingTakeIds: [...(entry.renderingTakeIds ?? []), promptId] },
              [{ promptId, status: 'completed', adultCheck: { state: 'pending' } }],
              now()
            )
          : entry
      ),
    };
  };
  /** A held take never filed: its card still failed, and off its Scene's takes rendering. */
  const dropHeld = (sceneId: string, promptId: string, waits: boolean) => {
    markStill(state, promptId, { status: 'error', adultHold: waits ? 'checking' : 'withheld' });
    state.sceneTool = serverRunWriteBack(state.sceneTool, now());
    if (waits) return listWaiting(sceneId, promptId);
    state.sceneTool = {
      ...state.sceneTool,
      scenes: state.sceneTool.scenes?.map(entry =>
        entry.id === sceneId && entry.renderingTakeIds?.includes(promptId)
          ? resolveRenderingTakes(entry, [{ promptId, status: 'error' }], now())
          : entry
      ),
    };
  };
  const settleSecondTake = (
    sceneId: string,
    secondId: string,
    outcome: { imageUrl: string } | 'withheld' | 'waits' | 'failed'
  ) => {
    const passed = typeof outcome === 'object';
    const still = activeStill(state);
    if (still?.twoTakes?.promptId === secondId) {
      state.sceneTool = {
        ...state.sceneTool,
        stills: upsertDaySlotStill(state.sceneTool.stills, {
          ...still,
          twoTakes: passed
            ? { promptId: secondId, status: 'completed', imageUrl: outcome.imageUrl }
            : {
                promptId: secondId,
                status: 'error',
                ...(outcome === 'withheld' ? { adultHold: 'withheld' as const } : {}),
                ...(outcome === 'waits' ? { adultHold: 'checking' as const } : {}),
              },
        }),
      };
      state.sceneTool = serverRunWriteBack(state.sceneTool, now());
    }
    if (outcome === 'waits') return listWaiting(sceneId, secondId);
    // On its Scene (open or not): it lands there as a take handed off does, or drops out of the
    // takes still rendering.
    state.sceneTool = {
      ...state.sceneTool,
      scenes: state.sceneTool.scenes?.map(entry =>
        entry.id === sceneId
          ? resolveRenderingTakes(
              entry.renderingTakeIds?.includes(secondId)
                ? entry
                : { ...entry, renderingTakeIds: [...(entry.renderingTakeIds ?? []), secondId] },
              [
                passed
                  ? { promptId: secondId, status: 'completed', imageUrl: outcome.imageUrl }
                  : { promptId: secondId, status: 'error' },
              ],
              now()
            )
          : entry
      ),
    };
  };
  const queueAhead = async (currentScene: string) => {
    const now0 = runOf()!;
    // The next Scene as if the one in flight were done.
    const step = nextRunStep(
      {
        ...now0,
        current: undefined,
        outcomes: { ...(now0.outcomes ?? {}), [currentScene]: 'landed' },
      },
      state.sceneTool.scenes ?? [],
      now()
    );
    if (step.kind !== 'scene' || step.sceneId === currentScene) return;
    // A shot to cut from its moment's wide isn't rendered ahead: it waits for its master.
    if (deps.cutFromMaster && runMasterCuts(now0)[step.sceneId]) return;
    // The scene's first two-person take is in flight and its side isn't read yet: the next shot of
    // that scene that keeps the line (her alone, another two-shot) waits for it (screen-sides.ts).
    const inFlight = sceneOf(currentScene);
    const following = sceneOf(step.sceneId);
    const sideKey = screenSideKey(inFlight?.fromScript);
    if (
      inFlight &&
      following &&
      sideKey &&
      slotIsTwoShot(inFlight.slot) &&
      sideKey === screenSideKey(following.fromScript) &&
      !sceneScriptSides(state.sceneTool.scriptSides)[sideKey] &&
      (slotIsTwoShot(following.slot) || slotLooksOffFrame(following.slot))
    )
      return;
    const nextId = step.sceneId;
    // Re-read as saved before it is queued (3b): deleted, or now kept (skipped), it isn't.
    const read = refreshScene(nextId);
    if (read === 'deleted') {
      skipDeleted(nextId, following?.name ?? nextId);
      emit();
      return;
    }
    if (read === 'changed') {
      const again = nextRunStep(
        {
          ...runOf()!,
          current: undefined,
          outcomes: { ...(runOf()!.outcomes ?? {}), [currentScene]: 'landed' },
        },
        state.sceneTool.scenes ?? [],
        now()
      );
      if (again.kind !== 'scene' || again.sceneId !== nextId) return;
    }
    setRun({ ...runOf()!, ahead: { sceneId: nextId, at: now() } });
    save();
    const before = activeStill(state)?.promptId;
    const gateRedo = state.gateRedo?.[nextId];
    const result = await runServerTake(
      bundle,
      state,
      nextId,
      deps,
      {
        ...(gateRedo === 'bare' ? { coverageLine: true } : {}),
        ...(gateRedo === 'age' ? { strongAgeLine: true } : {}),
        ...(gateRedo === 'anatomy' ? { anatomyLine: true } : {}),
      },
      takeReviewHints(state, nextId),
      {
        oneTake: oneTakeFor(nextId, {
          ...now0,
          outcomes: { ...(now0.outcomes ?? {}), [currentScene]: 'landed' },
        }),
      }
    ).catch(() => ({ error: 'not queued' }) as Awaited<ReturnType<typeof runServerTake>>);
    const still = activeStill(state);
    const queued =
      still?.promptId && still.promptId !== before && still.status !== 'error'
        ? still.promptId
        : undefined;
    const { ahead: _tried, ...rest } = runOf()!;
    if (!queued || result.error) {
      setRun(rest);
      save();
      return;
    }
    deps.onJob?.('queued', queued, nextId);
    if (result.report) aheadReports.set(queued, result.report);
    setRun(
      withRunLog(
        { ...rest, ahead: { sceneId: nextId, promptId: queued, at: now() } },
        {
          at: now(),
          sceneId: nextId,
          event: 'queued',
          detail: queuedDetail(queued, result.report),
        }
      )
    );
    // After the run's record of it: the pair counts against the take limit there.
    rememberSecondTake(queued, nextId);
    emit({ scene: sceneOf(nextId) });
  };

  let run = runOf();
  if (!run) return null;
  if (run.state !== 'running') {
    run = withRunLog(
      { ...run, state: 'running', startedAt: run.startedAt ?? now() },
      { at: now(), event: 'resumed', detail: 'on the server' }
    );
    setRun(run);
    emit();
  }
  // It re-reads each Scene as saved (3b): What it did leaves your kept take's clip to it.
  if (deps.savedScenes && !runOf()!.readsSaved) setRun({ ...runOf()!, readsSaved: true });
  // A hosted LLM picked in Settings: its checks asked the server's LLM (run-check-llm-server.ts).
  // Said once in What it did — the provider's name only.
  const checkLlmNote = runCheckLlmNote(bundle.queue?.shared);
  if (checkLlmNote && !(runOf()!.planNotes ?? []).includes(checkLlmNote)) {
    const latest = runOf()!;
    setRun({ ...latest, planNotes: [...(latest.planNotes ?? []), checkLlmNote] });
  }
  // Its ComfyUI address isn't one the server uses: rendered on the server's. First, so the page's
  // limit on these notes never drops it.
  const comfyNote = runComfyNote(bundle);
  if (comfyNote && !(runOf()!.planNotes ?? []).includes(comfyNote)) {
    const latest = runOf()!;
    setRun({ ...latest, planNotes: [comfyNote, ...(latest.planNotes ?? [])] });
  }
  // Check poses (Auto-review off) not in the run's own settings — the bundle as the page sent
  // it, before the server fills the page's defaults in (runTakeState): nothing checked, said once.
  const sentTool = (bundle.page?.sceneTool ?? null) as Partial<SceneToolCache> | null;
  const checkPosesSet = typeof sentTool?.redoPoseMisses === 'boolean';
  const checkPosesNote = deps.checkPose
    ? runCheckPosesMissingNote({
        redoPoseMisses: sentTool?.redoPoseMisses,
        autoReviewStills: state.sceneTool.autoReviewStills,
      })
    : '';
  if (checkPosesNote && !(runOf()!.planNotes ?? []).includes(checkPosesNote)) {
    const latest = runOf()!;
    setRun({ ...latest, planNotes: [...(latest.planNotes ?? []), checkPosesNote] });
  }

  // How every line is said, asked before the first take: ComfyUI is idle now, so the LLM has
  // room; asked per clip mid-run, its load failed beside ComfyUI's models (2026-12-06).
  if (deps.prepareDeliveries && !state.deliveries) {
    const prepared = await deps.prepareDeliveries(bundle, runOf()).catch(() => null);
    if (prepared) {
      state.deliveries = prepared;
      const note = runDeliveriesNote(prepared);
      const latest = runOf()!;
      if (note) setRun({ ...latest, planNotes: [...(latest.planNotes ?? []), note] });
      emit();
    }
  }

  for (;;) {
    const stop = deps.shouldStop?.();
    if (stop) {
      const latest = runOf()!;
      setRun(
        withRunLog(
          {
            ...latest,
            state: stoppedState(stop),
            ...(stop === SERVER_RUN_CANCELLED ? {} : { stopReason: stop }),
          },
          {
            at: now(),
            event: stoppedState(stop) === 'cancelled' ? 'cancelled' : 'paused',
            detail: stop,
          }
        )
      );
      emit();
      return runOf()!;
    }
    // A Preview's take queued ahead: next in line once the one before it settled (its job is
    // known — a restart waits for it too; one never queued is dropped and queued in turn).
    const promoted = runOf()!;
    if (!promoted.current && promoted.ahead) {
      const { ahead, ...rest } = promoted;
      setRun(ahead.promptId ? { ...rest, current: ahead } : rest);
    }
    // A take you kept after the run animated its own, with no clip: animated now (3b).
    const owed = keptClipOwed();
    if (owed) {
      const before = sceneOf(owed.sceneId)!;
      const yours = before.keptTakeId!;
      clipOwedTried.add(`${owed.sceneId}\u0000${yours}`);
      await animateKept(owed.sceneId, before.name);
      const after = sceneOf(owed.sceneId) ?? before;
      const at = (id: string) => after.takes.findIndex(take => take.id === id) + 1;
      const made = Boolean(after.takes.find(take => take.id === yours)?.clipUrl);
      const runs = at(owed.runTake);
      // Set aside (talked on every try): its own line in What it did says so already.
      const setAside = takeClipRejected(after.takes.find(take => take.id === yours));
      if (!setAside)
        setRun(
          withRunLog(runOf()!, {
            at: now(),
            sceneId: owed.sceneId,
            event: made ? 'animated' : 'failed',
            detail: made
              ? `${after.name}: animated your kept take ${at(yours)}${runs ? `; the run’s take ${runs} keeps its clip` : ''}`
              : `${after.name}: your kept take ${at(yours)}’s ${clipFailedText(
                  runOf()!.clipFailed?.[owed.sceneId]?.reason ?? clipFailedReason('unknown')
                )}`,
          })
        );
      emit({ scene: after });
      continue;
    }
    // A clip that waited for its still's adult check, let go since: made now, never with a take in
    // flight (its clip would take the card).
    const waited = runOf()!.current?.promptId || runOf()!.ahead?.promptId ? null : clipWaitDone();
    if (waited && waited !== 'waits') {
      const { sceneId } = waited;
      // As saved now: your own keep, line or delete since decides first.
      const read = refreshScene(sceneId);
      const scene = sceneOf(sceneId);
      const wait = clipWaits.get(sceneId)!;
      clipWaits.delete(sceneId);
      const take = scene?.takes.find(entry => entry.id === wait.takeId);
      const madeSince = take?.clipUrl && take.clipUrl !== wait.clipUrl;
      if (read === 'deleted' || !scene || scene.keptTakeId !== wait.takeId || madeSince) {
        continue;
      }
      // Approved by you since the wait began: the clip it has is the one you saw, and it stays.
      if (take?.clipUrl && take.review === 'approved' && !wait.approved) {
        setRun(
          withRunLog(runOf()!, {
            at: now(),
            sceneId,
            event: 'animated',
            detail: `${scene.name}: you approved it meanwhile — its clip stays, not made again`,
          })
        );
        emit({ scene });
        continue;
      }
      // No clip wanted any more (place only now, its line gone): what was said of it stays. Asked
      // without the clip it has, set aside or not: that one was to be made again.
      const asked: SavedScene = {
        ...scene,
        takes: scene.takes.map(({ rejectedClip: _aside, clipUrl, ...entry }) =>
          clipUrl && entry.id !== wait.takeId ? { ...entry, clipUrl } : entry
        ),
      };
      if (
        !keptTakeNeedsClip(runOf()!, asked, state.sceneTool.scenes ?? [asked], {
          serverAnimates: true,
        })
      ) {
        continue;
      }
      clipWaited.add(`${sceneId}\u0000${wait.takeId}`);
      const { [sceneId]: _said, ...flagged } = runOf()!.flagged ?? {};
      setRun(
        withRunLog(
          {
            ...runOf()!,
            flagged: wait.flagged ? { ...flagged, [sceneId]: wait.flagged } : flagged,
          },
          {
            at: now(),
            sceneId,
            event: 'redo',
            detail: `${scene.name}: its still’s check is done — its clip is made ${wait.clipUrl ? 'again ' : ''}now`,
          }
        )
      );
      await animateKept(sceneId, scene.name);
      if (runOf()!.outcomes?.[sceneId] === 'failed') recordClipOutcome(sceneId, scene.name);
      emit({ scene: sceneOf(sceneId) });
      continue;
    }
    let latest = runOf()!;
    const savedScenes = state.sceneTool.scenes;
    const allScenes = savedScenes ?? [];
    // A kept take with no clip, on a run that animates (Short's Animate the ticked moments): its
    // clip is made here, no new still.
    const step = nextRunStep(
      latest,
      allScenes,
      now(),
      deps.animate
        ? scene => keptTakeNeedsClip(latest, scene, allScenes, { serverAnimates: true })
        : undefined
    );
    if (step.kind === 'done') {
      // Through its shots, a clip still waiting for its still's check: looked at again for a few
      // minutes, then left as it is (its shot says why). Never past the run's own time limit.
      if (waited === 'waits' && step.reason !== 'time-limit' && clipWaitPolls < STILL_CHECK_POLLS) {
        if (!clipWaitPolls) {
          const count = clipWaits.size;
          setRun(
            withRunLog(latest, {
              at: now(),
              event: 'finished',
              detail: `waiting up to 3 minutes for the check of ${count} still${count === 1 ? '' : 's'}, to make ${count === 1 ? 'its clip' : 'their clips'}`,
            })
          );
          emit();
        }
        clipWaitPolls += 1;
        await sleep(STILL_CHECK_POLL_MS);
        continue;
      }
      const settled = await keptOnlyToConfirm(latest, allScenes);
      // Paused, or another shot to make, meanwhile: decided again.
      if (runOf() !== latest || state.sceneTool.scenes !== savedScenes) continue;
      const {
        current: _current,
        ahead: _ahead,
        ...rest
      } = withRunKeptStillHeld(
        latest,
        allScenes,
        take => {
          const held = heldNow(take);
          const waits = held === 'waits' || held === 'passed-waits';
          return waits && settled.has(take.id) ? 'clear' : held;
        },
        now()
      );
      setRun(
        withRunLog(
          { ...rest, state: 'done' },
          { at: now(), event: 'done', detail: (step.reason ?? 'finished').replace('-', ' ') }
        )
      );
      emit();
      return runOf()!;
    }
    const sceneId = step.sceneId;
    // Re-read as saved before it is rendered or animated (3b): the current shot, the take you keep.
    // Changed: its step is decided again on the copy as saved.
    if (step.kind !== 'animate-preview' && !takeInFlight(sceneId)) {
      const read = refreshScene(sceneId);
      if (read === 'deleted') {
        skipDeleted(sceneId, sceneOf(sceneId)?.name ?? sceneId);
        emit();
        continue;
      }
      if (read === 'changed') continue;
      latest = runOf()!;
    }
    const scene = sceneOf(sceneId);
    if (!scene) {
      setRun(withRunOutcome(latest, sceneId, 'skipped', 'the shot is gone', now()));
      emit();
      continue;
    }
    if (step.kind === 'animate-preview') {
      const result = await animatePreview(sceneId, step.takeId, scene.name);
      const ok = result === true;
      setRun(
        withRunOutcome(
          runOf()!,
          sceneId,
          ok ? 'landed' : 'failed',
          ok
            ? `${scene.name}: preview animated (Draft)`
            : `${scene.name}: ${clipFailedText(result ? result.reason : clipFailedReason('unknown'))}`,
          now()
        )
      );
      emit({ scene: sceneOf(sceneId) });
      continue;
    }
    // Your kept take, its clip made before you changed the line: left as you chose it.
    if (step.kind === 'kept-stale') {
      setRun(
        withRunOutcome(
          withRunStaleKept(runOf()!, scene),
          sceneId,
          'skipped',
          `${scene.name}: your kept take’s clip was made before the line changed — not animated over your choice`,
          now()
        )
      );
      emit({ scene });
      continue;
    }
    if (step.kind === 'animate') {
      await animateKept(sceneId, scene.name);
      recordClipOutcome(sceneId, scene.name);
      emit({ scene: sceneOf(sceneId) });
      continue;
    }

    // A covered moment's shot (Cover this moment): cut from the moment's wide once that is kept,
    // its detail given back — the same room, light and sides as the wide. When it can't be (no
    // kept wide, a master with no detail-pass settings, the cut failed) it is rendered on its own
    // below, and the run says why.
    const cutPlan = runMasterCuts(latest)[sceneId];
    const inFlight = latest.current?.sceneId === sceneId && Boolean(latest.current.promptId);
    if (cutPlan && deps.cutFromMaster && !inFlight) {
      const master = sceneOf(cutPlan.master);
      const masterTake = master ? keptTakeOf(master) : undefined;
      const tried = masterTake
        ? await deps
            .cutFromMaster({
              masterUrl: masterTake.imageUrl,
              masterEntryId: masterTake.id,
              cut: { who: cutPlan.who, shot: cutPlan.shot },
              shot: scene.name,
            })
            .catch(
              error =>
                ({
                  reason: error instanceof Error ? error.message : 'the cut failed',
                }) as {
                  imageUrl?: string;
                  reason?: string;
                  noDetail?: boolean;
                  interrupted?: boolean;
                }
            )
        : { reason: 'its wide has no kept take' };
      const { [sceneId]: _done, ...cutsLeft } = runOf()!.masterCuts ?? {};
      if (tried.imageUrl) {
        // What it was cut from (stale takes): the shot as it was when the cut was asked for, and
        // the master take it came from — marked when either changes.
        const takeId = `master-${cutPlan.who}-${cutPlan.shot}-${now().toString(36)}`;
        const take = {
          id: takeId,
          // Its id is its job id too, as Shoot from the masters' cuts (withKeptNewTake): the card's
          // still carries it, so its clip knows who the cut shows (masterCutWhoOf).
          promptId: takeId,
          imageUrl: tried.imageUrl,
          ...(master ? masterCutMadeFrom(scene, master, masterTake) : {}),
          at: now(),
        };
        // Your kept take, stale (its shot or its master take changed): it stays kept, the cut
        // beside it (the user's rule 2026-12-07) — as a rendered take would be.
        const filed = sceneOf(sceneId) ?? scene;
        const allScenes = state.sceneTool.scenes ?? [filed];
        const yoursStale = Boolean(keptStaleOfYours(filed, allScenes));
        const withTake = { ...filed, takes: [...filed.takes, take], updatedAt: now() };
        const kept = yoursStale ? withTake : keepSceneTake(withTake, take.id, now(), 'run');
        state.sceneTool = {
          ...state.sceneTool,
          scenes: upsertScene(state.sceneTool.scenes ?? [], kept),
        };
        const logged = withRunLog(
          { ...runOf()!, masterCuts: cutsLeft },
          {
            at: now(),
            sceneId,
            event: 'kept',
            detail: `${scene.name}: cut from its wide (${cutPlan.who === 'both' ? 'the two of them' : cutPlan.who === 'lead' ? 'her' : 'the other one'}, ${cutPlan.shot})${yoursStale ? ' — your kept take stays kept' : ''}`,
          }
        );
        const next = withRunOutcome(
          yoursStale ? withRunStaleKept(logged, filed, take.id, allScenes) : logged,
          sceneId,
          'landed',
          `${scene.name}: done`,
          now()
        );
        setRun(next);
        emit({ scene: kept });
        if (yoursStale) continue;
        if (
          deps.animate &&
          keptTakeNeedsClip(next, kept, state.sceneTool.scenes ?? [kept], { serverAnimates: true })
        ) {
          await animateKept(sceneId, scene.name);
        }
        continue;
      }
      if (tried.interrupted) {
        // Stopped in ComfyUI (Interrupt queue): as a stopped take — the shot failed and the run
        // pauses there, its cut still planned for Resume; never rendered on its own at once
        // (the owner's rule, 2026-12-15).
        const why = 'its cut from the wide was stopped in ComfyUI';
        setRun({
          ...withRunOutcome(runOf()!, sceneId, 'failed', `${scene.name}: ${why}`, now()),
          state: 'paused',
          stopReason: `${scene.name}’s take failed (${why}) — the run stopped there.`,
        });
        emit({ scene: sceneOf(sceneId) });
        return runOf()!;
      }
      const why = tried.noDetail
        ? 'its wide has no Qwen-Image 2.1 settings to give a cut its detail back (a plain cut is softer)'
        : (tried.reason ?? 'the cut failed');
      setRun(
        withRunLog(
          { ...runOf()!, masterCuts: cutsLeft },
          {
            at: now(),
            sceneId,
            event: 'finished',
            detail: `${scene.name}: not cut from its wide — ${why}; rendered on its own`,
          }
        )
      );
      emit();
      // Round again: its plan is gone, so it renders as any shot (from the run as it is now).
      continue;
    }

    // Its take: the one in flight (picked up after a restart) — never a second.
    let promptId = latest.current?.sceneId === sceneId ? latest.current.promptId : undefined;
    // A take queued ahead keeps what it was rendered from; one picked up after a restart has none.
    let report: ServerTakeReport | undefined = promptId ? aheadReports.get(promptId) : undefined;
    if (promptId) aheadReports.delete(promptId);
    if (!promptId) {
      setRun({ ...latest, current: { sceneId, at: now() } });
      save();
      const before = activeStill(state)?.promptId;
      // A take the adult check withheld is redone once with the line it needs (as on the page).
      const gateRedo = state.gateRedo?.[sceneId];
      const result = await runServerTake(
        bundle,
        state,
        sceneId,
        deps,
        {
          ...(gateRedo === 'bare' ? { coverageLine: true } : {}),
          ...(gateRedo === 'age' ? { strongAgeLine: true } : {}),
          ...(gateRedo === 'anatomy' ? { anatomyLine: true } : {}),
          ...(oomRetryAt.has(sceneId) ? { qualityProfile: oomRetryAt.get(sceneId)!.profile } : {}),
        },
        takeReviewHints(state, sceneId),
        { oneTake: oneTakeFor(sceneId, runOf()!) }
      );
      report = result.report;
      // Tried again at a lower quality: the page's own line on the take (oom-retry.ts).
      const lower = oomRetryAt.get(sceneId);
      oomRetryAt.delete(sceneId);
      if (lower && report) {
        report = {
          ...report,
          queueNotes: [...new Set([...(report.queueNotes ?? []), lower.note])],
        };
      }
      const still = activeStill(state);
      const queued =
        still?.promptId && still.promptId !== before && still.status !== 'error'
          ? still.promptId
          : undefined;
      if (!queued) {
        const paused = pausedNotQueued(runOf()!, sceneId, scene.name, result.error, now());
        setRun(paused);
        emit({ scene: sceneOf(sceneId) });
        // ComfyUI restarting, say: on the server nobody presses Resume — it tries again in a
        // while, as many times as pausedNotQueued allows (then the Scene is failed, or it stops).
        if (paused.state !== 'paused' || deps.shouldStop?.()) {
          if (paused.state === 'paused') return runOf()!;
          continue;
        }
        await sleep(deps.notQueuedRetryMs ?? 30_000);
        if (deps.shouldStop?.()) return runOf()!;
        const { stopReason: _why, ...rest } = runOf()!;
        setRun({ ...rest, state: 'running' });
        continue;
      }
      promptId = queued;
      deps.onJob?.('queued', promptId, sceneId);
      rememberSecondTake(promptId, sceneId);
      setRun(
        withRunLog(
          { ...runOf()!, current: { sceneId, promptId, at: now() } },
          {
            at: now(),
            sceneId,
            event: 'queued',
            // What the queue changed in its graph, said where the run records the take.
            detail: queuedDetail(promptId, report),
          }
        )
      );
      emit({ scene: sceneOf(sceneId) });
    }

    // The next Scene's take queued now, so ComfyUI goes straight on to it (run-tier.ts): a
    // Preview's draft, and a Final's too — its checks then run while the next one renders (s25,
    // 2026-11-19: ComfyUI sat idle 16 s a Scene, 11.8 of 75 min, while each take was checked).
    if (!runOf()!.ahead) await queueAhead(sceneId);

    // Wait for it to land (the watcher follows a job ComfyUI queued again).
    const waitLanded = (jobId: string) =>
      waitForJob(jobId, sceneId, deps, sleep, now, requeued => {
        setRun(
          withRunLog(runOf()!, {
            at: now(),
            sceneId,
            event: 'resumed',
            detail: `ComfyUI lost ${jobId} — queued it again as ${requeued}`,
          })
        );
        emit();
      });
    // Paused with the take still in flight: picked up again, the run waits for it (a ComfyUI
    // restarted since lost it, so it is queued again from its graph).
    const pausedInFlight = (landed: 'stopped' | 'unresponsive') => {
      const why =
        landed === 'unresponsive'
          ? comfyUnresponsiveReason(
              Math.round((deps.unresponsiveMs ?? COMFY_UNRESPONSIVE_MS) / 60_000)
            )
          : (deps.shouldStop?.() ?? 'stopped');
      setRun({
        ...runOf()!,
        state: stoppedState(why),
        ...(why === SERVER_RUN_CANCELLED ? {} : { stopReason: why }),
      });
      emit({ scene: sceneOf(sceneId) });
      return runOf()!;
    };
    const landed = await waitLanded(promptId);
    if (landed === 'stopped' || landed === 'unresponsive') return pausedInFlight(landed);
    // A take ComfyUI said failed is settled too (a landed one is, as it lands); one the run gave
    // up waiting for is not — ComfyUI may still write it.
    if (comfyReportedFailure(landed)) deps.onJob?.('landed', promptId, sceneId, landed);
    // Two takes: the second take, queued right behind it, is waited for too — both land before
    // either is checked, so a pause never leaves one of the pair checked and the other not.
    const secondId = state.secondTakes?.[promptId];
    // Held from the moment it lands, before anything else (the second of a pair may render a
    // while yet, or the run be paused while it does).
    takeHoldBroken.clear();
    const firstLandedUrl = landed.status === 'completed' ? comfyOutputViewUrl(landed) : null;
    if (firstLandedUrl && !takeHold(promptId, [firstLandedUrl], 'pending')) {
      takeHoldBroken.add(promptId);
    }
    const landedSecond = secondId ? await waitLanded(secondId) : undefined;
    if (landedSecond === 'stopped' || landedSecond === 'unresponsive')
      return pausedInFlight(landedSecond);
    if (secondId && landedSecond && comfyReportedFailure(landedSecond)) {
      deps.onJob?.('landed', secondId, sceneId, landedSecond);
    }
    // What the take was queued with (its prompt as sent, the engine it ran on): on its Gallery
    // entry whether it landed or failed — a failed take is the one looked into (#318).
    const engine = runTierEngine(runOf()) ?? bundle.queue?.shared.model;
    const provenance: Pick<RunPatchTake, 'prompt' | 'model'> = {
      ...(report?.prompt ? { prompt: report.prompt } : {}),
      ...(engine ? { model: engine } : {}),
    };
    // Where a take's job ran, for the page to ask after it there: picked up after a restart, that
    // can be another pool member than this start's (#633).
    const jobComfyUrl = (status: ComfyPromptStatus) => status.comfyUrl?.trim() || deps.comfyUrl;
    /**
     * A landed take, finished, filed and checked as the page's are: through the adult-appearance
     * gate first, then its checks and Auto-review — the take for the page, or why it was withheld.
     * Two takes (the owner's rule, 2026-12-14): the second take goes through all of it as well.
     */
    const landTake = async (
      promptId: string,
      landed: ComfyPromptStatus,
      landedUrl: string,
      second = false,
      paired = second
    ): Promise<TakeLanding> => {
      let imageUrl = landedUrl;
      // Every take is held in the adult register from landing (takeHold) until its own
      // verdict: any picture it is finished into is held with it.
      const heldUrls = [landedUrl];
      let holdBroken = takeHoldBroken.has(promptId);
      // A two-person take: the partner's face finished against the crop they were sent, before the
      // take is filed (its picture is the finished one). A Preview is a draft: left as it is.
      let partnerFace: number | undefined;
      if (deps.finishPartner && report?.partnerFace && runOf()?.tier !== 'preview') {
        const finished = await deps
          .finishPartner({ imageUrl, report })
          .catch((): PartnerFinishOutcome => null);
        if (finished?.imageUrl) imageUrl = finished.imageUrl;
        if (finished?.similarity !== undefined) partnerFace = finished.similarity;
        if (finished?.note) {
          setRun(
            withRunLog(runOf()!, {
              at: now(),
              sceneId,
              event: 'finished',
              detail: `${scene.name}: ${finished.note}`,
            })
          );
        }
      }

      // As the page: her marks (repaired when one is missing), then Face finish — on the picture
      // the checks and Auto-review then look at.
      const logged = (detail: string) =>
        setRun(withRunLog(runOf()!, { at: now(), sceneId, event: 'finished', detail }));
      let marks: MarksRepairOutcome = null;
      if (deps.repairMarks && report && runOf()?.tier !== 'preview') {
        const adultCheckAhead = serverTakeNeedsAdultCheck({
          mood: dayPlayedMood(
            sceneOf(sceneId)?.dayMood ?? report.toolSettings.dayMood,
            bundle.settings.intimateEnabled === true
          ),
          prompt: report.prompt,
          placeOnly: sceneOf(sceneId)?.slot.placeOnly,
        });
        marks = await deps
          .repairMarks({ imageUrl, report, adultCheckAhead })
          .catch((error: unknown) => ({
            unchecked: llmFailureReason(error),
            note: 'her marks couldn’t be checked',
          }));
        if (marks?.imageUrl) imageUrl = marks.imageUrl;
        if (marks && ('unchecked' in marks || marks.imageUrl || marks.marksMissing))
          logged(`${scene.name}: ${marks.note}`);
      }
      // What the marks repair found, for the review-set harness: a pass leaves nothing on the take.
      const marksState: 'pass' | 'miss' | 'could-not-check' | undefined = !marks
        ? undefined
        : 'unchecked' in marks
          ? 'could-not-check'
          : marks.marksMissing
            ? 'miss'
            : 'pass';
      const recordTake = (take: RunPatchTake) => {
        if (!deps.recordReviewTake) return;
        try {
          deps.recordReviewTake({
            take,
            sceneId,
            scene: scene.name,
            second,
            ...(report ? { report } : {}),
            ...(marksState ? { marks: marksState } : {}),
          });
        } catch {
          // The harness's log never stops a run.
        }
      };
      let faceFinished = false;
      if (deps.finishLead && report && runOf()?.tier !== 'preview') {
        const finished = await deps.finishLead({ imageUrl, report }).catch(() => null);
        if (finished?.imageUrl) {
          imageUrl = finished.imageUrl;
          faceFinished = true;
        }
        if (finished?.note) logged(`${scene.name}: ${finished.note}`);
      }

      // Landed. Filed on the card and its Scene only once it passed the adult check (below):
      // never before, not even in the run's saved state (a throw mid-check saves it).
      deps.onJob?.('landed', promptId, sceneId, landed);
      const fileLanded = () => {
        if (!second) {
          markStill(state, promptId, {
            status: 'completed',
            imageUrl,
            // Face-finished (dayStillIsFaceFinished): the page doesn't finish it again.
            ...(faceFinished ? { finishedUrl: imageUrl, finishedFor: promptId } : {}),
          });
          state.sceneTool = serverRunWriteBack(state.sceneTool, now());
          // Its Scene isn't the open one (a Preview's next take opened another): it lands there, as a
          // take handed off lands on its Scene (resolveRenderingTakes).
          if (state.sceneTool.activeSceneId !== sceneId) {
            state.sceneTool = {
              ...state.sceneTool,
              scenes: state.sceneTool.scenes?.map(entry =>
                entry.id === sceneId
                  ? resolveRenderingTakes(
                      entry.renderingTakeIds?.includes(promptId)
                        ? entry
                        : {
                            ...entry,
                            renderingTakeIds: [...(entry.renderingTakeIds ?? []), promptId],
                          },
                      [{ promptId, status: 'completed', imageUrl }],
                      now()
                    )
                  : entry
              ),
            };
          }
        }
        // Rendered as saved while another version waits for your choice (3b): said on the take.
        if (waitingFor.has(sceneId)) {
          const landedOn = sceneOf(sceneId);
          const made = landedOn?.takes.find(entry => (entry.promptId ?? entry.id) === promptId);
          if (landedOn && made && !made.note) {
            state.sceneTool = {
              ...state.sceneTool,
              scenes: upsertScene(
                state.sceneTool.scenes ?? [],
                setSceneTakeNotes(landedOn, made.id, { note: VERSION_WAITING_TAKE_NOTE }, now())
              ),
            };
          }
        }
      };
      // The adult-appearance gate, before anything else looks at the take (useDayAdultGate's rule):
      // an adult-mood take that doesn't read clearly adult — or, on a clothed mood, shows bare
      // skin — is withheld for good, taken off its Scene, and the Scene rendered once more.
      // The Scene's own mood: what the page plays it as when it opens it.
      const mood = dayPlayedMood(
        sceneOf(sceneId)?.dayMood ?? report?.toolSettings.dayMood,
        bundle.settings.intimateEnabled === true
      );
      let adultCheck: RunPatchTake['adultCheck'];
      // What the picture is decides, never a setting that says Everyday (adult-check-needed.ts):
      // the mood as played, or adult words in the prompt sent — with Intimate off an adult beat
      // plays as Everyday and used to go unchecked (2026-12-06). An establishing shot of the empty
      // place has nobody to judge (s20: one was withheld for an unreadable answer about no one),
      // unless its own words are adult.
      // The picture check (nudity-classifier.ts) on a take its words and mood didn't send to the
      // gate: a flag — or no read — sends it there all the same (2026-12-07).
      const wordsAsk = serverTakeNeedsAdultCheck({
        mood,
        prompt: report?.prompt,
        placeOnly: sceneOf(sceneId)?.slot.placeOnly,
      });
      const pictureRead =
        !wordsAsk && deps.pictureCheck
          ? await deps
              .pictureCheck({ imageUrl })
              .catch((): NudityRead => ({ flag: 'unknown', why: 'the picture check failed' }))
          : null;
      const pictureMark =
        pictureRead && pictureRead.flag !== 'clean'
          ? {
              picture: {
                flag: pictureRead.flag,
                ...(typeof pictureRead.score === 'number' ? { score: pictureRead.score } : {}),
              },
            }
          : {};
      if (imageUrl !== landedUrl) {
        heldUrls.push(imageUrl);
        if (!takeHold(promptId, [imageUrl], 'pending')) holdBroken = true;
      }
      const withhold = (
        decision: AdultGateDecision,
        marks: Partial<NonNullable<RunPatchTake['adultCheck']>>
      ): TakeLanding => {
        const cause = decision.cause ?? 'age';
        // No answer: it stays 'pending' in the register (its hold is written), for another look.
        const waits = cause === 'unchecked' && !holdBroken;
        if (!waits) state.sceneTool = withoutSceneTake(state.sceneTool, sceneId, promptId);
        // Filed hidden, with what it was queued with (its prompt, the engine) as a kept
        // take is — what the owner looks into on a withheld one (#326).
        const withheldEngine = runTierEngine(runOf()) ?? bundle.queue?.shared.model;
        const withheld: RunPatchTake = {
          promptId,
          sceneId,
          status: 'completed',
          imageUrl,
          comfyUrl: jobComfyUrl(landed),
          ...(report?.prompt ? { prompt: report.prompt } : {}),
          ...(withheldEngine ? { model: withheldEngine } : {}),
          adultCheck: waits
            ? { state: 'pending', sweep: true, reason: decision.reason, ...marks }
            : { state: 'withheld', reason: decision.reason, cause, ...marks },
          ...queueNotesOf(report),
          ...takeRecordsOf(report, promptId),
        };
        if (!waits) takeHold(promptId, heldUrls, 'withheld');
        recordTake(withheld);
        // Never filed: off the card (and out of its Scene's takes still rendering).
        if (!second) dropHeld(sceneId, promptId, waits);
        if (waits) return { kind: 'waits', reason: decision.reason, take: withheld };
        return { kind: 'withheld', decision, cause, take: withheld };
      };
      if (
        wordsAsk ||
        holdBroken ||
        pictureRead?.flag === 'adult' ||
        pictureRead?.flag === 'unknown'
      ) {
        // A pair's takes are both the try they were queued as (its redo line), whatever the
        // first's verdict did to the Scene's redo since.
        const redoneFor = paired ? pairGateRedo : state.gateRedo?.[sceneId];
        // The anatomy question, on a nude mood's take (anatomy-check.ts).
        const anatomy: AnatomyAsk | null = dayMoodMustStayClothed(mood)
          ? null
          : { cast: anatomyCastFromPrompt(report?.prompt) };
        // A hold that couldn't be written: never shown, as a check that couldn't run.
        const decision: AdultGateDecision = holdBroken
          ? {
              verdict: 'withhold',
              reason: 'its adult check hold could not be recorded',
              cause: 'unchecked',
            }
          : deps.adultGate
            ? await deps
                .adultGate({
                  imageUrl,
                  clothed: dayMoodMustStayClothed(mood),
                  strongTake: redoneFor === 'age',
                  coveredTake: redoneFor === 'bare',
                  backdropTake: redoneFor === 'backdrop',
                  place: sceneOf(sceneId)?.slot.location,
                  anatomy,
                  anatomyTake: redoneFor === 'anatomy',
                })
                .catch(error => adultGateCouldNotRun(llmFailureReason(error)))
            : // No check wired in: withheld, never kept unchecked (2026-12-06).
              adultGateCouldNotRun('no adult check on this server');
        const marks = {
          ...pictureMark,
          ...(redoneFor === 'age' ? { strong: true } : {}),
          ...(redoneFor === 'bare' ? { covered: true } : {}),
          ...(redoneFor === 'anatomy' ? { anatomy: true } : {}),
        };
        // Only a pass is kept: a take the check couldn't look at is withheld (2026-12-06).
        if (decision.verdict === 'pass') {
          adultCheck = {
            state: 'passed',
            reason: decision.reason,
            ...marks,
            ...(decision.flag ? { flag: decision.flag } : {}),
          };
          // Kept, flagged for review: keep-best lists it (episode-run.ts takeCheckAdvisories).
          if (decision.flag === 'anatomy') {
            state.checks[promptId] = withPlayChecks(
              state.checks[promptId],
              { anatomyMiss: true },
              now()
            );
          }
          if (state.gateRedo?.[sceneId]) {
            const { [sceneId]: _done, ...rest } = state.gateRedo;
            state.gateRedo = rest;
          }
        } else {
          return withhold(decision, marks);
        }
      }

      // Passed the adult check (or none was asked for it): filed, and its hold let go.
      const left = await letTakeGo(promptId, heldUrls);
      // Refused before: withheld, whatever this run's check said.
      if (left === 'refused') {
        return withhold({ verdict: 'withhold', reason: REFUSED_BEFORE_WHY }, pictureMark);
      }
      if (!second) fileLanded();
      if (left === 'failed') {
        heldAfterPass += 1;
        const note = `Held: ${heldAfterPass} take${heldAfterPass === 1 ? '' : 's'} the run let through stay held (the hold couldn’t be let go) — films and exports refuse them until they are checked again.`;
        const latest = runOf()!;
        setRun(
          withRunLog(
            {
              ...latest,
              planNotes: [
                note,
                ...(latest.planNotes ?? []).filter(line => !line.startsWith('Held: ')),
              ],
            },
            {
              at: now(),
              sceneId,
              event: 'flagged',
              detail: `${scene.name}: a take the run let through stays held — its hold couldn’t be let go`,
            }
          )
        );
      }
      if (second) settleSecondTake(sceneId, promptId, { imageUrl });
      const tier = runOf()?.tier;
      // A preview (run-tier.ts): marked on its Scene, and not checked — the animatic's draft.
      if (tier === 'preview') state.sceneTool = markPreviewTake(state.sceneTool, sceneId, promptId);
      // Nothing of its scene in this Short to hold its room against: said once a shot.
      if (
        tier !== 'preview' &&
        report &&
        !report.slot.placeOnly &&
        deps.roomToCompare?.(state, sceneId) === 'none'
      ) {
        const detail = `${scene.name}: ${ROOM_NOT_COMPARED}`;
        if (!runOf()!.log.some(line => line.sceneId === sceneId && line.detail === detail)) {
          setRun(withRunLog(runOf()!, { at: now(), sceneId, event: 'finished', detail }));
        }
      }
      const checks =
        tier === 'preview'
          ? undefined
          : await deps
              .checkTake({
                promptId,
                imageUrl,
                sceneId,
                ...(marks ? { marksDone: true } : {}),
                ...(report ? { report } : {}),
                state,
                bundle,
              })
              .catch(() => undefined);
      if (checks) state.checks[promptId] = withPlayChecks(state.checks[promptId], checks, now());
      if (report?.prompt)
        state.takePrompts = { ...(state.takePrompts ?? {}), [promptId]: report.prompt };
      // What the marks repair left wrong (a miss counts, as the after-checks' own), or that it
      // couldn't read her marks at all (unchecked, with why).
      if (marks && 'unchecked' in marks) {
        state.checks[promptId] = withPlayChecks(
          state.checks[promptId],
          { unchecked: [uncheckedEntry('marks', marks.unchecked, marks.detail, now())] },
          now()
        );
      } else if (marks?.marksMissing) {
        state.checks[promptId] = withPlayChecks(
          state.checks[promptId],
          { marksMissing: marks.marksMissing },
          now()
        );
      }
      // Auto-review (the run's settings have it on): its findings join the take's checks. Lost
      // entirely (the LLM busy, off, no vision model), the take is unchecked for it, with why.
      let reviewLost: CheckNotRun | null = null;
      const reviewed =
        tier !== 'preview' && report && deps.reviewTake && report.toolSettings.autoReviewStills
          ? await deps
              .reviewTake({ imageUrl, sceneId, report, state, bundle })
              .catch((error: unknown) => {
                reviewLost = { unchecked: llmFailureReason(error) };
                return null;
              })
          : null;
      // (Set in the catch above: read back past TypeScript's narrowing of the `null` it starts as.)
      const lost = reviewLost as CheckNotRun | null;
      if (lost) {
        state.checks[promptId] = withPlayChecks(
          state.checks[promptId],
          { unchecked: [uncheckedEntry('review', lost.unchecked, lost.detail, now())] },
          now()
        );
      }
      if (reviewed) {
        state.checks[promptId] = withPlayChecks(state.checks[promptId], reviewed.checks, now());
        const review = state.review ?? { ledger: {}, hints: {} };
        const variant = review.hints[sceneId]?.poseVariant ?? 0;
        state.review = {
          ledger: recordSlotDecision(review.ledger, sceneId, reviewed.review.decision),
          hints: {
            ...review.hints,
            [sceneId]: reviewed.redo
              ? {
                  ...(reviewed.redo.nudge ? { nudge: reviewed.redo.nudge } : {}),
                  poseVariant: variant + (reviewed.redo.newLayout ? 1 : 0),
                  ...(reviewed.redo.wordsOnly ? { wordsOnly: reviewed.redo.wordsOnly } : {}),
                }
              : { poseVariant: variant },
          },
        };
      }
      if (partnerFace !== undefined) {
        state.checks[promptId] = withPlayChecks(state.checks[promptId], { partnerFace }, now());
      }
      // Check poses (the run's Auto-review off): the page's check, its findings on the take's
      // checks; a redo it asks for is rendered below, within the run's takes.
      let posed: { redo: PoseCheckRedo; line: string } | null = null;
      if (
        report &&
        deps.checkPose &&
        checkPosesSet &&
        serverPoseCheckApplies(report, { preview: tier === 'preview', paired })
      ) {
        const checked = await deps
          .checkPose({ imageUrl, sceneId, promptId, report, state })
          .catch((error: unknown) => ({
            checks: { unchecked: [uncheckedFromMessage('pose', error, now())] },
            redo: null,
            ledger: state.poseRedo ?? {},
            line: null,
          }));
        state.poseRedo = checked.ledger;
        state.checks[promptId] = withPlayChecks(state.checks[promptId], checked.checks, now());
        if (checked.redo && checked.line) posed = { redo: checked.redo, line: checked.line };
        else if (checked.line) {
          setRun(
            withRunLog(runOf()!, {
              at: now(),
              sceneId,
              event: 'flagged',
              detail: `${scene.name}: ${checked.line}`,
            })
          );
        }
      }
      // A check that couldn't run: what it reads kept, to run again after the run (run-recheck.ts).
      const recheck =
        tier === 'preview'
          ? null
          : recheckEntryOf({ sceneId, imageUrl, checks: state.checks[promptId], report });
      if (recheck) state.recheck = { ...(state.recheck ?? {}), [promptId]: recheck };
      const take: RunPatchTake = {
        promptId,
        sceneId,
        status: 'completed',
        imageUrl,
        comfyUrl: jobComfyUrl(landed),
        ...provenance,
        ...queueNotesOf(report),
        ...takeRecordsOf(report, promptId),
        ...(state.checks[promptId] ? { playChecks: state.checks[promptId] } : {}),
        ...(adultCheck ? { adultCheck } : {}),
      };
      recordTake(take);
      if (take.adultCheck?.state === 'passed') passedHere.add(promptId);
      return { kind: 'passed', take, reviewed, posed };
    };
    const imageUrl = landed.status === 'completed' ? comfyOutputViewUrl(landed) : null;
    // Two takes (the owner's rule, 2026-12-14): both takes are finished and checked, the adult
    // check included, each on its own — neither is shown or kept before its own check. One that
    // passes stands, and the other is listed with why; neither, and the shot goes to To check.
    let pairLanding: TakeLanding | null = null;
    let pairTakes: RunPatchTake[] | null = null;
    if (secondId && landedSecond) {
      const { [promptId]: _settled, ...otherPairs } = state.secondTakes ?? {};
      state.secondTakes = otherPairs;
      const failedTake = (jobId: string, status: ComfyPromptStatus): PairTake => ({
        kind: 'failed',
        why: status.statusMessage?.trim() || status.status || 'it timed out',
        take: {
          promptId: jobId,
          sceneId,
          status: 'error',
          comfyUrl: jobComfyUrl(status),
          ...provenance,
          ...queueNotesOf(report),
          ...takeRecordsOf(report, jobId),
        },
      });
      const secondUrl =
        landedSecond.status === 'completed' ? comfyOutputViewUrl(landedSecond) : null;
      pairGateRedo = state.gateRedo?.[sceneId];
      if (!imageUrl) markStill(state, promptId, { status: 'error' });
      // Both held at once, before either is checked: the second waits while the first is.
      if (secondUrl && !takeHold(secondId, [secondUrl], 'pending')) takeHoldBroken.add(secondId);
      const one: PairTake = imageUrl
        ? await landTake(promptId, landed, imageUrl, false, true)
        : failedTake(promptId, landed);
      const two: PairTake = secondUrl
        ? await landTake(secondId, landedSecond, secondUrl, true)
        : failedTake(secondId, landedSecond);
      if (two.kind !== 'passed') settleSecondTake(sceneId, secondId, two.kind);
      const both = [one, two];
      const passed = both.filter(
        (entry): entry is Extract<PairTake, { kind: 'passed' }> => entry.kind === 'passed'
      );
      const withheld = both.filter(
        (entry): entry is Extract<PairTake, { kind: 'withheld' }> => entry.kind === 'withheld'
      );
      pairTakes = both.map(entry => entry.take);
      const label = (entry: PairTake) => (entry === one ? 'take 1' : 'take 2');
      const why = (entry: PairTake) =>
        entry.kind === 'withheld'
          ? `withheld by the adult check (${entry.decision.reason})`
          : entry.kind === 'waits'
            ? `waits for its adult check (${entry.reason})`
            : entry.kind === 'failed'
              ? `failed (${entry.why})`
              : 'passed';
      if (passed.length) {
        // One that couldn't be shown is listed with why; the one that passed stands.
        for (const other of both.filter(entry => entry.kind !== 'passed')) {
          setRun(
            withRunLog(runOf()!, {
              at: now(),
              sceneId,
              event: 'finished',
              detail: `${scene.name}: ${label(other)} ${why(other)} — ${label(passed[0]!)} stands`,
            })
          );
        }
        // Auto-review's redo verdict counts only when every take that passed asks for it.
        const redo = passed.every(entry => entry.reviewed?.review.decision.action === 'reroll');
        pairLanding = {
          kind: 'passed',
          take: passed[0]!.take,
          reviewed: redo ? passed[0]!.reviewed : null,
        };
      } else if (withheld.length || both.some(entry => entry.kind === 'waits')) {
        // Neither can be shown: rendered once more as a withheld take is (the stronger line it
        // needs), then on To check — the run carries on with the next shot.
        // One that waits asks for no redo: only a real no does.
        const first = withheld[0];
        const again = first?.decision.verdict === 'requeue' ? first.cause : null;
        const redone = Boolean(pairGateRedo);
        // One of the pair failed in ComfyUI — any failure: stopped from the Queue page, out of
        // memory, timed out. The shot isn't rendered again at once (the owner's rule,
        // 2026-12-15): flagged, its withheld take kept held and not kept, and the run pauses
        // there as for a failed take; Resume renders it again (with the withheld take's line).
        const oneFailed = both.some(entry => entry.kind === 'failed');
        if (again && !redone && !oneFailed) {
          state.gateRedo = { ...(state.gateRedo ?? {}), [sceneId]: again };
          state.pairRedo = { ...(state.pairRedo ?? {}), [sceneId]: true };
          setRun(
            withRunRedo(
              runOf()!,
              sceneId,
              `${scene.name}: neither take could be shown (${both.map(entry => `${label(entry)} ${why(entry)}`).join('; ')}) — rendering both again`,
              now()
            )
          );
        } else {
          // The withheld take's line is kept for Resume (gateRedo survives a pause, as a server
          // run's state); one already redone, or a take withheld for good, has none.
          const { [sceneId]: _done, ...rest } = state.gateRedo ?? {};
          state.gateRedo = oneFailed && again && !redone ? { ...rest, [sceneId]: again } : rest;
          const failedRun = runOf()!;
          const reasons = both.map(entry => `${label(entry)} ${why(entry)}`).join('; ');
          const flag = `neither take could be shown — ${reasons}`;
          const flaggedRun = withRunOutcome(
            withRunLog(
              {
                ...failedRun,
                attempts: {
                  ...(failedRun.attempts ?? {}),
                  [sceneId]: (failedRun.attempts?.[sceneId] ?? 0) + 1,
                },
                flagged: { ...(failedRun.flagged ?? {}), [sceneId]: flag },
              },
              { at: now(), sceneId, event: 'flagged', detail: `${scene.name}: ${flag}` }
            ),
            sceneId,
            'failed',
            `${scene.name}: ${flag}`,
            now()
          );
          if (oneFailed) {
            setRun({
              ...flaggedRun,
              state: 'paused',
              stopReason: `${scene.name}’s take failed (${reasons}) — the run stopped there.`,
            });
            emit({ scene: sceneOf(sceneId), takes: pairTakes });
            return runOf()!;
          }
          setRun(flaggedRun);
        }
        emit({ scene: sceneOf(sceneId), takes: pairTakes });
        continue;
      }
      // Neither rendered: a failed take, below (the first's error), as one take is.
    }
    if (!pairLanding && !imageUrl) {
      let why = landed.statusMessage?.trim() || landed.status || 'it timed out';
      markStill(state, promptId, { status: 'error' });
      // Out of memory (the LLM stays loaded for the run): the LLM unloaded and the take tried
      // once more — a new take of the same Scene, queued next; its retry failing again stops the
      // run as any failed take does (run-oom.ts).
      if (freeLlmForOom && isComfyOutOfMemory(why)) {
        const counted = withOomFailure(runOf()!, sceneId);
        setRun(counted.run);
        if (counted.retry && !deps.shouldStop?.()) {
          // Unload first (the owner's rule: the LLM out, tried once more). Only when none of the
          // run's own models was freed does Retry at lower quality decide (oom-retry.ts), as on
          // the page; hand-loaded models are never unloaded (run-hold-server.ts).
          const unloaded = await freeLlmForOom().catch(() => undefined);
          oomAlsoLoaded.set(sceneId, alsoLoadedOf(unloaded));
          const from = queuedProfile.get(promptId);
          const decided = freedOf(unloaded).length
            ? null
            : decideOomRetry({
                statusMessage: why,
                queueQualityProfile: from,
                autoRetryOnOom: bundle.queue?.shared.autoRetryOnOom,
                downgradeEnabled: bundle.queue?.shared.oomRetryDowngrade,
              });
          const lowered =
            decided?.action === 'downgrade' && decided.nextProfile !== 'followSettings'
              ? decided.nextProfile
              : null;
          if (lowered) {
            oomRetryAt.set(sceneId, { profile: lowered, note: oomLoweredNote(from, lowered) });
          }
          setRun(
            withRunLog(
              { ...runOf()!, current: { sceneId, at: now() } },
              {
                at: now(),
                sceneId,
                event: 'redo',
                detail: `${scene.name}: ComfyUI ran out of memory${
                  freedOf(unloaded).length
                    ? ' — the LLM was unloaded and the take tried once more'
                    : "; no model of the run's was loaded to unload, so the take was tried once more"
                }${lowered ? ` at ${formatQueueQualityProfileLabel(lowered)}` : ''}`,
              }
            )
          );
          emit({
            scene: sceneOf(sceneId),
            takes: [
              {
                promptId,
                sceneId,
                status: 'error',
                comfyUrl: jobComfyUrl(landed),
                ...provenance,
                ...queueNotesOf(report),
                ...takeRecordsOf(report, promptId),
              },
            ],
          });
          continue;
        }
        // Stopping instead: no retry pending. Other models loaded (never unloaded by the run): said.
        const also = oomAlsoLoaded.get(sceneId) ?? [];
        if (also.length) {
          setRun(withOomAlsoLoaded(runOf()!, also));
          why = `${why} — ${alsoLoadedNote(also)}`;
        }
        setRun(withOomSettled(runOf()!, sceneId, false));
      } else {
        setRun(withOomSettled(runOf()!, sceneId, false));
      }
      setRun({
        ...withRunOutcome(runOf()!, sceneId, 'failed', `${scene.name}: ${why}`, now()),
        state: 'paused',
        stopReason: `${scene.name}’s take failed (${why}) — the run stopped there.`,
      });
      emit({
        scene: sceneOf(sceneId),
        takes: [
          {
            promptId,
            sceneId,
            status: 'error',
            comfyUrl: jobComfyUrl(landed),
            ...provenance,
            ...queueNotesOf(report),
            ...takeRecordsOf(report, promptId),
          },
        ],
      });
      return runOf()!;
    }

    // Landed: an out-of-memory take's retry counted as recovered (run-oom.ts).
    setRun(withOomSettled(runOf()!, sceneId, true));

    const landing = pairLanding ?? (await landTake(promptId, landed, imageUrl!));
    if (landing.kind === 'waits') {
      const { [sceneId]: _done, ...rest } = state.gateRedo ?? {};
      state.gateRedo = rest;
      const waitingRun = runOf()!;
      setRun(
        withRunOutcome(
          {
            ...waitingRun,
            attempts: {
              ...(waitingRun.attempts ?? {}),
              [sceneId]: (waitingRun.attempts?.[sceneId] ?? 0) + 1,
            },
          },
          sceneId,
          'failed',
          `${scene.name}: ${adultGateWaitingLine(landing.reason)}`,
          now()
        )
      );
      emit({ scene: sceneOf(sceneId), takes: [landing.take] });
      continue;
    }
    if (landing.kind === 'withheld') {
      const { decision, cause, take: withheld } = landing;
      if (decision.verdict === 'requeue') {
        state.gateRedo = { ...(state.gateRedo ?? {}), [sceneId]: cause };
        setRun(
          withRunRedo(
            runOf()!,
            sceneId,
            cause === 'backdrop'
              ? `${scene.name}: ${decision.reason} — rendering it again on a new seed`
              : `${scene.name}: withheld by the adult check (${decision.reason}) — rendering it again with ${cause === 'bare' ? 'the coverage line' : cause === 'anatomy' ? 'an anatomy line' : 'a stronger age line'}`,
            now()
          )
        );
      } else {
        const { [sceneId]: _done, ...rest } = state.gateRedo ?? {};
        state.gateRedo = rest;
        const failedRun = runOf()!;
        setRun(
          withRunOutcome(
            {
              ...failedRun,
              // Its tries counted, as keep-best counts them (one job per try).
              attempts: {
                ...(failedRun.attempts ?? {}),
                [sceneId]: (failedRun.attempts?.[sceneId] ?? 0) + 1,
              },
            },
            sceneId,
            'failed',
            `${scene.name}: ${adultGateWithheldMessage(cause)}.${adultGateWhy(cause, decision.reason)}`,
            now()
          )
        );
      }
      emit({ scene: sceneOf(sceneId), takes: [withheld] });
      continue;
    }
    const { take, reviewed, posed } = landing;
    // What the page is sent of this shot's takes: both of a pair.
    const emitted = pairTakes ?? [take];

    const now0 = runOf()!;
    // Not an episode run: Auto-review's redo verdict renders it again (the page requeues it),
    // within the run's takes; the episode's keep-best below decides by the checks instead.
    if (
      !now0.auto?.keep &&
      reviewed?.review.decision.action === 'reroll' &&
      runTakesTaken(now0) + 1 < now0.maxTakes
    ) {
      const why = reviewed.review.decision.reasons.join(', ') || 'Auto-review';
      setRun(withRunRedo(now0, sceneId, `${scene.name}: ${why} — rendering it again`, now()));
      emit({ scene: sceneOf(sceneId), takes: emitted });
      continue;
    }
    // Check poses (Auto-review off) asked for a redo: rendered again once, as the page requeues
    // it — a pose miss with what was off spelled out, a computer-made look on a new seed.
    // Counted as a redo, within the run's takes. (An episode run's keep-best reads its checks.)
    if (!now0.auto?.keep && posed && runTakesTaken(now0) + 1 < now0.maxTakes) {
      state.poseRedo = withPoseRedoQueued(state.poseRedo ?? {}, sceneId, promptId, posed.redo);
      const review = state.review ?? { ledger: {}, hints: {} };
      const variant = review.hints[sceneId]?.poseVariant ?? 0;
      state.review = {
        ...review,
        hints: {
          ...review.hints,
          [sceneId]: {
            ...(posed.redo.nudge ? { nudge: posed.redo.nudge } : {}),
            poseVariant: variant,
            ...(posed.redo.wordsOnly ? { wordsOnly: posed.redo.wordsOnly } : {}),
          },
        },
      };
      setRun(withRunRedo(now0, sceneId, `${scene.name}: ${posed.line}`, now()));
      emit({ scene: sceneOf(sceneId), takes: emitted });
      continue;
    }
    if (!now0.auto?.keep) {
      // A Scene the adult check had redone: this landed take is its second try.
      const tried = now0.attempts?.[sceneId]
        ? { ...now0, attempts: { ...now0.attempts, [sceneId]: now0.attempts[sceneId]! + 1 } }
        : now0;
      // Your kept take, stale: it stays kept; the new take is beside it (What it did says so).
      const landedOn = sceneOf(sceneId);
      const said = landedOn
        ? withRunStaleKept(tried, landedOn, promptId, state.sceneTool.scenes)
        : tried;
      setRun(withRunOutcome(said, sceneId, 'landed', `${scene.name}: a take landed`, now()));
      emit({ scene: landedOn, takes: emitted });
      continue;
    }

    // An episode run: keep the best take, or try again.
    const filedScene = sceneOf(sceneId)!;
    const pick = bestSceneTake(
      filedScene,
      id => state.checks[id],
      heldNow,
      undefined,
      state.sceneTool.scenes
    );
    // What the adult check's list left out of it, said.
    const heldSaid = withRunHeldTakes(now0, filedScene, heldNow, pick, now());
    const kept0 = { ...heldSaid.run, auto: heldSaid.run.auto! };
    const tries = (kept0.attempts?.[sceneId] ?? 0) + 1;
    // Two takes: a take you kept by hand always wins (the owner's rule, 2026-12-14) — both of the
    // pair are filed beside it, neither kept.
    if (
      pairTakes &&
      keptAsYours(filedScene) &&
      !keptStaleOfYours(filedScene, state.sceneTool.scenes)
    ) {
      setRun(
        withRunOutcome(
          withRunLog(
            { ...kept0, attempts: { ...(kept0.attempts ?? {}), [sceneId]: tries } },
            {
              at: now(),
              sceneId,
              event: 'kept',
              detail: `${scene.name}: your kept take stays kept — the two takes are beside it`,
            }
          ),
          sceneId,
          'landed',
          `${scene.name}: done`,
          now()
        )
      );
      emit({ scene: filedScene, takes: emitted });
      continue;
    }
    // A miss, or only takes made before the shot changed: rendered again within the take limit.
    const redoWhy = heldSaid.noRedo ? null : episodeRedoWhy(pick, kept0.auto.redo, tries);
    if (redoWhy !== null && runTakesTaken(kept0) + 1 < kept0.maxTakes) {
      const why = redoWhy;
      setRun(withRunRedo(kept0, sceneId, `${scene.name}: ${why} — rendering it again`, now()));
      emit({ scene: filedScene, takes: emitted });
      continue;
    }
    if (!pick) {
      setRun(withRunOutcome(kept0, sceneId, 'failed', `${scene.name}: no take to keep`, now()));
      emit({ scene: filedScene, takes: emitted });
      continue;
    }
    // Your kept take, stale (the user's rule 2026-12-07): it stays kept — the run's best take is
    // beside it, not kept, not animated; What it did says so. And one the adult check holds.
    if (heldSaid.stays || keptStaleStays(filedScene, state.sceneTool.scenes)) {
      const said = withRunStaleKept(
        { ...kept0, attempts: { ...(kept0.attempts ?? {}), [sceneId]: tries } },
        filedScene,
        pick.take.id,
        state.sceneTool.scenes
      );
      setRun(
        withRunOutcome(
          withRunLog(said, {
            at: now(),
            sceneId,
            event: 'kept',
            detail: `${scene.name}: ${keptAsYours(filedScene) ? 'your' : 'its'} kept take stays kept`,
          }),
          sceneId,
          'landed',
          `${scene.name}: done`,
          now()
        )
      );
      emit({ scene: filedScene, takes: emitted });
      continue;
    }
    let kept = keepSceneTake(filedScene, pick.take.id, now(), 'run');
    if (kept.keptTakeId !== pick.take.id) kept = filedScene; // keeping it again would let it go
    let next: SceneRun = { ...kept0, attempts: { ...(kept0.attempts ?? {}), [sceneId]: tries } };
    // No check recorded on the kept take, or a check that couldn't run on it (the LLM busy, off,
    // no vision model): said, not counted as passed (as the page says it) — to check.
    const keptChecks = state.checks[pick.take.promptId ?? pick.take.id];
    const placeOnly = filedScene.slot.placeOnly === true;
    const unchecked = keptTakeToCheck(pick, keptChecks, { placeOnly });
    if (!placeOnly) {
      const reasons = takeUncheckedReasons(keptChecks);
      keptUncheckedFor.set(sceneId, reasons);
      // The LLM off by choice: counted for one "Checks are off" line, not listed to check.
      next = { ...next, ...countKeptTake(next, reasons) };
    }
    const keptNote = episodeKeptNote(pick, unchecked);
    if (keptNote) {
      const { why } = keptNote;
      kept = setSceneTakeNotes(
        kept,
        pick.take.id,
        { note: keptNote.note.slice(0, SCENE_TAKE_NOTE_MAX) },
        now()
      );
      next = withRunLog(
        { ...next, flagged: { ...(next.flagged ?? {}), [sceneId]: why } },
        { at: now(), sceneId, event: 'flagged', detail: keptToCheckDetail(scene.name, why, pick) }
      );
    } else {
      next = withRunLog(next, {
        at: now(),
        sceneId,
        event: 'kept',
        detail: keptCleanDetail(scene.name, pick),
      });
    }
    next = withRunOutcome(next, sceneId, 'landed', `${scene.name}: done`, now());
    state.sceneTool = {
      ...state.sceneTool,
      scenes: upsertScene(state.sceneTool.scenes ?? [], kept),
    };
    // The scene's first kept two-person take: which side she is on, for its other shots
    // rendered on their own (screen-sides.ts) — never over one already kept or set by you.
    const read = screenSideOfTake(kept.slot, keptChecks);
    const sides = withScreenSideRead(
      sceneScriptSides(state.sceneTool.scriptSides),
      screenSideKey(kept.fromScript),
      read
    );
    if (sides) {
      state.sceneTool = { ...state.sceneTool, scriptSides: sides };
      state.patches.push({ scriptSides: sides });
      next = withRunLog(next, {
        at: now(),
        sceneId,
        event: 'finished',
        detail: `${scene.name}: the scene's sides — her on the ${read}, for its shots of one`,
      });
    }
    setRun(next);
    emit({ scene: kept, takes: emitted });
    if (!deps.animate) continue;
    // Its clip, when the run animates (Make the short's): rendered, heard, checked for drift — for
    // the take kept as saved now (3b): yours, when you kept one while it rendered.
    if (refreshScene(sceneId) === 'deleted') {
      // Deleted while it rendered: no clip (the page has its takes).
      state.sceneTool = {
        ...state.sceneTool,
        scenes: (state.sceneTool.scenes ?? []).filter(entry => entry.id !== sceneId),
      };
      save();
      continue;
    }
    const toAnimate = sceneOf(sceneId) ?? kept;
    if (
      keptTakeNeedsClip(runOf()!, toAnimate, state.sceneTool.scenes ?? [toAnimate], {
        serverAnimates: true,
      })
    ) {
      await animateKept(sceneId, scene.name);
    } else if (
      toAnimate.keptTakeId !== kept.keptTakeId &&
      keptTakeOf(toAnimate)?.clipUrl &&
      keptTakeNeedsClip(runOf()!, kept, state.sceneTool.scenes ?? [kept], { serverAnimates: true })
    ) {
      const at = toAnimate.takes.findIndex(entry => entry.id === toAnimate.keptTakeId) + 1;
      setRun(
        withRunLog(runOf()!, {
          at: now(),
          sceneId,
          event: 'kept',
          detail: `${toAnimate.name}: your kept take ${at} has a clip — no other made`,
        })
      );
      emit({ scene: toAnimate });
    }
  }
}

/** ComfyUI itself reported the job failed (not the run's own wait running out). */
function comfyReportedFailure(status: ComfyPromptStatus): boolean {
  return status.status !== 'completed' && status.statusMessage !== RUN_WAIT_TIMED_OUT;
}

/** Why a take failed when the run stopped waiting for it (waitForJob's deadline). */
const RUN_WAIT_TIMED_OUT = 'it timed out';

function activeStill(state: RunTakeState) {
  const slot = sceneSlotOf(state.sceneTool.slots);
  return normalizeDaySlotStills(state.sceneTool.stills).find(still => still.slotId === slot.id);
}

function markStill(
  state: RunTakeState,
  promptId: string,
  patch: {
    status: 'completed' | 'error';
    adultHold?: 'withheld' | 'checking';
    imageUrl?: string;
    finishedUrl?: string;
    finishedFor?: string;
  }
) {
  const still = activeStill(state);
  if (!still || still.promptId !== promptId) return;
  state.sceneTool = {
    ...state.sceneTool,
    stills: upsertDaySlotStill(state.sceneTool.stills, { ...still, ...patch }),
  };
}

/**
 * How often a take in flight is asked after (the watcher's status, from ComfyUI's history). Every
 * 3 s waited 1.5 s a take on average — a tenth of a 2.1 Turbo preview (s19, 2026-11-14).
 */
const JOB_POLL_MS = 1_000;

async function waitForJob(
  promptId: string,
  sceneId: string,
  deps: ServerRunDeps,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
  onRequeued: (next: string) => void
): Promise<ComfyPromptStatus | 'stopped' | 'unresponsive'> {
  const deadline = now() + (deps.renderTimeoutMs ?? RENDER_TIMEOUT_MS);
  let last: ComfyPromptStatus = { promptId, status: 'pending', comfyUrl: deps.comfyUrl };
  let requeued = false;
  let tries = 0;
  // Since when ComfyUI hasn't answered (a status call that failed or came back unknown).
  let silentSince: number | null = null;
  for (;;) {
    let answered = true;
    last = await deps.jobStatus(promptId).catch(() => {
      answered = false;
      return last;
    });
    if (!answered || last.status === 'unknown') {
      silentSince ??= now();
      if (now() - silentSince >= (deps.unresponsiveMs ?? COMFY_UNRESPONSIVE_MS)) {
        return 'unresponsive';
      }
    } else {
      silentSince = null;
    }
    if (last.status === 'completed') return last;
    if (last.status === 'error') {
      // Lost, not failed: queued again once, and waited for under the same id. ComfyUI may still
      // be starting: a few tries before the take is called failed.
      if (!requeued && last.statusMessage === COMFY_PROMPT_LOST_MESSAGE && deps.requeueLost) {
        const next = await deps.requeueLost(promptId, sceneId).catch(() => null);
        if (next) {
          requeued = true;
          onRequeued(next);
          await sleep(deps.pollMs ?? JOB_POLL_MS);
          continue;
        }
        tries += 1;
        if (tries < LOST_REQUEUE_TRIES && now() < deadline) {
          await sleep(deps.lostRetryMs ?? 10_000);
          continue;
        }
      }
      return last;
    }
    if (now() >= deadline) return { ...last, status: 'error', statusMessage: RUN_WAIT_TIMED_OUT };
    if (deps.shouldStop?.()) return 'stopped';
    await sleep(deps.pollMs ?? JOB_POLL_MS);
  }
}
