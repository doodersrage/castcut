/**
 * Scenes — "one shot, exactly as you want it": a one-slot Day without Day's planning. Each Cast
 * keeps a list of scenes; a scene is one shot (setting, beat, pose, camera, look, engine, the
 * people in it, the mood) and the takes rendered of it, one of them kept.
 *
 * The Scene page runs Day's own engine (useDayPlannerToolOrchestration with the `scene` settings
 * key), so its working fields are a Day's — `slots` (one slot), `stills`, the mood fields. This
 * module moves a scene in and out of those fields, records the takes that land, and links scenes
 * with Day (Open as Scene, Send to Day slot) and Cut (the kept takes). Pure.
 */
import { normalizeJoinFrame } from '@/lib/film/join-frame';
import {
  adultParentLookup,
  effectiveAdultCheck,
  type AdultMarked,
} from '@/lib/gallery/adult-check';
import { sceneJoinIn, sceneJoinOut } from './continuous-take';
import type { DayToolCache } from '../play/settings';
import type { KeyedShot } from '../film/cut-plan';
import { migrateDayMoodFields } from './mood-flavor';
import { CLIP_FAILED_REASON_MAX } from './animate-kept';
import {
  dayStillHasItsFrame,
  dayStillShownImage,
  dayTakeWaits,
  daySlotDefaultLabel,
  isDaySlotId,
  normalizeDayIntimateMix,
  inferDayLength,
  normalizeDaySlots,
  normalizeDaySlotStills,
  type DayIntimateMix,
  type DayMoodSetting,
  type DaySlot,
  type DaySlotId,
  type DaySlotStill,
} from './planner';
import { normalizeDayWeather, type DayWeather } from './weather';
import { parseScript } from '../script/parse';
import { shortHash, stableJson } from './shot-hash';
import { platePictureName } from './plate-picture-name';
import {
  normalizeClipLineHash,
  normalizeTakeCutFrom,
  normalizeTakeMadeFrom,
  type TakeCutFrom,
  type TakeMadeFrom,
} from './take-made-from-record';
import { slotReactor } from './clip-direction';
import {
  sceneScriptSides,
  screenSideKey,
  slotWithScreenSide,
  type ScreenSide,
} from './screen-sides';

/** One render of a scene. */
export type SceneTake = {
  /** The take's ComfyUI prompt id (its gallery entry). */
  id: string;
  promptId?: string;
  /** The picture as shown: face-finished or framed when it was. */
  imageUrl: string;
  /** The take as rendered, when {@link imageUrl} is a finish of it. */
  rawUrl?: string;
  /**
   * The take cut to the picked camera shot (a close shot: shot-reframe), when {@link imageUrl}
   * is that cut. Back on the card it stays the cut — not the gallery's full frame, not cut again.
   */
  framedUrl?: string;
  /** Its clip (Animate, Copy moves, the Director), once one landed. */
  clipUrl?: string;
  clipPromptId?: string;
  /**
   * The ComfyUI job that rendered the clip when {@link clipPromptId} names a kept copy (voiced,
   * made longer: DaySlotStill.clipRenderPromptId). Make it 30 s replays its graph — a copy's id
   * has none, and the clip was carried on as LTX whatever its engine. Only with a clip.
   */
  clipRenderPromptId?: string;
  /** Its clip started on the shot before's last frame (a continuous take): which, and where. */
  chainFrom?: SceneTakeChain;
  /**
   * Your verdict on it, without rendering again (M7 T3): approved — a good alternative to the
   * kept take — or rejected: hidden from the strip until you restore it. Unset: a candidate.
   */
  review?: SceneTakeReview;
  /** Your rating, 1–5 stars (unset: not rated). */
  stars?: number;
  /** Your note on it: "hands wrong", "best face". */
  note?: string;
  /**
   * A preview (FINISHING_PLAN Phase 5, run-tier.ts): drafted on the quick engine for the animatic,
   * never kept as the Scene's take by a run. Unset: a take as any other.
   */
  tier?: 'preview';
  /**
   * What it was made from (stale takes, take-made-from.ts): its shot's groups hashed as it was
   * queued. Unset: unknown — a take made before 2026-12-07, or outside a render — never marked.
   */
  madeFrom?: TakeMadeFrom;
  /**
   * The dressed plate it was rendered from (DaySlotStill.dressedPlateUrl): back on a card, H3's
   * Make it 30 s shows it as her clothes (clip/extend.ts castReferencesForExtend). Unset: a take
   * made without one, or filed before 2026-12-10 — its longer clips get the bare look plate.
   */
  dressedPlateUrl?: string;
  /**
   * The words its clip says, hashed as the clip was queued (take-made-from.ts clipLineHash). Only
   * with a clip. Unset: unknown, never marked.
   */
  clipLine?: string;
  /**
   * A shot cut from a master (scene-master.ts): the master Scene, its take the cut came from and
   * that take's print then (take-made-from.ts masterTakeStale). Unset: not a cut, or a cut made
   * before 2026-12-07 — unknown, never marked for its master.
   */
  cutFrom?: TakeCutFrom;
  /**
   * Its clip failed to render, and why (animate-kept.ts clipFailedReason): marked on the shot
   * ("Clip failed, showing the still") until a clip lands on it. Only without a clip. Unset: no
   * clip failed — or a take from before 2026-12-08.
   */
  clipFailed?: string;
  /**
   * A clip set aside, not its clip (the user's decision, 2026-12-08): a shot with no line whose
   * clip was still heard talking after the run's last retry. The take shows its still (the film
   * too); the run lists it in To check, where "Use the clip anyway" puts it back
   * ({@link withRejectedClipUsed}) and "Make another" animates the shot again. Only without a
   * clip; a clip landing on the take clears it. Unset: none — and every take from before
   * 2026-12-08 (a clip kept then stays its clip).
   */
  rejectedClip?: SceneTakeRejectedClip;
  /**
   * Its clip talks though its shot has no line — you used a talking clip anyway: Cut ends it
   * before it talks, or plays it quiet (cut-plan.ts quietTalkingClips; for a clip a server run
   * made, which has no Gallery entry on the page). `atSec`: where it starts talking, when heard.
   * Only with a clip; another clip landing clears it.
   */
  clipTalks?: SceneTakeClipTalks;
  at: number;
};

/** Why a clip was set aside ({@link SceneTake.rejectedClip}): it talked on every try. */
export type SceneTakeRejectedReason = 'talked';

/** A clip set aside on its take ({@link SceneTake.rejectedClip}): the clip, why, and when. */
export type SceneTakeRejectedClip = {
  clipUrl: string;
  clipPromptId?: string;
  chainFrom?: SceneTakeChain;
  clipLine?: string;
  reason: SceneTakeRejectedReason;
  /** Where it starts talking (seconds), when heard. */
  talksAtSec?: number;
  at: number;
};

/** A take's clip that talks with no line, used anyway ({@link SceneTake.clipTalks}). */
export type SceneTakeClipTalks = { atSec?: number };

/** A take note's longest length. */
export const SCENE_TAKE_NOTE_MAX = 200;

export type SceneTakeReview = 'approved' | 'rejected';

/**
 * A scene continued from another's clip (Continue scene): that scene, its take, and — when the
 * frame was read with its index (2026-12-05 on) — that take's clip, the frame (film/join-frame.ts)
 * and this scene's take that starts on it, so the film joins the two on that frame.
 */
export type SceneContinuation = {
  sceneId: string;
  takeId: string;
  clipUrl?: string;
  frame?: number;
  fps?: number;
  startTakeId?: string;
};

/**
 * Where a continuous take's clip started (continuous-take.ts): the shot before it, that shot's
 * clip, and the frame (seconds in) — the clip it was chained to, so a changed one reads stale.
 * From 2026-12-05 also the frame's index and the clip's frame rate (film/join-frame.ts): the
 * film cuts by those. A chain saved before has `atSec` alone and joins as it always did.
 */
export type SceneTakeChain = {
  sceneId: string;
  clipUrl: string;
  atSec: number;
  frame?: number;
  fps?: number;
};

export type SavedScene = {
  id: string;
  /** The Cast lead this scene is of. */
  castId: string;
  name: string;
  /** The shot: setting, beat, pose, camera, look, engine, line, group — a Day slot. */
  slot: DaySlot;
  dayMood?: DayMoodSetting;
  intimatePlayful?: boolean;
  intimateMix?: DayIntimateMix;
  allowCompanions?: boolean;
  dayWeather?: DayWeather;
  /** Cast member who plays the second person (unset: an invented stranger). */
  partnerCharacterId?: string;
  /**
   * Which of the mood fields above you set by hand on the Shot page (mood plan step 3a,
   * 2026-12-15): per field, so a Shot whose weather you changed still has a Mood that isn't
   * yours. Only a change on the Shot page with this Shot open adds one; a new Shot, a script's
   * or a Short's sync never does. Missing: no record — "not set by hand" (Shots saved before it
   * was kept are never guessed at). Nothing acts on it yet (step 3b). Older releases drop it on
   * their next save of the Shot: the record is lost there, nothing else.
   */
  moodByHand?: SceneMoodField[];
  /**
   * What she wears in this scene and the plate it is made from (Day's page-wide fields, kept per
   * scene so switching scenes switches them: user request 2026-10-24). Missing: a scene saved
   * before it was kept — opening it keeps what is on the page, which it then records.
   */
  outfit?: SceneOutfit;
  /** Oldest first. */
  takes: SceneTake[];
  /** The take Cut uses and Make it move starts from. */
  keptTakeId?: string;
  /**
   * Who kept {@link keptTakeId} (stale takes, the user's rule 2026-12-07: "a take I kept by hand
   * stays kept even when it's stale"): `hand` — you, on Shot, the phone, a Short card or a
   * restore; `run` — a run's keep-best (an episode, Make the short), its master cut, or Shoot from
   * the masters' cuts. Read only while `takeId` is the kept take ({@link sceneKeptBy}); any other
   * keep leaves it behind and the keeper unknown. Unset: unknown (kept before 2026-12-07) — read
   * as yours, except a cut from a master: the run's (take-made-from.ts keptAsYours, the user's
   * answer 2026-12-08).
   */
  keptBy?: SceneKeptBy;
  /** "Open as Scene": the Day slot it was copied from. */
  fromDaySlot?: DaySlotId;
  /**
   * A Short's card edit not yet in its script (Step 5f part 3c, 2026-11-10): the board writes a
   * card's edit into its Scene's `slot` at once, and this keeps the card as the script last took
   * it, so the script's update (a moment later) writes only what changed. Gone once it has.
   * Older releases drop it: the script then misses that one waiting edit (the Scene has it).
   */
  shortSynced?: DaySlot;
  /** "Make it a Scene" (M3 S4): the script, its scene and the planned shot it was made from. */
  fromScript?: SceneScriptLink;
  /** "Continue scene": the scene and take whose clip's last frame this scene starts from. */
  continuesFrom?: SceneContinuation;
  /**
   * A continuous take (continuous-take.ts): its clip starts on the last frame of the shot before
   * it in its script scene, and ends on its own still. Unset: a shot from its own keyframe.
   */
  continuousTake?: boolean;
  /**
   * Takes that had rendered but were still at the adult check when another scene was opened
   * (their prompt ids). The verdict lands on their gallery entry: a pass adds the take here
   * ({@link resolveSceneChecks}), a withheld one is dropped; one not yet checked goes back on the
   * card when the scene opens again, and is checked there.
   */
  checkingTakeIds?: string[];
  /**
   * Takes still rendering when another scene was opened (their prompt ids, M5 run hand-off): the
   * job carries on in ComfyUI and lands here when it finishes ({@link resolveSceneChecks}) —
   * a take, or a take at the adult check; one that failed or was withheld is dropped. Opening the
   * scene again puts the one still rendering back on the card.
   */
  renderingTakeIds?: string[];
  /**
   * Takes removed from the scene (their ids), so another device's copy of the scene, or the card
   * still showing one, does not bring them back (R6, storage/tool-record-merge.ts).
   */
  removedTakeIds?: string[];
  /**
   * The scene's revision (Scene revision design, step 1, 2026-12-07): raised by every save that
   * changes it — its shot, a take landing, a check, a review. Missing: 0 (a new scene, or one saved
   * before revisions were kept). Older releases drop it; the next save here starts again from 0.
   */
  rev?: number;
  /**
   * A shot edit that clashed with the saved one (Scene revision design, step 2, 2026-12-07): it
   * was changed on a page, or on its Short card, while the saved shot changed too since that page
   * took it. Nothing was written back: it waits here for "Keep this page's", "Keep the saved
   * one" or "Keep both" ({@link chooseSceneVersion}). Missing: none. Older releases drop it (the
   * saved shot stays; the clashing edit is lost there, as it was lost before).
   */
  pendingEdit?: ScenePendingEdit;
  createdAt: number;
  updatedAt: number;
};

/** Where a clashing shot edit was made: a page's working copy, or a Short card. */
export type ScenePendingFrom = 'shot' | 'script' | 'short' | 'phone';
const SCENE_PENDING_FROM: readonly ScenePendingFrom[] = ['shot', 'script', 'short', 'phone'];

/**
 * A shot edit not written back ({@link SavedScene.pendingEdit}): the shot's content as that
 * page or card had it (its slot, mood and outfit — what {@link sceneShotFingerprint} reads), the
 * revision it was made from, when, and where.
 */
export type ScenePendingEdit = Pick<
  SavedScene,
  | 'slot'
  | 'outfit'
  | 'dayMood'
  | 'intimatePlayful'
  | 'intimateMix'
  | 'allowCompanions'
  | 'dayWeather'
  | 'partnerCharacterId'
  | 'moodByHand'
> & {
  baseRev: number;
  at: number;
  from: ScenePendingFrom;
};

/**
 * The Scene page's settings (`tools.scene`): Day's working fields for the open scene (the engine
 * reads and writes those), the saved scenes of every Cast, and which one is open.
 */
export type SceneToolCache = DayToolCache &
  import('./scene-scripts').ScriptsCache & {
    scenes?: SavedScene[];
    activeSceneId?: string;
    /** The scene each Cast had open last (it opens again when the page comes back to them). */
    openByCast?: Record<string, string>;
    /** A prepared or running run of takes (day/scene-run.ts, M5 W3 / W4). */
    run?: import('./scene-run').SceneRun;
    /**
     * Short's quality switches chosen on Short since they moved here (short-scene-switches.ts,
     * settings-parity B2): a switch named here is no longer asked about. Absent before 2026-12-16.
     */
    shortSwitchesChosen?: string[];
    /**
     * The jobs the Scene page queued (newest last, at most {@link SCENE_JOB_LOG_LIMIT}): the Queue
     * page labels them "Scene" by id — a scene still is queued like a Day still, and its prompt
     * text says "Day". Kept after a take is dropped or its scene deleted.
     */
    jobLog?: SceneJob[];
    /**
     * When scenes were deleted, by id (R6): another device's older copy of a deleted scene does not
     * bring it back (storage/tool-record-merge.ts).
     */
    removedSceneAt?: Record<string, number>;
    /**
     * The scene the working fields were put in from, as it was then (Scene revision design, step 1):
     * its id, revision and shot fingerprint ({@link sceneShotFingerprint}). Absent on settings saved
     * before it was kept, and with no scene open. Nothing reads it to decide anything yet.
     */
    workingBase?: SceneWorkingBase;
    /**
     * The open Shot's {@link SavedScene.moodByHand} as the page has it (a working field, like its
     * mood): put in when the Shot opens, added to by the Shot page's mood setters
     * ({@link withMoodByHand}), written back with the shot. Absent with no Shot open.
     */
    moodByHand?: SceneMoodField[];
    /** Scenes the writer wrote that you rewrote before keeping them (writer-edits.ts). */
    writerEdits?: import('./writer-edits').WriterEdit[];
    /**
     * One room a scene (a run's `oneRoom`, 2026-11-11): each script scene's empty room, rendered
     * once — `${scriptId}|${sceneId}` → its ComfyUI input file.
     */
    scriptRooms?: Record<string, string>;
    /**
     * Screen direction a scene (screen-sides.ts, 2026-12-03): which side of the frame she is on
     * in its two-person shots, `${scriptId}|${sceneId}` → read from its first kept two-person still
     * (`set` when you chose it — never read over).
     */
    scriptSides?: Record<string, import('./screen-sides').ScreenSide>;
    /**
     * One partner a film: the invented stand-in partner each script's shots share — scriptId →
     * the stand-in. Opening a Scene drops the page's stand-in, so every Scene of a live Short
     * made a new man (2026-11-11: seven faces for one partner). Keyed `scriptId` for the
     * partner and `scriptId|who` for anyone else the film shows ("…|elderly man").
     */
    scriptPartners?: Record<string, import('./partner-stand-in').DayPartnerStandIn>;
  };

/** Which scene, at which revision and shot, the working copy was put in from. */
export type SceneWorkingBase = { sceneId: string; rev: number; shot: string };

/**
 * What a server run last sent of a Scene (RunPatch.sceneBase; Scene revision design, step 4): its
 * shot's base record and — since 2026-12-07 — `own`, fingerprints of what you set on it apart
 * from the shot ({@link sceneOwnFingerprints}: its name, kept take, take notes, ratings and
 * reviews…), so a change you made there during the run is kept as your shot edit is. Missing
 * `own` (a patch or run state saved before): those fields come from the run's copy, as step 4
 * first had it.
 */
export type SceneRunBase = SceneWorkingBase & {
  own?: Record<string, string>;
  /**
   * The shot's fingerprint without its screen side (sceneShotFingerprint `noSide`; the user's
   * rule, 2026-12-07: a side the run set is its own field — it lands, never an edit or a clash).
   * Missing (sent before): the side counts as shot content, as step 4 first had it.
   */
  shotNoSide?: string;
};

/**
 * A job the Scene page queued: its take or its clip, the scene's name then, and its id (since
 * 2026-10-25, R4: which scene a render was for, also once its take has left the scene's list).
 */
export type SceneJob = {
  promptId: string;
  scene: string;
  kind: 'still' | 'clip';
  sceneId?: string;
};

export const SCENE_JOB_LOG_LIMIT = 200;

/**
 * The job log with the card's still and clip jobs added (same array when there is nothing new).
 */
export function recordSceneJobs(
  log: ReadonlyArray<SceneJob> | undefined,
  still: Pick<DaySlotStill, 'promptId' | 'clipPromptId' | 'twoTakes'> | undefined,
  sceneName: string,
  sceneId?: string
): SceneJob[] {
  const list = Array.isArray(log) ? (log as SceneJob[]) : [];
  const known = new Set(list.map(job => job.promptId));
  const added: SceneJob[] = [];
  const add = (id: string | undefined, kind: SceneJob['kind']) => {
    const promptId = id?.trim();
    if (!promptId || known.has(promptId)) return;
    known.add(promptId);
    added.push({
      promptId,
      scene: sceneName.slice(0, 60) || 'Scene',
      kind,
      ...(sceneId?.trim() ? { sceneId: sceneId.trim() } : {}),
    });
  };
  add(still?.promptId, 'still');
  add(still?.twoTakes?.promptId, 'still');
  add(still?.clipPromptId, 'clip');
  return added.length ? [...list, ...added].slice(-SCENE_JOB_LOG_LIMIT) : list;
}

/** Removed take ids a scene remembers (newest kept). */
export const SCENE_REMOVED_TAKES_LIMIT = 200;

/** Takes kept per scene (the kept take always stays). Older ones stay in the Gallery. */
export const SCENE_TAKE_LIMIT = 24;
/**
 * Scenes kept per Cast. Only empty scenes go to stay under it, the least recently touched first;
 * a scene with a take (or one at the adult check) is never dropped, so a Cast can hold more.
 */
export const SCENE_LIMIT_PER_CAST = 60;
/** A new scene's time of day when nothing says otherwise. */
export const DEFAULT_SCENE_SLOT_ID: DaySlotId = 'afternoon';

/** The mood fields a scene keeps with its shot (Day's working fields while it is open). */
const SCENE_MOOD_FIELDS = [
  'dayMood',
  'intimatePlayful',
  'intimateMix',
  'allowCompanions',
  'dayWeather',
  'partnerCharacterId',
] as const;

type SceneMoodFields = Pick<SavedScene, (typeof SCENE_MOOD_FIELDS)[number]>;

/** A mood field a Shot keeps ({@link SavedScene.moodByHand} names them). */
export type SceneMoodField = (typeof SCENE_MOOD_FIELDS)[number];

/**
 * A stored {@link SavedScene.moodByHand} read back: the known field names only, each once, in
 * one order. Undefined when missing, not a list, or nothing in it is known.
 */
export function normalizeMoodByHand(value: unknown): SceneMoodField[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const fields = SCENE_MOOD_FIELDS.filter(field => value.includes(field));
  return fields.length ? fields : undefined;
}

function moodByHandField(value: unknown): Pick<SavedScene, 'moodByHand'> {
  const moodByHand = normalizeMoodByHand(value);
  return moodByHand ? { moodByHand } : {};
}

/** Both records joined: a field set by hand on either stays set by hand. */
function joinedMoodByHand(a: unknown, b: unknown): SceneMoodField[] | undefined {
  return normalizeMoodByHand([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]);
}

/** A mood field as the page reads it: Mix unset is Mixed, the rest as moodFieldsOf cleans them. */
function shownMoodField(input: Record<string, unknown>, field: SceneMoodField): unknown {
  if (field === 'intimateMix') return normalizeDayIntimateMix(input.intimateMix);
  return moodFieldsOf(input)[field];
}

/**
 * A mood change made on the Shot page (`patch`, as its setter writes it over the working fields
 * `cache`), with the fields it changes added to the open Shot's {@link SavedScene.moodByHand} in
 * the working copy — written back with the shot when it is saved. Mood and Playful go together
 * (Playful is part of the Mood). A value set to what it already was isn't a change. With no Shot
 * open, `patch` as it is. Only the Shot page's setters call it: a new Shot, a run, a script's or a
 * Short's sync never mark a field. Pure.
 */
export function withMoodByHand<P extends Partial<SceneToolCache>>(
  cache: Partial<SceneToolCache>,
  patch: P
): P & Pick<SceneToolCache, 'moodByHand'> {
  if (!cache.activeSceneId) return patch;
  // (Read as moodFieldsOf reads them: a written-back 'raunchy' is Intimate with Playful on.)
  const before = cache as Record<string, unknown>;
  const after = { ...cache, ...patch } as Record<string, unknown>;
  const changed = SCENE_MOOD_FIELDS.filter(
    field => !sameJson(shownMoodField(before, field), shownMoodField(after, field))
  );
  if (changed.some(field => field === 'dayMood' || field === 'intimatePlayful')) {
    changed.push('dayMood', 'intimatePlayful');
  }
  if (!changed.length) return patch;
  return { ...patch, moodByHand: joinedMoodByHand(cache.moodByHand, changed) };
}

/**
 * Day's page-wide clothing and plate fields a scene keeps: the clothing photo and its words, the
 * shoes, and the plate (the Cast picture stills are made from). The outfit kit is the slot's own.
 */
export const SCENE_OUTFIT_FIELDS = [
  'customGarmentImageUrl',
  'customGarmentImageFilename',
  'customGarmentDescription',
  'footwear',
  'footwearImageUrl',
  'footwearImageFilename',
  'plateImageUrl',
  'plateImageFilename',
  'plateOriginalUrl',
  'plateOriginalFilename',
  'plateCharacterId',
  'plateIsolateSourceKey',
  'plateIsolateFailedKey',
] as const;

export type SceneOutfit = Partial<Record<(typeof SCENE_OUTFIT_FIELDS)[number], string>>;

/** The plate's own fields among a scene's outfit fields: kept or left together. */
const SCENE_PLATE_FIELDS = new Set<string>(
  SCENE_OUTFIT_FIELDS.filter(field => field.startsWith('plate'))
);

/** True when a scene's outfit kept a plate picture of its own (not only its Cast or keys). */
function sceneOutfitHasPlate(outfit: SceneOutfit): boolean {
  return Boolean(
    outfit.plateImageUrl?.trim() ||
    outfit.plateImageFilename?.trim() ||
    outfit.plateOriginalUrl?.trim() ||
    outfit.plateOriginalFilename?.trim()
  );
}

const OUTFIT_URL_FIELDS = new Set<string>([
  'customGarmentImageUrl',
  'footwearImageUrl',
  'plateImageUrl',
  'plateOriginalUrl',
]);

/** The outfit fields of Day's working settings (or a stored scene's), cleaned. */
export function sceneOutfitOf(input: Record<string, unknown> | null | undefined): SceneOutfit {
  const out: SceneOutfit = {};
  for (const field of SCENE_OUTFIT_FIELDS) {
    const value = OUTFIT_URL_FIELDS.has(field)
      ? storableUrl(input?.[field])
      : text(input?.[field], field === 'customGarmentDescription' ? 2000 : 400);
    if (value) out[field] = value;
  }
  return out;
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function time(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** A picture worth keeping in settings — not an inline data URL (demo stills, previews). */
function storableUrl(value: unknown): string {
  const url = text(value, 2048);
  return url && !url.startsWith('data:') && !url.startsWith('blob:') ? url : '';
}

/**
 * The scene's one slot from Day-shaped slots: the first with a real slot id (its time of day),
 * normalised like a Day slot. Nothing usable → an empty afternoon.
 */
export function sceneSlotOf(
  input: ReadonlyArray<DaySlot | null | undefined> | null | undefined
): DaySlot {
  const first = (input ?? []).find(slot => slot && isDaySlotId(slot.id));
  const id = first?.id ?? DEFAULT_SCENE_SLOT_ID;
  // Normalised exactly as Day does it, on a board long enough to hold its id. (A fixed eight
  // held every id until boards went to twelve: a "-3" moment's Scene came out empty, 2026-11-07.)
  const all = normalizeDaySlots(first ? [first] : [], inferDayLength([id]));
  return all.find(slot => slot.id === id) ?? { id, label: daySlotDefaultLabel(id) };
}

/**
 * What the Scene engine writes as its slots: one. Day's helpers (mood fit, beat fill) normalize to
 * a whole Day — a single slot came back as four, and the scene's shot turned into the first of
 * them (Intimate on a scene with no beat replaced its setting with a morning's). From a longer
 * list, the slot with the scene's time of day is kept.
 */
export function sceneSlotsPatch(
  next: ReadonlyArray<DaySlot>,
  current: ReadonlyArray<DaySlot | null | undefined> | null | undefined
): DaySlot[] {
  if (next.length <= 1) return [...next];
  const id = sceneSlotOf(current).id;
  return [next.find(slot => slot.id === id) ?? sceneSlotOf(next)];
}

/** The scene slot at another time of day (its plan unchanged). */
export function sceneSlotAt(slot: DaySlot, id: DaySlotId): DaySlot {
  if (slot.id === id) return slot;
  const relabel = !slot.label || slot.label === daySlotDefaultLabel(slot.id);
  return { ...slot, id, label: relabel ? daySlotDefaultLabel(id) : slot.label };
}

/** A take's chain as stored: dropped unless whole. */
export function normalizeTakeChain(raw: unknown): SceneTakeChain | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { sceneId, clipUrl, atSec } = raw as Partial<SceneTakeChain>;
  const id = text(sceneId, 80);
  const clip = storableUrl(clipUrl);
  if (!id || !clip) return undefined;
  if (typeof atSec !== 'number' || !Number.isFinite(atSec) || atSec < 0) return undefined;
  const join = normalizeJoinFrame(
    (raw as Partial<SceneTakeChain>).frame,
    (raw as Partial<SceneTakeChain>).fps
  );
  return { sceneId: id, clipUrl: clip, atSec: Math.round(atSec * 1000) / 1000, ...(join ?? {}) };
}

function normalizeTake(raw: unknown, now: number): SceneTake | null {
  if (!raw || typeof raw !== 'object') return null;
  const take = raw as Partial<SceneTake>;
  const id = text(take.id, 160);
  const imageUrl = storableUrl(take.imageUrl);
  if (!id || !imageUrl) return null;
  const rawUrl = storableUrl(take.rawUrl);
  const framedUrl = storableUrl(take.framedUrl);
  const clipUrl = storableUrl(take.clipUrl);
  // A take cut from its master (scene-master.ts) is its own job id: its clip finds it by that.
  // Saved before 2026-11-18 without one, it gets it here.
  const promptId = text(take.promptId, 160) || (id.startsWith('master-') ? id : '');
  const clipPromptId = text(take.clipPromptId, 160);
  const clipRenderPromptId = text(take.clipRenderPromptId, 160);
  const chainFrom = clipUrl ? normalizeTakeChain(take.chainFrom) : undefined;
  const madeFrom = normalizeTakeMadeFrom(take.madeFrom);
  const dressedPlateUrl = storableUrl(take.dressedPlateUrl);
  const clipLine = clipUrl ? normalizeClipLineHash(take.clipLine) : undefined;
  const cutFrom = normalizeTakeCutFrom(take.cutFrom);
  // A clip that landed clears it: only a take with no clip is marked.
  const clipFailed = clipUrl ? '' : text(take.clipFailed, CLIP_FAILED_REASON_MAX);
  // Set aside only while the take has no clip; a talking clip used anyway only with its clip.
  const rejectedClip = clipUrl ? undefined : normalizeRejectedClip(take.rejectedClip, now);
  const clipTalks = clipUrl ? normalizeClipTalks(take.clipTalks) : undefined;
  return {
    id,
    ...(promptId ? { promptId } : {}),
    imageUrl,
    ...(rawUrl && rawUrl !== imageUrl ? { rawUrl } : {}),
    ...(framedUrl ? { framedUrl } : {}),
    ...(clipUrl ? { clipUrl } : {}),
    ...(clipUrl && clipPromptId ? { clipPromptId } : {}),
    ...(clipUrl && clipRenderPromptId ? { clipRenderPromptId } : {}),
    ...(chainFrom ? { chainFrom } : {}),
    ...(take.review === 'approved' || take.review === 'rejected' ? { review: take.review } : {}),
    ...(typeof take.stars === 'number' && take.stars >= 1 && take.stars <= 5
      ? { stars: Math.round(take.stars) }
      : {}),
    ...(text(take.note, SCENE_TAKE_NOTE_MAX) ? { note: text(take.note, SCENE_TAKE_NOTE_MAX) } : {}),
    ...(take.tier === 'preview' ? { tier: 'preview' as const } : {}),
    ...(madeFrom ? { madeFrom } : {}),
    ...(dressedPlateUrl ? { dressedPlateUrl } : {}),
    ...(clipLine ? { clipLine } : {}),
    ...(cutFrom ? { cutFrom } : {}),
    ...(clipFailed ? { clipFailed } : {}),
    ...(rejectedClip ? { rejectedClip } : {}),
    ...(clipTalks ? { clipTalks } : {}),
    at: time(take.at, now),
  };
}

/** Seconds into a clip as stored: a finite number ≥ 0, to the millisecond; else none. */
function clipSeconds(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value * 1000) / 1000
    : undefined;
}

/** A take's rejected clip as stored: dropped unless it has its clip and a reason known here. */
export function normalizeRejectedClip(
  raw: unknown,
  now = Date.now()
): SceneTakeRejectedClip | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const entry = raw as Partial<SceneTakeRejectedClip>;
  const clipUrl = storableUrl(entry.clipUrl);
  if (!clipUrl || entry.reason !== 'talked') return undefined;
  const clipPromptId = text(entry.clipPromptId, 160);
  const chainFrom = normalizeTakeChain(entry.chainFrom);
  const clipLine = normalizeClipLineHash(entry.clipLine);
  const talksAtSec = clipSeconds(entry.talksAtSec);
  return {
    clipUrl,
    ...(clipPromptId ? { clipPromptId } : {}),
    ...(chainFrom ? { chainFrom } : {}),
    ...(clipLine ? { clipLine } : {}),
    reason: entry.reason,
    ...(talksAtSec !== undefined ? { talksAtSec } : {}),
    at: time(entry.at, now),
  };
}

function normalizeClipTalks(raw: unknown): SceneTakeClipTalks | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const atSec = clipSeconds((raw as SceneTakeClipTalks).atSec);
  return atSec !== undefined ? { atSec } : {};
}

/**
 * Why its clip was set aside, while the take has no clip (the shot's "Clip talked on every try —
 * showing the still"): 'talked'; null otherwise.
 */
export function takeClipRejected(
  take: Pick<SceneTake, 'clipUrl' | 'rejectedClip'> | null | undefined
): SceneTakeRejectedReason | null {
  if (!take || take.clipUrl?.trim()) return null;
  return take.rejectedClip?.clipUrl ? take.rejectedClip.reason : null;
}

function takeIndexOf(scene: SavedScene, takeId: string | undefined): number {
  if (!takeId) return -1;
  return scene.takes.findIndex(take => take.id === takeId || take.promptId === takeId);
}

/**
 * `scene` with take `takeId`'s clip set aside (a shot with no line, heard talking on every try —
 * animate-kept.ts's `rejected` outcome): the clip moved off the take into its
 * {@link SceneTake.rejectedClip}, so the take (and the film) shows the still. Only when the take's
 * clip is still `rejected.clipUrl` (the one heard). The same Scene when nothing changes. Pure.
 */
export function withTakeClipRejected(
  scene: SavedScene,
  takeId: string | undefined,
  rejected: {
    clipUrl: string;
    clipPromptId?: string;
    reason: SceneTakeRejectedReason;
    talksAtSec?: number;
  },
  now = Date.now()
): SavedScene {
  const at = takeIndexOf(scene, takeId);
  const take = scene.takes[at];
  if (!take?.clipUrl || take.clipUrl !== rejected.clipUrl) return scene;
  const {
    clipUrl,
    clipPromptId,
    clipRenderPromptId: _render,
    chainFrom,
    clipLine,
    clipTalks: _talks,
    clipFailed: _failed,
    ...rest
  } = take;
  const entry = normalizeRejectedClip(
    {
      clipUrl,
      clipPromptId: clipPromptId ?? rejected.clipPromptId,
      chainFrom,
      clipLine,
      reason: rejected.reason,
      talksAtSec: rejected.talksAtSec,
      at: now,
    },
    now
  );
  if (!entry) return scene;
  const next: SceneTake = { ...rest, rejectedClip: entry };
  return { ...scene, takes: scene.takes.map((other, index) => (index === at ? next : other)) };
}

/**
 * "Use the clip anyway" (To check): take `takeId`'s rejected clip back as its clip, marked as
 * talking ({@link SceneTake.clipTalks}) so Cut ends it before it talks or plays it quiet.
 * `renderJobOf`: the job that rendered a clip whose id names a kept copy (the Gallery knows:
 * clip/render-job.ts keptCopyRenderJob) — the set-aside clip doesn't hold it, and without it Make
 * it 30 s carries the clip on as LTX (#383). The same Scene when the take has no rejected clip
 * (or has a clip). Your choice, so the Shot gets its time: an older copy doesn't undo it. Pure.
 */
export function withRejectedClipUsed(
  scene: SavedScene,
  takeId: string | undefined,
  renderJobOf?: (clipPromptId: string) => string | undefined,
  now = Date.now()
): SavedScene {
  const at = takeIndexOf(scene, takeId);
  const take = scene.takes[at];
  const rejected = take?.rejectedClip;
  if (!take || !rejected || take.clipUrl) return scene;
  const { rejectedClip: _rejected, clipFailed: _failed, ...rest } = take;
  const renderJob = rejected.clipPromptId ? renderJobOf?.(rejected.clipPromptId) : undefined;
  const next: SceneTake = {
    ...rest,
    clipUrl: rejected.clipUrl,
    ...(rejected.clipPromptId ? { clipPromptId: rejected.clipPromptId } : {}),
    ...(renderJob ? { clipRenderPromptId: renderJob } : {}),
    ...(rejected.chainFrom ? { chainFrom: rejected.chainFrom } : {}),
    ...(rejected.clipLine ? { clipLine: rejected.clipLine } : {}),
    clipTalks: rejected.talksAtSec !== undefined ? { atSec: rejected.talksAtSec } : {},
  };
  const takes = scene.takes.map((other, index) => (index === at ? next : other));
  return { ...scene, takes, updatedAt: Math.max(now, scene.updatedAt + 1) };
}

/**
 * "Make another" (To check): take `takeId`'s rejected clip let go, so a run animates the shot
 * again (continuous-take.ts keptClipNeeded leaves a take with one alone). The same Scene when it
 * has none; else the Shot gets its time, as above. Pure.
 */
export function withRejectedClipDropped(
  scene: SavedScene,
  takeId: string | undefined,
  now = Date.now()
): SavedScene {
  const at = takeIndexOf(scene, takeId);
  const take = scene.takes[at];
  if (!take?.rejectedClip) return scene;
  const { rejectedClip: _rejected, ...rest } = take;
  const takes = scene.takes.map((other, index) => (index === at ? rest : other));
  return { ...scene, takes, updatedAt: Math.max(now, scene.updatedAt + 1) };
}

/**
 * The Scenes' kept clips that talk though their shot has no line, used anyway
 * ({@link SceneTake.clipTalks}): by the id Cut keys the clip on (sceneCutShots' `entryId`),
 * where it starts talking (undefined: not heard where).
 */
export function scenesTalkingClips(
  scenes: readonly Pick<SavedScene, 'id' | 'takes' | 'keptTakeId'>[]
): Map<string, number | undefined> {
  const talks = new Map<string, number | undefined>();
  for (const scene of scenes) {
    const take = scene.takes.find(entry => entry.id === scene.keptTakeId);
    if (!take?.clipUrl || !take.clipTalks) continue;
    talks.set(take.clipPromptId || `${scene.id}-clip`, take.clipTalks.atSec);
  }
  return talks;
}

/**
 * Why its clip failed, while the take has none (the shot's "Clip failed, showing the still");
 * null otherwise.
 */
export function takeClipFailed(
  take: Pick<SceneTake, 'clipUrl' | 'clipFailed'> | null | undefined
): string | null {
  if (!take || take.clipUrl?.trim()) return null;
  return take.clipFailed?.trim() || null;
}

/**
 * `scene` with take `takeId` marked as its clip having failed (`reason`), or the mark cleared
 * (`reason` undefined). Never on a take with a clip (the clip plays). The same Scene when nothing
 * changes. Pure.
 */
export function withTakeClipFailed(
  scene: SavedScene,
  takeId: string | undefined,
  reason: string | undefined
): SavedScene {
  if (!takeId) return scene;
  const at = scene.takes.findIndex(take => take.id === takeId || take.promptId === takeId);
  const take = scene.takes[at];
  if (!take) return scene;
  const mark = take.clipUrl ? '' : (reason ?? '').trim().slice(0, CLIP_FAILED_REASON_MAX);
  if ((take.clipFailed ?? '') === mark) return scene;
  const { clipFailed: _old, ...rest } = take;
  const next: SceneTake = mark ? { ...rest, clipFailed: mark } : rest;
  return { ...scene, takes: scene.takes.map((entry, index) => (index === at ? next : entry)) };
}

/**
 * Takes (oldest first) with each clip on the take it was made from only. Before 49ba6498 a new
 * still on a card kept the last take's clip, so a newer take with another picture could carry an
 * older take's clip — it played under the wrong still and Make the short cut it in. The oldest
 * take with the clip keeps it; a newer one with another picture drops it (Animate makes its own).
 */
export function withoutBorrowedClips(takes: SceneTake[]): SceneTake[] {
  const firstWith = new Map<string, SceneTake>();
  let changed = false;
  const out = takes.map(take => {
    if (!take.clipUrl) return take;
    const owner = firstWith.get(take.clipUrl);
    if (!owner) {
      firstWith.set(take.clipUrl, take);
      return take;
    }
    if (owner.imageUrl === take.imageUrl) return take;
    changed = true;
    const {
      clipUrl: _clip,
      clipPromptId: _id,
      clipRenderPromptId: _render,
      chainFrom: _chain,
      clipLine: _line,
      clipTalks: _talks,
      ...rest
    } = take;
    return rest;
  });
  return changed ? out : takes;
}

/**
 * Takes oldest first, one per id, at most {@link SCENE_TAKE_LIMIT}: the kept one stays, and past
 * the limit rejected takes go first (M7 T3), then the oldest.
 */
function boundedTakes(takes: SceneTake[], keptTakeId: string | undefined): SceneTake[] {
  const byId = new Map<string, SceneTake>();
  for (const take of takes) byId.set(take.id, take);
  const ordered = [...byId.values()].sort((a, b) => a.at - b.at);
  if (ordered.length <= SCENE_TAKE_LIMIT) return ordered;
  const kept = ordered.find(take => take.id === keptTakeId);
  const rest = ordered.filter(take => take !== kept);
  const room = SCENE_TAKE_LIMIT - (kept ? 1 : 0);
  const unrejected = rest.filter(take => take.review !== 'rejected');
  const chosen = new Set(
    unrejected.length >= room
      ? unrejected.slice(-room)
      : [
          ...unrejected,
          ...rest.filter(take => take.review === 'rejected').slice(-(room - unrejected.length)),
        ]
  );
  if (kept) chosen.add(kept);
  return ordered.filter(take => chosen.has(take));
}

function moodFieldsOf(
  input: Partial<Record<(typeof SCENE_MOOD_FIELDS)[number], unknown>>
): SceneMoodFields {
  // A scene saved while Raunchy was its own mood opens as Intimate with Playful on.
  const migrated = migrateDayMoodFields({
    dayMood: typeof input.dayMood === 'string' ? input.dayMood : undefined,
    intimatePlayful: input.intimatePlayful === true ? true : undefined,
  });
  const out: SceneMoodFields = {};
  if (migrated.dayMood) out.dayMood = migrated.dayMood as DayMoodSetting;
  if (migrated.intimatePlayful === true) out.intimatePlayful = true;
  if (input.intimateMix !== undefined) out.intimateMix = normalizeDayIntimateMix(input.intimateMix);
  if (input.allowCompanions === true) out.allowCompanions = true;
  const weather = normalizeDayWeather(input.dayWeather);
  if (weather) out.dayWeather = weather;
  const partner = text(input.partnerCharacterId, 120);
  if (partner) out.partnerCharacterId = partner;
  return out;
}

/** Take prompt ids awaiting the adult check: clean, one each, at most two (a take and its pair). */
function checkingIdsField(value: unknown): Pick<SavedScene, 'checkingTakeIds'> {
  const ids = [
    ...new Set((Array.isArray(value) ? value : []).map(id => text(id, 160)).filter(Boolean)),
  ].slice(-2);
  return ids.length ? { checkingTakeIds: ids } : {};
}

/** Take prompt ids still rendering off the card: clean, one each, the newest few. */
function renderingIdsField(value: unknown): Pick<SavedScene, 'renderingTakeIds'> {
  const ids = [
    ...new Set((Array.isArray(value) ? value : []).map(id => text(id, 160)).filter(Boolean)),
  ].slice(-8);
  return ids.length ? { renderingTakeIds: ids } : {};
}

/**
 * Job ids (rendering, or at the adult check) less those the scene already holds as a take, by
 * its id or its job id: a take that has landed is never waited on again. A save from an older
 * copy of the scene, or of its card, listed it again (test film run 1, 2026-12-11: the Shot
 * then opened with its kept take "rendering", with no still to animate).
 */
/** The strings of a stored id list (anything else read back as none). */
function stringIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

function notYetLanded(
  ids: readonly string[] | undefined,
  takes: ReadonlyArray<Pick<SceneTake, 'id' | 'promptId'>>
): string[] {
  if (!ids?.length) return [];
  const held = new Set(takes.flatMap(take => [take.id, take.promptId ?? '']).filter(Boolean));
  return ids.filter(id => !held.has(id.trim()));
}

/** A stored scene read back (an older or hand-edited copy cleaned), or null when it isn't one. */
export type SceneScriptLink = { scriptId: string; sceneId: string; shotId: string };

function scriptLinkField(value: unknown): Pick<SavedScene, 'fromScript'> {
  if (!value || typeof value !== 'object') return {};
  const link = value as Partial<SceneScriptLink>;
  const scriptId = text(link.scriptId, 80);
  const sceneId = text(link.sceneId, 100);
  const shotId = text(link.shotId, 120);
  return scriptId && sceneId && shotId ? { fromScript: { scriptId, sceneId, shotId } } : {};
}

/** A stored revision: a whole number above 0 (0, missing or malformed: none, read as 0). */
function revField(value: unknown): Pick<SavedScene, 'rev'> {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? { rev: value }
    : {};
}

/** A scene's revision: 0 for a new one, or one saved before revisions were kept. */
export function sceneRevOf(scene: Pick<SavedScene, 'rev'> | null | undefined): number {
  return revField(scene?.rev).rev ?? 0;
}

function withoutRev(scene: SavedScene): Omit<SavedScene, 'rev'> {
  const { rev: _rev, ...rest } = scene;
  return rest;
}

/**
 * `after` saved over `before` (Scene revision design, step 1): one revision on when it changed
 * anything. The same object when nothing changed, or when it already carries a later revision (its
 * writer raised it, or it is another device's later copy) — so raising twice on one save doesn't
 * count it twice. A revision never goes back. No `before`: a new scene, as it is.
 */
export function sceneRevised(before: SavedScene | null | undefined, after: SavedScene): SavedScene {
  if (!before || after === before) return after;
  const base = sceneRevOf(before);
  const own = sceneRevOf(after);
  if (own > base) return after;
  if (sameJson(withoutRev(after), withoutRev(before))) {
    return own === base ? after : { ...after, rev: base };
  }
  return { ...after, rev: base + 1 };
}

/**
 * `after` as {@link sceneRevised} saves it, or `before` itself when only the time differs: a scene
 * written again as it was keeps its time. With a new one, a browser's old copy of a scene nobody
 * touched there won over another browser's edit of it (#716).
 */
export function sceneRewritten(
  before: SavedScene | null | undefined,
  after: SavedScene
): SavedScene {
  const content = (scene: SavedScene) => stableJson({ ...withoutRev(scene), updatedAt: 0 });
  const same =
    before && sceneRevOf(after) <= sceneRevOf(before) && content(after) === content(before);
  return same ? before : sceneRevised(before, after);
}

/** A saved scene, or the working fields a scene is open in (`slots`, mood and outfit flat). */
export type SceneShotSource =
  | Pick<SavedScene, 'slot' | 'outfit' | (typeof SCENE_MOOD_FIELDS)[number]>
  | Partial<SceneToolCache>;

/**
 * A fingerprint of a shot's content (Scene revision design, step 1): exactly what
 * {@link recordSceneFromWorking} writes back to a scene — its slot (line, place, time, beat, pose,
 * camera, look…), its mood fields and its outfit — cleaned the same way, keys in any order. Never
 * its takes, checks, reviews, rendering or checking ids, name or times: a take landing never
 * changes it. Working fields with no shot in them ({@link hasWorkingSlot}) read as no slot.
 */
export function sceneShotFingerprint(
  input: SceneShotSource,
  options: { noSide?: boolean } = {}
): string {
  const scene = 'slot' in input;
  const record = input as Record<string, unknown>;
  const read = scene
    ? sceneSlotOf([(input as SavedScene).slot])
    : hasWorkingSlot((input as Partial<SceneToolCache>).slots)
      ? sceneSlotOf((input as Partial<SceneToolCache>).slots)
      : null;
  // `noSide`: the screen side left out (a server run's own field when it sets it, screen-sides.ts).
  const slot = read && options.noSide ? withoutScreenSide(read) : read;
  // (No outfit recorded and nothing worn but the defaults read alike, as recordSceneFromWorking.)
  const outfit = sceneOutfitOf(
    scene ? ((input as SavedScene).outfit as Record<string, unknown> | undefined) : record
  );
  // (No intimate mix recorded reads as Mixed, as normalizeDayIntimateMix: a run or page that
  // fills the default in hasn't changed the shot — a false clash otherwise, 2026-12-07.)
  const mood = moodFieldsOf(record);
  if (mood.intimateMix === 'mixed') delete mood.intimateMix;
  return shortHash(stableJson({ slot, mood, outfit }));
}

/** The slot's screen side (screen-sides.ts): her side in a two-shot, the side she looks to. */
type ScreenSideFields = Pick<DaySlot, 'poseLead' | 'poseLookSide'>;
function screenSideOfSlot(slot: DaySlot): ScreenSideFields {
  return {
    ...(slot.poseLead ? { poseLead: slot.poseLead } : {}),
    ...(slot.poseLookSide ? { poseLookSide: slot.poseLookSide } : {}),
  };
}
/** A side's fingerprint for {@link reconcileValue}: '' when the slot has none. */
function sideFingerprint(slot: DaySlot): string {
  const side = screenSideOfSlot(slot);
  return Object.keys(side).length ? ownFingerprint(side) : '';
}
function withoutScreenSide(slot: DaySlot): DaySlot {
  const { poseLead: _lead, poseLookSide: _look, ...rest } = slot;
  return rest as DaySlot;
}
function withSideOf(slot: DaySlot, side: ScreenSideFields): DaySlot {
  return { ...withoutScreenSide(slot), ...side } as DaySlot;
}

/** The base record of a scene put into the working fields: its id, revision and shot. */
export function sceneWorkingBaseOf(scene: SavedScene): SceneWorkingBase {
  return { sceneId: scene.id, rev: sceneRevOf(scene), shot: sceneShotFingerprint(scene) };
}

/**
 * A Scene's fields that are yours apart from its shot (Scene revision design, step 4 — the
 * user's rule, 2026-12-07: "a take I keep by hand, a note or rating I write, or a name I change
 * during a run must not be replaced by the run's update"): its name, the kept take, a continuous
 * take or not, and its links (to its script shot, the Scene it continues, its Day slot, the Short
 * card as last synced). Per take, {@link SCENE_TAKE_OWN_FIELDS}.
 */
const SCENE_OWN_FIELDS = [
  'name',
  'keptTakeId',
  'continuousTake',
  'fromScript',
  'continuesFrom',
  'fromDaySlot',
  'shortSynced',
] as const;
/** A take's fields that are yours: your note, your stars, approved or rejected. */
const SCENE_TAKE_OWN_FIELDS = ['note', 'stars', 'review'] as const;
/** Fingerprints a {@link SceneRunBase} keeps at most (seven fields, three per take). */
const SCENE_OWN_MAX = 400;

const takeOwnKey = (takeId: string, field: (typeof SCENE_TAKE_OWN_FIELDS)[number]) =>
  `take:${takeId}:${field}`;

/** A value's fingerprint for {@link reconcileValue}: '' when unset. */
function ownFingerprint(value: unknown): string {
  return value === undefined ? '' : shortHash(stableJson(value));
}

/**
 * Fingerprints of a Scene's own fields ({@link SCENE_OWN_FIELDS}, each take's
 * {@link SCENE_TAKE_OWN_FIELDS}): by field, or `take:<id>:<field>`; unset ones left out.
 */
export function sceneOwnFingerprints(scene: SavedScene): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of SCENE_OWN_FIELDS) {
    const print = ownFingerprint(scene[field]);
    if (print) out[field] = print;
  }
  const side = sideFingerprint(sceneSlotOf([scene.slot]));
  if (side) out.side = side;
  for (const take of scene.takes) {
    for (const field of SCENE_TAKE_OWN_FIELDS) {
      const print = ownFingerprint(take[field]);
      if (print) out[takeOwnKey(take.id, field)] = print;
    }
  }
  return out;
}

/** What a server run sends as a Scene's base: its shot's base record and its own fields'. */
export function sceneRunBaseOf(scene: SavedScene): SceneRunBase {
  return {
    ...sceneWorkingBaseOf(scene),
    own: sceneOwnFingerprints(scene),
    shotNoSide: sceneShotFingerprint(scene, { noSide: true }),
  };
}

/**
 * A stored {@link SceneRunBase} read back: undefined when its base record isn't one; `own` kept
 * when it is a map of fingerprints (bad entries dropped), else left out (read as sent before).
 */
export function normalizeSceneRunBase(value: unknown): SceneRunBase | undefined {
  const base = normalizeSceneWorkingBase(value);
  if (!base) return undefined;
  const noSide = (value as { shotNoSide?: unknown }).shotNoSide;
  const sideless =
    typeof noSide === 'string' && noSide.length <= 40 && /^[0-9a-z]+$/.test(noSide)
      ? { shotNoSide: noSide }
      : {};
  const own = (value as { own?: unknown }).own;
  if (!own || typeof own !== 'object' || Array.isArray(own)) return { ...base, ...sideless };
  const out: Record<string, string> = {};
  for (const [key, print] of Object.entries(own).slice(0, SCENE_OWN_MAX)) {
    if (key.length > 200 || typeof print !== 'string') continue;
    if (print.length > 40 || !/^[0-9a-z]+$/.test(print)) continue;
    out[key] = print;
  }
  return { ...base, own: out, ...sideless };
}

/** A stored `tools.scene.workingBase` read back, or undefined when it isn't one. */
export function normalizeSceneWorkingBase(value: unknown): SceneWorkingBase | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const base = value as Partial<SceneWorkingBase>;
  const sceneId = text(base.sceneId, 80);
  const shot = text(base.shot, 40);
  if (!sceneId || !shot || !/^[0-9a-z]+$/.test(shot)) return undefined;
  const rev = base.rev;
  if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 0) return undefined;
  return { sceneId, rev, shot };
}

/**
 * A stored {@link SavedScene.pendingEdit} read back: its shot cleaned as a scene's is, a bad
 * revision read as 0, a bad time as `now`, an unknown source as the Shot page's. Undefined when
 * it holds no shot (an older or hand-edited copy: nothing to choose).
 */
export function normalizeScenePendingEdit(
  value: unknown,
  now = Date.now()
): ScenePendingEdit | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const edit = value as Partial<ScenePendingEdit>;
  if (!edit.slot || typeof edit.slot !== 'object') return undefined;
  const baseRev =
    typeof edit.baseRev === 'number' && Number.isSafeInteger(edit.baseRev) && edit.baseRev >= 0
      ? edit.baseRev
      : 0;
  return {
    slot: sceneSlotOf([edit.slot as DaySlot]),
    ...moodFieldsOf(edit as Record<string, unknown>),
    ...moodByHandField(edit.moodByHand),
    ...(edit.outfit && typeof edit.outfit === 'object'
      ? { outfit: sceneOutfitOf(edit.outfit as Record<string, unknown>) }
      : {}),
    baseRev,
    at: time(edit.at, now),
    from: SCENE_PENDING_FROM.includes(edit.from as ScenePendingFrom)
      ? (edit.from as ScenePendingFrom)
      : 'shot',
  };
}

/**
 * What to do with the open scene's working copy as it is written back (Scene revision design,
 * step 2 — the user's rule, 2026-12-07):
 * - `none`: nothing of the shot to write (no working shot, or the copy is the saved shot);
 * - `record`: the copy is ahead — the saved shot hasn't changed since the copy was put in (the
 *   Step 5f rule): it is written back;
 * - `stale`: the copy is behind — it is as it was put in, and the saved shot changed since: the
 *   scene keeps its shot, and the shot goes back on the card;
 * - `conflict`: both changed — nothing is written back; the copy waits on the scene as its
 *   {@link SavedScene.pendingEdit} until you choose. Never picked silently.
 * Shots are compared by {@link sceneShotFingerprint} (never takes or checks: a take landing is not
 * an edit) against the working copy's base record. With no base for this scene — settings saved
 * before it was kept, a base for another scene, or one from a later revision than the scene has
 * (an older release saved over it) — the revision can't say, and it goes as before (PR #107): a
 * copy that differs from the scene the first time the page sees it open (`firstSeen`) is stale;
 * otherwise it is recorded. Never a conflict then. Pure.
 */
export type WorkingDecision = 'none' | 'record' | 'stale' | 'conflict';

export function reconcileWorking(
  scene: SavedScene,
  cache: Partial<SceneToolCache>,
  options: { firstSeen?: boolean; noSide?: boolean } = {}
): WorkingDecision {
  if (!hasWorkingSlot(cache.slots)) return 'none';
  // A scene saved before outfits were kept wears what the page has (sceneWorkingPatch leaves it):
  // the page's outfit is no edit of it. `noSide`: shots read without their screen side (a server
  // run's Scene, its base the side-less shot it sent — sceneFromServerRun).
  const print = { noSide: options.noSide === true };
  const copy = sceneShotFingerprint(scene.outfit ? cache : withoutOutfit(cache), print);
  const saved = sceneShotFingerprint(scene, print);
  const base = normalizeSceneWorkingBase(cache.workingBase);
  if (!base || base.sceneId !== scene.id || base.rev > sceneRevOf(scene)) {
    if (options.firstSeen && workingSlotDiffers(scene, cache.slots)) return 'stale';
    return copy === saved ? 'none' : 'record';
  }
  // The saved shot as it was put in (a take landing raises the revision, not the shot).
  return reconcileValue(copy, saved, base.shot);
}

/**
 * The revision rule on one value, as fingerprints (Scene revision design): the copy's, the
 * saved one's, and the base both were taken from. `none` alike; `record` only the copy changed;
 * `stale` only the saved one changed; `conflict` both. {@link reconcileWorking} reads a shot by
 * it; a server run's Scene ({@link sceneFromServerRun}) its name, kept take and take notes. Pure.
 */
export function reconcileValue(copy: string, saved: string, base: string): WorkingDecision {
  if (copy === saved) return 'none';
  if (saved === base) return 'record';
  if (copy === base) return 'stale';
  return 'conflict';
}

/** The working fields without the outfit and plate. */
function withoutOutfit(working: Partial<SceneToolCache>): Partial<SceneToolCache> {
  const rest: Record<string, unknown> = { ...working };
  for (const field of SCENE_OUTFIT_FIELDS) delete rest[field];
  return rest as Partial<SceneToolCache>;
}

/** The working fields holding `scene`'s shot (slot, mood, outfit) and its base record. */
export function sceneShotWorking(scene: SavedScene): Partial<SceneToolCache> {
  const patch: Partial<SceneToolCache> = {
    slots: [scene.slot],
    workingBase: sceneWorkingBaseOf(scene),
    moodByHand: scene.moodByHand,
  };
  for (const field of SCENE_MOOD_FIELDS) {
    (patch as Record<string, unknown>)[field] = scene[field];
  }
  if (scene.outfit) {
    for (const field of SCENE_OUTFIT_FIELDS) {
      (patch as Record<string, unknown>)[field] = scene.outfit[field];
    }
  }
  return patch;
}

/** The working copy's shot as a pending edit. */
function pendingEditOf(
  working: Partial<SceneToolCache>,
  meta: Pick<ScenePendingEdit, 'baseRev' | 'at' | 'from'>
): ScenePendingEdit {
  return {
    slot: sceneSlotOf(working.slots),
    ...moodFieldsOf(working as Record<string, unknown>),
    ...moodByHandField(working.moodByHand),
    outfit: sceneOutfitOf(working as Record<string, unknown>),
    ...meta,
  };
}

/** A pending edit as working fields (to record it as the scene's shot). */
function pendingAsWorking(edit: ScenePendingEdit): Partial<SceneToolCache> {
  const working: Partial<SceneToolCache> = {
    slots: [edit.slot],
    ...(edit.moodByHand ? { moodByHand: edit.moodByHand } : {}),
  };
  for (const field of SCENE_MOOD_FIELDS) {
    (working as Record<string, unknown>)[field] = edit[field];
  }
  for (const field of SCENE_OUTFIT_FIELDS) {
    (working as Record<string, unknown>)[field] = edit.outfit?.[field];
  }
  return working;
}

/** A page's copy and a Short card's are two places: one never replaces the other's edit. */
const pendingPlace = (from: ScenePendingFrom) => (from === 'short' ? 'short' : 'page');

/**
 * `edit` as the scene's pending edit: the same place's newer edit replaces its older one (a
 * card, or the one working copy, edited on); an edit from the other place, while one waits,
 * isn't written over it — it is kept as a Scene of its own beside it (`extra`, "Keep both"),
 * when `keepBoth`; else not stored (the caller still holds it). The scene unchanged when it holds
 * the same shot already.
 */
export function withPendingEdit(
  scene: SavedScene,
  edit: ScenePendingEdit,
  options: { now?: number; keepBoth?: boolean } = {}
): { scene: SavedScene; extra?: SavedScene } {
  const now = options.now ?? Date.now();
  const waiting = scene.pendingEdit;
  if (waiting && pendingPlace(waiting.from) !== pendingPlace(edit.from)) {
    return options.keepBoth ? { scene, extra: sceneOfPendingEdit(scene, edit, now) } : { scene };
  }
  if (waiting && sceneShotFingerprint(waiting) === sceneShotFingerprint(edit)) return { scene };
  return {
    scene: sceneRevised(scene, {
      ...scene,
      pendingEdit: edit,
      updatedAt: Math.max(now, scene.updatedAt + 1),
    }),
  };
}

/** "Keep both": a new scene beside `scene` with the pending shot — no takes, no links. */
export function sceneOfPendingEdit(
  scene: SavedScene,
  edit: ScenePendingEdit,
  now: number
): SavedScene {
  const {
    pendingEdit: _pending,
    takes: _takes,
    keptTakeId: _kept,
    keptBy: _keptBy,
    fromScript: _script,
    fromDaySlot: _day,
    shortSynced: _synced,
    continuesFrom: _continues,
    continuousTake: _continuous,
    checkingTakeIds: _checking,
    renderingTakeIds: _rendering,
    removedTakeIds: _removed,
    rev: _rev,
    ...rest
  } = scene;
  const base: SavedScene = {
    ...rest,
    id: newSceneId(now),
    name: `${scene.name.slice(0, 44)} (other version)`,
    takes: [],
    createdAt: now,
    updatedAt: now,
  };
  return recordSceneFromWorking(base, pendingAsWorking(edit), now);
}

/** The write-back of the open scene's working copy ({@link workingWriteBack}). */
export type WorkingWriteBack = {
  decision: WorkingDecision;
  /** The open scene to save (the same object when nothing changed). */
  scene: SavedScene;
  /** A Scene to add beside it: a clashing copy kept whole while another place's edit waits. */
  extra?: SavedScene;
  /** Working fields to write — the saved shot back on the card, the base record — or null. */
  working: Partial<SceneToolCache> | null;
};

/**
 * The open scene's working copy written back by {@link reconcileWorking}'s decision. Takes that
 * landed on the card are filed on the scene whatever it is (they are not edits). `record`: the
 * shot recorded, its base record moved on. `none`: the base record brought up to date. `stale`:
 * the saved shot back on the card (with no base record, only the slot, as PR #107 did). `conflict`:
 * the shot not written; the copy kept as the scene's pending edit (from `from`), the card left as
 * it is — it is still yours to keep editing; with `leaving` (the card is about to hold another
 * scene) a copy that can't wait there is kept as a Scene beside it. Pure.
 */
export function workingWriteBack(
  scene: SavedScene,
  cache: Partial<SceneToolCache>,
  now = Date.now(),
  options: { firstSeen?: boolean; from?: ScenePendingFrom; leaving?: boolean } = {}
): WorkingWriteBack {
  const decision = reconcileWorking(scene, cache, options);
  const known = normalizeSceneWorkingBase(cache.workingBase);
  const baseNow = (saved: SavedScene) => {
    const next = sceneWorkingBaseOf(saved);
    return JSON.stringify(next) === JSON.stringify(known) ? null : { workingBase: next };
  };
  if (decision === 'record') {
    const recorded = recordSceneFromWorking(scene, cache, now);
    return { decision, scene: recorded, working: baseNow(recorded) };
  }
  // Nothing of the shot to write — but a scene with no outfit kept takes the page's, as before.
  const filed = recordSceneFromWorking(scene, cache, now, {
    shot: decision === 'none' && !scene.outfit && hasWorkingSlot(cache.slots),
  });
  if (decision === 'none') {
    // No working shot at all: no base record for a card with nothing on it.
    return { decision, scene: filed, working: hasWorkingSlot(cache.slots) ? baseNow(filed) : null };
  }
  if (decision === 'stale') {
    const unknown = !known || known.sceneId !== scene.id || known.rev > sceneRevOf(scene);
    return {
      decision,
      scene: filed,
      working: unknown
        ? { slots: [filed.slot], workingBase: sceneWorkingBaseOf(filed) }
        : sceneShotWorking(filed),
    };
  }
  const edit = pendingEditOf(cache, {
    baseRev: known?.rev ?? 0,
    at: now,
    from: options.from ?? 'shot',
  });
  const pending = withPendingEdit(filed, edit, { now, keepBoth: options.leaving });
  return {
    decision,
    scene: pending.scene,
    ...(pending.extra ? { extra: pending.extra } : {}),
    working: null,
  };
}

/**
 * The scene's two versions resolved (the chooser, Scene revision design step 3):
 * - `page` ("Keep this page's"): the pending edit recorded as the scene's shot (one revision on);
 * - `saved` ("Keep the saved one"): the pending edit dropped;
 * - `both` ("Keep both"): the saved one kept, the pending edit saved as a new scene beside it.
 * The pending edit is gone after each. When the scene is open, its shot as now saved goes on the
 * card (with its base record). Null when the scene has no pending edit. Pure.
 */
export type SceneVersionChoice = 'page' | 'saved' | 'both';

export function chooseSceneVersion(
  cache: Pick<SceneToolCache, 'scenes' | 'activeSceneId'>,
  sceneId: string,
  choice: SceneVersionChoice,
  now = Date.now()
): { patch: Partial<SceneToolCache> & { scenes: SavedScene[] }; chosen: SavedScene } | null {
  const scenes = cache.scenes ?? [];
  const index = scenes.findIndex(entry => entry.id === sceneId);
  const scene = scenes[index];
  const edit = scene?.pendingEdit;
  if (!scene || !edit) return null;
  const { pendingEdit: _pending, ...rest } = scene;
  const updatedAt = Math.max(now, scene.updatedAt + 1);
  let chosen: SavedScene;
  if (choice === 'page') {
    // A card's edit (a Short's) is the script's now too: the card as it took it goes with it.
    const { shortSynced: _synced, ...unsynced } = rest;
    const base = edit.from === 'short' ? unsynced : rest;
    chosen = sceneRevised(scene, {
      ...recordSceneFromWorking({ ...base, updatedAt }, pendingAsWorking(edit), updatedAt),
    });
  } else {
    chosen = sceneRevised(scene, { ...rest, updatedAt });
  }
  const list = [...scenes];
  list[index] = chosen;
  if (choice === 'both') list.splice(index + 1, 0, sceneOfPendingEdit(scene, edit, now));
  return {
    patch: { scenes: list, ...(cache.activeSceneId === scene.id ? sceneShotWorking(chosen) : {}) },
    chosen,
  };
}

export function normalizeSavedScene(raw: unknown, now = Date.now()): SavedScene | null {
  if (!raw || typeof raw !== 'object') return null;
  const scene = raw as Partial<SavedScene>;
  const id = text(scene.id, 80);
  const castId = text(scene.castId, 120);
  if (!id || !castId) return null;
  const removed = new Set(removedTakesField(scene.removedTakeIds).removedTakeIds);
  const takes = (Array.isArray(scene.takes) ? scene.takes : [])
    .map(take => normalizeTake(take, now))
    .filter((take): take is SceneTake => take !== null && !removed.has(take.id));
  const kept = text(scene.keptTakeId, 160);
  const keptTakeId = takes.some(take => take.id === kept) ? kept : undefined;
  const createdAt = time(scene.createdAt, now);
  return {
    id,
    castId,
    name: text(scene.name, 60) || 'Scene',
    slot: sceneSlotOf([scene.slot as DaySlot]),
    ...moodFieldsOf(scene as Record<string, unknown>),
    ...moodByHandField(scene.moodByHand),
    ...(scene.outfit && typeof scene.outfit === 'object'
      ? { outfit: sceneOutfitOf(scene.outfit as Record<string, unknown>) }
      : {}),
    takes: withoutBorrowedClips(boundedTakes(takes, keptTakeId)),
    ...(keptTakeId ? { keptTakeId } : {}),
    ...keptByField(scene.keptBy, keptTakeId),
    ...(scene.fromDaySlot && isDaySlotId(scene.fromDaySlot)
      ? { fromDaySlot: scene.fromDaySlot }
      : {}),
    ...(scene.shortSynced && typeof scene.shortSynced === 'object'
      ? { shortSynced: sceneSlotOf([scene.shortSynced as DaySlot]) }
      : {}),
    ...scriptLinkField(scene.fromScript),
    ...continuationField(scene.continuesFrom),
    ...(scene.continuousTake === true ? { continuousTake: true } : {}),
    // A take that has landed isn't waited on again (an older copy's save listed it).
    ...checkingIdsField(notYetLanded(stringIds(scene.checkingTakeIds), takes)),
    ...renderingIdsField(notYetLanded(stringIds(scene.renderingTakeIds), takes)),
    ...removedTakesField(scene.removedTakeIds),
    ...revField(scene.rev),
    ...pendingEditField(scene.pendingEdit, now),
    createdAt,
    updatedAt: time(scene.updatedAt, createdAt),
  };
}

function pendingEditField(value: unknown, now: number): Pick<SavedScene, 'pendingEdit'> {
  const pendingEdit = normalizeScenePendingEdit(value, now);
  return pendingEdit ? { pendingEdit } : {};
}

function continuationField(value: unknown): Pick<SavedScene, 'continuesFrom'> {
  if (!value || typeof value !== 'object') return {};
  const link = value as Partial<SceneContinuation>;
  const sceneId = text(link.sceneId, 80);
  const takeId = text(link.takeId, 160);
  if (!sceneId || !takeId) return {};
  // The frame it joins on, only whole: the clip, the frame and the take that starts on it.
  const clipUrl = storableUrl(link.clipUrl);
  const startTakeId = text(link.startTakeId, 160);
  const join = normalizeJoinFrame(link.frame, link.fps);
  return {
    continuesFrom: {
      sceneId,
      takeId,
      ...(clipUrl && startTakeId && join ? { clipUrl, startTakeId, ...join } : {}),
    },
  };
}

function removedTakesField(value: unknown): Pick<SavedScene, 'removedTakeIds'> {
  const ids = [
    ...new Set((Array.isArray(value) ? value : []).map(id => text(id, 160)).filter(Boolean)),
  ].slice(-SCENE_REMOVED_TAKES_LIMIT);
  return ids.length ? { removedTakeIds: ids } : {};
}

/** A scene that holds renders: a take, or one still at the adult check. */
function sceneHoldsTakes(scene: SavedScene): boolean {
  return (
    scene.takes.length > 0 ||
    Boolean(scene.checkingTakeIds?.length) ||
    Boolean(scene.renderingTakeIds?.length)
  );
}

/**
 * One Cast's scenes under {@link SCENE_LIMIT_PER_CAST}: empty ones go, least recently touched
 * first, but never the newest (a scene just made); script Scenes are not counted; scenes with
 * takes always stay (M0 audit D1:
 * the 61st scene used to drop the oldest, kept take, Cut shot and all), and so do Scenes a
 * script shot made (M6 D2: the shot read _Planned_ again).
 */
function cappedCastScenes(list: SavedScene[]): SavedScene[] {
  // Script Scenes don't count (Part 19 G1): an episode's 300 shots would otherwise push out
  // every empty Scene made by hand.
  const counted = list.filter(scene => !scene.fromScript).length;
  if (counted <= SCENE_LIMIT_PER_CAST) return list;
  const newest = list.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
  const droppable = list
    .filter(scene => scene !== newest && !sceneHoldsTakes(scene) && !scene.fromScript)
    .sort((a, b) => a.updatedAt - b.updatedAt);
  const drop = new Set(droppable.slice(0, counted - SCENE_LIMIT_PER_CAST));
  return drop.size ? list.filter(scene => !drop.has(scene)) : list;
}

/**
 * Every stored scene, cleaned: one per id, and per Cast at most {@link SCENE_LIMIT_PER_CAST}
 * unless the scenes over it hold takes.
 */
export function normalizeSavedScenes(input: unknown, now = Date.now()): SavedScene[] {
  const byId = new Map<string, SavedScene>();
  for (const raw of Array.isArray(input) ? input : []) {
    const scene = normalizeSavedScene(raw, now);
    if (scene) byId.set(scene.id, scene);
  }
  const perCast = new Map<string, SavedScene[]>();
  for (const scene of byId.values()) {
    perCast.set(scene.castId, [...(perCast.get(scene.castId) ?? []), scene]);
  }
  return [...perCast.values()].flatMap(list =>
    cappedCastScenes(list).sort((a, b) => a.createdAt - b.createdAt)
  );
}

/** One Cast's scenes, newest first. */
export function scenesForCast(
  scenes: ReadonlyArray<SavedScene> | undefined,
  castId: string
): SavedScene[] {
  const id = castId.trim();
  if (!id) return [];
  return (scenes ?? [])
    .filter(scene => scene.castId === id)
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

/** "Scene 3" — the next free number among the Cast's scenes. */
export function nextSceneName(
  scenes: ReadonlyArray<SavedScene> | undefined,
  castId: string
): string {
  const taken = new Set(scenesForCast(scenes, castId).map(scene => scene.name));
  for (let n = 1; n < 1000; n += 1) {
    if (!taken.has(`Shot ${n}`)) return `Shot ${n}`;
  }
  return 'Shot';
}

/**
 * A scene's takes as shown: a take whose Gallery entry the adult check holds or withheld — a
 * legacy 'unchecked' take filed before 2026-12-06 too — is left out until its re-check passes it
 * (`held`: heldGalleryPromptIds). Display only: the scene's stored takes are not changed.
 */
export function shownSceneTakes<T extends Pick<SceneTake, 'id' | 'promptId'>>(
  takes: readonly T[],
  held: ReadonlySet<string>
): T[] {
  if (!held.size) return [...takes];
  return takes.filter(take => !held.has((take.promptId ?? take.id).trim()));
}

/** A scene tile's picture: its kept take, else its last — never a held one. */
export function sceneThumbUrl(
  scene: Pick<SavedScene, 'takes' | 'keptTakeId'>,
  held: ReadonlySet<string>
): string | undefined {
  const shown = shownSceneTakes(scene.takes, held);
  return (shown.find(take => take.id === scene.keptTakeId) ?? shown.at(-1))?.imageUrl;
}

/** What a scene shows as in a list: its name, then where and what. */
export function sceneSummary(scene: SavedScene): string {
  const where = scene.slot.location?.trim();
  const what = scene.slot.sceneHints?.trim();
  return [where, what].filter(Boolean).join(' · ').slice(0, 140);
}

export function newSceneId(now = Date.now()): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `scene-${now.toString(36)}-${random}`;
}

/** A new scene for a Cast. */
export function createScene(input: {
  castId: string;
  name: string;
  id?: string;
  slot?: DaySlot;
  mood?: Partial<Record<(typeof SCENE_MOOD_FIELDS)[number], unknown>>;
  /** What she wears and the plate (a new scene starts dressed as the page is). */
  outfit?: Record<string, unknown>;
  takes?: SceneTake[];
  fromDaySlot?: DaySlotId;
  fromScript?: SceneScriptLink;
  now?: number;
}): SavedScene {
  const now = input.now ?? Date.now();
  return {
    id: input.id ?? newSceneId(now),
    castId: input.castId.trim(),
    name: input.name.trim().slice(0, 60) || 'Shot',
    slot: sceneSlotOf(input.slot ? [input.slot] : []),
    ...moodFieldsOf(input.mood ?? {}),
    ...(input.outfit ? { outfit: sceneOutfitOf(input.outfit) } : {}),
    takes: boundedTakes(input.takes ?? [], undefined),
    ...(input.fromDaySlot ? { fromDaySlot: input.fromDaySlot } : {}),
    ...scriptLinkField(input.fromScript),
    createdAt: now,
    updatedAt: now,
  };
}

export function keptTakeOf(scene: SavedScene | null | undefined): SceneTake | undefined {
  return scene?.keptTakeId ? scene.takes.find(take => take.id === scene.keptTakeId) : undefined;
}

/** A take as the slot's still (completed, its clip with it). */
export function takeAsStill(slotId: DaySlotId, take: SceneTake): DaySlotStill {
  // Shown as cut to its camera shot: the card keeps the cut (Day's gallery sync keeps a still's
  // own finish, and the reframe does not run again on a still that has its frame).
  const framed = Boolean(take.framedUrl && take.promptId);
  const finished = (take.rawUrl && take.imageUrl !== take.rawUrl) || framed;
  return {
    slotId,
    ...(take.promptId ? { promptId: take.promptId, restoredFor: take.promptId } : {}),
    imageUrl: framed ? (take.framedUrl ?? take.imageUrl) : take.rawUrl || take.imageUrl,
    status: 'completed',
    ...(finished && take.promptId
      ? { finishedUrl: take.imageUrl, finishedFor: take.promptId }
      : {}),
    ...(framed ? { framedUrl: take.framedUrl } : {}),
    ...(take.clipUrl
      ? {
          clipUrl: take.clipUrl,
          clipStatus: 'completed' as const,
          ...(take.clipPromptId ? { clipPromptId: take.clipPromptId } : {}),
          ...(take.clipRenderPromptId ? { clipRenderPromptId: take.clipRenderPromptId } : {}),
          ...(take.chainFrom ? { clipChain: take.chainFrom } : {}),
          ...(take.clipLine ? { clipLine: take.clipLine } : {}),
        }
      : {}),
    ...(take.madeFrom ? { madeFrom: take.madeFrom } : {}),
    ...(take.dressedPlateUrl ? { dressedPlateUrl: take.dressedPlateUrl } : {}),
  };
}

/**
 * Takes whose adult check gave no answer (adultCheckWaits): their ids, or 'all' where a take at the
 * check is never one for the card (a server run). They stay on their scene's list, off the card.
 */
export type WaitingTakeIds = ReadonlySet<string> | 'all';

function withoutWaiting(
  ids: readonly string[] | undefined,
  waiting: WaitingTakeIds | undefined
): string[] {
  if (waiting === 'all') return [];
  return (ids ?? []).filter(id => !waiting?.has(id));
}

/**
 * The Day working fields for an open scene: its slot, its mood, and on the board the kept take
 * (else the newest). The partner's invented face belongs to the last scene, so it goes.
 */
export function sceneWorkingPatch(
  scene: SavedScene,
  current?: Partial<SceneToolCache>,
  waiting?: WaitingTakeIds
): Partial<SceneToolCache> {
  // None saved (a damaged backup, #782): an empty one, so the page opens.
  const slot = scene.slot ?? sceneSlotOf([]);
  const shown = keptTakeOf(scene) ?? scene.takes.at(-1);
  // A take left at the adult check comes back on the card, held, and is checked there; one still
  // rendering comes back rendering (its job lands on the card).
  // (One that has since landed is shown as the take it is: a stale save may still list it.)
  const [checking, checkingPair] = notYetLanded(
    withoutWaiting(scene.checkingTakeIds, waiting),
    scene.takes
  );
  const rendering = notYetLanded(scene.renderingTakeIds, scene.takes).at(-1);
  const stills: DaySlotStill[] = checking
    ? [
        {
          slotId: slot.id,
          promptId: checking,
          status: 'running',
          adultHold: 'checking',
          ...(checkingPair
            ? { twoTakes: { promptId: checkingPair, status: 'running', adultHold: 'checking' } }
            : {}),
        },
      ]
    : rendering
      ? [{ slotId: slot.id, promptId: rendering, status: 'running' }]
      : shown
        ? [takeAsStill(slot.id, shown)]
        : [];
  const patch: Partial<SceneToolCache> = {
    activeSceneId: scene.id,
    // Which scene, at which revision and shot, the working copy now holds (revision design, step 1).
    workingBase: sceneWorkingBaseOf(scene),
    slots: [slot],
    stills,
    stillsCharacterId: scene.castId,
    partnerStandIn: undefined,
    partnerSentFace: undefined,
    moodByHand: scene.moodByHand,
  };
  for (const field of SCENE_MOOD_FIELDS) {
    (patch as Record<string, unknown>)[field] = scene[field];
  }
  // Dressed as the scene was, on its plate (an older scene that never kept it: as the page is).
  // A scene saved with no plate of its own (a run's Shots, prepared before the plate's cut-out
  // finished) keeps the page's plate and cut-out: clearing them left the server, which can't
  // make a cut-out, reading it as still pending for every take (test film run 1, 2026-12-11).
  // `current` (the working settings it opens over): a scene whose plate is the same picture keeps
  // the copy that is really cut out, the page's first (#264).
  if (scene.outfit) {
    const keepPagePlate =
      !sceneOutfitHasPlate(scene.outfit) ||
      (current !== undefined && pagePlateWins(scene, scene.outfit, current));
    for (const field of SCENE_OUTFIT_FIELDS) {
      if (keepPagePlate && SCENE_PLATE_FIELDS.has(field)) continue;
      (patch as Record<string, unknown>)[field] = scene.outfit[field];
    }
  }
  return patch;
}

type PlateFields = Partial<Record<(typeof SCENE_OUTFIT_FIELDS)[number], string>>;

/** The picture a plate was made from: its original, else the picture itself. */
function plateSourceNames(plate: PlateFields): Set<string> {
  return new Set(
    [
      plate.plateOriginalFilename || plate.plateImageFilename,
      plate.plateOriginalUrl || plate.plateImageUrl,
    ]
      .map(value => platePictureName(value))
      // Day keeps every plate, original or cut-out, under a name of its own (sessionPlateMediaId;
      // one for all of them before 2026-12-27): it doesn't say which picture it was made from.
      .filter(name => Boolean(name) && !/^session-plate-/.test(name))
  );
}

/** A plate that is a cut-out of its picture: a key, and a picture that isn't its original. */
function plateIsCutout(plate: PlateFields): boolean {
  if (!plate.plateIsolateSourceKey?.trim()) return false;
  const shown = [plate.plateImageFilename, plate.plateImageUrl]
    .map(value => platePictureName(value))
    .filter(Boolean);
  const sources = new Set(
    [plate.plateOriginalFilename, plate.plateOriginalUrl]
      .map(value => platePictureName(value))
      .filter(Boolean)
  );
  return shown.length > 0 && sources.size > 0 && shown.every(name => !sources.has(name));
}

/**
 * True when the page's plate fields stay as a scene opens over them: the scene's plate is the
 * same picture of the same Cast, and the scene's own copy is no cut-out the page lacks. A plate of
 * another picture, or another Cast, is the scene's own and opens as saved.
 */
function pagePlateWins(
  scene: SavedScene,
  outfit: SceneOutfit,
  current: Partial<SceneToolCache>
): boolean {
  const page = current as PlateFields & { stillsCharacterId?: string };
  const sceneCast = outfit.plateCharacterId?.trim() || scene.castId;
  const pageCast = page.plateCharacterId?.trim() || page.stillsCharacterId?.trim() || '';
  if (!pageCast || sceneCast !== pageCast) return false;
  const pageSources = plateSourceNames(page);
  if (![...plateSourceNames(outfit)].some(name => pageSources.has(name))) return false;
  return plateIsCutout(page) || !plateIsCutout(outfit);
}

/**
 * The working fields with no scene open. Its mood fields go too (settings-parity audit A4,
 * 2026-12-14): kept, the page went on showing the last Shot's mood (another Cast's, even), which no
 * run renders — each Shot renders with its own.
 */
export const NO_SCENE_PATCH: Partial<SceneToolCache> = {
  activeSceneId: undefined,
  workingBase: undefined,
  slots: undefined,
  stills: [],
  stillsCharacterId: undefined,
  partnerStandIn: undefined,
  partnerSentFace: undefined,
  moodByHand: undefined,
  ...Object.fromEntries(SCENE_MOOD_FIELDS.map(field => [field, undefined])),
};

/** The takes a slot's still holds now: the shown take, and the second of two takes. */
function takesOfStill(still: DaySlotStill | undefined, now: number): SceneTake[] {
  if (!still || still.status !== 'completed' || still.adultHold) return [];
  const out: SceneTake[] = [];
  const promptId = still.promptId?.trim();
  const raw = storableUrl(still.imageUrl);
  // The shown picture is the finish only while it is this take's (dayStillShownImage).
  const shown = storableUrl(dayStillShownImage(still));
  // Both takes were queued from the same dressed plate.
  const dressedPlateUrl = storableUrl(still.dressedPlateUrl);
  if (promptId && shown) {
    const clipUrl = still.clipStatus === 'completed' ? storableUrl(still.clipUrl) : '';
    // Its own cut only: a still keeps an older take's frame until the next cut.
    const framed = dayStillHasItsFrame(still) ? storableUrl(still.framedUrl) : '';
    out.push({
      id: promptId,
      promptId,
      imageUrl: shown,
      ...(raw && raw !== shown ? { rawUrl: raw } : {}),
      ...(framed ? { framedUrl: framed } : {}),
      ...(clipUrl ? { clipUrl } : {}),
      ...(clipUrl && still.clipPromptId ? { clipPromptId: still.clipPromptId } : {}),
      ...(clipUrl && still.clipRenderPromptId
        ? { clipRenderPromptId: still.clipRenderPromptId }
        : {}),
      ...(clipUrl && still.clipChain ? { chainFrom: still.clipChain } : {}),
      ...(clipUrl && still.clipLine ? { clipLine: still.clipLine } : {}),
      ...(still.madeFrom ? { madeFrom: still.madeFrom } : {}),
      ...(dressedPlateUrl ? { dressedPlateUrl } : {}),
      at: now,
    });
  }
  const second = still.twoTakes;
  const secondUrl = storableUrl(second?.imageUrl);
  if (second?.promptId && secondUrl && second.status === 'completed' && !second.adultHold) {
    // Queued with the first, from the same shot.
    out.push({
      id: second.promptId,
      promptId: second.promptId,
      imageUrl: secondUrl,
      ...(still.madeFrom ? { madeFrom: still.madeFrom } : {}),
      ...(dressedPlateUrl ? { dressedPlateUrl } : {}),
      at: now,
    });
  }
  return out;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The working fields hold a shot (a slot with a time-of-day id). With none — settings that never
 * had the scene's working copy put in (sceneWorkingPatch), only `activeSceneId` — there is no
 * edit to record: sceneSlotOf would read a blank afternoon, and the scene's own shot (its line,
 * place and time) was written over with it as a page loaded (2026-12-07).
 */
export function hasWorkingSlot(
  slots: ReadonlyArray<DaySlot | null | undefined> | null | undefined
): boolean {
  return (slots ?? []).some(slot => slot && isDaySlotId(slot.id));
}

/**
 * The open scene's working copy differs from its saved shot. On a page that has just loaded,
 * that copy is the stale one (the scene was changed elsewhere since it was put in — the Scene
 * page records its own edits at once): the scene is the record, and its shot goes back in.
 */
export function workingSlotDiffers(
  scene: SavedScene,
  slots: ReadonlyArray<DaySlot | null | undefined> | null | undefined
): boolean {
  return !sameJson(sceneSlotOf(slots), sceneSlotOf([scene.slot]));
}

/** The scene's takes with those that landed on the card filed (the same list when none did). */
function withLandedTakes(scene: SavedScene, landed: SceneTake[]): SceneTake[] {
  let takes = scene.takes;
  const removed = new Set(scene.removedTakeIds ?? []);
  for (const take of landed) {
    // A take removed while still on the card stays removed.
    if (removed.has(take.id)) continue;
    const index = takes.findIndex(entry => entry.id === take.id);
    if (index < 0) {
      takes = [...takes, take];
    } else {
      const merged = { ...takes[index]!, ...take, at: takes[index]!.at };
      const before = takes[index]!;
      // A clip set aside (talked on every try) still on the card: it doesn't come back as the
      // take's clip — only "Use the clip anyway" puts it back.
      if (take.clipUrl && take.clipUrl === before.rejectedClip?.clipUrl) {
        delete merged.clipUrl;
        delete merged.clipPromptId;
        delete merged.clipRenderPromptId;
        delete merged.chainFrom;
        delete merged.clipLine;
        if (before.clipUrl) merged.clipUrl = before.clipUrl;
        if (before.clipPromptId) merged.clipPromptId = before.clipPromptId;
        if (before.clipRenderPromptId) merged.clipRenderPromptId = before.clipRenderPromptId;
        if (before.chainFrom) merged.chainFrom = before.chainFrom;
        if (before.clipLine) merged.clipLine = before.clipLine;
      } else if (!take.clipUrl && takes[index]!.clipUrl) {
        merged.clipUrl = takes[index]!.clipUrl;
        if (takes[index]!.clipPromptId) merged.clipPromptId = takes[index]!.clipPromptId;
        if (takes[index]!.clipRenderPromptId)
          merged.clipRenderPromptId = takes[index]!.clipRenderPromptId;
        if (takes[index]!.chainFrom) merged.chainFrom = takes[index]!.chainFrom;
        if (takes[index]!.clipLine) merged.clipLine = takes[index]!.clipLine;
      } else if (take.clipUrl && !take.chainFrom) {
        // A clip of its own (not chained): an older clip's chain doesn't stay on the take.
        delete merged.chainFrom;
      }
      // Another clip that doesn't name the job that rendered it: its own (not the old copy's).
      if (take.clipUrl && take.clipUrl !== before.clipUrl && !take.clipRenderPromptId) {
        delete merged.clipRenderPromptId;
      }
      // Another clip that doesn't say what it was made to say: unknown, not the old clip's words.
      if (take.clipUrl && take.clipUrl !== takes[index]!.clipUrl && !take.clipLine) {
        delete merged.clipLine;
      }
      // Another clip: what was said of the one before (it talks) isn't said of this one.
      if (take.clipUrl && merged.clipUrl === take.clipUrl && take.clipUrl !== before.clipUrl) {
        delete merged.clipTalks;
      }
      // A clip landed: its "clip failed" mark goes, and a clip set aside with it.
      if (merged.clipUrl) {
        delete merged.clipFailed;
        delete merged.rejectedClip;
      }
      if (!sameJson(merged, takes[index])) {
        takes = takes.map((entry, at) => (at === index ? merged : entry));
      }
    }
  }
  return takes === scene.takes ? takes : boundedTakes(takes, scene.keptTakeId);
}

/**
 * The open scene with what the Day engine holds now: its slot as edited, its mood, and any take
 * that landed (a take already listed keeps its place and picks up its finish or clip). The same
 * object when nothing changed, so a caller can skip the write. No working slot at all
 * ({@link hasWorkingSlot}): the scene keeps its shot.
 */
export function recordSceneFromWorking(
  scene: SavedScene,
  working: Partial<SceneToolCache>,
  now = Date.now(),
  /**
   * `shot: false`: only the takes that landed on the card are filed — the scene keeps its shot
   * (a stale or clashing copy, reconcileWorking). The card's takes are read on the card's slot.
   */
  options: { shot?: boolean } = {}
): SavedScene {
  const cardSlot = hasWorkingSlot(working.slots) ? sceneSlotOf(working.slots) : scene.slot;
  if (!cardSlot || typeof cardSlot !== 'object') return scene;
  const stills = normalizeDaySlotStills(working.stills);
  const landed = takesOfStill(
    stills.find(still => still.slotId === cardSlot.id),
    now
  );
  if (options.shot === false) {
    const takes = withLandedTakes(scene, landed);
    return takes === scene.takes ? scene : sceneRevised(scene, { ...scene, takes, updatedAt: now });
  }
  const slot = cardSlot;
  const mood = moodFieldsOf(working as Record<string, unknown>);
  // Set by hand on the page, or before (a working copy never takes a record away).
  const moodByHand = joinedMoodByHand(scene.moodByHand, working.moodByHand);
  const takes = withLandedTakes(scene, landed);
  const moodNow: SceneMoodFields = {};
  for (const field of SCENE_MOOD_FIELDS) {
    if (scene[field] !== undefined) (moodNow as Record<string, unknown>)[field] = scene[field];
  }
  // What she wears and the plate, as the page has them now.
  const outfit = sceneOutfitOf(working as Record<string, unknown>);
  if (
    sameJson(slot, scene.slot) &&
    sameJson(mood, moodNow) &&
    sameJson(moodByHand, scene.moodByHand) &&
    // (Nothing worn but the defaults is the same as an older scene's none recorded.)
    sameJson(outfit, scene.outfit ?? {}) &&
    takes === scene.takes
  ) {
    return scene;
  }
  const {
    dayMood: _a,
    intimatePlayful: _b,
    intimateMix: _c,
    allowCompanions: _d,
    dayWeather: _e,
    partnerCharacterId: _f,
    moodByHand: _g,
    ...rest
  } = scene;
  return sceneRevised(scene, {
    ...rest,
    ...mood,
    ...(moodByHand ? { moodByHand } : {}),
    outfit,
    slot,
    takes,
    updatedAt: now,
  });
}

/**
 * A take made outside a render (a shot cut from its scene's master, scene-master.ts) added and
 * kept: the takes before stay, as any newer take leaves them.
 */
export function withKeptNewTake(
  scene: SavedScene,
  take: Pick<SceneTake, 'id' | 'imageUrl' | 'madeFrom' | 'cutFrom'>,
  now = Date.now(),
  by: SceneKeeper = 'hand'
): SavedScene {
  const madeFrom = normalizeTakeMadeFrom(take.madeFrom);
  const cutFrom = normalizeTakeCutFrom(take.cutFrom);
  const added = {
    ...scene,
    // Its id is its job id too: the card's still carries it, and its clip is recorded on it.
    takes: [
      ...scene.takes,
      {
        id: take.id,
        promptId: take.id,
        imageUrl: take.imageUrl,
        // What a cut from its master was made from (stale takes): the shot, and the master take.
        ...(madeFrom ? { madeFrom } : {}),
        ...(cutFrom ? { cutFrom } : {}),
        at: now,
      },
    ],
  };
  return keepSceneTake(added, take.id, now, by);
}

/** Who keeps a take: you, or a run ({@link SavedScene.keptBy}). */
export type SceneKeeper = 'hand' | 'run';
export type SceneKeptBy = { takeId: string; by: SceneKeeper };

/** A stored keeper read back: only for the take kept now (else unknown). */
function keptByField(raw: unknown, keptTakeId: string | undefined): Pick<SavedScene, 'keptBy'> {
  if (!keptTakeId || !raw || typeof raw !== 'object') return {};
  const record = raw as Partial<SceneKeptBy>;
  if (record.takeId !== keptTakeId || (record.by !== 'hand' && record.by !== 'run')) return {};
  return { keptBy: { takeId: keptTakeId, by: record.by } };
}

/**
 * Who kept the Scene's kept take: `hand`, `run`, or undefined when nothing is kept or the keeper
 * is unknown (kept before it was recorded, or by a path that doesn't say).
 */
export function sceneKeptBy(
  scene: Pick<SavedScene, 'keptTakeId' | 'keptBy'> | null | undefined
): SceneKeeper | undefined {
  return scene ? keptByField(scene.keptBy, scene.keptTakeId).keptBy?.by : undefined;
}

/**
 * Keep `takeId` (Cut uses it, Make it move starts from it); keeping it again lets it go. `by`:
 * who keeps it ({@link SavedScene.keptBy}) — `hand` for your Keep, `run` for a run's; unset
 * leaves the keeper unknown.
 */
export function keepSceneTake(
  scene: SavedScene,
  takeId: string,
  now = Date.now(),
  by?: SceneKeeper
): SavedScene {
  if (!scene.takes.some(take => take.id === takeId)) return scene;
  const { keptTakeId: _kept, keptBy: _keptBy, ...rest } = scene;
  if (scene.keptTakeId === takeId) return sceneRevised(scene, { ...rest, updatedAt: now });
  // Keeping a rejected take restores it (M7 T3): Cut never plays a rejected take.
  const takes = scene.takes.some(take => take.id === takeId && take.review === 'rejected')
    ? scene.takes.map(take => {
        if (take.id !== takeId) return take;
        const { review: _rejected, ...restored } = take;
        return restored;
      })
    : scene.takes;
  return sceneRevised(scene, {
    ...rest,
    takes,
    keptTakeId: takeId,
    ...(by ? { keptBy: { takeId, by } } : {}),
    updatedAt: now,
  });
}

/**
 * Mark a take approved or rejected, or back to a candidate (`null`), without rendering it again
 * (M7 T3). The kept take can't be rejected — keep another first, so Cut never plays a rejected
 * take; keeping a rejected take restores it (keepSceneTake).
 */
export function setSceneTakeReview(
  scene: SavedScene,
  takeId: string,
  review: SceneTakeReview | null,
  now = Date.now()
): SavedScene {
  const index = scene.takes.findIndex(take => take.id === takeId);
  if (index < 0) return scene;
  if (review === 'rejected' && takeId === scene.keptTakeId) return scene;
  const take = scene.takes[index]!;
  if ((take.review ?? null) === review) return scene;
  const { review: _old, ...rest } = take;
  const next: SceneTake = review ? { ...rest, review } : rest;
  return sceneRevised(scene, {
    ...scene,
    takes: scene.takes.map((entry, at) => (at === index ? next : entry)),
    updatedAt: now,
  });
}

/** Rate a take (1–5, null clears) and / or set its note ('' clears). Cut is untouched. */
export function setSceneTakeNotes(
  scene: SavedScene,
  takeId: string,
  patch: { stars?: number | null; note?: string },
  now = Date.now()
): SavedScene {
  const index = scene.takes.findIndex(take => take.id === takeId);
  if (index < 0) return scene;
  const take = scene.takes[index]!;
  const { stars: oldStars, note: oldNote, ...rest } = take;
  const stars =
    patch.stars === undefined
      ? oldStars
      : patch.stars && patch.stars >= 1 && patch.stars <= 5
        ? Math.round(patch.stars)
        : undefined;
  const note =
    patch.note === undefined
      ? oldNote
      : patch.note.replace(/\s+/g, ' ').trim().slice(0, SCENE_TAKE_NOTE_MAX) || undefined;
  if (stars === oldStars && note === oldNote) return scene;
  const next: SceneTake = { ...rest, ...(stars ? { stars } : {}), ...(note ? { note } : {}) };
  return sceneRevised(scene, {
    ...scene,
    takes: scene.takes.map((entry, at) => (at === index ? next : entry)),
    updatedAt: now,
  });
}

/** Drop a take from the scene (it stays in the Gallery). */
export function removeSceneTake(scene: SavedScene, takeId: string, now = Date.now()): SavedScene {
  if (!scene.takes.some(take => take.id === takeId)) return scene;
  const { keptTakeId, ...rest } = scene;
  return sceneRevised(scene, {
    ...rest,
    takes: scene.takes.filter(take => take.id !== takeId),
    ...(keptTakeId && keptTakeId !== takeId ? { keptTakeId } : {}),
    ...removedTakesField([...(scene.removedTakeIds ?? []), takeId]),
    updatedAt: now,
  });
}

/** Said where a save would have gone over saved Shots that are no list (savedShotsOf). */
export const SAVED_SHOTS_UNREADABLE =
  'The saved Shots can’t be read, so nothing was saved over them.';

/**
 * The saved Shots, to save among. A value that is there but is no list (a damaged or hand-edited
 * backup) may hold every Cast's Shots: the save stops, and it stays as it is (#782).
 */
export function savedShotsOf(scenes: unknown): readonly SavedScene[] {
  if (scenes === undefined || scenes === null) return [];
  if (Array.isArray(scenes)) return scenes;
  throw new Error(SAVED_SHOTS_UNREADABLE);
}

/** Whether Shots can be saved: a page's own copy and the stored one are both lists, or not there. */
export function savedShotsReadable(page: unknown, stored: unknown): boolean {
  return [page, stored].every(shots => shots == null || Array.isArray(shots));
}

/**
 * Put a removed take back (M10 T2, from the trash) under a new id — the old id's removal is a
 * synced tombstone — where it stood, and kept again when it was and nothing is kept now.
 */
export function restoreSceneTake(
  scene: SavedScene,
  raw: unknown,
  options: { index?: number; keep?: boolean; now?: number } = {}
): { scene: SavedScene; takeId: string } | null {
  const now = options.now ?? Date.now();
  const take = normalizeTake(raw, now);
  if (!take) return null;
  const takeId = `${take.id.slice(0, 140)}-r${now.toString(36)}`;
  const takes = [...scene.takes];
  takes.splice(Math.min(options.index ?? takes.length, takes.length), 0, { ...take, id: takeId });
  const keep = options.keep && !scene.keptTakeId;
  return {
    takeId,
    scene: sceneRevised(scene, {
      ...scene,
      takes: boundedTakes(takes, keep ? takeId : scene.keptTakeId),
      // Put back kept by you (the trash's Restore).
      ...(keep ? { keptTakeId: takeId, keptBy: { takeId, by: 'hand' as const } } : {}),
      updatedAt: now,
    }),
  };
}

export function upsertScene(
  scenes: ReadonlyArray<SavedScene> | undefined,
  scene: SavedScene
): SavedScene[] {
  const list = [...savedShotsOf(scenes)];
  const index = list.findIndex(
    entry => entry && typeof entry === 'object' && entry.id === scene.id
  );
  if (index < 0) return [...list, scene];
  // Every save of a scene that changes it raises its revision (Scene revision design, step 1).
  list[index] = sceneRevised(list[index], scene);
  return list;
}

export function removeScene(
  scenes: ReadonlyArray<SavedScene> | undefined,
  id: string
): SavedScene[] {
  return (scenes ?? []).filter(scene => scene.id !== id);
}

/**
 * The open scene written back from the working fields (Scene revision design, step 2: by
 * {@link reconcileWorking}'s decision — a copy behind or clashing with the saved shot isn't
 * written over it), and takes still at the adult check or rendering filed with it. `scenes`:
 * the scene list to save, null when nothing changed. `working`: the working fields to save with
 * it when the scene stays open (its shot back on a stale card, its base record), or null.
 * `leaving`: the card is about to hold another scene (open, add, the Cast changed).
 */
export function settleWorking(
  cache: SceneToolCache,
  now = Date.now(),
  options: { from?: ScenePendingFrom; leaving?: boolean } = {}
): {
  scenes: SavedScene[] | null;
  working: Partial<SceneToolCache> | null;
  decision?: WorkingDecision;
} {
  const scenes = savedShotsOf(cache.scenes);
  const active = scenes.find(
    scene => scene && typeof scene === 'object' && scene.id === cache.activeSceneId
  );
  if (!active) return { scenes: null, working: null };
  const back = workingWriteBack(active, cache, now, options);
  const recorded = withCardJobs(back.scene, cache);
  if (recorded === active && !back.extra) {
    return { scenes: null, working: back.working, decision: back.decision };
  }
  const saved = upsertScene(scenes, recorded);
  if (back.extra) saved.splice(saved.indexOf(recorded) + 1, 0, back.extra);
  return { scenes: saved, working: back.working, decision: back.decision };
}

/** The open scene, saved with the working fields (same list when nothing changed): settleWorking's scenes. */
export function scenesWithWorking(
  cache: SceneToolCache,
  now = Date.now(),
  options: { from?: ScenePendingFrom; leaving?: boolean; firstSeen?: boolean } = {}
): SavedScene[] | null {
  return settleWorking(cache, now, options).scenes;
}

/**
 * The server run's write-back of its working copy (run-loop-server.ts; Scene revision design,
 * step 4): {@link settleWorking}, its base record kept on the run's card. The run's copy is put
 * in from the Scene it renders, so a take landing files its takes (never an edit), and what the
 * take changed in the shot (the screen side, a blank setting or beat filled, a line cleared for a
 * retake) is recorded — one revision on. A run state saved before base records were kept writes
 * back as it always did.
 */
export function serverRunWriteBack(cache: SceneToolCache, now = Date.now()): SceneToolCache {
  const settled = settleWorking(cache, now);
  if (!settled.scenes && !settled.working) return cache;
  return {
    ...cache,
    ...(settled.working ?? {}),
    ...(settled.scenes ? { scenes: settled.scenes } : {}),
  };
}

/** A Scene a server run sent ({@link sceneFromServerRun}), over the page's copy of it. */
export type ServerSceneMerge = {
  /** The Scene to save: the run's takes, jobs and checks, with the shot as decided. */
  scene: SavedScene;
  /** A Scene to add beside it: the page's clashing shot, while another edit already waits. */
  extra?: SavedScene;
  /**
   * {@link reconcileWorking}'s decision, the page's shot as the copy and the run's as saved:
   * `record` the page's shot is ahead and stays; `stale` the run's shot is taken; `conflict` the
   * run's shot is saved and the page's waits as the pending edit. `unknown`: the patch carries no
   * base (written before Scene revisions) — the run's Scene is taken whole, as before.
   */
  decision: WorkingDecision | 'unknown';
  /**
   * The take the run kept since it last sent this Scene, when it isn't the kept one now: you kept
   * another by hand (yours wins), rejected or took out the run's. Said in the run's What it did
   * (scene-run.ts runKeptByHandLines). Absent otherwise, and for a patch with no `own` base.
   */
  runKept?: string;
};

/**
 * The run's Scene (`server`) with what is yours from the page's copy (`page`), read against the
 * fingerprints the run last sent (`own`, {@link sceneOwnFingerprints}) by {@link reconcileValue}
 * — the user's rule, 2026-12-07: what you changed since stays yours; what only the run changed is
 * the run's; both changed, yours wins (the shot alone has a chooser). Takes merge by id: the
 * run's takes, their pictures, clips and tiers always land; a take only the page has stays; a
 * take either took out (removedTakeIds) stays out; on a take both have, its note, stars and
 * review go by the rule. A kept take must be a take still there and not rejected, else the other
 * side's (else none). `runKept`: see {@link ServerSceneMerge.runKept}. Pure.
 */
function withYourFields(
  server: SavedScene,
  page: SavedScene,
  own: Record<string, string>
): { scene: SavedScene; runKept?: string } {
  const pick = <T>(key: string, mine: T, theirs: T): T =>
    reconcileValue(ownFingerprint(mine), ownFingerprint(theirs), own[key] ?? '') === 'stale'
      ? theirs
      : mine;
  const removedIds = [...(server.removedTakeIds ?? []), ...(page.removedTakeIds ?? [])];
  const removed = new Set(removedIds);
  const pageTakes = new Map(page.takes.map(take => [take.id, take]));
  const serverIds = new Set(server.takes.map(take => take.id));
  const merged = server.takes
    .filter(take => !removed.has(take.id))
    .map(take => {
      const mine = pageTakes.get(take.id);
      if (!mine) return take;
      const next: Record<string, unknown> = { ...take };
      for (const field of SCENE_TAKE_OWN_FIELDS) {
        next[field] = pick(takeOwnKey(take.id, field), mine[field], take[field]);
        if (next[field] === undefined) delete next[field];
      }
      // The run's clip set aside, which you used anyway since: yours stays (its clip, talking).
      // Only with the mark that choice leaves: a page that hasn't had the run's word yet shows the
      // same clip without it.
      if (
        mine.clipUrl &&
        mine.clipTalks &&
        !take.clipUrl &&
        take.rejectedClip?.clipUrl === mine.clipUrl
      ) {
        delete next.rejectedClip;
        for (const field of [
          'clipUrl',
          'clipPromptId',
          'clipRenderPromptId',
          'chainFrom',
          'clipLine',
          'clipTalks',
        ]) {
          const value = (mine as Record<string, unknown>)[field];
          if (value === undefined) delete next[field];
          else next[field] = value;
        }
      }
      return next as SceneTake;
    });
  const pageOnly = page.takes.filter(take => !serverIds.has(take.id) && !removed.has(take.id));
  const takes = pageOnly.length ? [...merged, ...pageOnly] : merged;
  const usable = (id: string | undefined) =>
    id !== undefined && takes.some(take => take.id === id && take.review !== 'rejected');
  const chosen = pick('keptTakeId', page.keptTakeId, server.keptTakeId);
  const other = chosen === page.keptTakeId ? server.keptTakeId : page.keptTakeId;
  // Kept nothing (yours, or the run's): nothing. A take kept that is gone or rejected: the other.
  const keptTakeId =
    chosen === undefined || usable(chosen) ? chosen : usable(other) ? other : undefined;
  // Who kept it goes with the take kept: yours when it is yours, else the run's (if it says).
  const keptBy = [page, server].map(side => side.keptBy).find(by => by?.takeId === keptTakeId);
  const next: Record<string, unknown> = {
    ...server,
    takes: pageOnly.length ? boundedTakes(takes, keptTakeId) : takes,
    keptTakeId,
    keptBy,
    updatedAt: Math.max(server.updatedAt, page.updatedAt),
  };
  for (const field of SCENE_OWN_FIELDS) {
    if (field !== 'keptTakeId') next[field] = pick(field, page[field], server[field]);
  }
  const tombstones = removedTakesField(removedIds).removedTakeIds;
  next.removedTakeIds = tombstones?.length ? tombstones : undefined;
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
  const runChanged = ownFingerprint(server.keptTakeId) !== (own.keptTakeId ?? '');
  const runKept =
    runChanged && server.keptTakeId && server.keptTakeId !== keptTakeId
      ? server.keptTakeId
      : undefined;
  return { scene: next as SavedScene, ...(runKept ? { runKept } : {}) };
}

/** `target` with `source`'s shot: its slot, mood and outfit. */
function withShotOf(target: SavedScene, source: SavedScene): SavedScene {
  const next: Record<string, unknown> = { ...target, slot: source.slot };
  for (const field of SCENE_MOOD_FIELDS) next[field] = source[field];
  // What was set by hand goes with the mood, and stays set on the other copy.
  next.moodByHand = joinedMoodByHand(target.moodByHand, source.moodByHand);
  next.outfit = source.outfit;
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
  return next as SavedScene;
}

/**
 * A Scene as a server run sent it (RunPatch.scene) over the page's copy (Scene revision design,
 * step 4: the live gap where a run overwrote a line being edited). The run's takes, jobs and
 * checks always land; its shot is decided by the same rule as a working copy's
 * ({@link reconcileWorking}): `sentBase` is the shot the run last sent of this Scene (or put in
 * from the page, for its first) — the page's copy is "ahead" when the run's shot is still that
 * one, "stale" when the page's is. Both changed: the run's shot is saved and the page's waits as
 * its pending edit (from `from`), for the chooser — never a silent pick. A take landing is no
 * edit (the fingerprint never reads takes). The page's own pending edit is kept (the run's copy
 * holds the one from when it started). Your name, kept take, take notes, ratings and reviews
 * go by the same rule against the base's `own` ({@link withYourFields}): yours since the run last
 * sent it stay, and on a clash yours win (the run's kept take is then returned as `runKept`).
 * A base with no `own` (sent before): those come from the run's Scene. No page copy: the run's
 * Scene, as it is. Pure.
 */
export function sceneFromServerRun(
  page: SavedScene | undefined,
  server: SavedScene,
  sentBase: unknown,
  options: { from?: ScenePendingFrom; now?: number; handSide?: ScreenSide } = {}
): ServerSceneMerge {
  if (!page) return { scene: server, decision: 'none' };
  const merged = shotFromServerRun(page, server, sentBase, options);
  const base = normalizeSceneRunBase(sentBase);
  if (!base?.own || base.sceneId !== server.id) return merged;
  // Its screen side (the user's rule, 2026-12-07): a side the run set is its own field and
  // lands, as its takes do; a side you set by hand stands — on the shot (since the run last sent
  // it), or swapped for its script scene (`handSide`, scriptSides `set`).
  const mine = sceneSlotOf([page.slot]);
  const runs = sceneSlotOf([server.slot]);
  const changed = reconcileValue(sideFingerprint(mine), sideFingerprint(runs), base.own.side ?? '');
  const picked = screenSideOfSlot(changed === 'stale' ? runs : mine);
  const slot = slotWithScreenSide(withSideOf(merged.scene.slot, picked), options.handSide);
  if (sideFingerprint(slot) === sideFingerprint(merged.scene.slot)) return merged;
  return { ...merged, scene: { ...merged.scene, slot } };
}

/** {@link sceneFromServerRun} before its screen side is settled. */
function shotFromServerRun(
  page: SavedScene,
  server: SavedScene,
  sentBase: unknown,
  options: { from?: ScenePendingFrom; now?: number }
): ServerSceneMerge {
  const { pendingEdit: _runs, ...runs } = server;
  const base = normalizeSceneRunBase(sentBase);
  // Your name, kept take, notes… since the run last sent it stay yours (a base with `own`).
  const yours =
    base?.own && base.sceneId === server.id ? withYourFields(runs, page, base.own) : null;
  // An older run's answer says nothing of what is yours: at least the scene of the script it hangs
  // on is the page's, as Script may have given that another id since.
  const { fromScript } = page;
  const serverRest = yours?.scene ?? (fromScript ? { ...runs, fromScript } : runs);
  const flagged = yours?.runKept ? { runKept: yours.runKept } : {};
  const kept: SavedScene = page.pendingEdit
    ? { ...serverRest, pendingEdit: page.pendingEdit }
    : serverRest;
  if (!base || base.sceneId !== server.id) return { scene: kept, decision: 'unknown' };
  // With the side-less shot it sent: the screen side is no shot content here (settled after).
  const noSide = Boolean(base.shotNoSide && base.own);
  const decision = reconcileWorking(
    server,
    {
      ...sceneShotWorking(page),
      workingBase: noSide ? { sceneId: base.sceneId, rev: base.rev, shot: base.shotNoSide! } : base,
    },
    { noSide }
  );
  if (decision === 'none' || decision === 'stale') return { scene: kept, decision, ...flagged };
  if (decision === 'record') return { scene: withShotOf(kept, page), decision, ...flagged };
  const now = options.now ?? Date.now();
  const edit = pendingEditOf(sceneShotWorking(page), {
    baseRev: base.rev,
    at: now,
    from: options.from ?? 'shot',
  });
  const waiting = page.pendingEdit;
  if (!waiting) return { scene: { ...serverRest, pendingEdit: edit }, decision, ...flagged };
  // An edit already waits: the page's clashing shot is kept as a Scene of its own beside it.
  if (sceneShotFingerprint(waiting) === sceneShotFingerprint(edit))
    return { scene: kept, decision, ...flagged };
  return { scene: kept, extra: sceneOfPendingEdit(server, edit, now), decision, ...flagged };
}

/**
 * A server run's Scene applied on the page (useScenePage.applyServerPatch): `scenes` with it
 * merged ({@link sceneFromServerRun}), and — when it is the open one — the card's new fields.
 * The card always takes the run's takes and stills; it takes the Scene's shot (and its base
 * record) only when nothing on it is yours: never on a clash (it stays yours, as
 * {@link workingWriteBack} leaves it), and never when the card's shot moved on from its own base
 * record (an edit not yet written back — the page's next write-back reconciles it). A card with
 * no base record takes the Scene's shot, as before. `runKept`: the run's kept take that isn't
 * kept now ({@link ServerSceneMerge.runKept}), for its What it did. Pure.
 */
export function serverScenePatch(
  cache: Partial<SceneToolCache>,
  scenes: readonly SavedScene[],
  server: SavedScene,
  sentBase: unknown,
  options: { from?: ScenePendingFrom; now?: number } = {}
): {
  scenes: SavedScene[];
  working: Partial<SceneToolCache> | null;
  decision: ServerSceneMerge['decision'];
  runKept?: string;
} {
  const page = scenes.find(scene => scene.id === server.id);
  // A side you swapped for its script scene (Short's card, scriptSides `set`) stands.
  const sideKey = screenSideKey(page?.fromScript ?? server.fromScript);
  const swapped = sideKey ? sceneScriptSides(cache.scriptSides)[sideKey] : undefined;
  const merged = sceneFromServerRun(page, server, sentBase, {
    ...options,
    ...(swapped?.set ? { handSide: swapped } : {}),
  });
  const list = upsertScene(scenes, merged.scene);
  if (merged.extra)
    list.splice(list.findIndex(scene => scene.id === server.id) + 1, 0, merged.extra);
  const flagged = merged.runKept ? { runKept: merged.runKept } : {};
  if (server.id !== cache.activeSceneId) {
    return { scenes: list, working: null, decision: merged.decision, ...flagged };
  }
  const saved = list.find(scene => scene.id === server.id) ?? merged.scene;
  const { partnerStandIn: _p, partnerSentFace: _f, ...full } = sceneWorkingPatch(saved, cache);
  const cardBase = normalizeSceneWorkingBase(cache.workingBase);
  const cardAhead =
    hasWorkingSlot(cache.slots) &&
    cardBase?.sceneId === server.id &&
    sceneShotFingerprint(page?.outfit ? cache : withoutOutfit(cache)) !== cardBase.shot;
  if (merged.decision !== 'conflict' && !cardAhead) {
    return { scenes: list, working: full, decision: merged.decision, ...flagged };
  }
  const working: Record<string, unknown> = { ...full };
  for (const field of [
    'slots',
    'workingBase',
    'moodByHand',
    ...SCENE_MOOD_FIELDS,
    ...SCENE_OUTFIT_FIELDS,
  ]) {
    delete working[field];
  }
  // A card being edited, and all the run moved of its shot is the screen side (the run's own
  // field): the side goes on the card — unless you changed it there — and its base record moves
  // on to the Scene now saved, so the card's next write-back records your edit, never a clash.
  const sideOnly =
    merged.decision !== 'conflict' &&
    page &&
    cardBase &&
    cardBase.shot === sceneShotFingerprint(page) &&
    sceneShotFingerprint(page, { noSide: true }) ===
      sceneShotFingerprint(saved, { noSide: true }) &&
    sceneShotFingerprint(page) !== sceneShotFingerprint(saved);
  if (sideOnly) {
    const card = sceneSlotOf(cache.slots);
    const yours = sideFingerprint(card) !== sideFingerprint(sceneSlotOf([page.slot]));
    working.slots = [yours ? card : withSideOf(card, screenSideOfSlot(saved.slot))];
    working.workingBase = sceneWorkingBaseOf(saved);
  }
  return {
    scenes: list,
    working: working as Partial<SceneToolCache>,
    decision: merged.decision,
    ...flagged,
  };
}

/**
 * The Scenes as last saved, for a server run to re-read (run-saved-scenes-server.ts): the scope's
 * settings cache (`tools.scene`), written after the run's bundle, and when (`stamp`, the row's
 * `updated_at`: the same copy reads alike).
 */
export type SavedScenesNow = Pick<SceneToolCache, 'scenes' | 'removedSceneAt' | 'scriptSides'> & {
  stamp: number;
};

/**
 * A copy of a Scene a server run sent the page (RunPatch.sceneBase), or started with: its base
 * record and its newest take then (none: it had no takes).
 */
export type RunSentCopy = { take?: string; base: SceneRunBase };

/**
 * A server run's copy of a Scene re-read from the saved Scene as the run comes to it (3b, the
 * user's rule 2026-12-07: "shots not yet started render from the current Scene"). The saved
 * Scene is the page's copy, written back to the server 5–20 s after each change, so it may not
 * have taken in what the run sent of it last. It is read against the newest copy the run sent
 * that it has taken in (`sent`, oldest first: the copy whose newest take it holds, or removed) —
 * by the same rule as the page reads the run's Scene ({@link sceneFromServerRun}, page and run
 * swapped): what you changed since stays yours (shot, name, kept take, notes, screen side set by
 * hand); what only the run changed stays the run's; its takes, clips and checks stay. Both
 * changed the shot: the saved shot renders (the run's copy never waits on a choice). Its
 * pending edit (a version waiting for your choice) is not taken: the saved version renders, and
 * `versionWaiting` says one waits. `scene: null`: the Scene was deleted (its tombstone, or gone
 * from the saved Scenes). The run's copy, the same object, when nothing differs or no copy it
 * sent can be told apart (the page is still catching up). A `sent` copy with no `own` (a run
 * state saved before 2026-12-07): read against the run's copy as it is now, the saved Scene
 * winning wherever they differ. Pure.
 */
export function runSceneFromSaved(
  run: SavedScene,
  saved: Pick<SceneToolCache, 'scenes' | 'removedSceneAt' | 'scriptSides'>,
  sent: readonly RunSentCopy[],
  now = Date.now()
): { scene: SavedScene | null; versionWaiting: boolean } {
  if (saved.removedSceneAt?.[run.id] !== undefined) return { scene: null, versionWaiting: false };
  const mine = (saved.scenes ?? []).find(scene => scene.id === run.id);
  if (!mine) return { scene: null, versionWaiting: false };
  const versionWaiting = Boolean(mine.pendingEdit);
  const removed = new Set(mine.removedTakeIds ?? []);
  const holds = (id: string) => removed.has(id) || mine.takes.some(take => take.id === id);
  const known = [...sent].reverse().find(copy => !copy.take || holds(copy.take));
  if (!known) return { scene: run, versionWaiting };
  const base = known.base.own && known.base.sceneId === run.id ? known.base : sceneRunBaseOf(run);
  // A side you swapped for its script scene (Short's card, scriptSides `set`) stands.
  const sideKey = screenSideKey(mine.fromScript ?? run.fromScript);
  const swapped = sideKey ? sceneScriptSides(saved.scriptSides)[sideKey] : undefined;
  const merged = sceneFromServerRun(mine, run, base, {
    now,
    ...(swapped?.set ? { handSide: swapped } : {}),
  });
  const { pendingEdit: _waiting, ...rest } = merged.scene;
  const scene = merged.decision === 'conflict' ? withShotOf(rest, mine) : rest;
  return { scene: sameJson(scene, run) ? run : scene, versionWaiting };
}

/** Takes still at the adult check, or still rendering, on the card: they go with its scene. */
function withCardJobs(scene: SavedScene, cache: Partial<SceneToolCache>): SavedScene {
  let recorded = scene;
  // A damaged Shot may have no card (#782).
  const cardSlotId = hasWorkingSlot(cache.slots) ? sceneSlotOf(cache.slots).id : scene.slot?.id;
  const card = normalizeDaySlotStills(cache.stills).find(still => still.slotId === cardSlotId);
  // A take still at the adult check goes with its scene (resolveSceneChecks adds it on a pass).
  const checking = checkingTakeIdsOf(card);
  if (checking.length) {
    recorded = {
      ...recorded,
      ...checkingIdsField([...(recorded.checkingTakeIds ?? []), ...checking]),
    };
  }
  // A take still rendering goes with its scene too, and lands there (M5 run hand-off). A card
  // from before its take landed (an older copy) never marks that take rendering again, and a
  // mark an older save left on a take the scene holds goes.
  const before = recorded.renderingTakeIds ?? [];
  const rendering = notYetLanded([...before, ...renderingTakeIdsOf(card)], recorded.takes);
  if (!sameJson([...new Set(rendering)], before)) {
    const { renderingTakeIds: _stale, ...rest } = recorded;
    recorded = { ...rest, ...renderingIdsField(rendering) };
  }
  return recorded;
}

/** The card's takes still rendering (queued or running, not at the adult check). */
export function renderingTakeIdsOf(still: DaySlotStill | undefined): string[] {
  if (!still) return [];
  const live = (status: string | undefined) => status === 'queued' || status === 'running';
  return [
    live(still.status) && still.adultHold !== 'checking' ? still.promptId?.trim() : '',
    live(still.twoTakes?.status) && still.twoTakes?.adultHold !== 'checking'
      ? still.twoTakes?.promptId.trim()
      : '',
  ].filter((id): id is string => Boolean(id));
}

/** The card's takes the adult check holds now (rendered, not yet passed or withheld). */
export function checkingTakeIdsOf(still: DaySlotStill | undefined): string[] {
  if (!still) return [];
  return [
    still.adultHold === 'checking' ? still.promptId?.trim() : '',
    still.twoTakes?.adultHold === 'checking' ? still.twoTakes.promptId.trim() : '',
  ].filter((id): id is string => Boolean(id));
}

/**
 * The card is busy: a take (or its pair) is rendering, or is held at the adult check. `rendering`
 * blocks opening another scene (the job's take would land on the wrong one); `checking` alone
 * does not — the take goes with its scene ({@link scenesWithWorking}).
 */
export function sceneCardBusy(still: DaySlotStill | undefined): {
  rendering: boolean;
  checking: boolean;
} {
  const live = (status: string | undefined) => status === 'queued' || status === 'running';
  const rendering =
    (live(still?.status) && still?.adultHold !== 'checking') ||
    (live(still?.twoTakes?.status) && still?.twoTakes?.adultHold !== 'checking');
  // One that waits after no answer leaves the card free (dayTakeWaits).
  const checking =
    (still?.adultHold === 'checking' && !dayTakeWaits(still)) ||
    (still?.twoTakes?.adultHold === 'checking' && !dayTakeWaits(still.twoTakes));
  return { rendering: Boolean(rendering), checking };
}

/** What the gallery says of a take: enough to settle its adult check. */
export type SceneCheckGalleryEntry = {
  promptId?: string;
  status?: string;
  imageUrl?: string | null;
  adultCheck?: { state?: string } | null;
};

/**
 * The whole Gallery as the settle steps read it: each take with the strictest mark on it or on any
 * picture it was made from (adult-check.ts effectiveAdultCheck), so a take made from one still held
 * waits with it.
 */
export function sceneCheckGallery<T extends AdultMarked & { status?: string }>(
  gallery: readonly T[],
  imageUrlOf: (entry: T) => string | null | undefined
): SceneCheckGalleryEntry[] {
  const parentOf = adultParentLookup(gallery);
  return gallery.map(entry => ({
    promptId: entry.promptId,
    status: entry.status,
    imageUrl: imageUrlOf(entry),
    adultCheck: effectiveAdultCheck(entry, parentOf),
  }));
}

/**
 * A scene's takes that were left at the adult check, settled from the gallery: a passed (or
 * unchecked) take with its picture is added to the scene, a withheld, failed or missing one is
 * dropped, one still waiting stays. Each verdict goes to the scene whose take it is (by prompt
 * id) — never the open one. The same object when nothing settled.
 */
export function resolveSceneChecks(
  scene: SavedScene,
  gallery: ReadonlyArray<SceneCheckGalleryEntry>,
  now = Date.now()
): SavedScene {
  return sceneRevised(
    scene,
    settleCheckingTakes(settleRenderingTakes(scene, gallery, now), gallery, now)
  );
}

/**
 * Takes that were rendering off the card, settled from the gallery: a finished one is added (or,
 * held by the adult check, moved to {@link SavedScene.checkingTakeIds}); a failed or withheld one
 * goes; one not finished — or not in this gallery yet (a reload before it loaded) — waits.
 */
export function resolveRenderingTakes(
  scene: SavedScene,
  gallery: ReadonlyArray<SceneCheckGalleryEntry>,
  now = Date.now()
): SavedScene {
  return sceneRevised(scene, settleRenderingTakes(scene, gallery, now));
}

/** {@link resolveRenderingTakes} without the revision (resolveSceneChecks raises it once). */
function settleRenderingTakes(
  scene: SavedScene,
  gallery: ReadonlyArray<SceneCheckGalleryEntry>,
  now: number
): SavedScene {
  const ids = scene.renderingTakeIds ?? [];
  if (!ids.length) return scene;
  let takes = scene.takes;
  const waiting: string[] = [];
  const checking: string[] = [];
  for (const id of ids) {
    const entry = gallery.find(item => item.promptId?.trim() === id);
    if (!entry || (entry.status !== 'completed' && entry.status !== 'error')) {
      waiting.push(id);
      continue;
    }
    if (entry.status !== 'completed' || entry.adultCheck?.state === 'withheld') continue;
    // A legacy 'unchecked' mark waits for its re-check like a pending one (2026-12-06).
    if (entry.adultCheck?.state === 'pending' || entry.adultCheck?.state === 'unchecked') {
      checking.push(id);
      continue;
    }
    const imageUrl = storableUrl(entry.imageUrl);
    if (!imageUrl) {
      waiting.push(id);
      continue;
    }
    if (!takes.some(take => take.id === id)) {
      takes = [...takes, { id, promptId: id, imageUrl, at: now }];
    }
  }
  if (waiting.length === ids.length) return scene;
  const { renderingTakeIds: _ids, ...rest } = scene;
  return {
    ...rest,
    ...renderingIdsField(waiting),
    ...(checking.length ? checkingIdsField([...(scene.checkingTakeIds ?? []), ...checking]) : {}),
    takes: takes === scene.takes ? takes : boundedTakes(takes, scene.keptTakeId),
    updatedAt: now,
  };
}

/**
 * The open scene's takes whose adult check gave no answer (`waiting`: their ids): on its list with
 * the ones there, so they aren't lost when its card gets another take. Once answered they settle as
 * {@link resolveSceneChecks} says: a passed one is among its takes, never kept or put on the card.
 * The same object when nothing changed.
 */
export function withWaitingTakes(
  scene: SavedScene,
  waiting: readonly string[],
  gallery: ReadonlyArray<SceneCheckGalleryEntry>,
  now = Date.now()
): SavedScene {
  const gone = new Set(scene.removedTakeIds ?? []);
  const had = scene.checkingTakeIds ?? [];
  const added = notYetLanded(waiting, scene.takes).filter(id => !had.includes(id) && !gone.has(id));
  const listed = added.length ? { ...scene, checkingTakeIds: [...had, ...added] } : scene;
  return sceneRevised(scene, settleCheckingTakes(listed, gallery, now));
}

function settleCheckingTakes(
  scene: SavedScene,
  gallery: ReadonlyArray<SceneCheckGalleryEntry>,
  now: number
): SavedScene {
  const ids = scene.checkingTakeIds ?? [];
  if (!ids.length) return scene;
  let takes = scene.takes;
  const waiting: string[] = [];
  for (const id of ids) {
    const entry = gallery.find(item => item.promptId?.trim() === id);
    const state = entry?.adultCheck?.state;
    // Not settled yet: still rendering, or its check not done (a pass or a withhold settles it).
    if (
      entry &&
      entry.status !== 'error' &&
      (entry.status !== 'completed' || state === 'pending' || state === 'unchecked')
    ) {
      waiting.push(id);
      continue;
    }
    const imageUrl = storableUrl(entry?.imageUrl);
    const passed = entry?.status === 'completed' && state !== 'withheld' && imageUrl;
    if (passed && !takes.some(take => take.id === id)) {
      takes = [...takes, { id, promptId: id, imageUrl, at: now }];
    }
  }
  if (waiting.length === ids.length) return scene;
  const { checkingTakeIds: _ids, ...rest } = scene;
  return {
    ...rest,
    ...checkingIdsField(waiting),
    takes: takes === scene.takes ? takes : boundedTakes(takes, scene.keptTakeId),
    updatedAt: now,
  };
}

/**
 * The page as the open Shot is saved on a Cast change, the plate its own. Shots that couldn't be
 * read wait on the card with the plate taken off, or the next Cast's put on (#782): with no plate
 * on the page, or one that names another Cast, the Shot's saved plate fields are used, together.
 */
function withOwnPlate(cache: SceneToolCache, open: SavedScene | undefined): SceneToolCache {
  if (!open) return cache;
  const pageCast = cache.plateCharacterId?.trim();
  const own = sceneOutfitHasPlate(sceneOutfitOf(cache as Record<string, unknown>));
  if (own && (!pageCast || pageCast === open.castId)) return cache;
  const saved = open.outfit as Record<string, unknown> | undefined;
  return {
    ...cache,
    ...Object.fromEntries([...SCENE_PLATE_FIELDS].map(field => [field, saved?.[field]])),
  };
}

/**
 * The Scene page after the active Cast changes: the open scene is saved, and the next Cast's
 * newest scene opens (none: the page waits for New scene). Like Day's swapDayForCast, fields it
 * does not own (the plate) are the caller's to clear.
 */
export function swapSceneForCast(
  stored: SceneToolCache,
  nextCast: string,
  now = Date.now(),
  waiting?: WaitingTakeIds
): Partial<SceneToolCache> {
  // From a damaged or hand-edited backup (#782): a `scenes` that isn't a list is left alone, and an
  // empty entry is skipped.
  if (stored.scenes != null && !Array.isArray(stored.scenes)) return {};
  const cache = stored.scenes?.some(scene => !scene)
    ? { ...stored, scenes: stored.scenes.filter(Boolean) }
    : stored;
  // The open scene already this Cast's (a page loading, the Cast set again): its working copy is
  // seen for the first time — a differing one with no base record is stale (PR #107), not
  // recorded over it.
  const open = cache.scenes?.find(scene => scene.id === cache.activeSceneId);
  const saved =
    scenesWithWorking(withOwnPlate(cache, open), now, {
      leaving: true,
      firstSeen: open?.castId === nextCast,
    }) ??
    cache.scenes ??
    [];
  const mine = scenesForCast(saved, nextCast);
  // The scene they had open last, else their newest.
  const last = cache.openByCast?.[nextCast];
  const next = mine.find(scene => scene.id === last) ?? mine[0];
  const scenes = next ? withOpenedScene(saved, next, waiting) : saved;
  return {
    ...(scenes !== stored.scenes ? { scenes } : {}),
    ...(next
      ? {
          ...openedWorkingPatch(scenes, next, undefined, waiting),
          openByCast: openFor(cache, next),
        }
      : NO_SCENE_PATCH),
  };
}

/**
 * The scene list as `scene` opens: its takes left at the adult check go back on the card
 * (sceneWorkingPatch), so they come off its list (same list when it had none).
 */
function withOpenedScene(
  scenes: SavedScene[],
  scene: SavedScene,
  waiting?: WaitingTakeIds
): SavedScene[] {
  if (!scene.checkingTakeIds) return scenes;
  const onCard = withoutWaiting(scene.checkingTakeIds, waiting);
  if (waiting && !onCard.length) return scenes;
  const { checkingTakeIds, ...opened } = scene;
  return upsertScene(scenes, {
    ...opened,
    ...checkingIdsField(checkingTakeIds.filter(id => !onCard.includes(id))),
  });
}

/**
 * {@link sceneWorkingPatch} for `scene` as it opens in `scenes` (after withOpenedScene): its base
 * record is the copy saved in the list, whose revision moved on when its checks came off it.
 */
function openedWorkingPatch(
  scenes: SavedScene[],
  scene: SavedScene,
  current?: Partial<SceneToolCache>,
  waiting?: WaitingTakeIds
): Partial<SceneToolCache> {
  const stored = scenes.find(entry => entry.id === scene.id) ?? scene;
  return { ...sceneWorkingPatch(scene, current, waiting), workingBase: sceneWorkingBaseOf(stored) };
}

/** Open another of the Cast's scenes: the open one saved first. */
export function openScenePatch(
  cache: SceneToolCache,
  sceneId: string,
  now = Date.now(),
  waiting?: WaitingTakeIds
): Partial<SceneToolCache> | null {
  const saved = scenesWithWorking(cache, now, { leaving: true }) ?? cache.scenes ?? [];
  const scene = saved.find(entry => entry.id === sceneId);
  if (!scene) return null;
  const scenes = withOpenedScene(saved, scene, waiting);
  return {
    ...(scenes !== cache.scenes ? { scenes } : {}),
    ...openedWorkingPatch(scenes, scene, cache, waiting),
    openByCast: openFor(cache, scene),
  };
}

/** Add `scene` and open it (the open one saved first). */
export function addScenePatch(
  cache: SceneToolCache,
  scene: SavedScene,
  now = Date.now()
): Partial<SceneToolCache> {
  const saved = scenesWithWorking(cache, now, { leaving: true }) ?? cache.scenes ?? [];
  const scenes = normalizeSavedScenes(upsertScene(saved, scene), now);
  return {
    scenes,
    ...openedWorkingPatch(scenes, scene, cache),
    openByCast: openFor(cache, scene),
  };
}

/** The open-scene map with `scene` as its Cast's open one. */
function openFor(
  cache: Pick<SceneToolCache, 'openByCast'>,
  scene: Pick<SavedScene, 'id' | 'castId'>
): Record<string, string> {
  return { ...(cache.openByCast ?? {}), [scene.castId]: scene.id };
}

/** Delete a scene; when it was open, the Cast's next newest opens (or none). */
export function deleteScenePatch(
  cache: SceneToolCache,
  sceneId: string,
  now = Date.now()
): Partial<SceneToolCache> {
  const target = cache.scenes?.find(scene => scene.id === sceneId);
  const scenes = removeScene(cache.scenes, sceneId);
  // Another device's copy of it does not bring it back (R6).
  const removedSceneAt = { ...(cache.removedSceneAt ?? {}), [sceneId]: now };
  if (cache.activeSceneId !== sceneId) return { scenes, removedSceneAt };
  const next = target ? scenesForCast(scenes, target.castId)[0] : undefined;
  const after = next ? withOpenedScene(scenes, next) : scenes;
  return {
    scenes: after,
    removedSceneAt,
    ...(next
      ? { ...openedWorkingPatch(after, next, cache), openByCast: openFor(cache, next) }
      : NO_SCENE_PATCH),
  };
}

/** Day-shaped settings a Day slot is copied from (the live Day, or one parked under a Cast). */
type DaySource = Pick<
  DayToolCache,
  'slots' | 'stills' | 'dayLength' | 'stillsCharacterId' | (typeof SCENE_MOOD_FIELDS)[number]
>;

/**
 * "Open as Scene": a new scene from a Day slot — its plan and the Day's mood and partner, and the
 * slot's finished still as the first take (not kept: the scene's takes are picked on the page).
 */
export function sceneFromDaySlot(input: {
  day: DaySource;
  slotId: DaySlotId;
  castId: string;
  name: string;
  now?: number;
  id?: string;
}): SavedScene | null {
  const slots = normalizeDaySlots(input.day.slots, input.day.dayLength);
  const slot = slots.find(entry => entry.id === input.slotId);
  if (!slot || !input.castId.trim()) return null;
  const now = input.now ?? Date.now();
  const still = normalizeDaySlotStills(input.day.stills).find(entry => entry.slotId === slot.id);
  const owner = input.day.stillsCharacterId?.trim();
  const takes = !owner || owner === input.castId.trim() ? takesOfStill(still, now) : [];
  // Day's event / episode wiring belongs to the Day, not to one shot.
  const { eventMove: _eventMove, sceneHintsDay: _sceneHintsDay, ...shot } = slot;
  return createScene({
    castId: input.castId,
    name: input.name,
    id: input.id,
    slot: shot,
    mood: input.day as Record<string, unknown>,
    // Dressed as the Day is, on its plate.
    outfit: input.day as Record<string, unknown>,
    takes,
    fromDaySlot: slot.id,
    now,
  });
}

/** The scene's shot as a patch on a Day slot (its time-of-day id and label stay the slot's). */
export function daySlotPatchFromScene(scene: SavedScene): Partial<DaySlot> {
  const { id: _id, label: _label, ...shot } = scene.slot;
  // Every field of the shot, unset ones included, so the Day slot ends up exactly as the scene.
  const keys: Array<keyof DaySlot> = [
    'wardrobeId',
    'wardrobeAuto',
    'location',
    'sceneHints',
    'sceneHintsTyped',
    'poseLayout',
    'poseVariant',
    'posePhoto',
    'poseCamera',
    'poseLead',
    'poseLook',
    'lookId',
    'engine',
    'outfitByHand',
    'line',
    'lineFullFrame',
    'lineTone',
    'replyLine',
    'partnerLine',
    'thirdCastId',
    'fourthCastId',
    'lineLanguage',
    'lineOriginal',
    'replyOriginal',
    'narration',
  ];
  const patch: Partial<DaySlot> = {};
  for (const key of keys)
    (patch as Record<string, unknown>)[key] = (shot as Record<string, unknown>)[key];
  return patch;
}

/**
 * "Send to Day slot": the scene's shot on one of the Cast's Day slots, and its kept take as that
 * slot's still (the still it replaces stays as the previous take — "Keep the old take" brings it
 * back). The Cast's Day is the live one when it is theirs, else the one parked under them.
 */
export function sendSceneToDayPatch(
  day: DayToolCache,
  scene: SavedScene,
  slotId: DaySlotId,
  activeCastId: string,
  now = Date.now()
): { patch: Partial<DayToolCache> } | { error: string } {
  const owner = day.stillsCharacterId?.trim() || activeCastId.trim();
  const live = owner === scene.castId;
  const parked = live ? undefined : day.parkedDays?.[scene.castId];
  if (!live && !parked) {
    return {
      error: 'This Cast has no short yet — open Short with them first, then send the shot.',
    };
  }
  const source = live ? day : parked!;
  const slots = normalizeDaySlots(source.slots, source.dayLength);
  if (!slots.some(slot => slot.id === slotId)) {
    return { error: 'That short has no such moment.' };
  }
  const shot = daySlotPatchFromScene(scene);
  const nextSlots = slots.map(slot => (slot.id === slotId ? { ...slot, ...shot } : slot));
  const kept = keptTakeOf(scene);
  let stills = normalizeDaySlotStills(source.stills, nextSlots);
  if (kept) {
    const before = stills.find(still => still.slotId === slotId);
    const beforeUrl = dayStillShownImage(before);
    const next: DaySlotStill = {
      ...takeAsStill(slotId, kept),
      ...(before?.status === 'completed' && beforeUrl && beforeUrl !== kept.imageUrl
        ? {
            previousTake: {
              imageUrl: beforeUrl,
              ...(before.promptId ? { promptId: before.promptId } : {}),
            },
          }
        : {}),
    };
    stills = [...stills.filter(still => still.slotId !== slotId), next];
  }
  const fields = {
    slots: nextSlots,
    ...(kept ? { stills } : {}),
  };
  if (live) {
    return {
      patch: { ...fields, ...(kept ? { stillsCharacterId: scene.castId } : {}) },
    };
  }
  return {
    patch: {
      parkedDays: {
        ...(day.parkedDays ?? {}),
        [scene.castId]: { ...parked!, ...fields, at: now },
      },
    },
  };
}

/** The Day slots a scene can be sent to (the Cast's Day: live or parked), for the picker. */
export function daySlotsForScene(
  day: DayToolCache,
  castId: string,
  activeCastId: string
): DaySlot[] {
  const owner = day.stillsCharacterId?.trim() || activeCastId.trim();
  if (owner === castId) return normalizeDaySlots(day.slots, day.dayLength);
  const parked = day.parkedDays?.[castId];
  return parked ? normalizeDaySlots(parked.slots, parked.dayLength) : [];
}

/**
 * The cut's framing for a Scene's still, from the shot it was planned as: a close-up is a crop
 * around her face, a waist-up a medium crop. The engine renders a planned close-up only about
 * thigh-up from a full-body plate (qwen-image-21-renderer withCameraFirst), so an episode's
 * dialogue close-ups came out as wide as its establishing shots. Not for a two-person still (a
 * crop around her face would cut the other one out).
 */
export function sceneStillFraming(scene: Pick<SavedScene, 'slot' | 'allowCompanions'>): {
  framing?: 'medium' | 'close';
} {
  if (scene.allowCompanions) return {};
  const shot = scene.slot.poseCamera?.shot;
  return shot === 'head' ? { framing: 'close' } : shot === 'waist' ? { framing: 'medium' } : {};
}

/**
 * One script's Scenes in its order (its planned shots'): an episode or a short cut on its own,
 * a moment added to it later in its place, not at the end.
 */
export function scriptScenesInOrder(
  scenes: ReadonlyArray<SavedScene> | undefined,
  script: {
    id: string;
    /** Its text: each Scene goes where its scene is in it. */
    source?: string;
    shots?: ReadonlyArray<{ id?: string; madeSceneId?: string; sceneId?: string }>;
  }
): SavedScene[] {
  // An earlier version's shots (2026-11-13): a Short written anew on the same board keeps its
  // script, plans the moments' shots again and moves the old shots' Scenes to the new headings
  // (dayAsShort) — still naming shots the script no longer has. Cut listed them with the new
  // short's. They stay Scenes (never deleted), just not this script's cut. A card's own Scene
  // (loose until a shot takes it) and one that names no shot are kept, as before.
  const shotIds = new Set((script.shots ?? []).flatMap(shot => (shot.id ? [shot.id] : [])));
  const madeIds = new Set(
    (script.shots ?? []).flatMap(shot => (shot.madeSceneId ? [shot.madeSceneId] : []))
  );
  const shotGone = (scene: SavedScene) => {
    const shotId = scene.fromScript?.shotId;
    return (
      shotIds.size > 0 &&
      Boolean(shotId) &&
      !shotIds.has(shotId!) &&
      !madeIds.has(scene.id) &&
      !scene.fromDaySlot
    );
  };
  const own = (scenes ?? []).filter(
    scene => scene.fromScript?.scriptId === script.id && !shotGone(scene)
  );
  // A card's Scene that renders no shot (cards don't render, 2026-11-13) shows its moment only
  // until a shot of that scene has a kept take — then the shot plays, not the card beside it.
  const shotKept = new Set(
    own
      .filter(scene => madeIds.has(scene.id) && scene.keptTakeId)
      .map(scene => scene.fromScript?.sceneId)
  );
  const mine = own.filter(
    scene => !scene.fromDaySlot || madeIds.has(scene.id) || !shotKept.has(scene.fromScript?.sceneId)
  );
  const shotRank = new Map<string, number>();
  const shotScene = new Map<string, string>();
  (script.shots ?? []).forEach((shot, index) => {
    if (!shot.madeSceneId || shotRank.has(shot.madeSceneId)) return;
    shotRank.set(shot.madeSceneId, index);
    if (shot.sceneId) shotScene.set(shot.madeSceneId, shot.sceneId);
  });
  // The script's scenes in order (2026-11-10): a Scene no shot was made for — a Short's card
  // Scene, a one-shot short's moment — went to the end by when it was made, so a short sent to
  // Cut played out of order. It goes with its scene now; its shots' order within it.
  const sceneRank = new Map<string, number>();
  if (script.source)
    parseScript(script.source).scenes.forEach((entry, index) => sceneRank.set(entry.id, index));
  const LAST = Number.MAX_SAFE_INTEGER;
  const placeOf = (scene: SavedScene) =>
    sceneRank.get(scene.fromScript?.sceneId ?? '') ??
    sceneRank.get(shotScene.get(scene.id) ?? '') ??
    LAST;
  return mine.sort(
    (a, b) =>
      placeOf(a) - placeOf(b) ||
      (shotRank.get(a.id) ?? LAST) - (shotRank.get(b.id) ?? LAST) ||
      a.createdAt - b.createdAt
  );
}

/** The script scene a Scene was made from, as Cut groups its shots (none: made by hand). */
function sceneGroupOf(scene: SavedScene): { sceneGroup?: string } {
  const from = scene.fromScript;
  return from?.scriptId && from.sceneId ? { sceneGroup: `${from.scriptId}|${from.sceneId}` } : {};
}

/**
 * Cut's Scenes source: each of the Cast's scenes with a kept take, oldest scene first (or in the
 * order given: `inOrder`) — the kept take's clip when it has one, else the still. Keys are the
 * scene ids (Cut prefixes them).
 */
export function sceneCutShots(
  scenes: ReadonlyArray<SavedScene> | undefined,
  castId: string,
  stillHoldSec = 3,
  inOrder = false
): KeyedShot[] {
  const id = castId.trim();
  if (!id) return [];
  const mine = (scenes ?? []).filter(scene => scene.castId === id);
  return (inOrder ? mine : mine.sort((a, b) => a.createdAt - b.createdAt)).flatMap(
    (scene): KeyedShot[] => {
      const take = keptTakeOf(scene);
      if (!take) return [];
      const caption = scene.slot.sceneHints?.trim() || scene.name;
      const spoken = scene.slot.line?.trim()
        ? scene.slot.replyLine?.trim()
          ? `${scene.slot.line.trim()} — ${scene.slot.replyLine.trim()}`
          : scene.slot.line.trim()
        : scene.slot.partnerLine?.trim() || '';
      // A join on a frame (continuous-take.ts: a continuous take, a Continue): the shot before
      // is cut on the frame this one starts on — by the frame's index when it was kept, and this
      // one then leaves out its copy of that frame and the sound under it — and neither edge is
      // moved by later trims.
      const joinOut = take.clipUrl ? sceneJoinOut(scene, mine) : undefined;
      const joinIn = take.clipUrl ? sceneJoinIn(scene, mine) : undefined;
      return take.clipUrl
        ? [
            {
              key: scene.id,
              title: scene.name,
              caption,
              url: take.clipUrl,
              kind: 'clip',
              ...(joinOut ? { trimEndSec: joinOut.endSec, chainOut: true as const } : {}),
              ...(joinIn ? { chainIn: true as const } : {}),
              ...(joinIn?.dropSec ? { trimStartSec: joinIn.dropSec } : {}),
              thumbUrl: take.imageUrl,
              entryId: take.clipPromptId || `${scene.id}-clip`,
              // A script's shot with no line comes in quiet: MiniMax-H3 makes up words for a clip
              // with nothing to say (19 of the flagship's 19, Whisper, 2026-11-15) — the film's
              // music and room sound carry it. The shot's level can be raised in Cut.
              // …but a reaction is heard: it reacts out loud without words (a laugh).
              ...(scene.fromScript && !spoken && !slotReactor(scene.slot) ? { volume: 0 } : {}),
              ...(take.promptId ? { stillEntryId: take.promptId } : {}),
              ...sceneGroupOf(scene),
              ...(spoken ? { spoken } : {}),
            },
          ]
        : [
            {
              key: scene.id,
              title: scene.name,
              caption,
              url: take.imageUrl,
              kind: 'still',
              holdSec: stillHoldSec,
              entryId: take.promptId || scene.id,
              // Her line, for Read the lines on stills (the reply is another person's).
              ...(scene.slot.line?.trim() ? { stillLine: scene.slot.line.trim() } : {}),
              ...sceneGroupOf(scene),
              ...sceneStillFraming(scene),
            },
          ];
    }
  );
}

/** What Cut's edit holds of a scene (R7): just the parts the Scene page asks about. */
type CutEditOf = {
  sources?: string[];
  options?: {
    shotEdits?: { shots?: Record<string, { include?: boolean; pin?: { url?: string } }> };
  };
};

/**
 * Whether the scene is in Cut's current edit, and how its shot there would take a change (R7):
 * `follows` — it plays the kept take, so letting that take go (or deleting the scene) takes the
 * shot out of the cut; `pinned` — it plays the take it was cut with (film/cut-pins.ts) and keeps
 * doing so. `none` — not in the edit (no kept take, left out, or Scenes not a source).
 */
export function sceneCutUse(
  cut: CutEditOf | null | undefined,
  scene: Pick<SavedScene, 'id' | 'keptTakeId'>
): 'none' | 'follows' | 'pinned' {
  const shots = cut?.options?.shotEdits?.shots ?? {};
  const key = `scenes:${scene.id}`;
  const occurrences = Object.entries(shots).filter(
    ([entry]) => entry === key || entry.startsWith(`${key}~`)
  );
  if (occurrences.some(([, edit]) => edit?.include !== false && edit?.pin?.url)) return 'pinned';
  if (!scene.keptTakeId) return 'none';
  if (cut?.sources && !cut.sources.includes('scenes')) return 'none';
  return shots[key]?.include === false ? 'none' : 'follows';
}

/** What the Scene page says about Cut before the kept take goes or the scene is deleted. */
export function sceneCutNote(use: ReturnType<typeof sceneCutUse>): string {
  if (use === 'pinned')
    return 'Its shot in Cut is pinned and keeps playing the take it was cut with.';
  if (use === 'follows') return 'Its shot in Cut plays the kept take, so it leaves the cut.';
  return '';
}

/** The mood fields a Cast file carries with a scene (not the partner: another Cast). */
const FILE_MOOD_FIELDS = [
  'dayMood',
  'intimatePlayful',
  'intimateMix',
  'allowCompanions',
  'dayWeather',
] as const;

/**
 * A scene as a Cast file carries it: the shot and its mood, not the takes (they are renders on
 * this install, like Day's stills) nor the partner (another Cast, maybe not on the other install).
 */
export type CastFileScene = Pick<
  SavedScene,
  'name' | 'slot' | (typeof FILE_MOOD_FIELDS)[number]
> & {
  createdAt?: number;
  /** Which of those mood fields were set by hand ({@link SavedScene.moodByHand}). */
  moodByHand?: SceneMoodField[];
  /** The clothing and shoes (not the plate: it names this install's Cast). */
  outfit?: SceneOutfit;
};

/** The outfit fields a Cast file carries: clothing and shoes, not the plate. */
function fileOutfitOf(outfit: SceneOutfit | undefined): SceneOutfit | undefined {
  if (!outfit) return undefined;
  const out: SceneOutfit = {};
  for (const field of SCENE_OUTFIT_FIELDS) {
    if (!field.startsWith('plate') && outfit[field]) out[field] = outfit[field];
  }
  return out;
}

function fileSceneOf(scene: SavedScene): CastFileScene {
  const out: CastFileScene = { name: scene.name, slot: scene.slot, createdAt: scene.createdAt };
  for (const field of FILE_MOOD_FIELDS) {
    if (scene[field] !== undefined) (out as Record<string, unknown>)[field] = scene[field];
  }
  // Set by hand, of the mood fields the file carries (not the partner).
  const byHand = normalizeMoodByHand(
    scene.moodByHand?.filter(field => (FILE_MOOD_FIELDS as readonly string[]).includes(field))
  );
  if (byHand) out.moodByHand = byHand;
  const outfit = fileOutfitOf(scene.outfit);
  if (outfit) out.outfit = outfit;
  return out;
}

/** One Cast's scenes for its Cast file, oldest first. */
export function castFileScenes(
  scenes: ReadonlyArray<SavedScene> | undefined,
  castId: string
): CastFileScene[] {
  return scenesForCast(scenes, castId)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(fileSceneOf);
}

/** A Cast file's scenes read back (cleaned; anything that isn't one dropped). */
export function parseCastFileScenes(input: unknown): CastFileScene[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((raw, index): CastFileScene[] => {
    if (!raw || typeof raw !== 'object' || !(raw as { slot?: unknown }).slot) return [];
    const { partnerCharacterId: _partner, ...rest } = raw as Record<string, unknown>;
    const scene = normalizeSavedScene({ ...rest, id: `file-${index}`, castId: 'file', takes: [] });
    return scene ? [fileSceneOf(scene)] : [];
  });
}

/** An imported Cast's scenes, as this install's: new ids, the Cast's id here, no takes yet. */
export function placeImportedScenes(
  fileScenes: ReadonlyArray<CastFileScene>,
  castId: string,
  now = Date.now()
): SavedScene[] {
  return fileScenes.map((entry, index) => ({
    ...createScene({
      castId,
      name: entry.name,
      slot: entry.slot,
      mood: entry as Record<string, unknown>,
      ...(entry.outfit ? { outfit: fileOutfitOf(sceneOutfitOf(entry.outfit)) } : {}),
      // Their order kept: made one after another.
      now: now + index,
    }),
    // A copy of a Shot: what was set by hand on it stays so.
    ...moodByHandField(entry.moodByHand),
  }));
}

/** What a continuing scene leaves behind: the beat and the lines belong to the moment just shot. */
const CONTINUE_CLEARS = [
  'sceneHints',
  'sceneHintsTyped',
  'sceneHintsDay',
  'eventMove',
  'line',
  'lineFullFrame',
  'lineTone',
  'replyLine',
  'partnerLine',
  'lineLanguage',
  'lineOriginal',
  'replyOriginal',
  'narration',
  'lineClearedByApp',
] as const satisfies ReadonlyArray<keyof DaySlot>;

/** A continuing scene's name: "Kitchen" → "Kitchen, continued" (then "… continued 2", …). */
export function continuedSceneName(
  scenes: ReadonlyArray<Pick<SavedScene, 'name' | 'castId'>>,
  castId: string,
  name: string
): string {
  const base = `${name.replace(/, continued(?: \d+)?$/, '').trim() || 'Shot'}, continued`.slice(
    0,
    60
  );
  const taken = new Set(scenes.filter(scene => scene.castId === castId).map(scene => scene.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const next = `${base.slice(0, 56)} ${n}`;
    if (!taken.has(next)) return next;
  }
}

/**
 * "Continue scene": a new scene that starts where `take`'s clip ends — its last frame
 * (`frameUrl`, a ComfyUI input) as the kept take, so Make it move carries on from that pose and
 * place. The Cast, partner and mood, outfit, setting, location and story state go with it; the beat
 * and the lines are left for what happens next.
 */
export function sceneContinuing(input: {
  scene: SavedScene;
  take: SceneTake;
  frameUrl: string;
  /** The frame's index in the take's clip and the clip's rate (film/join-frame.ts), when read. */
  join?: { frame: number; fps: number };
  name: string;
  now?: number;
  id?: string;
}): SavedScene {
  const now = input.now ?? Date.now();
  const slot = { ...input.scene.slot };
  for (const field of CONTINUE_CLEARS) delete slot[field];
  const takeId = `continue-${now.toString(36)}`;
  const scene = createScene({
    castId: input.scene.castId,
    name: input.name,
    id: input.id,
    slot,
    mood: input.scene as unknown as Record<string, unknown>,
    ...(input.scene.outfit ? { outfit: input.scene.outfit as Record<string, unknown> } : {}),
    takes: [{ id: takeId, imageUrl: input.frameUrl, at: now }],
    now,
  });
  return {
    ...scene,
    keptTakeId: takeId,
    keptBy: { takeId, by: 'hand' },
    continuesFrom: {
      sceneId: input.scene.id,
      takeId: input.take.id,
      // The film joins the two on that frame while this take and that clip are kept.
      ...(input.join && input.take.clipUrl
        ? { clipUrl: input.take.clipUrl, startTakeId: takeId, ...input.join }
        : {}),
    },
  };
}

/** At most this many scripts keep their stand-in partner (the oldest are dropped first). */
export const SCENE_SCRIPT_PARTNERS_MAX = 100;

/** A stored `scriptPartners` map, well-formed: scriptId (or scriptId|who) → a stand-in with a face file. */
export function sceneScriptPartners(
  value: unknown
): Record<string, import('./partner-stand-in').DayPartnerStandIn> {
  if (!value || typeof value !== 'object') return {};
  const out: [string, import('./partner-stand-in').DayPartnerStandIn][] = [];
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[^|]{1,120}(?:\|[^|]{1,60})?$/.test(key) || !raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const filename = typeof entry.filename === 'string' ? entry.filename.trim() : '';
    if (entry.noun !== 'man' && entry.noun !== 'woman') continue;
    if (!filename || filename.length > 240) continue;
    out.push([
      key,
      {
        noun: entry.noun,
        look: typeof entry.look === 'string' ? entry.look.slice(0, 600) : '',
        filename,
        ...(typeof entry.imageUrl === 'string' && entry.imageUrl.trim()
          ? { imageUrl: entry.imageUrl.slice(0, 600) }
          : {}),
      },
    ]);
  }
  return Object.fromEntries(out.slice(-SCENE_SCRIPT_PARTNERS_MAX));
}

/** At most this many script scenes keep their one room (the oldest are dropped first). */
export const SCENE_SCRIPT_ROOMS_MAX = 200;

/** A stored `scriptRooms` map, well-formed: `script|scene` → an input filename. */
export function sceneScriptRooms(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  const entries = Object.entries(value as Record<string, unknown>).filter(
    (entry): entry is [string, string] =>
      /^[^|]{1,120}\|[^|]{1,160}$/.test(entry[0]) &&
      typeof entry[1] === 'string' &&
      Boolean(entry[1].trim()) &&
      entry[1].length <= 240
  );
  return Object.fromEntries(entries.slice(-SCENE_SCRIPT_ROOMS_MAX));
}
