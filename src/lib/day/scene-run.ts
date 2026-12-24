/**
 * A prepared run of takes on the Scene page (M5 W3 / W4, ROADMAP §8.3): which Scenes it will
 * render, in what order, within what limits — inspected and edited before anything renders, and
 * kept in the Scene settings (`tools.scene.run`) so a reload or restart finds it. W3 prepares
 * it (planned shots become Scenes, the list and its estimate); W4 runs it. A run never keeps a
 * take: choosing stays the player's. Pure.
 */
import { keptClipNeeded } from './continuous-take';
import { CLIP_FAILED_REASON_MAX, clipFailedText } from './animate-kept';
import {
  STALE_PARTS,
  keptStaleOfYours,
  keptStaleStays,
  keptAsYours,
  keptStillStale,
  madeBeforeText,
  type StalePart,
} from './take-made-from';
import { parseScript } from '../script/parse';
import { normalizeFallbackTally, type LlmFallbackTally } from '../llm/fallback-tally';
import { episodeAnimates, normalizeEpisodeRunAuto, type EpisodeRunAuto } from './episode-run';
import { normalizeRunOutOfMemory, type RunOutOfMemory } from './run-oom';
import { normalizeRunFreeVram, type RunFreeVram } from './run-free-vram';
import {
  isFinalEngineChoice,
  isRunTier,
  previewTakeOf,
  type FinalEngineChoice,
  type RunTier,
} from './run-tier';
import { SCENE_LIMIT_PER_CAST, scenesForCast, type SavedScene } from './scenes';
import { isDayAdultMood } from './planner';
import type { SavedScript } from './scene-scripts';
import { shotsForScene, type PlannedShot } from './script-shots';

/** `handed`: every take is in ComfyUI's queue (Queue all, M5 hand-off) and lands on its own. */
export type SceneRunState = 'prepared' | 'running' | 'paused' | 'handed' | 'done' | 'cancelled';

export type SceneRunItem = { sceneId: string; include: boolean };

/** A shot cut from its moment's master: the master's Scene, who and how close (scene-master.ts). */
export type MasterCutPlan = {
  master: string;
  who: 'both' | 'lead' | 'partner';
  shot: 'waist' | 'head';
};

/** About how long a cut and its detail pass take (Qwen-Image 2.1, a few steps): the estimate. */
export const MASTER_CUT_SECONDS_GUESS = 90;

/** The shots a run cuts from their masters: none on a Preview (it renders every shot quickly). */
export function runMasterCuts(run: Pick<SceneRun, 'tier' | 'animatePreviews' | 'masterCuts'>) {
  return run.tier === 'preview' || run.animatePreviews ? {} : (run.masterCuts ?? {});
}

export type SceneRunOutcome = 'landed' | 'failed' | 'skipped';

export type SceneRunLogEntry = {
  at: number;
  sceneId?: string;
  event:
    | 'prepared'
    | 'queued'
    | 'handed'
    | 'skipped'
    | 'landed'
    | 'failed'
    | 'paused'
    | 'resumed'
    | 'cancelled'
    | 'done'
    | 'redo'
    | 'kept'
    | 'flagged'
    | 'animated'
    /** A take's picture finished on the server (the partner's face, partner-finish-server.ts). */
    | 'finished'
    /** A kept take's missed checks run again after the run (run-recheck-server.ts). */
    | 'rechecked';
  detail?: string;
};

export type SceneRun = {
  id: string;
  castId: string;
  /** The script it was prepared from, when it was. */
  scriptId?: string;
  label: string;
  items: SceneRunItem[];
  /** Limits: at most this many takes, and about this many minutes. */
  maxTakes: number;
  maxMinutes: number;
  /** Leave out a Scene that already has a kept take. */
  skipKept: boolean;
  /**
   * Resume by itself after the page reloads (a restart, a crash, a closed tab opened again) — an
   * overnight run goes on without anyone clicking Resume. Autopilot and Make the short set it.
   */
  resumeOnReload?: boolean;
  /**
   * Rendered by the server (FINISHING_PLAN Phase 3, day/run-service-server.ts): the page can be
   * closed; it applies what the server did when it is open. Unset: the page renders it.
   */
  onServer?: boolean;
  /**
   * Two tiers (FINISHING_PLAN Phase 5, run-tier.ts): `preview` drafts every shot once on the
   * quick engine, unchecked, for the animatic; `final` renders on the finishing engine with the
   * checks and keep-best. Both render on the server. Unset: on each take's own engine, as before.
   */
  tier?: RunTier;
  /**
   * A Final run's engine (run-tier.ts): `fibo` renders on Fibo 2.0 Edit Turbo, the fast Final
   * (non-commercial weights). Unset: Edit 2511. Kept only on a Final run.
   */
  finalEngine?: FinalEngineChoice;
  /**
   * Animate the previews (run-tier.ts): the run renders no stills; each Scene with no kept take
   * has its newest preview animated on the page at the Draft size (MiniMax-H3: 768) for the
   * animatic. The clip joins the preview take. Unset: an ordinary run.
   */
  animatePreviews?: boolean;
  /**
   * A covered moment's shots cut from its wide (Cover this moment, Short, 2026-12-03): by Scene,
   * the master Scene and the cut (scene-master.ts coveredMasterCuts). Not on a Preview — a run
   * switched to Preview renders them on their own. A shot whose cut can't be made is rendered on
   * its own, and dropped from here.
   */
  masterCuts?: Record<string, MasterCutPlan>;
  state: SceneRunState;
  /** Items done so far (W4). */
  position: number;
  /** What became of each Scene the run has been through (W4). */
  outcomes?: Record<string, SceneRunOutcome>;
  /** The take in flight: its Scene, and its job once queued (a restart waits for it). */
  current?: { sceneId: string; promptId?: string; at: number };
  /**
   * A Preview run's next take, queued while {@link current} renders (run-loop-server.ts) so
   * ComfyUI never waits on the server between drafts. Becomes `current` once that one settles; a
   * restart waits for it as for `current` — never queued twice.
   */
  ahead?: { sceneId: string; promptId?: string; at: number };
  /** When it was started (the time limit counts from here). */
  startedAt?: number;
  /** Why it stopped, when it stopped short. */
  stopReason?: string;
  /**
   * Queue all (M5 hand-off): the Scenes to queue, fixed at Start by the limits ({@link runQueue}),
   * and the take handed to ComfyUI for each (Scene id → prompt id) — never queued twice; each is
   * settled from the Gallery when it finishes ({@link settleHandedRun}).
   */
  handOff?: { sceneIds: string[]; handed: Record<string, string> };
  /**
   * An episode run (Part 19 G1, episode-run.ts): keep the best take by its checks, try again
   * when it fails them, animate the kept take — one Scene after another, unattended.
   */
  auto?: EpisodeRunAuto;
  /** Takes rendered per Scene so far (an episode run's redos count here). */
  attempts?: Record<string, number>;
  /**
   * Two takes (the owner's rule, 2026-12-14): per Scene, the second takes its first takes made —
   * each counts against the take limit. Missing (a run saved before): none.
   */
  pairTakes?: Record<string, number>;
  /** Scenes kept with a take that still failed its checks: what it missed (for review). */
  flagged?: Record<string, string>;
  /**
   * How the run was planned where the LLM gave up (fallback-tally.ts): "Shot plans: 37 of 40
   * scenes planned by the rules, not the LLM — …". Kept apart from the log, which keeps only its
   * last entries, so a long run still shows them.
   */
  planNotes?: string[];
  /**
   * The takes an episode run kept with checks that couldn't run (the LLM busy, off, no vision
   * model — play-checks.ts), of the takes it kept: said in What it did beside planNotes, so a
   * run that couldn't check isn't read as clean. Absent on runs before 2026-12-06.
   */
  checkTally?: LlmFallbackTally;
  /**
   * The takes it kept with checks left undone because the LLM is switched off in Settings — a
   * choice, said once ("Checks are off: N takes unchecked"), not listed to check. Absent before
   * 2026-12-06 and when none.
   */
  checksOff?: number;
  /**
   * The checks that couldn't run on its takes, run again once the run is over and the LLM is free
   * (run-recheck-server.ts): waiting, checking, or done — and how many cleared, how many found
   * something to check, how many still couldn't run. Absent on runs before 2026-12-06 and on runs
   * with nothing to check again.
   */
  recheck?: SceneRunRecheck;
  /**
   * Its takes ComfyUI ran out of GPU memory on, each tried once more with the LLM unloaded, and
   * how many of those landed (run-oom.ts): said in What it did. Absent before 2026-12-06 and when
   * none.
   */
  outOfMemory?: RunOutOfMemory;
  /**
   * Settings → Free VRAM after Max on a server run (audit B9): how often it freed ComfyUI after a
   * Max take or clip, and how often it skipped and why (run-free-vram.ts) — said in What it did.
   * Absent before 2026-12-16 and when the setting never came up.
   */
  freeVram?: RunFreeVram;
  /**
   * Shots where the run kept a take but yours is kept (Scene revision design, step 4, the user's
   * rule 2026-12-07): you kept another by hand during the run — yours wins — or rejected or took
   * out the run's. Scene id → the take the run would have kept. Written on the page as it applies
   * the run's patches (the server's record never has it; each patch's run carries it over,
   * {@link withRunKeptByHand}); said in What it did ({@link runKeptByHandLines}) while that take
   * isn't the kept one. Absent before 2026-12-07 and when none.
   */
  keptByHand?: Record<string, string>;
  /**
   * Shots whose kept take is yours and stale (take-made-from.ts keptStaleOfYours, the user's rule
   * 2026-12-07): the run rendered a new take beside it, or left its clip, and kept yours — said in
   * What it did ({@link runStaleKeptEntries}) while that take is still the kept one. Scene id →
   * the entry. Written by the run (server or page). Absent before 2026-12-07 and when none.
   */
  staleKept?: Record<string, RunStaleKept>;
  /**
   * Shots the server run rendered while a version waited for your choice (3b, the user's rule
   * 2026-12-07: "render the saved version, note on the shot and in 'What it did' that a version
   * is waiting, and carry on"): Scene id → when it saw it. Said in What it did
   * ({@link runVersionWaitingEntries}) while the version still waits. Absent before 2026-12-07 and
   * when none.
   */
  versionWaiting?: Record<string, number>;
  /**
   * The server run re-reads each Scene as saved before it renders or animates it (3b,
   * run-loop-server.ts): it animates your kept take itself, so What it did offers no Animate
   * button for it while the run goes on. Absent: a run by a server before 2026-12-07 (or the page).
   */
  readsSaved?: true;
  /**
   * Shots whose clip failed to render in this run (the user's rule, 2026-12-08: never silent):
   * Scene id → the take and why ({@link RunClipFailed}). Said in What it did
   * ({@link runClipFailedEntries}) while that take still has no clip; cleared when one lands.
   * Absent before 2026-12-08 and when none.
   */
  clipFailed?: Record<string, RunClipFailed>;
  log: SceneRunLogEntry[];
  createdAt: number;
  updatedAt: number;
};

/**
 * The run's record as a server patch brings it (`next`, or the page's own when the patch has
 * none), with the page's {@link SceneRun.keptByHand} carried over (`before`, the same run) and
 * this Scene's entry set — the run's kept take that isn't kept now (`runKept`) — or cleared, once
 * the take the run sent is the kept one (`kept`). The same record when nothing changes. Pure.
 */
export function withRunKeptByHand(
  next: SceneRun | undefined,
  before: SceneRun | undefined,
  change?: { sceneId: string; runKept?: string; kept?: string; sent?: string }
): SceneRun | undefined {
  const run = next ?? before;
  if (!run) return run;
  const carried = before?.id === run.id ? before.keptByHand : undefined;
  const map: Record<string, string> = { ...(carried ?? {}), ...(run.keptByHand ?? {}) };
  if (change?.runKept) map[change.sceneId] = change.runKept;
  else if (change && map[change.sceneId] && change.kept && change.kept === change.sent) {
    delete map[change.sceneId];
  }
  const same = JSON.stringify(map) === JSON.stringify(run.keptByHand ?? {});
  if (same) return run;
  const { keptByHand: _old, ...rest } = run;
  return Object.keys(map).length ? { ...rest, keptByHand: map } : rest;
}

/**
 * A shot whose kept take is yours and stale, as the run found it ({@link SceneRun.staleKept}): the
 * kept take, what changed since its still was made (`still`), whether its clip was made before
 * you changed the line (`clip`), and the take the run rendered beside it (`newTakeId`, none when
 * it only left the clip).
 */
export type RunStaleKept = {
  takeId: string;
  still?: StalePart[];
  clip?: true;
  newTakeId?: string;
};

function normalizeRunStaleKept(raw: unknown): RunStaleKept | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Partial<RunStaleKept>;
  const id = (value: unknown) =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, 160) : '';
  const takeId = id(entry.takeId);
  if (!takeId) return null;
  const still = Array.isArray(entry.still)
    ? [...new Set(entry.still.filter((part): part is StalePart => STALE_PARTS.includes(part)))]
    : [];
  const clip = entry.clip === true;
  if (!still.length && !clip) return null;
  const newTakeId = id(entry.newTakeId);
  return {
    takeId,
    ...(still.length ? { still } : {}),
    ...(clip ? { clip: true as const } : {}),
    ...(newTakeId ? { newTakeId } : {}),
  };
}

/**
 * The run with this Scene's entry in {@link SceneRun.staleKept} when its kept take is yours and
 * stale ({@link keptStaleOfYours}), `newTakeId` the take the run rendered beside it (if any — and
 * not the kept one). The same run when it isn't. Pure.
 */
export function withRunStaleKept(
  run: SceneRun,
  scene: SavedScene,
  newTakeId?: string,
  /** The Cast's Scenes: a kept cut whose master take changed counts (take-made-from.ts). */
  scenes?: readonly SavedScene[]
): SceneRun {
  const stale = keptStaleStays(scene, scenes);
  if (!stale || !scene.keptTakeId) return run;
  const fresh = newTakeId && newTakeId !== scene.keptTakeId ? newTakeId : undefined;
  const entry = normalizeRunStaleKept({
    takeId: scene.keptTakeId,
    still: stale.still,
    clip: stale.clip || undefined,
    newTakeId: fresh,
  });
  if (!entry) return run;
  return { ...run, staleKept: { ...(run.staleKept ?? {}), [scene.id]: entry } };
}

/** One line of What it did for a shot whose kept take is yours and stale. */
export type RunStaleKeptEntry = { sceneId: string; sceneName: string; line: string };

/**
 * What it did, of the shots whose kept take is yours and stale (the user's wording, 2026-12-07):
 * "Cafe: your kept take was made before the beat changed; take 6 is new" — or, its clip only,
 * "Cafe: your kept take's clip was made before the line changed; not animated over your choice".
 * Take numbers are positions in the shot's takes, as the kept-by-hand lines count them. Shown
 * while the take is still the kept one (keep another and the line goes).
 */
export function runStaleKeptEntries(
  run: Pick<SceneRun, 'staleKept'> | null | undefined,
  scenes: readonly (Pick<SavedScene, 'id' | 'name' | 'takes' | 'keptTakeId'> &
    Partial<Pick<SavedScene, 'keptBy'>>)[]
): RunStaleKeptEntry[] {
  const entries: RunStaleKeptEntry[] = [];
  for (const [sceneId, raw] of Object.entries(run?.staleKept ?? {})) {
    const entry = normalizeRunStaleKept(raw);
    const scene = scenes.find(other => other.id === sceneId);
    if (!entry || !scene || scene.keptTakeId !== entry.takeId) continue;
    const at = entry.newTakeId
      ? scene.takes.findIndex(
          take => take.id === entry.newTakeId || take.promptId === entry.newTakeId
        )
      : -1;
    // A take a run kept stays kept too (mood plan step 3b): said as the kept take, not yours.
    const whose = keptAsYours(scene) ? 'your kept take' : 'the kept take';
    const what = entry.still?.length
      ? `${whose} was ${madeBeforeText(entry.still)}`
      : 'your kept take’s clip was made before the line changed';
    const then =
      at >= 0
        ? `take ${at + 1} is new`
        : entry.still?.length
          ? 'it stays kept'
          : 'not animated over your choice';
    entries.push({ sceneId, sceneName: scene.name, line: `${scene.name}: ${what}; ${then}` });
  }
  return entries;
}

/**
 * One shot where your kept take stood over the run's, for What it did ({@link runKeptByHandEntries}).
 * `needsClip`: the run animated its own take and yours has no clip yet — said as "Animated take 3;
 * your kept take 5 has no clip yet", with a way to animate yours (`running` while its clip job is).
 */
export type RunKeptByHandEntry = {
  sceneId: string;
  sceneName: string;
  line: string;
  needsClip?: { takeId: string; take: number; running: boolean };
};

/**
 * What it did, of the shots where your kept take stood over the run's: "Kept your take for
 * Kitchen; the run would have kept take 3." — none once the run's take is the kept one. Its take
 * gone (you took it out): "the run would have kept a take you took out". Kept nothing: "Kitchen:
 * you rejected take 3, which the run would have kept", or "no take kept, as you left it".
 *
 * The run animated its take (it has a clip) while yours has none: "Animated take 3; your kept take
 * 5 has no clip yet." instead (the user's wording, 2026-12-07), with a way to animate yours. A
 * server run that re-reads the kept take before animating (3b, {@link SceneRun.readsSaved}) makes
 * that clip itself while it goes on: "Animated take 3; the run animates your kept take 5 next."
 * then, with no button. Once it stopped (done, paused, cancelled), or for a run by an older
 * server, the button is back: a choice made after the run moved on is left to you.
 * `clipRunning`: whether a clip job is going for that Scene's take (the card's).
 */
export function runKeptByHandEntries(
  run:
    | (Pick<SceneRun, 'keptByHand'> & Partial<Pick<SceneRun, 'readsSaved' | 'state'>>)
    | null
    | undefined,
  scenes: readonly SavedScene[],
  clipRunning?: (sceneId: string, takeId: string) => boolean
): RunKeptByHandEntry[] {
  const entries: RunKeptByHandEntry[] = [];
  const runAnimates = run?.readsSaved === true && run.state === 'running';
  for (const [sceneId, takeId] of Object.entries(run?.keptByHand ?? {})) {
    const scene = scenes.find(entry => entry.id === sceneId);
    if (!scene || takeId === scene.keptTakeId) continue;
    const at = scene.takes.findIndex(take => take.id === takeId);
    const take = at < 0 ? 'a take you took out' : `take ${at + 1}`;
    const keptAt = scene.keptTakeId
      ? scene.takes.findIndex(entry => entry.id === scene.keptTakeId)
      : -1;
    const base = { sceneId, sceneName: scene.name };
    if (at >= 0 && keptAt >= 0 && scene.takes[at]!.clipUrl && !scene.takes[keptAt]!.clipUrl) {
      if (runAnimates) {
        entries.push({
          ...base,
          line: `${scene.name}: animated take ${at + 1}; the run animates your kept take ${keptAt + 1} next.`,
        });
        continue;
      }
      entries.push({
        ...base,
        line: `Animated take ${at + 1}; your kept take ${keptAt + 1} has no clip yet.`,
        needsClip: {
          takeId: scene.keptTakeId!,
          take: keptAt + 1,
          running: clipRunning?.(sceneId, scene.keptTakeId!) === true,
        },
      });
      continue;
    }
    entries.push({
      ...base,
      line: scene.keptTakeId
        ? `Kept your take for ${scene.name}; the run would have kept ${take}.`
        : at < 0
          ? `${scene.name}: the run would have kept a take you took out.`
          : scene.takes[at]!.review === 'rejected'
            ? `${scene.name}: you rejected take ${at + 1}, which the run would have kept.`
            : `${scene.name}: no take kept, as you left it; the run would have kept take ${at + 1}.`,
    });
  }
  return entries;
}

/** A shot's clip that failed in the run ({@link SceneRun.clipFailed}): its take, why, and when. */
export type RunClipFailed = { takeId?: string; reason: string; at: number };

function normalizeRunClipFailed(raw: unknown): RunClipFailed | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Partial<RunClipFailed>;
  const reason =
    typeof entry.reason === 'string' ? entry.reason.trim().slice(0, CLIP_FAILED_REASON_MAX) : '';
  if (!reason) return null;
  const takeId = typeof entry.takeId === 'string' ? entry.takeId.trim().slice(0, 160) : '';
  const at =
    typeof entry.at === 'number' && Number.isFinite(entry.at) && entry.at >= 0
      ? Math.round(entry.at)
      : 0;
  return { ...(takeId ? { takeId } : {}), reason, at };
}

/**
 * The run with this Scene's clip failure recorded (`failed`), or cleared (`failed` null: its clip
 * landed). The same run when nothing changes. Pure.
 */
export function withRunClipFailed(
  run: SceneRun,
  sceneId: string,
  failed: RunClipFailed | null
): SceneRun {
  const entry = failed ? normalizeRunClipFailed(failed) : null;
  const had = run.clipFailed?.[sceneId];
  if (!entry && !had) return run;
  if (entry && had && JSON.stringify(entry) === JSON.stringify(had)) return run;
  const { [sceneId]: _old, ...rest } = run.clipFailed ?? {};
  const map = entry ? { ...rest, [sceneId]: entry } : rest;
  const { clipFailed: _map, ...base } = run;
  return Object.keys(map).length ? { ...base, clipFailed: map } : base;
}

/** One line of What it did for a shot whose clip failed. */
export type RunClipFailedEntry = { sceneId: string; sceneName: string; line: string };

/**
 * What it did, of the shots whose clip failed (the user's rule, 2026-12-08): "Kitchen: clip
 * failed: ComfyUI ran out of memory; showing the still". Shown while the take it was made
 * for (else the kept take) has no clip — a clip that lands takes the line away.
 */
export function runClipFailedEntries(
  run: Pick<SceneRun, 'clipFailed'> | null | undefined,
  scenes: readonly Pick<SavedScene, 'id' | 'name' | 'takes' | 'keptTakeId'>[]
): RunClipFailedEntry[] {
  const entries: RunClipFailedEntry[] = [];
  for (const [sceneId, raw] of Object.entries(run?.clipFailed ?? {})) {
    const entry = normalizeRunClipFailed(raw);
    const scene = scenes.find(other => other.id === sceneId);
    if (!entry || !scene) continue;
    const takeId = entry.takeId ?? scene.keptTakeId;
    const take = scene.takes.find(other => other.id === takeId || other.promptId === takeId);
    if (take?.clipUrl?.trim()) continue;
    entries.push({
      sceneId,
      sceneName: scene.name,
      line: `${scene.name}: ${clipFailedText(entry.reason)}`,
    });
  }
  return entries;
}

/** One line of What it did for a shot rendered while a version waited for your choice. */
export type RunVersionWaitingEntry = { sceneId: string; sceneName: string; line: string };

/**
 * What it did, of the shots the run rendered while a version waited for your choice (3b, the
 * user's wording 2026-12-07): "Kitchen: a version is waiting for your choice; the run rendered the
 * saved one". Shown while it still waits (choose, and the line goes).
 */
export function runVersionWaitingEntries(
  run: Pick<SceneRun, 'versionWaiting'> | null | undefined,
  scenes: readonly Pick<SavedScene, 'id' | 'name' | 'pendingEdit'>[]
): RunVersionWaitingEntry[] {
  const entries: RunVersionWaitingEntry[] = [];
  for (const sceneId of Object.keys(run?.versionWaiting ?? {})) {
    const scene = scenes.find(entry => entry.id === sceneId);
    if (!scene?.pendingEdit) continue;
    entries.push({
      sceneId,
      sceneName: scene.name,
      line: `${scene.name}: a version is waiting for your choice; the run rendered the saved one`,
    });
  }
  return entries;
}

/** {@link runKeptByHandEntries}' lines, each naming its shot. */
export function runKeptByHandLines(
  run:
    | (Pick<SceneRun, 'keptByHand'> & Partial<Pick<SceneRun, 'readsSaved' | 'state'>>)
    | null
    | undefined,
  scenes: readonly SavedScene[]
): string[] {
  return runKeptByHandEntries(run, scenes).map(entry =>
    entry.needsClip ? `${entry.sceneName}: ${entry.line}` : entry.line
  );
}

/**
 * The Scene and take whose clip job is going on the card (the open Scene's still: queued or
 * rendering), for {@link runKeptByHandEntries}' `clipRunning`. Null when none.
 */
export function cardClipJob(
  activeSceneId: string | null | undefined,
  still: { promptId?: string; clipStatus?: string } | null | undefined
): { sceneId: string; takeId: string } | null {
  if (!activeSceneId || !still?.promptId) return null;
  if (still.clipStatus !== 'queued' && still.clipStatus !== 'running') return null;
  return { sceneId: activeSceneId, takeId: still.promptId };
}

/**
 * Shot, opened on a Scene with its kept take ready to animate (`animate=kept`: the Animate sheet
 * opens on it, useSceneToolViews) — What it did's "Animate take 5". `base` is the Shot page's
 * path (`/scene`, or `/m/scene` on the phone).
 */
export function animateKeptHref(
  sceneId: string,
  castId?: string | null,
  base: '/scene' | '/m/scene' = '/scene'
): string {
  const params = new URLSearchParams();
  if (castId) params.set('character', castId);
  params.set('scene', sceneId);
  params.set('animate', 'kept');
  return `${base}?${params.toString()}`;
}

/** A run's missed checks, run again after it (run-recheck-server.ts). */
export type SceneRunRecheck = {
  /** Waiting for the LLM (or for another run to finish), checking now, or done. */
  state: 'waiting' | 'checking' | 'done';
  /** The checks queued to run again (one per take and kind). */
  total: number;
  /** Ran and found nothing wrong: their "not checked" taken off To check. */
  cleared: number;
  /** Ran and found something: on To check now with what they found. */
  flagged: number;
  /** Still couldn't run (the LLM failed again, nothing to compare with): left to check. */
  left?: number;
  /**
   * Waiting for the LLM to be switched on or a vision model (nothing could look): run at the
   * server's next start.
   */
  waitingSetup?: number;
  at: number;
};

const RECHECK_STATES: SceneRunRecheck['state'][] = ['waiting', 'checking', 'done'];

/** As stored: a recheck that can be read, or undefined. Runs before it have none. */
export function normalizeSceneRunRecheck(raw: unknown): SceneRunRecheck | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Partial<SceneRunRecheck>;
  if (!RECHECK_STATES.includes(value.state as SceneRunRecheck['state'])) return undefined;
  const count = (n: unknown) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.min(100_000, Math.max(0, Math.round(n))) : 0;
  const left = count(value.left);
  const waitingSetup = count(value.waitingSetup);
  return {
    state: value.state as SceneRunRecheck['state'],
    total: count(value.total),
    cleared: count(value.cleared),
    flagged: count(value.flagged),
    ...(left ? { left } : {}),
    ...(waitingSetup ? { waitingSetup } : {}),
    at: count(value.at) || 0,
  };
}

/** Its missed checks are still to run again after it: the page keeps asking the server. */
export function runRecheckPending(run: Pick<SceneRun, 'recheck'> | null | undefined): boolean {
  return run?.recheck?.state === 'waiting' || run?.recheck?.state === 'checking';
}

/**
 * A server run the page asks after: while it renders or is paused, and after it while its missed
 * checks run again (their results reach the Gallery that way).
 */
export function serverRunNeedsPolling(
  run: Pick<SceneRun, 'onServer' | 'state' | 'recheck'> | null | undefined
): boolean {
  if (!run?.onServer) return false;
  return run.state === 'running' || run.state === 'paused' || runRecheckPending(run);
}

/** What the run says while its missed checks wait or run again ('' when neither). */
export function runRecheckLine(run: Pick<SceneRun, 'recheck'> | null | undefined): string {
  const recheck = run?.recheck;
  if (!recheck || !runRecheckPending(run)) return '';
  const done = recheck.cleared + recheck.flagged + (recheck.left ?? 0);
  const waiting = Math.max(0, recheck.total - done);
  const checks = (n: number) => `${n} ${n === 1 ? 'check' : 'checks'}`;
  if (recheck.state === 'checking') {
    return `Checking again: ${done} of ${checks(recheck.total)} done.`;
  }
  return `${checks(waiting)} waiting for the LLM — run again once it is free.`;
}

/**
 * What the re-check did, once it is over: "After the run: 14 checks run again — 11 cleared, 3 to
 * check." Read from the run's record (never its planNotes, which the page keeps 12 of), so it is
 * always said. '' while it waits or runs, and when nothing ran or waits.
 */
export function runRecheckDoneLine(run: Pick<SceneRun, 'recheck'> | null | undefined): string {
  const recheck = run?.recheck;
  if (!recheck || recheck.state !== 'done') return '';
  const checks = (n: number) => `${n} ${n === 1 ? 'check' : 'checks'}`;
  const left = recheck.left ?? 0;
  const ran = recheck.cleared + recheck.flagged + left;
  const setup = recheck.waitingSetup ?? 0;
  if (!ran && !setup) return '';
  const parts = [`${recheck.cleared} cleared`, `${recheck.flagged} to check`];
  if (left) parts.push(`${left} still couldn’t run`);
  const head = ran ? `After the run: ${checks(ran)} run again — ${parts.join(', ')}.` : '';
  const waits = setup
    ? `${ran ? '' : 'After the run: '}${checks(setup)} wait for the LLM to be switched on or a vision model.`
    : '';
  return [head, waits].filter(Boolean).join(' ');
}

/**
 * Said next to Resume on a paused server run, always (settings-parity C8): Resume picks up the
 * run as the server saved it, so Shot and setting changes made while paused aren't read until
 * the run is started again.
 */
export const RUN_PAUSED_CHANGES_LINE =
  'Changes made while paused apply when you start the run again.';

/** {@link RUN_PAUSED_CHANGES_LINE} for a paused server run; empty otherwise. */
export function runPausedChangesLine(run: Pick<SceneRun, 'state' | 'onServer'>): string {
  return run.state === 'paused' && run.onServer === true ? RUN_PAUSED_CHANGES_LINE : '';
}

export const RUN_DEFAULT_MAX_TAKES = 8;
export const RUN_DEFAULT_MAX_MINUTES = 30;
/**
 * Scenes in one run: a half-hour episode's shots (Part 19 G1; it was 60, then 400 — the
 * 2026-11-06 episode's 40 scenes drafted 483 shots, and the last 83 would have been left out).
 */
export const RUN_MAX_ITEMS = 600;
/** Takes one run may render: every Scene, and its redos. */
export const RUN_MAX_TAKES = RUN_MAX_ITEMS * 4;
export const RUN_LOG_MAX = 200;
export const RUN_PLAN_NOTES_MAX = 12;

const NOTES_CUT = /^No room for (\d+) more notes? here: /;

/**
 * A run's notes as it keeps them: the first {@link RUN_PLAN_NOTES_MAX}, then one line saying how
 * many more there were (#618). That line is the only record of the count: a run already cut is
 * read back from it, and a note cut since is added to it.
 */
function keptPlanNotes(notes: readonly string[]): string[] {
  let cut = 0;
  const own = notes.filter(note => {
    const said = NOTES_CUT.exec(note);
    if (said) cut += Number(said[1]);
    return !said;
  });
  cut += Math.max(0, own.length - RUN_PLAN_NOTES_MAX);
  const kept = own.slice(0, RUN_PLAN_NOTES_MAX);
  return cut
    ? [
        ...kept,
        `No room for ${cut} more ${cut === 1 ? 'note' : 'notes'} here: a run keeps its first ${RUN_PLAN_NOTES_MAX}.`,
      ]
    : kept;
}

/**
 * A script's planned shots that aren't Scenes yet, in script order, and how many fit under the
 * Cast's Scene limit (new empty Scenes past it would prune others): the rest wait.
 */
export function shotsToPrepare(
  script: SavedScript,
  scenes: readonly SavedScene[],
  /** Only this script scene's shots (a run for one scene). */
  onlySceneId?: string
): { fit: PlannedShot[]; overLimit: number } {
  const parsed = parseScript(script.source);
  const existing = new Set(scenes.map(scene => scene.id));
  const pending = parsed.scenes
    .filter(scene => !onlySceneId || scene.id === onlySceneId)
    .flatMap(scene =>
      shotsForScene(script.shots, scene.id).filter(
        shot => !shot.madeSceneId || !existing.has(shot.madeSceneId)
      )
    );
  // Script Scenes are never pruned and don't count toward the Cast's Scene limit (scenes.ts), so
  // a run's worth fits — an episode's (Part 19 G1).
  void scenesForCast;
  void SCENE_LIMIT_PER_CAST;
  const room = RUN_MAX_ITEMS;
  return { fit: pending.slice(0, room), overLimit: Math.max(0, pending.length - room) };
}

/**
 * How a script's run is going, for a page other than Scene (Short's line under its short): the
 * Scenes it has done of those in it, and its state — or null when the run isn't that script's.
 */
export function scriptRunProgress(
  run: SceneRun | null | undefined,
  scriptId: string
): {
  state: SceneRunState;
  done: number;
  of: number;
  flagged: number;
  failed: number;
  /** The server renders it: the page can be closed. */
  onServer: boolean;
} | null {
  if (!run || run.scriptId !== scriptId) return null;
  const included = run.items.filter(item => item.include);
  const outcomes = run.outcomes ?? {};
  return {
    state: run.state,
    onServer: run.onServer === true,
    done: included.filter(item => outcomes[item.sceneId]).length,
    of: included.length,
    flagged: Object.keys(run.flagged ?? {}).length,
    // "Done" with a shot missing says so (2026-11-12, s11: the run ended "done" without its first).
    failed: included.filter(item => outcomes[item.sceneId] === 'failed').length,
  };
}

/**
 * What to say when a run that was running stops: done (how many, how many to check) or stopped
 * by itself (why). Null for anything else — a pause you clicked, a run that wasn't running.
 */
export function runEndNotice(
  before: SceneRunState | null,
  run: SceneRun | null | undefined
): { text: string; done: boolean } | null {
  if (before !== 'running' || !run || (run.state !== 'done' && run.state !== 'paused')) return null;
  if (run.state === 'paused' && run.log[run.log.length - 1]?.detail === 'by you') return null;
  const outcomes = Object.values(run.outcomes ?? {});
  const done = outcomes.length;
  const failed = outcomes.filter(outcome => outcome === 'failed').length;
  const flagged = Object.keys(run.flagged ?? {}).length;
  return run.state === 'done'
    ? {
        done: true,
        // A failed Scene is not one done: "4 of 5 Scenes, 1 failed" (2026-11-12).
        text: `“${run.label}” is done — ${failed ? `${done - failed} of ${done}` : done} shot${done === 1 ? '' : 's'}${failed ? `, ${failed} failed` : ''}${flagged ? `, ${flagged} to check` : ''}.`,
      }
    : { done: false, text: `“${run.label}” stopped: ${run.stopReason ?? 'paused'}` };
}

/** A new run over a script's Scenes (script order); kept Scenes left out when `skipKept`. */
export function runFromScript(input: {
  script: SavedScript;
  scenes: readonly SavedScene[];
  skipKept?: boolean;
  now?: number;
  id?: string;
  /** Only this script scene's Scenes (a run for one scene). */
  onlySceneId?: string;
}): SceneRun {
  const now = input.now ?? Date.now();
  const skipKept = input.skipKept !== false;
  const byId = new Map(input.scenes.map(scene => [scene.id, scene]));
  const parsed = parseScript(input.script.source);
  const seen = new Set<string>();
  const items: SceneRunItem[] = [];
  const picked = parsed.scenes.filter(
    scene => !input.onlySceneId || scene.id === input.onlySceneId
  );
  const one = input.onlySceneId ? picked[0] : undefined;
  const label = one ? `${input.script.name} — ${one.heading || 'one scene'}` : input.script.name;
  for (const scene of picked) {
    for (const shot of shotsForScene(input.script.shots, scene.id)) {
      const made = shot.madeSceneId ? byId.get(shot.madeSceneId) : undefined;
      if (!made || seen.has(made.id)) continue;
      seen.add(made.id);
      items.push({
        sceneId: made.id,
        include: !(skipKept && sceneKeptForRun(made, input.scenes)),
      });
    }
  }
  return {
    id: input.id ?? `run-${now.toString(36)}`,
    castId: input.script.castId,
    scriptId: input.script.id,
    label,
    items: items.slice(0, RUN_MAX_ITEMS),
    maxTakes: RUN_DEFAULT_MAX_TAKES,
    maxMinutes: RUN_DEFAULT_MAX_MINUTES,
    skipKept,
    // One run mode (Scene brief item 5, 2026-12-03): every run renders on the server, its checks
    // on every take, the page free to close. A server with no storage hands it back to the page.
    onServer: true,
    state: 'prepared',
    position: 0,
    log: [{ at: now, event: 'prepared', detail: `${items.length} shots from “${label}”` }],
    createdAt: now,
    updatedAt: now,
  };
}

export type RunQueueEntry = {
  sceneId: string;
  name: string;
  engine: string;
  estimateSec: number;
  /** Two takes of this shot (an intimate still with Two takes on): the estimate counts both. */
  takes?: 2;
  /** Seconds from the run's start to this take landing. */
  endsAtSec: number;
};

/**
 * What the run will queue: included Scenes (still there, and not kept when `skipKept`) in order,
 * each with an estimate, up to the limits; `left` is what the limits leave out, `gone` what no
 * longer exists.
 */
export function runQueue(
  run: SceneRun,
  scenes: readonly SavedScene[],
  typicalSec: number,
  /** Takes each shot renders (runTakesPerShot); unset: one. */
  takesOf?: (scene: SavedScene) => number
): { queued: RunQueueEntry[]; left: RunQueueEntry[]; gone: string[]; totalSec: number } {
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  const queued: RunQueueEntry[] = [];
  const left: RunQueueEntry[] = [];
  const gone: string[] = [];
  let at = 0;
  let takesQueued = 0;
  for (const item of run.items) {
    if (!item.include) continue;
    const scene = byId.get(item.sceneId);
    if (!scene) {
      gone.push(item.sceneId);
      continue;
    }
    if (
      run.skipKept &&
      sceneKeptForRun(scene, [...byId.values()]) &&
      !keptTakeNeedsClip(run, scene, [...byId.values()])
    )
      continue;
    // A covered moment's shot cut from its wide: the cut and its detail pass, not a render.
    const cut = runMasterCuts(run)[scene.id];
    const takes = cut ? 1 : (takesOf?.(scene) ?? 1);
    const estimateSec = cut
      ? MASTER_CUT_SECONDS_GUESS
      : Math.max(5, Math.round(typicalSec)) * (takes === 2 ? 2 : 1);
    const entry: RunQueueEntry = {
      sceneId: scene.id,
      name: scene.name,
      engine: cut ? 'cut from its wide + detail pass' : (scene.slot.engine ?? 'Short’s engine'),
      estimateSec,
      ...(takes === 2 ? { takes: 2 as const } : {}),
      endsAtSec: at + estimateSec,
    };
    // A shot with Two takes counts as two against the take limit (the owner's rule, 2026-12-14).
    if (takesQueued + takes <= run.maxTakes && entry.endsAtSec <= run.maxMinutes * 60) {
      queued.push(entry);
      at = entry.endsAtSec;
      takesQueued += takes;
    } else {
      left.push(entry);
    }
  }
  return { queued, left, gone, totalSec: at };
}

/**
 * How many takes a run renders of each shot: two for an intimate still with Two takes on (both
 * made and checked — the owner's rule, 2026-12-14: the estimate counts both), else one. The
 * shot's own mood, as a run's take reads it: the Shot is opened over the working copy
 * (openScenePatch), so a Shot with no mood renders Everyday whatever Shot was open before
 * (settings-parity audit A4 — the estimate used to count it as the open Shot's mood).
 */
export function runTakesPerShot(input: {
  twoTakesIntimate?: boolean;
  intimateEnabled?: boolean;
}): (scene: Pick<SavedScene, 'dayMood'>) => 1 | 2 {
  return scene =>
    input.twoTakesIntimate === true &&
    input.intimateEnabled === true &&
    isDayAdultMood(scene.dayMood)
      ? 2
      : 1;
}

export function normalizeSceneRun(raw: unknown): SceneRun | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const run = raw as Partial<SceneRun>;
  if (typeof run.id !== 'string' || typeof run.castId !== 'string' || !Array.isArray(run.items)) {
    return undefined;
  }
  const states: SceneRunState[] = ['prepared', 'running', 'paused', 'handed', 'done', 'cancelled'];
  const items = run.items
    .filter(
      (item): item is SceneRunItem =>
        Boolean(item) && typeof (item as SceneRunItem).sceneId === 'string'
    )
    .slice(0, RUN_MAX_ITEMS)
    .map(item => ({ sceneId: item.sceneId, include: item.include !== false }));
  const whole = (value: unknown, min: number, max: number, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, Math.round(value)))
      : fallback;
  return {
    id: run.id,
    castId: run.castId,
    ...(typeof run.scriptId === 'string' ? { scriptId: run.scriptId } : {}),
    label: typeof run.label === 'string' ? run.label.slice(0, 80) : 'Run',
    items,
    maxTakes: whole(run.maxTakes, 1, RUN_MAX_TAKES, RUN_DEFAULT_MAX_TAKES),
    maxMinutes: whole(run.maxMinutes, 1, 24 * 60, RUN_DEFAULT_MAX_MINUTES),
    skipKept: run.skipKept !== false,
    ...(run.resumeOnReload === true ? { resumeOnReload: true } : {}),
    ...(run.onServer === true || isRunTier(run.tier) ? { onServer: true } : {}),
    ...(isRunTier(run.tier) ? { tier: run.tier } : {}),
    ...(run.tier === 'final' && isFinalEngineChoice(run.finalEngine)
      ? { finalEngine: run.finalEngine }
      : {}),
    ...(run.animatePreviews === true && !isRunTier(run.tier) ? { animatePreviews: true } : {}),
    ...masterCutsField(run.masterCuts),
    state: states.includes(run.state as SceneRunState) ? (run.state as SceneRunState) : 'prepared',
    position: whole(run.position, 0, RUN_MAX_ITEMS, 0),
    ...(run.outcomes && typeof run.outcomes === 'object'
      ? {
          outcomes: Object.fromEntries(
            Object.entries(run.outcomes).filter(([, value]) =>
              ['landed', 'failed', 'skipped'].includes(value as string)
            )
          ) as Record<string, SceneRunOutcome>,
        }
      : {}),
    ...(run.current && typeof run.current.sceneId === 'string'
      ? {
          current: {
            sceneId: run.current.sceneId,
            ...(typeof run.current.promptId === 'string' ? { promptId: run.current.promptId } : {}),
            at: whole(run.current.at, 0, Number.MAX_SAFE_INTEGER, 0),
          },
        }
      : {}),
    ...(run.ahead && typeof run.ahead.sceneId === 'string'
      ? {
          ahead: {
            sceneId: run.ahead.sceneId,
            ...(typeof run.ahead.promptId === 'string' ? { promptId: run.ahead.promptId } : {}),
            at: whole(run.ahead.at, 0, Number.MAX_SAFE_INTEGER, 0),
          },
        }
      : {}),
    ...(typeof run.startedAt === 'number' ? { startedAt: run.startedAt } : {}),
    ...handOffField(run.handOff),
    ...(typeof run.stopReason === 'string' ? { stopReason: run.stopReason.slice(0, 200) } : {}),
    ...(normalizeEpisodeRunAuto(run.auto) ? { auto: normalizeEpisodeRunAuto(run.auto)! } : {}),
    ...countsField('attempts', run.attempts, value =>
      typeof value === 'number' && value > 0 ? Math.min(99, Math.round(value)) : null
    ),
    ...countsField('pairTakes', run.pairTakes, value =>
      typeof value === 'number' && value > 0 ? Math.min(99, Math.round(value)) : null
    ),
    ...countsField('flagged', run.flagged, value =>
      typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null
    ),
    ...(Array.isArray(run.planNotes) &&
    run.planNotes.some(note => typeof note === 'string' && note.trim())
      ? {
          planNotes: keptPlanNotes(
            run.planNotes
              .filter((note): note is string => typeof note === 'string' && Boolean(note.trim()))
              .map(note => note.trim().slice(0, 400))
          ),
        }
      : {}),
    ...(normalizeFallbackTally(run.checkTally)
      ? { checkTally: normalizeFallbackTally(run.checkTally)! }
      : {}),
    ...(typeof run.checksOff === 'number' && Number.isFinite(run.checksOff) && run.checksOff >= 1
      ? { checksOff: Math.min(Math.round(run.checksOff), 100_000) }
      : {}),
    ...(normalizeSceneRunRecheck(run.recheck)
      ? { recheck: normalizeSceneRunRecheck(run.recheck)! }
      : {}),
    ...(normalizeRunOutOfMemory(run.outOfMemory)
      ? { outOfMemory: normalizeRunOutOfMemory(run.outOfMemory)! }
      : {}),
    ...(normalizeRunFreeVram(run.freeVram)
      ? { freeVram: normalizeRunFreeVram(run.freeVram)! }
      : {}),
    ...countsField('keptByHand', run.keptByHand, value =>
      typeof value === 'string' && value.trim() ? value.trim().slice(0, 160) : null
    ),
    ...countsField('staleKept', run.staleKept, normalizeRunStaleKept),
    ...countsField('versionWaiting', run.versionWaiting, value =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
    ),
    ...(run.readsSaved === true ? { readsSaved: true as const } : {}),
    ...countsField('clipFailed', run.clipFailed, normalizeRunClipFailed),
    log: (Array.isArray(run.log) ? run.log : []).slice(-RUN_LOG_MAX) as SceneRunLogEntry[],
    createdAt: whole(run.createdAt, 0, Number.MAX_SAFE_INTEGER, 0),
    updatedAt: whole(run.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0),
  };
}

function masterCutsField(value: unknown): { masterCuts?: Record<string, MasterCutPlan> } {
  if (!value || typeof value !== 'object') return {};
  const out: Record<string, MasterCutPlan> = {};
  for (const [sceneId, raw] of Object.entries(value as Record<string, unknown>).slice(
    0,
    RUN_MAX_ITEMS
  )) {
    const plan = raw as Partial<MasterCutPlan> | null;
    if (
      !sceneId ||
      typeof plan?.master !== 'string' ||
      !plan.master ||
      !['both', 'lead', 'partner'].includes(plan.who as string) ||
      !['waist', 'head'].includes(plan.shot as string)
    )
      continue;
    out[sceneId] = { master: plan.master, who: plan.who!, shot: plan.shot! };
  }
  return Object.keys(out).length ? { masterCuts: out } : {};
}

function countsField<
  K extends
    | 'attempts'
    | 'pairTakes'
    | 'flagged'
    | 'keptByHand'
    | 'staleKept'
    | 'versionWaiting'
    | 'clipFailed',
>(
  key: K,
  raw: unknown,
  clean: (value: unknown) => NonNullable<SceneRun[K]>[string] | null
): Partial<Pick<SceneRun, K>> {
  if (!raw || typeof raw !== 'object') return {};
  const entries = Object.entries(raw)
    .slice(0, RUN_MAX_ITEMS)
    .map(([id, value]) => [id, clean(value)] as const)
    .filter(([, value]) => value !== null);
  return entries.length
    ? ({ [key]: Object.fromEntries(entries) } as unknown as Partial<Pick<SceneRun, K>>)
    : {};
}

function handOffField(value: unknown): Pick<SceneRun, 'handOff'> {
  if (!value || typeof value !== 'object') return {};
  const raw = value as Partial<NonNullable<SceneRun['handOff']>>;
  const sceneIds = (Array.isArray(raw.sceneIds) ? raw.sceneIds : [])
    .filter((id): id is string => typeof id === 'string' && Boolean(id))
    .slice(0, RUN_MAX_ITEMS);
  const handed = Object.fromEntries(
    Object.entries(raw.handed && typeof raw.handed === 'object' ? raw.handed : {}).filter(
      ([sceneId, promptId]) =>
        sceneIds.includes(sceneId) && typeof promptId === 'string' && promptId
    )
  ) as Record<string, string>;
  return sceneIds.length ? { handOff: { sceneIds, handed } } : {};
}

/** The run with a log line added (the newest kept, at most RUN_LOG_MAX). */
export function withRunLog(run: SceneRun, entry: SceneRunLogEntry): SceneRun {
  return { ...run, log: [...run.log, entry].slice(-RUN_LOG_MAX), updatedAt: entry.at };
}

/**
 * Takes the run has rendered (landed or failed): what the take limit counts. An episode run's
 * redos count too: a Scene's attempts, where there are more than its one settled take.
 */
export function runTakesTaken(
  run: Pick<SceneRun, 'outcomes' | 'handOff'> & Partial<Pick<SceneRun, 'attempts' | 'pairTakes'>>
): number {
  const outcomes = run.outcomes ?? {};
  const settled = Object.entries(outcomes).filter(([, outcome]) => outcome !== 'skipped');
  const redos = Object.entries(run.attempts ?? {}).reduce(
    (sum, [sceneId, tries]) =>
      sum + Math.max(0, tries - (outcomes[sceneId] && outcomes[sceneId] !== 'skipped' ? 1 : 0)),
    0
  );
  // A pair's second take counts as a take of its own (Two takes).
  const seconds = Object.values(run.pairTakes ?? {}).reduce((sum, count) => sum + count, 0);
  return settled.length + redos + seconds + runTakesHanded(run).length;
}

/** A pair queued for this Scene (Two takes): its second take counted against the take limit. */
export function withRunPairTake(run: SceneRun, sceneId: string): SceneRun {
  return {
    ...run,
    pairTakes: { ...(run.pairTakes ?? {}), [sceneId]: (run.pairTakes?.[sceneId] ?? 0) + 1 },
  };
}

/**
 * An episode run's take that failed its checks, tried again (Part 19 G1): the take in flight
 * cleared and the Scene's attempt counted, no outcome — the run comes back to the same Scene.
 */
export function withRunRedo(
  run: SceneRun,
  sceneId: string,
  detail: string,
  now = Date.now()
): SceneRun {
  const { current: _current, ...rest } = run;
  return withRunLog(
    {
      ...rest,
      attempts: { ...(run.attempts ?? {}), [sceneId]: (run.attempts?.[sceneId] ?? 0) + 1 },
    },
    { at: now, sceneId, event: 'redo', detail }
  );
}

/** Takes handed to ComfyUI and not settled yet: [Scene id, prompt id]. */
export function runTakesHanded(
  run: Pick<SceneRun, 'outcomes' | 'handOff'>
): Array<[sceneId: string, promptId: string]> {
  return Object.entries(run.handOff?.handed ?? {}).filter(([sceneId]) => !run.outcomes?.[sceneId]);
}

/**
 * A Scene a run skips as kept (`skipKept`): it has a kept take, and that take is not known to be
 * made before its shot changed (stale takes, take-made-from.ts). A kept take that was is not
 * treated as kept: the run makes a new take (the kept one stays until a better one is kept).
 * A take made before the record was kept is unknown, and counts as kept as before. A kept shot cut
 * from a master whose master take changed since is not kept either (`scenes`, the Cast's Scenes:
 * the run cuts it again from the master as it is).
 */
export function sceneKeptForRun(scene: SavedScene, scenes?: readonly SavedScene[]): boolean {
  return Boolean(scene.keptTakeId) && !keptStillStale(scene, scenes);
}

/**
 * A kept Scene this run still has to animate: the run animates its kept takes, and this one's has
 * no clip yet. Counted as work by the progress and the queue, as nextRunStep does. A server run
 * counts too: the server animates its runs' kept takes itself (run-animate-server.ts) — since
 * 2026-12-03 every run, Animate the kept takes included.
 */
export function keptTakeNeedsClip(
  run: SceneRun,
  scene: SavedScene,
  /** The Cast's Scenes: a continuous take whose clip is stale needs one again (continuous-take.ts). */
  scenes: readonly SavedScene[] = [scene],
  /** The server's own loop asking (kept for its callers; a server run animates either way). */
  _options: { serverAnimates?: boolean } = {}
): boolean {
  if (!run.auto?.keep || !run.auto.animate || scene.slot.placeOnly) return false;
  return keptClipNeeded(scene, scenes) && episodeAnimates(run.auto, scene.slot);
}

/**
 * A kept Scene a run that animates its kept takes would have made a clip for, but leaves: the
 * kept take is yours and its clip was made before you changed the line (keptStaleOfYours) — the
 * user's rule 2026-12-07, "doesn't animate over my choice". Its step only says so in What it did.
 */
export function keptClipLeftAsYours(run: SceneRun, scene: SavedScene): boolean {
  if (!run.auto?.keep || !run.auto.animate || scene.slot.placeOnly) return false;
  if (!episodeAnimates(run.auto, scene.slot)) return false;
  return keptStaleOfYours(scene)?.clip === true;
}

export type RunStep =
  | { kind: 'scene'; sceneId: string }
  /** A kept take with no clip yet, on a run that animates them: animated, no new take. */
  | { kind: 'animate'; sceneId: string }
  /**
   * Your kept take whose clip was made before you changed the line, on a run that animates its
   * kept takes: left as it is (not animated over your choice), said in What it did
   * ({@link withRunStaleKept}). No new take, no clip.
   */
  | { kind: 'kept-stale'; sceneId: string }
  /** Animate the previews: this Scene's newest preview, animated at the Draft size. */
  | { kind: 'animate-preview'; sceneId: string; takeId: string }
  | { kind: 'done'; reason: 'finished' | 'take-limit' | 'time-limit' };

/**
 * The run's next Scene (W4): the job in flight first (a restart waits for it, never queues it
 * again); else the next one in, not done, still there and (when `skipKept`) without a kept take
 * — within the take limit and the time since it started.
 */
export function nextRunStep(
  run: SceneRun,
  scenes: readonly SavedScene[],
  now = Date.now(),
  /**
   * A kept Scene this run animates (Animate each kept take): its kept take with no clip is
   * animated rather than skipped — a Final rendered on the server, animated on the page after.
   */
  animatesKept?: (scene: SavedScene) => boolean
): RunStep {
  if (run.current) return { kind: 'scene', sceneId: run.current.sceneId };
  // Queue all: the Scenes fixed at Start (the limits were applied then), each handed once.
  if (run.handOff) {
    const byId = new Map(scenes.map(scene => [scene.id, scene]));
    for (const sceneId of run.handOff.sceneIds) {
      if (run.handOff.handed[sceneId] || run.outcomes?.[sceneId]) continue;
      const scene = byId.get(sceneId);
      if (!scene || (run.skipKept && sceneKeptForRun(scene, scenes))) continue;
      return { kind: 'scene', sceneId };
    }
    return { kind: 'done', reason: 'finished' };
  }
  if (run.animatePreviews) {
    if (run.startedAt && now - run.startedAt > run.maxMinutes * 60_000) {
      return { kind: 'done', reason: 'time-limit' };
    }
    const byId = new Map(scenes.map(scene => [scene.id, scene]));
    for (const item of run.items) {
      if (!item.include || run.outcomes?.[item.sceneId]) continue;
      const scene = byId.get(item.sceneId);
      const preview = scene ? previewNeedingClip(scene) : undefined;
      if (scene && preview)
        return { kind: 'animate-preview', sceneId: scene.id, takeId: preview.id };
    }
    return { kind: 'done', reason: 'finished' };
  }
  if (runTakesTaken(run) >= run.maxTakes) return { kind: 'done', reason: 'take-limit' };
  if (run.startedAt && now - run.startedAt > run.maxMinutes * 60_000) {
    return { kind: 'done', reason: 'time-limit' };
  }
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  for (const item of run.items) {
    if (!item.include || run.outcomes?.[item.sceneId]) continue;
    const scene = byId.get(item.sceneId);
    if (!scene) continue;
    if (run.skipKept && sceneKeptForRun(scene, scenes)) {
      const animates = animatesKept ? animatesKept(scene) : keptTakeNeedsClip(run, scene, scenes);
      if (keptClipNeeded(scene, scenes) && animates) return { kind: 'animate', sceneId: scene.id };
      if (keptClipLeftAsYours(run, scene)) return { kind: 'kept-stale', sceneId: scene.id };
      continue;
    }
    return { kind: 'scene', sceneId: scene.id };
  }
  return { kind: 'done', reason: 'finished' };
}

/**
 * The preview an Animate the previews run animates for this Scene: its newest preview you haven't
 * rejected, while it has no clip and the Scene has no kept take (a kept take is the Scene's clip).
 */
export function previewNeedingClip(
  scene: Pick<SavedScene, 'takes' | 'keptTakeId'>
): SavedScene['takes'][number] | undefined {
  if (scene.keptTakeId) return undefined;
  const preview = previewTakeOf(scene);
  return preview && !preview.clipUrl ? preview : undefined;
}

/** The Scenes of a run whose previews Animate the previews would animate. */
export function previewsToAnimate(
  run: Pick<SceneRun, 'items'>,
  scenes: readonly Pick<SavedScene, 'id' | 'takes' | 'keptTakeId'>[]
): number {
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  return run.items.filter(item => {
    const scene = byId.get(item.sceneId);
    return Boolean(scene && previewNeedingClip(scene));
  }).length;
}

/**
 * A Preview run made again to animate its previews (Draft size), rendering no stills — on the
 * server, as every run (run-loop-server.ts's animate-preview step; the page's until 2026-12-03).
 * Its tier goes (no stills, no master cuts).
 */
export function animatePreviewsRun(run: SceneRun, now = Date.now()): SceneRun {
  const {
    tier: _tier,
    finalEngine: _finalEngine,
    outcomes: _outcomes,
    attempts: _attempts,
    flagged: _flagged,
    current: _current,
    ahead: _ahead,
    handOff: _handOff,
    stopReason: _stopReason,
    startedAt: _startedAt,
    auto: _auto,
    ...rest
  } = run;
  return withRunLog(
    {
      ...rest,
      animatePreviews: true,
      onServer: true,
      state: 'prepared',
      position: 0,
      items: run.items.map(item => ({ ...item, include: true })),
      maxMinutes: Math.max(run.maxMinutes, 24 * 60),
      updatedAt: now,
    },
    { at: now, event: 'prepared', detail: 'to animate the previews at the Draft size' }
  );
}

/** "3 of 8 done": what the run has been through, of what it has to go through now. */
export function runProgress(
  run: SceneRun,
  scenes: readonly SavedScene[]
): { done: number; total: number } {
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  const done = Object.keys(run.outcomes ?? {}).length;
  if (run.handOff) {
    const open = run.handOff.sceneIds.filter(id => !run.outcomes?.[id]).length;
    return { done, total: done + open };
  }
  if (run.animatePreviews) {
    const waiting = run.items.filter(item => {
      if (!item.include || run.outcomes?.[item.sceneId]) return false;
      const scene = byId.get(item.sceneId);
      return Boolean(scene && previewNeedingClip(scene));
    }).length;
    return { done, total: done + waiting };
  }
  const open = run.items.filter(item => {
    if (!item.include || run.outcomes?.[item.sceneId]) return false;
    const scene = byId.get(item.sceneId);
    if (!scene) return false;
    return (
      !(run.skipKept && sceneKeptForRun(scene, [...byId.values()])) ||
      keptTakeNeedsClip(run, scene, [...byId.values()]) ||
      keptClipLeftAsYours(run, scene)
    );
  }).length;
  return { done, total: done + Math.min(open, Math.max(0, run.maxTakes - runTakesTaken(run))) };
}

/** A Scene's outcome recorded (and the take in flight cleared), with its log line. */
export function withRunOutcome(
  run: SceneRun,
  sceneId: string,
  outcome: SceneRunOutcome,
  detail: string,
  now = Date.now()
): SceneRun {
  const { current: _current, ...rest } = run;
  return withRunLog(
    {
      ...rest,
      outcomes: { ...(run.outcomes ?? {}), [sceneId]: outcome },
      position: Object.keys({ ...(run.outcomes ?? {}), [sceneId]: outcome }).length,
    },
    {
      at: now,
      sceneId,
      event: outcome === 'landed' ? 'landed' : outcome === 'failed' ? 'failed' : 'skipped',
      detail,
    }
  );
}

/**
 * A run's take is done with when it is finished on the card and its checks after landing (Face
 * finish, then face match and marks) have run — not merely landed (M6 D8: the run moved on at
 * once and a run's takes got none of them). A take not on the card (waited for through the
 * Gallery after a reload) has nothing here to wait for; a pose redo it set off is waited for in
 * its place.
 */
export function runTakeSettled(input: {
  still: { promptId?: string; status?: string } | undefined;
  promptId: string;
  /** Rendering, or at the adult check (the Scene page's own busy state). */
  inFlight: boolean;
  checksPending: (still: { promptId?: string; status?: string }) => boolean;
  /** The take on the card is the pose redo this take's checks set off (it stands in for it). */
  isRedo?: (still: { promptId?: string }) => boolean;
  /**
   * Auto-review has yet to look at the still on the card, or is looking at it — this take or a
   * reroll the review set off. Without it a run moved on mid-review, the next Scene's take replaced
   * the still, and every other take went unreviewed (M7 T5, D24).
   */
  reviewPending?: (still: { promptId?: string; status?: string }) => boolean;
}): boolean {
  const { still } = input;
  if (input.inFlight) return false;
  if (!still) return true;
  if (input.reviewPending?.(still)) return false;
  // Its redo is waited for like the take itself: landed, and checked (the run said done while
  // the last Scene's redo still rendered, and its checks were lost with the page).
  const own = still.promptId === input.promptId || input.isRedo?.(still) === true;
  if (!own) return true;
  return still.status === 'completed' && !input.checksPending(still);
}

/**
 * A handed-off run settled from the Gallery: each take that finished is landed (or failed, its
 * message as the reason; one you cancelled is skipped); once none is left it is done. Takes still
 * queued or rendering — or not in this browser's Gallery yet — wait.
 */
export function settleHandedRun(
  run: SceneRun,
  gallery: ReadonlyArray<{ promptId?: string; status?: string; statusMessage?: string | null }>,
  sceneName: (sceneId: string) => string,
  now = Date.now()
): SceneRun {
  let next = run;
  for (const [sceneId, promptId] of runTakesHanded(run)) {
    const entry = gallery.find(item => item.promptId?.trim() === promptId);
    if (entry?.status === 'completed') {
      next = withRunOutcome(next, sceneId, 'landed', `${sceneName(sceneId)}: a take landed`, now);
    } else if (entry?.status === 'error') {
      const why = entry.statusMessage?.trim() || 'error';
      const cancelled = why.toLowerCase() === 'cancelled';
      next = withRunOutcome(
        next,
        sceneId,
        cancelled ? 'skipped' : 'failed',
        `${sceneName(sceneId)}: ${why}`,
        now
      );
    }
  }
  // withRunOutcome clears the take in flight: a paused hand-off keeps its own.
  if (next !== run && run.current) next = { ...next, current: run.current };
  if (next.state === 'handed' && runTakesHanded(next).length === 0) {
    next = withRunLog(
      { ...next, state: 'done' },
      { at: now, event: 'done', detail: 'every take handed to ComfyUI has finished' }
    );
  }
  return next;
}

/** A run found "running" with nothing running it (the page was closed or reloaded): paused. */
export function pausedAfterReload(run: SceneRun, now = Date.now()): SceneRun {
  if (run.state !== 'running') return run;
  return withRunLog(
    {
      ...run,
      state: 'paused',
      stopReason: run.resumeOnReload
        ? 'The page was closed or reloaded — going on by itself in a moment.'
        : 'The page was closed or reloaded — resume to go on.',
    },
    { at: now, event: 'paused', detail: 'page closed or reloaded' }
  );
}

/**
 * A run whose loop failed: paused, with what went wrong — never left "running" with nothing
 * running it (2026-11-06: an episode sat at "Running · 0 done" after the loop threw). Resume
 * goes on from the Scene it was on.
 */
export function pausedAfterError(run: SceneRun, message: string, now = Date.now()): SceneRun {
  if (run.state !== 'running') return run;
  const why = message.replace(/\s+/g, ' ').trim().slice(0, 160) || 'an unexpected error';
  return withRunLog(
    { ...run, state: 'paused', stopReason: `Stopped by an error: ${why} — resume to go on.` },
    { at: now, event: 'paused', detail: `error: ${why}` }
  );
}

/** A Scene whose take wasn't queued this many times is failed; before that Resume tries it again. */
export const RUN_NOT_QUEUED_TRIES = 3;

/**
 * A run whose Scene's take wasn't queued: paused, saying why — the page's error (or note) at the
 * time, which is gone after a reload, so it is kept in the run (2026-11-10: "see the note on the
 * card" pointed at a note that a reload had cleared). No reason: no take appeared in time.
 * Nothing rendered, so the Scene stays open and Resume tries it again (2026-11-12, s11: the first
 * shot timed out while ComfyUI was busy, was marked failed, and the run ended "done" without it);
 * the RUN_NOT_QUEUED_TRIES-th time in a row it is failed, so a run resumed by itself never loops.
 */
export function pausedNotQueued(
  run: SceneRun,
  sceneId: string,
  sceneName: string,
  reason: string | null | undefined,
  now = Date.now()
): SceneRun {
  const why =
    (reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 140) ||
    'no take appeared on the card within 5 minutes';
  const name = sceneName.replace(/\s+/g, ' ').trim().slice(0, 50) || 'The Shot';
  const tries = notQueuedTries(run, sceneId) + 1;
  const { current: _current, ...rest } = run;
  const failed = tries >= RUN_NOT_QUEUED_TRIES;
  return withRunLog(
    {
      ...(failed
        ? withRunOutcome(run, sceneId, 'failed', `its take wasn’t queued: ${why}`, now)
        : rest),
      state: 'paused',
      stopReason:
        `${name}’s take wasn’t queued: ${why}${failed ? '' : ' — resume to try it again'}`.slice(
          0,
          200
        ),
    },
    { at: now, sceneId, event: 'paused', detail: `a take was not queued: ${why}` }
  );
}

/** A Scene's takes not queued in a row: its "not queued" pauses since it last landed or was queued. */
function notQueuedTries(run: SceneRun, sceneId: string): number {
  let tries = 0;
  for (let i = run.log.length - 1; i >= 0; i--) {
    const entry = run.log[i];
    if (entry.sceneId !== sceneId) continue;
    if (entry.event === 'paused' && entry.detail?.startsWith('a take was not queued')) tries++;
    else if (entry.event === 'queued' || entry.event === 'landed' || entry.event === 'failed')
      break;
  }
  return tries;
}

export type FlaggedShot = {
  sceneId: string;
  name: string;
  why: string;
  /** The kept take's picture (its framed cut when it has one). */
  thumb?: string;
  /** No take landed: the run failed it (listed so a missing shot is never missed). */
  failed?: boolean;
};

/**
 * A run's takes to check, grouped by script scene ("1B KITCHEN · Dialogue" → "1 KITCHEN"), in the
 * run's order — for the review list (2026-11-11: the names and reasons alone hid what the
 * pictures showed at once). Scenes no longer there are listed under their id.
 */
export function flaggedByScene(
  run: Pick<SceneRun, 'items' | 'flagged'> & Partial<Pick<SceneRun, 'outcomes' | 'log'>>,
  scenes: readonly Pick<SavedScene, 'id' | 'name' | 'takes' | 'keptTakeId'>[]
): Array<{ group: string; shots: FlaggedShot[] }> {
  // A failed shot is listed too, first among its scene's (2026-11-12: s11's first shot failed and
  // the review list, flagged takes only, never said so), with why from the run's log.
  const failedIds = new Set(
    Object.entries(run.outcomes ?? {})
      .filter(([, outcome]) => outcome === 'failed')
      .map(([sceneId]) => sceneId)
  );
  const failedWhy = (sceneId: string) =>
    [...(run.log ?? [])]
      .reverse()
      .find(entry => entry.sceneId === sceneId && entry.event === 'failed')
      ?.detail?.trim() || 'no take landed';
  const flagged: Record<string, string> = {
    ...(run.flagged ?? {}),
    ...Object.fromEntries([...failedIds].map(id => [id, `Failed — ${failedWhy(id)}`])),
  };
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  const order = [
    ...run.items.map(item => item.sceneId).filter(id => id in flagged),
    ...Object.keys(flagged).filter(id => !run.items.some(item => item.sceneId === id)),
  ];
  const groups: Array<{ group: string; shots: FlaggedShot[] }> = [];
  for (const sceneId of order) {
    const scene = byId.get(sceneId);
    const name = scene?.name ?? sceneId;
    const match = /^(\d+)[A-Z]{0,2}\s+(.+?)\s+·/.exec(name);
    const group = match ? `${match[1]} ${match[2]}` : 'Other shots';
    const kept = scene?.takes.find(take => take.id === scene.keptTakeId);
    const thumb = kept?.framedUrl || kept?.imageUrl;
    const failed = failedIds.has(sceneId);
    const shot: FlaggedShot = {
      sceneId,
      name,
      why: flagged[sceneId]!,
      ...(thumb && !failed ? { thumb } : {}),
      ...(failed ? { failed: true } : {}),
    };
    const last = groups.find(entry => entry.group === group);
    if (last) last.shots.push(shot);
    else groups.push({ group, shots: [shot] });
  }
  return groups;
}

/** The run's kept takes with no clip yet (what Animate the kept takes would animate). */
export function keptTakesWithoutClip(run: SceneRun, scenes: readonly SavedScene[]): number {
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  return run.items.filter(item => {
    const scene = byId.get(item.sceneId);
    return Boolean(scene && !scene.slot.placeOnly && keptClipNeeded(scene, scenes));
  }).length;
}

/**
 * The run's shots with a take to choose from and none kept, in run order: a run that never keeps
 * ("you choose") ends with these (V5 walkthrough, 2026-12-16: the finished run had no way on to
 * them). A shot left out of the run, gone, or with only rejected takes isn't one.
 */
export function runShotsToChoose(run: SceneRun, scenes: readonly SavedScene[]): string[] {
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  return run.items
    .filter(item => {
      const scene = byId.get(item.sceneId);
      return Boolean(
        item.include &&
        scene &&
        !scene.keptTakeId &&
        scene.takes.some(take => take.review !== 'rejected')
      );
    })
    .map(item => item.sceneId);
}

/**
 * A finished run made again to animate what it kept: every Scene of it, nothing rendered anew
 * (`skipKept`), each kept take animated (nextRunStep's `animate` step) — on the server, as every
 * run (its clips heard and checked there; the page's until 2026-12-03).
 */
export function animateKeptRun(run: SceneRun, now = Date.now()): SceneRun {
  const {
    tier: _tier,
    finalEngine: _finalEngine,
    animatePreviews: _previews,
    outcomes: _outcomes,
    attempts: _attempts,
    flagged: _flagged,
    current: _current,
    ahead: _ahead,
    handOff: _handOff,
    stopReason: _stopReason,
    startedAt: _startedAt,
    ...rest
  } = run;
  return withRunLog(
    {
      ...rest,
      state: 'prepared',
      position: 0,
      onServer: true,
      skipKept: true,
      items: run.items.map(item => ({ ...item, include: true })),
      auto: { ...(run.auto ?? { redo: 0 }), keep: true, animate: true, redo: run.auto?.redo ?? 0 },
      maxTakes: Math.max(run.maxTakes, run.items.length),
      maxMinutes: Math.max(run.maxMinutes, 24 * 60),
      updatedAt: now,
    },
    { at: now, event: 'prepared', detail: 'to animate the kept takes' }
  );
}

/**
 * A short's chosen kept takes animated after its animatic was watched (Short's Animate the ticked
 * moments): a run over just those Scenes that renders no stills — each kept take with no clip
 * gets its clip, heard and checked — on the server, then the short is cut again with its clips.
 */
export function animateChosenRun(
  run: SceneRun,
  sceneIds: readonly string[],
  now = Date.now()
): SceneRun {
  const chosen = new Set(sceneIds);
  const base = animateKeptRun(run, now);
  // Picked one by one: every chosen take is animated, line or not.
  const { animateOnly: _only, ...auto } = base.auto ?? { redo: 0 };
  return withRunLog(
    {
      ...base,
      items: run.items
        .filter(item => chosen.has(item.sceneId))
        .map(item => ({ ...item, include: true })),
      auto: {
        ...auto,
        keep: true,
        animate: true,
        redo: base.auto?.redo ?? 0,
        cutWhenDone: true,
      },
      onServer: true,
      resumeOnReload: true,
    },
    {
      at: now,
      event: 'prepared',
      detail: `${chosen.size} kept take${chosen.size === 1 ? '' : 's'} to animate`,
    }
  );
}
