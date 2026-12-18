import type { ComfyOutputImage } from '../comfyui/outputs';
import type { WorkflowParamValues } from '../comfyui/config';
import type { ComfyGalleryJobStatus } from './comfyui-gallery-types';
import type { LlmFallbackReason } from '../llm/fallback-tally';

/**
 * A take check that can be left unchecked (the LLM busy, off, no vision model): the same room,
 * a clip's drift, realism, her marks, the pose and gesture, Auto-review, a longer clip's
 * keyframes, the shoes, and a clip's hearing — does it say its line, or nothing when it has none
 * (play-checks.ts says them). 'hearing' since 2026-12-08 (server clips filed later): versions
 * before drop it when they read the list (normalizeTakeUnchecked keeps known kinds only).
 */
export type TakeCheckKind =
  'room' | 'drift' | 'realism' | 'marks' | 'pose' | 'review' | 'keyframe' | 'shoes' | 'hearing';

/** A check that couldn't run on the take, and why — never read as a check it passed. */
export type TakeUncheckedCheck = {
  check: TakeCheckKind;
  reason: LlmFallbackReason;
  /** Said instead of the reason's words when the LLM wasn't why ("the clip could not be read"). */
  detail?: string;
  at: number;
};

export type GalleryPlayChecks = {
  pose?: number;
  face?: number;
  /**
   * The partner's face on a two-person still, against the face crop they were sent (0–1, as
   * `face`): after their face finish when it ran (partner-finish-server.ts).
   */
  partnerFace?: number;
  poseMiss?: boolean;
  faceMiss?: boolean;
  /**
   * What the shots before it carry over that this shot's story state doesn't (Cut's
   * `state-dropped` rule, story-carry.ts) — "the red umbrella (from 1A)"; a note, never a miss.
   */
  stateDropped?: string;
  /** Two in frame: the side of the frame her face was found on (screen-sides.ts). */
  faceSide?: 'left' | 'right';
  /**
   * Two in frame, her face on the other side from the scene's kept side: the take crosses the
   * line (a note, never a miss — screen-sides.ts).
   */
  crossesLine?: boolean;
  /** A clip that cuts to another shot partway (seconds in) — clip-check.ts. */
  clipCutAt?: number;
  /** A clip that should have sound and has none. */
  clipSilent?: boolean;
  /**
   * Where a one-sentence line ends (seconds in) in a clip that says it again after (the run's
   * hearing, line-fit.ts): Cut plays it up to just after, the repeat left out.
   */
  clipLineEnd?: number;
  /**
   * What a talking clip got wrong against its line, heard as it landed (clip/speech-check.ts):
   * 'may say its line again, or something more after it', 'may say “…”'. Advisory: said, never redone or trimmed.
   */
  clipSpeechMiss?: string;
  /** A clip meant to say nothing that still talks after the run's retries: Cut plays it quiet. */
  clipTalks?: boolean;
  /** Where that talking starts (seconds in): Cut ends the clip just before when that leaves enough. */
  clipTalksAt?: number;
  /** The Cast's marks still missing after the repair (what is missing). */
  marksMissing?: string;
  /**
   * Auto-review (M7 T2): the outfit it saw when that wasn't the planned one, after its second
   * look (slot-quality.ts `withOutfitSecondLook`). Empty or absent: not wrong, or not checked.
   */
  outfitMiss?: string;
  /**
   * The outfit was looked at (by Auto-review or the after-checks), whatever it found — a passing
   * check leaves no outfitMiss, so without this a take never checked read the same as one that
   * passed (2026-11-11: an unchecked topless take was kept over its checked twin).
   */
  outfitChecked?: boolean;
  /**
   * The realism check called the still computer-made (its rating, e.g. "3/10") — the pose step
   * redoes it, and a run must not keep it as passing (2026-11-11).
   */
  realismMiss?: string;
  /** Auto-review's place check (still-place.ts): where she is when that isn't the planned place. */
  placeMiss?: string;
  /**
   * The same-room check (still/room.ts): not the room of its scene's reference (its room photo
   * or first shot) — what the model saw differ. Advisory: said, never redone.
   */
  roomMiss?: string;
  /**
   * The adult gate's anatomy question (adult/anatomy-check.ts): a nude still whose visible body
   * didn't match who it should be, on its anatomy redo too. Advisory: kept, flagged for review.
   */
  anatomyMiss?: boolean;
  /** The gesture check (pose/gesture.ts): what the still's hands or action didn't do. */
  gestureMiss?: string;
  /**
   * A longer clip whose keyframe failed every draft (M12 T3): the least-bad one was used — which
   * parts and what their checks saw ("part 3: something new in the place").
   */
  keyframeMiss?: string;
  /**
   * A longer clip whose parts were made without some or all of the Cast's pictures (they couldn't
   * be fetched or sent, 2026-12-09): which, and why. Not a check — a later check never clears it.
   */
  referenceMiss?: string;
  /**
   * The pose check ran but couldn't judge the still (why: its drawing disagreed with the scene's
   * words). Not a miss — a run lists it to check (2026-11-11: six shots were skipped so, silently).
   */
  poseUnjudged?: string;
  /**
   * The drift check on a clip (clip/drift.ts) ran: what it saw drift ('' when it held its shot).
   * Advisory — said, never redone for here (the run animates again on its own).
   */
  clipDrift?: string;
  /**
   * The checks that couldn't run on it, one per kind, with why (play-checks.ts): a take with any
   * is not "passed" — keep-best ranks it below a checked twin and a run lists it to check. A
   * later check of that kind that runs clears it. Absent on takes saved before (2026-12-06).
   */
  unchecked?: TakeUncheckedCheck[];
  /**
   * Sent with checks, never kept: the kinds of check that ran when the fields they leave don't
   * show it (a re-check after the run whose review found nothing to record) — each clears its
   * "couldn't check" (play-checks.ts takeCheckKindsRan).
   */
  ran?: TakeCheckKind[];
  at: number;
};

/**
 * A clip filed in the Gallery after it was made, from a server run that kept no Gallery record
 * of it (the back-fill, 2026-12-08: clip-backfill.ts): which run, when it was filed, and whether
 * its take holds another clip now (`replaced` — it was made again). A replaced clip is kept to
 * look at and follows its still's adult mark, but it is no take's clip: Shot, Make it move and
 * Cut read a take's clip from the Scene, never from here.
 */
export type GalleryFiledFromRun = {
  runId: string;
  at: number;
  replaced?: true;
};

export type GalleryPlayerVerdict = {
  verdict: 'kept' | 'passed-over' | 'looks-wrong';
  at: number;
};

export type ComfyGalleryEntry = {
  id: string;
  promptId: string;
  prompt: string;
  negativePrompt?: string;
  tool?: string;
  model?: string;
  /** Links back to Studio prompt history entry. */
  historyId?: string;
  /** Gallery entry this job was derived from (upscale, refine, variation). */
  parentGalleryEntryId?: string;
  /** Character OS record this job was queued as. */
  characterId?: string;
  /** Character look id active at queue time. */
  lookId?: string;
  /** How this entry was derived from parentGalleryEntryId. */
  derivedKind?:
    | 'upscale'
    | 'refine'
    | 'soft-pass'
    | 'variation'
    | 'moire-clean'
    | 'face-detail'
    /** Fix an area (fix-area.ts): the painted area redrawn, the rest pixel-identical. */
    | 'fix-area'
    | 'controlnet'
    | 'i2v'
    | 't2v'
    | 'extend'
    /** Add voice: the clip with LTX's soundtrack, picture unchanged. */
    | 'voice'
    /** Finish clip (clip-finish.ts): SeedVR2-sharpened, RIFE-smoothed. */
    | 'finish'
    /** Make more realistic (clip/realism.ts): re-rendered at low strength on WAN 2.2 low-noise. */
    | 'realism'
    /** Restyle (clip/vace.ts): repainted in a look on WAN VACE, its depth kept. */
    | 'restyle'
    /** Remove from clip (clip/vace.ts): a painted area filled from the scene. */
    | 'remove'
    /** Change the background (clip/vace.ts): the people kept, the place behind them redrawn. */
    | 'background'
    /** Motion brush (clip/motion-brush.ts): a still moved along drawn paths on WAN-Move. */
    | 'motion'
    /** Copy moves (motion-transfer.ts): the still's person doing a driving video's moves. */
    | 'moves'
    /** Dance to music (music-dance.ts): the still's person dancing to a song. */
    | 'dance'
    /** Lip-sync (lip-sync.ts): the still speaking a recording. */
    | 'lip-sync'
    /** Relight (relight.ts): the still with new light. */
    | 'relight'
    /** Sketch (sketch.ts): strokes drawn over the still, rendered as a photo. */
    | 'sketch'
    | 'film';
  /** Resolved queue params (seed, width, cfg, etc.). */
  queueParams?: WorkflowParamValues;
  /**
   * Exact workflow JSON queued for this job (capped). Preferred for exact replay
   * before fetching ComfyUI history. May be omitted from list projections —
   * see `hasStoredWorkflow` + `getGalleryEntryById`.
   */
  workflowJson?: string;
  /** True when a stored graph exists (list projection may omit the JSON body). */
  hasStoredWorkflow?: boolean;
  /** Set when the queued graph was too large to persist for exact replay. */
  workflowJsonOmitted?: boolean;
  /**
   * `workflowJson` is a finished graph — as submitted, from Castcut's record or ComfyUI's history
   * (M7 T4) — replayed exactly as it is. Unset: it is the template the render was filled from.
   */
  workflowJsonFinal?: boolean;
  /** Original source image URL at queue time (Comfy view or app proxy). */
  sourceImageUrl?: string;
  /** Inpaint mask URL at queue time when available. */
  maskImageUrl?: string;
  /** ControlNet reference view URLs at queue time (multi-ref stack). */
  controlImageUrls?: string[];
  /** Queue quality profile used when this job was queued (draft / final / max). */
  queueQualityProfile?: import('../queue/quality-profile').QueueQualityProfile;
  /** Session LoRA library ids active when this job was queued (for re-edit same stack). */
  sessionActiveLoraIds?: string[];
  /** Session LoRA strength tweaks active when this job was queued. */
  sessionLoraStrengthOverrides?: import('../lora/stack').SessionLoraStrengthOverrides;
  /** Session textual-inversion stems active when this job was queued. */
  sessionEmbeddingTokens?: string[];
  /** Quick review rating from gallery review mode. */
  reviewRating?: 1 | 2 | 3 | 4 | 5;
  /** Short freeform review note from lightbox / review mode. */
  reviewNote?: string;
  /**
   * What the queue changed in this job's graph (a picture past the edit encoder's inputs, sent as
   * a reference latent only or left out — ComfyQueueResult.queueNotes). Absent: nothing changed,
   * or queued before 2026-12-13.
   */
  queueNotes?: string[];
  /** Optional project/campaign id. */
  projectId?: string;
  /** Owner account when user auth is enabled. */
  userId?: string;
  comfyUrl: string;
  /** Inference engine that produced this job (`comfyui` default). */
  engineId?: import('../engine/types').EngineId;
  /** WebSocket client id used when queueing (for live latent previews). */
  clientId?: string;
  status: ComfyGalleryJobStatus;
  /** Optional vision-derived tags for search/filter. */
  visionTags?: string[];
  /** User-applied labels (distinct from LLM visionTags). */
  userTags?: string[];
  /** A cut film: how it was cut, so it can be shown and re-cut (cut-recipe.ts). */
  cutRecipe?: import('../video/cut-recipe').CutRecipe;
  /** Named custom group assigned from gallery multi-select. One group per entry. */
  customGroup?: string;
  /**
   * Play checks of this still (Day Auto-review / Story pose check): pose and face match 0–1,
   * and whether each counted as a miss.
   */
  playChecks?: GalleryPlayChecks;
  /**
   * The player's own verdict on this take (Day): kept from a Two-takes pair, passed over for the
   * other take, or Looks wrong. Synced with the gallery, so it is the labelled set for judging
   * two-person stills later (the counts alone never reached a usable check).
   */
  playerVerdict?: GalleryPlayerVerdict;
  /** Filed later from a server run (play-checks.ts normalizeGalleryFiledFromRun reads it). */
  filedFromRun?: GalleryFiledFromRun;
  /**
   * Adult-appearance gate on an adult Day / Story still (adult-appearance-gate.ts). While
   * `pending` or `withheld` the entry is hidden everywhere: Gallery, films, exports and sync
   * (gallery-adult-check.ts).
   */
  adultCheck?: import('./adult-check').GalleryAdultCheck;
  /**
   * Only on a sync stub of a held entry (galleryEntriesForSync): fingerprints of its files, so the
   * server can refuse to send them out without keeping their names.
   */
  adultMediaKeys?: string[];
  /**
   * Made for the Adult generator (a scheduled batch targeting it, queued on the server): the
   * browser marks it for the adult check when it arrives (adult-check-needed.ts).
   */
  adultTarget?: boolean;
  /** Cached aesthetic score (0–100) from heuristic or vision. */
  aestheticScore?: number;
  /** How aestheticScore was produced. */
  aestheticScoreMethod?: 'heuristic' | 'vision' | 'embedding';
  statusMessage?: string;
  queuePosition?: number | null;
  /** Live sampler/node progress from ComfyUI WebSocket (cleared when finished). */
  progressValue?: number;
  progressMax?: number;
  progressNode?: string | null;
  queuedAt: number;
  completedAt?: number;
  /**
   * Durable thumb under PROMPT_DATA_DIR (`gallery-media/{owner}/{id}/thumb.webp`).
   * Stills only. Legacy single-value field — always mirrors index 0 of
   * `durableThumbPaths` below. Kept because several single-image call sites
   * (user uploads, film assembly, identity handoff) only ever address index 0
   * and read this field directly.
   */
  durableThumbPath?: string;
  /**
   * Durable full-resolution original under PROMPT_DATA_DIR
   * (`gallery-media/{owner}/{id}/original`) — set for user uploads/imports
   * and automatically for completed engine outputs (image or video, any
   * engine). When present, the gallery reads/plays from this copy instead of
   * proxying live to the source engine, so it survives the engine cleaning
   * up its own output history. Legacy single-value field — always mirrors
   * index 0 of `durableOriginalPaths` below.
   */
  durableOriginalPath?: string;
  /**
   * Per-image durable thumb presence, parallel to `images` (stills only —
   * entries with more than one output in a batch each get their own thumb).
   * `null`/missing at an index means that image isn't durably stored (still
   * falls back to the live engine proxy). Index 0 always mirrors
   * `durableThumbPath`.
   */
  durableThumbPaths?: (string | null)[];
  /**
   * Per-image durable original presence, parallel to `images`. `null`/missing
   * at an index means that image isn't durably stored. Index 0 always
   * mirrors `durableOriginalPath`.
   */
  durableOriginalPaths?: (string | null)[];
  /**
   * Workflow execution duration in ms (ComfyUI execution_start → success/error
   * when available; otherwise may be filled from queuedAt→completedAt wall clock).
   */
  renderDurationMs?: number;
  /** ComfyUI execution_start timestamp (ms) when parsed from history messages. */
  executionStartedAt?: number;
  /**
   * Where the render's time went, by stage (comfyui/stage-timing.ts; ENGINE_PLAN.md phase 1):
   * load, encode, sample, decode, finish, save — when the Castcut node pack timed it.
   */
  renderStages?: import('../comfyui/stage-timing').RenderStages;
  favorite?: boolean;
  images: ComfyOutputImage[];
  /** Set once an OOM/execution_error auto-retry has been attempted for this job (max one retry). */
  oomRetryAttempted?: boolean;
  /** Cached corpus text — populated on hydration, reused across all semantic/similar searches. */
  _corpus?: string;
};
