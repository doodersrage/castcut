/**
 * Unchecked takes, part 3 (2026-12-06): once a server run is over, the checks that couldn't run
 * on its takes (the LLM busy, timed out — play-checks.ts) are run again while the LLM is free, as
 * Gallery tags wait for a run to end, and each take is cleared or flagged.
 *
 * - When: only while no server run renders and the LLM isn't busy (backpressure.ts); otherwise
 *   it waits and asks again a minute later. It looks again between takes: a run started meanwhile
 *   goes first, and the re-check goes back to waiting. A restart picks it up from what is saved
 *   (ServerRunState.recheck), as it picks up runs (resumeServerRuns).
 * - What: the room (askSameRoom against the scene's room reference), her marks (read only — no
 *   repair edit is queued on a kept take after the run), Auto-review with the pose and realism
 *   (reviewServerTake on the take's stored report — a redo verdict is a flag, never a redo), the
 *   realism alone (checkStillRealismAndPlace), a kept clip's drift (clipDrift). A Make longer
 *   keyframe and the shoes aren't run again: neither leaves a take unchecked on a server run (the
 *   page's Make longer records its keyframes; the dress plate checks its shoes again on its next
 *   use).
 * - Then: the take's checks merged (a check that ran clears its "not checked"), exactly its
 *   phrases taken off the run's To check (uncheckedCheckPhrase wrote them), what it found added;
 *   the kept take is never swapped. Each take's result is saved and sent to the page (its
 *   Gallery) before the next; one line in What it did at the end.
 * - LLM switched off, or no vision model: nothing can look — those checks wait (kept for the
 *   next start) and the run says so.
 */
import { normalizeRunBundle } from './run-bundle';
import { readRunBundle } from '@/lib/sqlite/scene-run-bundles';
import { appendRunPatch, readRunState, writeRunState } from '@/lib/sqlite/scene-run-patches';
import { writeSceneRun } from '@/lib/sqlite/scene-runs';
import { serverPictureIo } from '@/lib/media/picture-io-server';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { askSameRoom } from '@/lib/still/room-server';
import { clipDrift } from '@/lib/clip/drift-server';
import { hearClip } from '@/lib/clip/hear-server';
import { isLlmBusy } from '@/lib/llm/backpressure';
import {
  parseLlmRequestOptions,
  resolveRequestLlmEnabled,
  sharedLlmRequestBody,
} from '@/lib/llm/request-options';
import { resolveVisionModel } from '@/lib/vision/model-auto';
import { llmFailureReason, type LlmFallbackReason } from '@/lib/llm/fallback-tally';
import { checkStillRealismAndPlace } from '@/lib/pose/gesture-vision-client';
import type { GalleryPlayChecks } from '@/lib/gallery/comfyui-gallery-entry';
import {
  TAKE_CHECK_LABEL,
  checkNotRun,
  uncheckedCheckPhrase,
  uncheckedEntry,
  withPlayChecks,
  type CheckNotRun,
  type TakeCheckKind,
  type TakeUncheckedCheck,
} from '@/lib/gallery/play-checks';
import { slotRerollsUsed } from '@/lib/play/slot-quality';
import { readServerMarks } from './run-checks-server';
import { reviewServerTake, serverReviewChecks, type ServerTakeReview } from './run-review-server';
import { roomReferenceFor } from './room-reference';
import type { RunPatch, ServerRunState } from './run-loop-server';
import type { ServerTakeReport } from './run-take-server';
import {
  RECHECKABLE_KINDS,
  RECHECK_BUSY_TRIES,
  keptJobsOf,
  keptTakeCheckedOff,
  normalizeRunRecheckQueue,
  queueRunRecheck,
  recheckDoneNote,
  recheckFoundWords,
  recheckQueueSize,
  recheckRecord,
  recheckedFlag,
  reportFromRecheck,
  uncheckedOfKinds,
  type RecheckEntry,
  type RunRecheckQueue,
} from './run-recheck';
import { withRunLog, type SceneRun, type SceneRunRecheck } from './scene-run';

/** How long the re-check waits before asking again whether the LLM is free. */
export const RECHECK_RETRY_MS = 60_000;

type Verdict<T> = T | CheckNotRun | null;

/** The checks run again, each the server's own function behind the run's check. */
export type RecheckChecks = {
  room: (input: {
    imageUrl: string;
    referenceUrl: string;
  }) => Promise<Verdict<{ same: boolean; note?: string }>>;
  marks: (input: {
    imageUrl: string;
    report: ServerTakeReport;
  }) => Promise<Verdict<{ marksMissing: string }>>;
  /** Auto-review as the run asked it (pose, face, realism, place, the vision review). */
  review: (input: {
    imageUrl: string;
    sceneId: string;
    report: ServerTakeReport;
    state: ServerRunState;
  }) => Promise<ServerTakeReview | null>;
  realism: (input: { imageUrl: string }) => Promise<{
    realism: { rating: number; computerMade: boolean } | null;
    unchecked?: { realism?: LlmFallbackReason };
  }>;
  drift: (input: { clipUrl: string }) => Promise<Verdict<{ drifted: boolean; reasons: string[] }>>;
  /**
   * A clip heard (Whisper on ComfyUI, clip/hear-server.ts): does it say its line, or nothing when
   * it has none. Null when it couldn't be heard (no Whisper node, the clip unreadable).
   */
  hear?: (input: { clipUrl: string; line: string }) => Promise<RecheckHearing | null>;
};

/** What a clip's hearing found ({@link RecheckChecks.hear}; hear-server.ts ClipHearing). */
export type RecheckHearing = {
  wrong: boolean;
  transcript?: string;
  lineEndSec?: number;
  talksAtSec?: number;
};

/**
 * A clip's hearing as its checks (what a run leaves on a clip, animate-kept.ts — here with no
 * retries: it is heard once, as it is). A line said and then said again: where Cut ends it. A
 * line not said as written: what it may say. No line and it talks: Cut plays it quiet (or ends
 * it before). Nothing wrong: the fields say it was heard and is fine.
 */
export function hearingChecks(line: string, hearing: RecheckHearing): Partial<GalleryPlayChecks> {
  const said = hearing.transcript?.replace(/\s+/g, ' ').trim() ?? '';
  if (line.trim()) {
    if (hearing.wrong && typeof hearing.lineEndSec === 'number') {
      return { clipLineEnd: hearing.lineEndSec, clipSpeechMiss: '' };
    }
    return hearing.wrong
      ? { clipSpeechMiss: `may say “${said.slice(0, 80) || '(nothing)'}”` }
      : { clipSpeechMiss: '' };
  }
  if (!hearing.wrong) return { clipTalks: false };
  return {
    clipTalks: true,
    ...(typeof hearing.talksAtSec === 'number' ? { clipTalksAt: hearing.talksAtSec } : {}),
  };
}

export type RunRecheckDeps = {
  /** The run's saved state (as stored: scene-run-patches.ts). */
  readState: () => unknown;
  writeState: (state: unknown) => void;
  /** Sent to the page (its run, its takes' checks) — and the run's record kept. */
  appendPatch: (patch: RunPatch) => void;
  /** A server run renders now: it goes first. */
  isRendering: () => boolean;
  /** The LLM's slots are all taken. */
  llmBusy: () => boolean;
  /** The LLM is switched on (else nothing can look). */
  llmOn: () => boolean;
  /** A vision model is there to look. */
  visionReady: () => Promise<boolean>;
  checks: RecheckChecks;
  comfyUrl?: string;
  now?: () => number;
};

type SavedState = Partial<ServerRunState> & {
  sceneTool?: ServerRunState['sceneTool'];
  recheck?: unknown;
  [key: string]: unknown;
};

const STILL_KINDS: readonly TakeCheckKind[] = ['review', 'pose', 'realism'];

/** The fields each kind of check leaves on a take (what it found is read from these). */
const FIELDS_OF: Record<TakeCheckKind, (keyof GalleryPlayChecks)[]> = {
  room: ['roomMiss'],
  marks: ['marksMissing'],
  realism: ['realismMiss'],
  pose: ['poseMiss', 'gestureMiss'],
  review: ['outfitMiss', 'placeMiss', 'faceMiss'],
  drift: ['clipDrift'],
  keyframe: ['keyframeMiss'],
  shoes: [],
  hearing: ['clipSpeechMiss', 'clipTalks', 'clipLineEnd'],
};

type TakeRecheck = {
  /** What the checks that ran found ('' / false: nothing wrong). */
  fields: Partial<GalleryPlayChecks>;
  answered: Set<TakeCheckKind>;
  /** Couldn't run again, and why. */
  failed: TakeUncheckedCheck[];
};

const notRun = (error: unknown): CheckNotRun => ({ unchecked: llmFailureReason(error) });

/** Run one take's missed checks again: what they found, which ran, which still couldn't. */
export async function recheckTake(input: {
  entry: RecheckEntry;
  pending: readonly TakeUncheckedCheck[];
  state: ServerRunState;
  checks: RecheckChecks;
  now: number;
}): Promise<TakeRecheck> {
  const { entry, state, checks, now } = input;
  const kinds = new Set(input.pending.map(item => item.check));
  const out: TakeRecheck = { fields: {}, answered: new Set(), failed: [] };
  const fail = (kind: TakeCheckKind, reason: LlmFallbackReason, detail?: string) =>
    out.failed.push(uncheckedEntry(kind, reason, detail, now));
  const report = entry.report ? reportFromRecheck(entry.report) : undefined;
  const noReport = 'what it was checked against wasn’t kept';

  if (kinds.has('room')) {
    const reference = roomReferenceFor(state.sceneTool, entry.sceneId)?.trim();
    if (!reference || reference === entry.imageUrl) {
      fail('room', 'other', 'no room of its scene to compare it with');
    } else {
      const verdict = await checks
        .room({ imageUrl: entry.imageUrl, referenceUrl: reference })
        .catch(notRun);
      if (checkNotRun(verdict)) fail('room', verdict.unchecked, verdict.detail);
      else if (!verdict) fail('room', 'unreadable');
      else {
        out.fields.roomMiss = verdict.same ? '' : verdict.note || 'another room';
        out.answered.add('room');
      }
    }
  }

  if (kinds.has('marks')) {
    if (!report) fail('marks', 'other', noReport);
    else {
      const read = await checks.marks({ imageUrl: entry.imageUrl, report }).catch(notRun);
      if (checkNotRun(read)) fail('marks', read.unchecked, read.detail);
      else {
        // Nothing to look for now (her marks don't show in it): nothing missing.
        out.fields.marksMissing = read?.marksMissing ?? '';
        out.answered.add('marks');
      }
    }
  }

  const reviewKinds = STILL_KINDS.filter(kind => kinds.has(kind));
  if (reviewKinds.length && !report) {
    for (const kind of reviewKinds) fail(kind, 'other', noReport);
  } else if (report && (kinds.has('review') || kinds.has('pose'))) {
    // Auto-review again (its pose, realism and place with it): the take's checks, never a redo.
    const reviewed = await checks
      .review({ imageUrl: entry.imageUrl, sceneId: entry.sceneId, report, state })
      .catch(notRun);
    if (checkNotRun(reviewed) || !reviewed) {
      const why = checkNotRun(reviewed) ? reviewed : { unchecked: 'other' as const };
      for (const kind of reviewKinds) fail(kind, why.unchecked, why.detail);
    } else {
      const again = new Map(
        (reviewed.checks.unchecked ?? []).map(item => [item.check, item] as const)
      );
      const { unchecked: _again, ...found } = reviewed.checks;
      Object.assign(out.fields, found);
      if (reviewed.review.realism) {
        out.fields.realismMiss = reviewed.review.realism.computerMade
          ? `looked computer-made (${reviewed.review.realism.rating}/10)`
          : '';
      }
      for (const kind of reviewKinds) {
        const still = again.get(kind);
        if (still) {
          fail(kind, still.reason, still.detail);
          continue;
        }
        if (kind === 'pose' && typeof found.pose !== 'number') {
          fail('pose', 'other', 'the pose couldn’t be read again');
          continue;
        }
        if (kind === 'realism' && !reviewed.review.realism) {
          fail('realism', 'unreadable');
          continue;
        }
        out.answered.add(kind);
      }
    }
  } else if (report && kinds.has('realism')) {
    const looked = await checks.realism({ imageUrl: entry.imageUrl }).catch((error: unknown) => ({
      realism: null,
      unchecked: { realism: llmFailureReason(error) },
    }));
    if (looked.realism) {
      out.fields.realismMiss = looked.realism.computerMade
        ? `looked computer-made (${looked.realism.rating}/10)`
        : '';
      out.answered.add('realism');
    } else {
      fail('realism', looked.unchecked?.realism ?? 'unreadable');
    }
  }

  if (kinds.has('drift')) {
    const clipUrl = entry.clipUrl?.trim();
    if (!clipUrl) fail('drift', 'other', 'the clip is gone');
    else {
      const drift = await checks.drift({ clipUrl }).catch(notRun);
      if (checkNotRun(drift)) fail('drift', drift.unchecked, drift.detail);
      else if (!drift) fail('drift', 'other', 'the clip could not be read');
      else {
        out.fields.clipDrift = drift.drifted ? drift.reasons.join(', ') : '';
        out.answered.add('drift');
      }
    }
  }

  if (kinds.has('hearing')) {
    const clipUrl = entry.clipUrl?.trim();
    if (!clipUrl) fail('hearing', 'other', 'the clip is gone');
    else if (!checks.hear) fail('hearing', 'other', 'it can’t be heard here');
    else {
      const line = entry.line?.trim() ?? '';
      const heard = await checks.hear({ clipUrl, line }).catch(() => null);
      if (!heard) {
        fail(
          'hearing',
          'other',
          'it could not be heard (no Whisper on ComfyUI, or the clip unreadable)'
        );
      } else {
        Object.assign(out.fields, hearingChecks(line, heard));
        out.answered.add('hearing');
      }
    }
  }
  return out;
}

/** What one kind's check found, in To check's words. */
function foundOf(kind: TakeCheckKind, fields: Partial<GalleryPlayChecks>): string[] {
  const picked: Partial<GalleryPlayChecks> = {};
  for (const field of FIELDS_OF[kind]) {
    if (field in fields) (picked as Record<string, unknown>)[field] = fields[field];
  }
  return recheckFoundWords(picked);
}

const kindNames = (kinds: Iterable<TakeCheckKind>) =>
  [...kinds].map(kind => TAKE_CHECK_LABEL[kind].phrase).join(', ');

/** A run whose re-check may run: over (done or cancelled), not rendering or paused. */
const runOver = (run: SceneRun | undefined) => run?.state === 'done' || run?.state === 'cancelled';

/**
 * One pass of a run's re-check: each take in turn, until the queue is done ('done'), a run starts
 * or the LLM is busy ('waiting': try again later), or the run is gone or rendering again ('gone').
 */
export async function runRecheckPass(deps: RunRecheckDeps): Promise<'done' | 'waiting' | 'gone'> {
  try {
    return await recheckPass(deps);
  } catch (error) {
    if (error instanceof RecheckRunGone) return 'gone';
    throw error;
  }
}

/** The run the pass began on is no longer the one saved: it stops without writing (#215). */
class RecheckRunGone extends Error {}

async function recheckPass(deps: RunRecheckDeps): Promise<'done' | 'waiting' | 'gone'> {
  const now = deps.now ?? (() => Date.now());
  const raw = deps.readState() as SavedState | null;
  const run0 = raw?.sceneTool?.run as SceneRun | undefined;
  if (!raw || !run0 || !raw.sceneTool) return 'gone';
  // Rendering again (resumed) or paused: its end queues what is left.
  if (!runOver(run0)) return 'gone';
  // Another start under the run's id (Animate the kept takes, the previews, Make another) can
  // begin while this pass waits: its copy and patches must never go back to this run.
  const stillThisRun = () => {
    const saved = (deps.readState() as SavedState | null)?.sceneTool?.run as SceneRun | undefined;
    return Boolean(saved && runOver(saved) && saved.startedAt === run0.startedAt);
  };
  const queue: RunRecheckQueue = normalizeRunRecheckQueue(raw.recheck);
  const checksOf = (): Record<string, GalleryPlayChecks> =>
    (raw.checks ??= {}) as Record<string, GalleryPlayChecks>;
  let run: SceneRun = run0;
  const counts = {
    total: run.recheck?.total ?? recheckQueueSize(queue),
    cleared: run.recheck?.cleared ?? 0,
    flagged: run.recheck?.flagged ?? 0,
    left: run.recheck?.left ?? 0,
    waitingSetup: 0,
  };
  const save = (state: SceneRunRecheck['state'], takes?: RunPatch['takes']) => {
    if (!stillThisRun()) throw new RecheckRunGone();
    run = { ...run, recheck: recheckRecord(state, counts, now()), updatedAt: now() };
    raw.sceneTool = { ...raw.sceneTool!, run };
    if (Object.keys(queue).length) raw.recheck = queue;
    else delete raw.recheck;
    deps.writeState(raw);
    deps.appendPatch({ run, ...(takes?.length ? { takes } : {}) });
  };
  const wait = () => {
    if (run.recheck?.state !== 'waiting') save('waiting');
    return 'waiting' as const;
  };
  if (!Object.keys(queue).length) {
    if (run.recheck && run.recheck.state !== 'done') save('done');
    return 'done';
  }
  if (deps.isRendering() || deps.llmBusy()) return wait();

  // Nothing can look (the LLM off, no vision model): they wait for that, kept for the next start.
  const canLook = deps.llmOn() && (await deps.visionReady().catch(() => false));
  if (!canLook) {
    counts.waitingSetup = recheckQueueSize(queue);
    // Said from the run's record (SceneRunControls, runRecheckDoneLine), and logged once.
    const note = recheckDoneNote(recheckRecord('done', counts, now()));
    run = withRunLog(run, { at: now(), event: 'rechecked', detail: note });
    save('done');
    return 'done';
  }

  if (run.recheck?.state !== 'checking') save('checking');
  const state = {
    ...(raw as ServerRunState),
    checks: checksOf(),
    patches: [],
  } as ServerRunState;
  for (const promptId of Object.keys(queue)) {
    // Another start under the run's id: no more of this run's takes checked, nothing written.
    if (!stillThisRun()) return 'gone';
    // A run started (it goes first), or the LLM filled up: back to waiting, between takes.
    if (deps.isRendering() || deps.llmBusy()) return wait();
    const entry = queue[promptId]!;
    const before = checksOf()[promptId];
    const pending = uncheckedOfKinds(before, entry.kinds).filter(item =>
      RECHECKABLE_KINDS.includes(item.check)
    );
    if (!pending.length) {
      // Cleared some other way (or never there): nothing to run.
      delete queue[promptId];
      continue;
    }
    state.sceneTool = raw.sceneTool!;
    const result = await recheckTake({ entry, pending, state, checks: deps.checks, now: now() });
    // The LLM busy again: tried later (three times at most), the rest of it now.
    const tries = (entry.tries ?? 0) + 1;
    const retry = result.failed.filter(
      item => item.reason === 'busy' && tries < RECHECK_BUSY_TRIES
    );
    const given = result.failed.filter(item => !retry.includes(item));
    const ranKinds = [...result.answered];
    const job = keptJobsOf(raw.sceneTool!).get(entry.sceneId);
    const stillKept = Boolean(job && (job.still === promptId || job.clip === promptId));
    // Counted in checksOff (the LLM was off) before: is it still, once these ran?
    const offBefore = stillKept && keptTakeCheckedOff(checksOf(), job);
    if (ranKinds.length) {
      checksOf()[promptId] = withPlayChecks(before, { ...result.fields, ran: ranKinds }, now());
    } else if (Object.keys(result.fields).length) {
      checksOf()[promptId] = withPlayChecks(before, result.fields, now());
    }
    let cleared = 0;
    let flagged = 0;
    const foundWords: string[] = [];
    for (const kind of ranKinds) {
      const words = foundOf(kind, result.fields);
      if (words.length) flagged += 1;
      else cleared += 1;
      foundWords.push(...words);
    }
    counts.cleared += cleared;
    counts.flagged += flagged;
    counts.left += given.length;
    // The kept take's To check: the phrases of the checks that ran, out; what they found, in. A
    // check that still couldn't run keeps its phrase. Never another take kept.
    // Its last "switched off" check ran: no longer one of the takes "Checks are off" counts.
    if (offBefore && !keptTakeCheckedOff(checksOf(), job) && run.checksOff) {
      const { checksOff: _was, ...rest } = run;
      run = run.checksOff > 1 ? { ...rest, checksOff: run.checksOff - 1 } : rest;
    }
    if (stillKept && ranKinds.length) {
      const ranPhrases = pending
        .filter(item => result.answered.has(item.check))
        .map(uncheckedCheckPhrase);
      const flag = recheckedFlag(run.flagged?.[entry.sceneId], ranPhrases, foundWords);
      const { [entry.sceneId]: _old, ...others } = run.flagged ?? {};
      run = { ...run, flagged: flag ? { ...others, [entry.sceneId]: flag } : others };
      if (!Object.keys(run.flagged ?? {}).length) {
        const { flagged: _none, ...rest } = run;
        run = rest;
      }
    }
    const said = [
      cleared
        ? `${kindNames(ranKinds.filter(kind => !foundOf(kind, result.fields).length))} checked again: fine`
        : '',
      foundWords.length ? `to check: ${foundWords.join(', ')}` : '',
      given.length ? `still not checked: ${given.map(uncheckedCheckPhrase).join(', ')}` : '',
    ].filter(Boolean);
    if (said.length) {
      const name = raw.sceneTool!.scenes?.find(scene => scene.id === entry.sceneId)?.name;
      run = withRunLog(run, {
        at: now(),
        sceneId: entry.sceneId,
        event: 'rechecked',
        detail: `${name ? `${name}: ` : ''}${said.join('; ')}`,
      });
    }
    if (retry.length) {
      queue[promptId] = { ...entry, kinds: retry.map(item => item.check), tries };
    } else {
      delete queue[promptId];
    }
    // Its checks to the page's Gallery — a clip's too, on the clip's entry the run filed there
    // (2026-12-08: a server run's clip leaves the record a page run's does).
    const merged = checksOf()[promptId];
    const takes: RunPatch['takes'] =
      merged && ranKinds.length
        ? [
            entry.clipUrl
              ? {
                  promptId,
                  sceneId: entry.sceneId,
                  status: 'completed',
                  kind: 'clip',
                  ...(deps.comfyUrl ? { comfyUrl: deps.comfyUrl } : {}),
                  playChecks: { ...merged, ran: ranKinds },
                }
              : {
                  promptId,
                  sceneId: entry.sceneId,
                  status: 'completed',
                  imageUrl: entry.imageUrl,
                  ...(deps.comfyUrl ? { comfyUrl: deps.comfyUrl } : {}),
                  playChecks: { ...merged, ran: ranKinds },
                },
          ]
        : undefined;
    save('checking', takes);
    if (retry.length) return wait();
  }
  // Said once (nothing ran: each was cleared some other way — nothing to say).
  // Said from the run's record (runRecheckDoneLine): logged here once.
  if (counts.cleared + counts.flagged + counts.left > 0) {
    const note = recheckDoneNote(recheckRecord('done', counts, now()));
    run = withRunLog(run, { at: now(), event: 'rechecked', detail: note });
  }
  save('done');
  return 'done';
}

/**
 * The run is over (done or cancelled): what is still unchecked queued for the re-check, the run
 * told it waits. False when there is nothing to check again.
 */
export function beginRunRecheck(
  deps: Pick<RunRecheckDeps, 'readState' | 'writeState' | 'appendPatch' | 'now'>
): boolean {
  const now = deps.now ?? (() => Date.now());
  const raw = deps.readState() as SavedState | null;
  const run = raw?.sceneTool?.run as SceneRun | undefined;
  if (!raw || !run || !runOver(run)) return false;
  const queue = queueRunRecheck({
    collected: normalizeRunRecheckQueue(raw.recheck),
    checks: (raw.checks ?? {}) as Record<string, GalleryPlayChecks>,
    sceneTool: raw.sceneTool!,
  });
  const total = recheckQueueSize(queue);
  if (!total) {
    if (raw.recheck) {
      delete raw.recheck;
      deps.writeState(raw);
    }
    return false;
  }
  const next: SceneRun = {
    ...run,
    recheck: recheckRecord('waiting', { total, cleared: 0, flagged: 0, left: 0 }, now()),
    updatedAt: now(),
  };
  raw.recheck = queue;
  raw.sceneTool = { ...raw.sceneTool!, run: next };
  deps.writeState(raw);
  deps.appendPatch({ run: next });
  return true;
}

/** A clip filed later from the run (clip-backfill.ts), to be checked again on the server. */
export type BackfillClipRecheck = {
  jobId: string;
  sceneId: string;
  /** Its still (what the queue entry names). */
  imageUrl: string;
  clipUrl: string;
  /** The line it should say ('' none). */
  line: string;
  /** Its checks as filed (the run's kept ones, the rest marked not checked). */
  checks: GalleryPlayChecks;
  /** The kinds to run again (drift, hearing). */
  kinds: TakeCheckKind[];
};

/**
 * Clips filed later from a run (the back-fill, 2026-12-08), put in the run's re-check queue: their
 * checks as filed kept on the run (so the pass finds them not checked), an entry each (with its
 * clip and line), and — the run over — the run told its re-check waits (its earlier counts kept,
 * the total grown). A run not over keeps them collected: its end queues them with its own. A clip
 * already queued is left as it is. The number queued.
 */
export function queueBackfillClipRecheck(
  deps: Pick<RunRecheckDeps, 'readState' | 'writeState' | 'appendPatch' | 'now'>,
  clips: readonly BackfillClipRecheck[]
): number {
  const now = deps.now ?? (() => Date.now());
  const raw = deps.readState() as SavedState | null;
  const run = raw?.sceneTool?.run as SceneRun | undefined;
  if (!raw || !run || !raw.sceneTool) return 0;
  const queue = normalizeRunRecheckQueue(raw.recheck);
  const checks = (raw.checks ??= {}) as Record<string, GalleryPlayChecks>;
  let added = 0;
  for (const clip of clips) {
    const kinds = clip.kinds.filter(kind => RECHECKABLE_KINDS.includes(kind));
    if (!kinds.length || queue[clip.jobId] || !clip.clipUrl.trim()) continue;
    const { at: _at, ...filed } = clip.checks;
    checks[clip.jobId] = withPlayChecks(checks[clip.jobId], filed, now());
    queue[clip.jobId] = {
      sceneId: clip.sceneId,
      imageUrl: clip.imageUrl,
      clipUrl: clip.clipUrl,
      ...(clip.line.trim() ? { line: clip.line.trim() } : {}),
      kinds,
    };
    added += kinds.length;
  }
  if (!added) return 0;
  raw.recheck = queue;
  if (runOver(run)) {
    const before = run.recheck;
    const next: SceneRun = {
      ...run,
      recheck: recheckRecord(
        'waiting',
        {
          total: (before?.total ?? 0) + added,
          cleared: before?.cleared ?? 0,
          flagged: before?.flagged ?? 0,
          left: before?.left ?? 0,
        },
        now()
      ),
      updatedAt: now(),
    };
    raw.sceneTool = { ...raw.sceneTool, run: next };
    deps.writeState(raw);
    deps.appendPatch({ run: next });
  } else {
    deps.writeState(raw);
  }
  return added;
}

/** Whether a saved run state still has a re-check to run (a restart picks it up). */
export function recheckDue(saved: unknown): boolean {
  const raw = saved as SavedState | null;
  const run = raw?.sceneTool?.run as SceneRun | undefined;
  if (!run || !runOver(run)) return false;
  if (run.recheck?.state === 'waiting' || run.recheck?.state === 'checking') return true;
  // Done but some waited for the LLM to be switched on or a vision model: asked again at start.
  return Object.keys(normalizeRunRecheckQueue(raw?.recheck)).length > 0;
}

const scheduled = new Map<string, Promise<void>>();

/**
 * Run a run's re-check in the background, one at a time per run: a pass, and while it waits,
 * another a minute later. False when it is already going.
 */
export function scheduleRunRecheck(
  key: string,
  makeDeps: () => RunRecheckDeps,
  options: { retryMs?: number; sleep?: (ms: number) => Promise<void> } = {}
): boolean {
  if (scheduled.has(key)) return false;
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>(done => {
        const timer = setTimeout(done, ms);
        timer.unref?.();
      }));
  const loop = (async () => {
    const deps = makeDeps();
    for (;;) {
      const outcome = await runRecheckPass(deps).catch((error: unknown) => {
        console.error('[run-recheck] stopped:', error);
        return 'gone' as const;
      });
      if (outcome !== 'waiting') return;
      await sleep(options.retryMs ?? RECHECK_RETRY_MS);
    }
  })().finally(() => {
    scheduled.delete(key);
  });
  scheduled.set(key, loop);
  return true;
}

/** The re-check going for `key`, if any (tests wait on it). */
export function runRecheckGoing(key: string): Promise<void> | undefined {
  return scheduled.get(key);
}

/** The server's own deps for a run's re-check: its saved state, the run's LLM and ComfyUI. */
export function serverRecheckDeps(input: {
  scope: string;
  runId: string;
  appOrigin: string;
  isRendering: () => boolean;
}): RunRecheckDeps {
  const { scope, runId, appOrigin } = input;
  const bundle = normalizeRunBundle(readRunBundle(scope, runId));
  const shared = bundle?.queue?.shared;
  const comfyUrl = bundle?.queue?.comfyUi.apiUrl?.trim() || getComfyUiBaseUrl().replace(/\/+$/, '');
  const userId = scope.startsWith('user:') ? scope.slice('user:'.length) : null;
  const io = serverPictureIo({ comfyUrl, appOrigin, userId });
  const llm = parseLlmRequestOptions(shared ? sharedLlmRequestBody(shared) : {});
  const missing = (): CheckNotRun => ({
    unchecked: 'other',
    detail: 'the run’s settings are gone',
  });
  return {
    readState: () => readRunState(scope, runId),
    writeState: state => writeRunState(scope, runId, state),
    appendPatch: patch => {
      appendRunPatch(scope, runId, patch);
      writeSceneRun(scope, patch.run);
    },
    isRendering: input.isRendering,
    llmBusy: isLlmBusy,
    llmOn: () => Boolean(shared) && resolveRequestLlmEnabled(llm),
    visionReady: async () => Boolean(await resolveVisionModel(llm)),
    comfyUrl,
    checks: {
      room: ({ imageUrl, referenceUrl }) => askSameRoom({ io, referenceUrl, imageUrl, llm }),
      marks: async ({ imageUrl, report }) =>
        shared ? readServerMarks({ imageUrl, report, shared, io }) : missing(),
      review: async ({ imageUrl, sceneId, report, state }) => {
        if (!shared) throw new Error('the run’s settings are gone');
        return reviewServerTake({
          imageUrl,
          report,
          shared,
          comfyUrl,
          io,
          locations: bundle?.page?.locations ?? [],
          rerollsUsed: slotRerollsUsed(state.review?.ledger ?? {}, sceneId),
          realismRedone: true,
        });
      },
      realism: ({ imageUrl }) =>
        checkStillRealismAndPlace({
          imageUrl,
          ...(shared ? { shared } : {}),
          ask: serverReviewChecks({ io, comfyUrl }).askGesture,
        }),
      drift: ({ clipUrl }) =>
        clipDrift({ url: clipUrl, llm, requestOrigin: appOrigin, userId }).catch(notRun),
      hear: async ({ clipUrl, line }) => {
        const hearing = await hearClip({
          url: clipUrl,
          line,
          comfyUrl,
          requestOrigin: appOrigin,
          userId,
        }).catch(() => null);
        return hearing?.heard ? hearing : null;
      },
    },
  };
}
