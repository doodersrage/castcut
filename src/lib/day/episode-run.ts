/**
 * An episode run's choices (Part 19 G1): which of a Scene's takes to keep, from what the page's
 * checks recorded on each take's Gallery entry (pose, face, outfit, place, gesture, marks, a clip
 * that cuts away or has no sound). A take with no miss passes; among passing takes the fewest
 * advisories that count (not pose or action while POSE_MISS_MAY_ACT is off), then the best face
 * score, win, then the newest. When none passes the least-bad is the one kept if the run
 * runs out of redos — noted on the take and listed for review. Pure.
 */

import type { GalleryPlayChecks } from '../gallery/comfyui-gallery-entry';
import {
  normalizeTakeUnchecked,
  takeUncheckedPhrases,
  uncheckedCheckPhrase,
  checksOffByChoice,
} from '../gallery/play-checks';

export { checksOffByChoice } from '../gallery/play-checks';
import {
  newFallbackTally,
  type LlmFallbackReason,
  type LlmFallbackTally,
} from '../llm/fallback-tally';
import { POSE_MISS_MAY_ACT } from '../pose/score';
import type { TakesHeld } from './keep-held';
import type { SavedScene, SceneTake } from './scenes';
import {
  madeBeforeText,
  sceneShotGroups,
  staleParts,
  type MasterLookupScene,
  type StalePart,
} from './take-made-from';

/**
 * What a take's advisory checks found: said on the kept take and listed for a look, but never a
 * reason to render it again. The pose check (and the gesture question folded into it) was right
 * on 18 of 40 reviewed findings (T5, 44%), under FINISHING_PLAN Phase 4's 70% bar for a check
 * that rerolls (2026-11-14).
 */
export function takeCheckAdvisories(checks: GalleryPlayChecks | undefined): string[] {
  if (!checks) return [];
  const notes: string[] = [];
  if (checks.poseMiss) notes.push('the pose may have missed');
  if (checks.gestureMiss?.trim())
    notes.push(`the action may be off (${checks.gestureMiss.trim()})`);
  // The same-room check (still/room.ts): 12 of 16 findings right, one reviewer — advisory.
  if (checks.roomMiss?.trim()) notes.push(`maybe not the scene's room (${checks.roomMiss.trim()})`);
  // The adult gate's anatomy question, on the anatomy redo too (adult/anatomy-check.ts).
  if (checks.anatomyMiss) notes.push('the anatomy may be wrong');
  // Something the shots before it carry over isn't on this shot (story-carry.ts; Cut flags it too).
  if (checks.stateDropped?.trim())
    notes.push(`carried over and not on this shot: ${checks.stateDropped.trim()}`);
  // Her on the other side of the frame from the scene's other shots (screen-sides.ts): a note.
  if (checks.crossesLine)
    notes.push('crosses the line (she is on the other side from the scene’s other shots)');
  return notes;
}

/**
 * What a take's checks found wrong, in words (empty: nothing, or not checked) — the misses a run
 * tries again for. The advisory ones are {@link takeCheckAdvisories}.
 */
export function takeCheckMisses(checks: GalleryPlayChecks | undefined): string[] {
  if (!checks) return [];
  const misses: string[] = [];
  if (checks.faceMiss) misses.push('the face doesn’t match');
  if (checks.outfitMiss?.trim()) misses.push(`the outfit (${checks.outfitMiss.trim()})`);
  if (checks.placeMiss?.trim()) misses.push(`the place (${checks.placeMiss.trim()})`);
  if (checks.marksMissing?.trim()) misses.push(`marks missing (${checks.marksMissing.trim()})`);
  if (typeof checks.clipCutAt === 'number') misses.push('the clip cuts away');
  if (checks.clipSilent) misses.push('the clip has no sound');
  if (checks.keyframeMiss?.trim()) misses.push(checks.keyframeMiss.trim());
  if (checks.realismMiss?.trim()) misses.push(`it ${checks.realismMiss.trim()}`);
  return misses;
}

/**
 * What a take's checks couldn't look at, in words — "the room not checked (the LLM was busy with
 * other requests)" (play-checks.ts). Not a miss and never redone for, but not a pass either:
 * keep-best ranks a checked twin above it, and a run lists it to check.
 */
export function takeUnchecked(checks: GalleryPlayChecks | undefined): string[] {
  return takeUncheckedPhrases(checks);
}

/** The checks a take can have run, by what they leave on it. */
const CHECK_KINDS: { kind: string; ran: (checks: GalleryPlayChecks) => boolean }[] = [
  {
    kind: 'the outfit',
    ran: checks => checks.outfitChecked === true || Boolean(checks.outfitMiss?.trim()),
  },
  { kind: 'the face', ran: checks => typeof checks.face === 'number' },
];

/**
 * What a take wasn't checked for that another take of the same Scene was: a take whose checks
 * never ran is not a take that passed them. On 2026-11-11 a take redone at once for looking
 * computer-made never had its outfit looked at, and the run kept it — topless — over its twin,
 * whose outfit check said "naked". Pure.
 */
export function takeChecksSkipped(
  checks: GalleryPlayChecks | undefined,
  siblings: (GalleryPlayChecks | undefined)[]
): string[] {
  return CHECK_KINDS.filter(
    ({ ran }) => !(checks && ran(checks)) && siblings.some(other => other && ran(other))
  ).map(({ kind }) => `${kind} not checked`);
}

/**
 * The outfit check found her undressed — naked, topless, in underwear — where the shot dressed
 * her. Worse than any other miss: a live Short kept two topless takes over clothed twins whose
 * face missed, a miss each (2026-11-11). An outfit that is only the wrong colour is not this.
 */
const BARE_RE =
  /\b(?:naked|nude|topless|bare[- ](?:chest(?:ed)?|breasts?|torso|skin)|breasts?|nipples?|underwear|lingerie|bra|panties|no (?:top|shirt|clothes|clothing))\b/i;

export function takeIsBare(checks: GalleryPlayChecks | undefined): boolean {
  return BARE_RE.test(checks?.outfitMiss ?? '');
}

/** Unchecked on a kept take that passed here but that the server still holds (keep-held.ts). */
export const SERVER_CHECK_NOT_FINISHED = 'the server’s adult check isn’t finished';

export type EpisodeTakePick = {
  take: SceneTake;
  misses: string[];
  /** Advisory findings on it (takeCheckAdvisories): listed for a look, never redone for. */
  advisories: string[];
  /**
   * The checks that couldn't run on it (takeUnchecked): said on the take and listed to check;
   * never redone for.
   */
  unchecked: string[];
  /** Checks recorded on it, and none of them left unchecked. */
  checked: boolean;
  /** Its outfit check found her undressed (takeIsBare). */
  bare?: boolean;
  /**
   * The groups of the shot changed since it was made (stale takes, take-made-from.ts): set only
   * when every take left was made before the shot changed. Unknown (no record) is not stale.
   */
  stale?: StalePart[];
};

/**
 * The take to keep: never a rejected one; a take made from the shot as it is now (or not known to
 * be otherwise — a take made before the record was kept) before one made before the shot changed
 * (stale takes, take-made-from.ts); then a take its outfit check passed, then one never looked
 * at, then an undressed one (takeIsBare); then fewest misses, then fewest checks left unchecked
 * (a take that passed beats one that couldn't be checked), then fewest advisories, then the
 * higher face score, then the newest. Pose and action advisories, and the pose score, count only
 * with `missesMayAct`; they are said on the take either way. `held` is what the adult check's list
 * says of each take now (keep-held.ts): one it withholds, one that waits with no yes and one it
 * can't tell are never picked; one that passed here and waits for the server counts one check more
 * as left unchecked. Null when the Scene has no take to keep.
 */
export function bestSceneTake(
  scene: Pick<SavedScene, 'takes'> & Partial<Parameters<typeof sceneShotGroups>[0]>,
  checksOf: (promptId: string) => GalleryPlayChecks | undefined,
  held: TakesHeld,
  missesMayAct = POSE_MISS_MAY_ACT,
  /** The Cast's Scenes: a shot cut from a master whose master take changed is stale too. */
  scenes?: readonly MasterLookupScene[]
): EpisodeTakePick | null {
  // A preview (run-tier.ts) is the animatic's draft, never the Scene's kept take.
  const takes: SceneTake[] = [];
  const waits = new Set<SceneTake>();
  for (const take of scene.takes) {
    if (take.review === 'rejected' || take.tier === 'preview') continue;
    const now = held(take);
    if (now !== 'clear' && now !== 'passed-waits') continue;
    if (now === 'passed-waits') waits.add(take);
    takes.push(take);
  }
  const allChecks = takes.map(take => checksOf(take.promptId ?? take.id));
  // Its shot now, read once (no shot given: nothing is stale).
  const shotNow = scene.slot
    ? sceneShotGroups(scene as Parameters<typeof sceneShotGroups>[0])
    : undefined;
  const ranked = takes
    .map((take, order) => {
      const checks = allChecks[order];
      const unchecked = [
        ...takeUnchecked(checks),
        ...(waits.has(take) ? [SERVER_CHECK_NOT_FINISHED] : []),
      ];
      return {
        take,
        misses: [...takeCheckMisses(checks), ...takeChecksSkipped(checks, allChecks)],
        advisories: takeCheckAdvisories(checks),
        counted: takeCheckAdvisories(
          missesMayAct || !checks
            ? checks
            : { ...checks, poseMiss: undefined, gestureMiss: undefined }
        ).length,
        unchecked,
        checked: Boolean(checks) && unchecked.length === 0,
        bare: takeIsBare(checks),
        // Dressed, then not looked at, then undressed.
        dress: takeIsBare(checks) ? 2 : checks && CHECK_KINDS[0]!.ran(checks) ? 0 : 1,
        score: (checks?.face ?? 0) + (missesMayAct ? (checks?.pose ?? 0) : 0),
        stale: shotNow
          ? staleParts(take, scene as Parameters<typeof sceneShotGroups>[0], shotNow, scenes)
          : [],
        order,
      };
    })
    .sort(
      (a, b) =>
        // Made from the shot as it is (or unknown), then made before it changed.
        Number(a.stale.length > 0) - Number(b.stale.length > 0) ||
        a.dress - b.dress ||
        a.misses.length - b.misses.length ||
        a.unchecked.length - b.unchecked.length ||
        a.counted - b.counted ||
        b.score - a.score ||
        b.take.at - a.take.at ||
        b.order - a.order
    );
  const best = ranked[0];
  return best
    ? {
        take: best.take,
        misses: best.misses,
        advisories: best.advisories,
        unchecked: best.unchecked,
        checked: best.checked,
        ...(best.bare ? { bare: true } : {}),
        ...(best.stale.length ? { stale: best.stale } : {}),
      }
    : null;
}

/**
 * What a run says to check on the take it kept, past its misses and advisories: the checks that
 * couldn't run on it (takeUnchecked's phrases, as they are), "not checked" when nothing was
 * recorded on it at all (with why when the page's checks were paused), and a pose that couldn't
 * be judged. Nothing for the empty place (nobody to check). A check left undone because the LLM
 * is switched off by choice is not listed: the run says that once (checksOffLine), not on every
 * take. Nor is the server's own adult check still running: it is, once, if it still is as the run
 * ends (keep-held.ts). The page's run and the server's.
 */
export function keptTakeToCheck(
  pick: Pick<EpisodeTakePick, 'checked' | 'unchecked'>,
  checks: GalleryPlayChecks | undefined,
  options: { placeOnly?: boolean; checksPaused?: string | null } = {}
): string[] {
  if (options.placeOnly) return [];
  const unchecked = pick.unchecked.filter(phrase => phrase !== SERVER_CHECK_NOT_FINISHED);
  const onlyWaits = unchecked.length < pick.unchecked.length && Boolean(checks);
  if (!pick.checked && !unchecked.length && !onlyWaits) {
    return [
      `not checked${options.checksPaused ? ` (checks paused: ${options.checksPaused})` : ''}`,
    ];
  }
  const offByChoice = new Set(
    (normalizeTakeUnchecked(checks?.unchecked) ?? [])
      .filter(entry => checksOffByChoice(entry.reason))
      .map(uncheckedCheckPhrase)
  );
  return [
    ...unchecked.filter(phrase => !offByChoice.has(phrase)),
    ...(checks?.poseUnjudged ? [`pose not judged (${checks.poseUnjudged})`] : []),
  ];
}

/** What a run says once of the takes it kept with the checks off: '' when none. */
export function checksOffLine(takes: number | undefined): string {
  const count = typeof takes === 'number' && Number.isFinite(takes) ? Math.round(takes) : 0;
  if (count <= 0) return '';
  return `Checks are off: ${count} ${count === 1 ? 'take' : 'takes'} unchecked (the LLM is switched off in Settings).`;
}

/**
 * One kept take counted in a run's two tallies: the checks that failed (checkTally, its takes
 * listed to check) and the takes left unchecked because the LLM is off by choice (checksOff,
 * said once). `counted` as for countKeptTakeChecks.
 */
export function countKeptTake(
  tallies: { checkTally?: LlmFallbackTally; checksOff?: number },
  reasons: readonly LlmFallbackReason[],
  counted?: readonly LlmFallbackReason[]
): { checkTally: LlmFallbackTally; checksOff?: number } {
  const failed = (list: readonly LlmFallbackReason[]) =>
    list.filter(reason => !checksOffByChoice(reason));
  const checkTally = countKeptTakeChecks(
    tallies.checkTally,
    failed(reasons),
    counted ? failed(counted) : undefined
  );
  const offNow = reasons.some(checksOffByChoice) && !(counted ?? []).some(checksOffByChoice);
  const checksOff = (tallies.checksOff ?? 0) + (offNow ? 1 : 0);
  return { checkTally, ...(checksOff ? { checksOff } : {}) };
}

/** Why a take's checks couldn't run (each reason once). */
export function takeUncheckedReasons(checks: GalleryPlayChecks | undefined): LlmFallbackReason[] {
  return [...new Set((normalizeTakeUnchecked(checks?.unchecked) ?? []).map(entry => entry.reason))];
}

/** A run's tally of the takes it kept unchecked (What it did; fallback-tally.ts). */
export function newTakeCheckTally(): LlmFallbackTally {
  return newFallbackTally('Take checks', 'kept unchecked, to check', 'take');
}

/**
 * One kept take counted: of one more, kept unchecked when it has reasons. `counted` (what it was
 * counted with already) for a check that couldn't run after it was kept (its clip's drift): the
 * take isn't counted again, only turned unchecked, and only its new reasons are added.
 */
export function countKeptTakeChecks(
  tally: LlmFallbackTally | undefined,
  reasons: readonly LlmFallbackReason[],
  counted?: readonly LlmFallbackReason[]
): LlmFallbackTally {
  const base = tally ?? newTakeCheckTally();
  const fresh = [...new Set(reasons)].filter(reason => !counted?.includes(reason));
  const turned = fresh.length > 0 && (!counted || counted.length === 0);
  const of = counted ? base.of : base.of + 1;
  const fellBack = base.fellBack + (turned ? 1 : 0);
  const next = { ...base.reasons };
  for (const reason of fresh) next[reason] = (next[reason] ?? 0) + 1;
  // A take kept outside keep-best (cut from its wide) is in no count: never more unchecked than of.
  return { ...base, of: Math.max(of, fellBack), fellBack, reasons: next };
}

/**
 * Redos a Scene may have: the run's, and one more while its best take is still undressed — a
 * bare still is kept only when trying again did not dress her. A run set to no redos renders
 * none; never past EPISODE_REDO_MAX.
 */
export function episodeRedosFor(redo: number, pick: Pick<EpisodeTakePick, 'bare'> | null): number {
  return pick?.bare && redo > 0 ? Math.min(EPISODE_REDO_MAX, redo + 1) : redo;
}

/**
 * Why an episode run renders the Scene again after a take, or null to keep its best: the best take
 * fails its checks (no take to keep), within `redo` tries — or every take left was made before the
 * shot changed (stale takes, the user's rule 2026-12-07: "rank such a take below matching ones"),
 * rendered again at least once however few redos are asked. The take limit is the caller's.
 */
export function episodeRedoWhy(
  pick: EpisodeTakePick | null,
  redo: number,
  tries: number
): string | null {
  const failing = !pick || pick.misses.length > 0;
  const stale = Boolean(pick?.stale?.length);
  if (!failing && !stale) return null;
  const cap = stale ? Math.max(1, episodeRedosFor(redo, pick)) : episodeRedosFor(redo, pick);
  if (tries > cap) return null;
  if (!pick) return 'no take to keep';
  return [...pick.misses, madeBeforeText(pick.stale)].filter(Boolean).join(', ');
}

/**
 * What an episode run says on the take it kept, or null when it passed: its misses, advisories and
 * checks left undone ("Kept by the run — check it: …"), and when every take was made before the
 * shot changed and none could be rendered again, that ("Kept by the run — made before the beat
 * changed"). `why` goes to the run's flagged list.
 */
export function episodeKeptNote(
  pick: EpisodeTakePick,
  unchecked: readonly string[]
): { why: string; note: string } | null {
  const checks = [...pick.misses, ...pick.advisories, ...unchecked].filter(Boolean);
  const stale = madeBeforeText(pick.stale);
  if (!checks.length && !stale) return null;
  const why = [...checks, stale].filter(Boolean).join(', ');
  return {
    why,
    note: checks.length ? `Kept by the run — check it: ${why}` : `Kept by the run — ${stale}`,
  };
}

/** What an episode run does after each take, and how often it tries again. */
export type EpisodeRunAuto = {
  /** Keep the best take by its checks (else the run only renders, as before). */
  keep: boolean;
  /** Takes tried again when the best fails its checks (0–3). */
  redo: number;
  /** Animate the kept take (the page's own Animate) before the next Scene. */
  animate: boolean;
  /**
   * Which kept takes are animated: every one (unset), or only shots with a line — talking clips
   * where someone speaks, held stills between (a night's worth, while a whole episode's clips
   * take longer).
   */
  animateOnly?: 'lines';
  /** When the run is done, cut the film (episode autopilot: the Scene page opens Cut). */
  cutWhenDone?: boolean;
  /**
   * One room a scene (2026-11-11): the first shot of a script scene with no room photo renders
   * the empty room (location/picture.ts), and every shot of that scene is set in it — the kitchen
   * was ten kitchens. It takes the pose map's place (the pose stays in words), so it is asked for.
   */
  oneRoom?: boolean;
};

export const EPISODE_REDO_MAX = 3;

export function normalizeEpisodeRunAuto(raw: unknown): EpisodeRunAuto | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Partial<EpisodeRunAuto>;
  const redo =
    typeof value.redo === 'number' && Number.isFinite(value.redo)
      ? Math.min(EPISODE_REDO_MAX, Math.max(0, Math.round(value.redo)))
      : 1;
  const keep = value.keep === true;
  // Animating follows keeping: there is no kept take to move otherwise.
  const animate = keep && value.animate === true;
  return {
    keep,
    redo,
    animate,
    ...(animate && value.animateOnly === 'lines' ? { animateOnly: 'lines' } : {}),
    ...(keep && value.cutWhenDone === true ? { cutWhenDone: true } : {}),
    ...(keep && value.oneRoom === true ? { oneRoom: true } : {}),
  };
}

/** Whether a kept take is animated: every one, or only a shot with a line said in it. */
export function episodeAnimates(
  auto: Pick<EpisodeRunAuto, 'animate' | 'animateOnly'>,
  slot: { line?: string; sceneHints?: string }
): boolean {
  if (!auto.animate) return false;
  if (auto.animateOnly !== 'lines') return true;
  return Boolean(slot.line?.trim()) || /\bsays: [“"]/.test(slot.sceneHints ?? '');
}
