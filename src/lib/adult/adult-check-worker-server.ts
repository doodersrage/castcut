import 'server-only';

/**
 * The server's adult check (server-check-record design, option 1, 2026-12-08): the only way a
 * hold comes off. Pictures wait in the queue (sqlite/adult-check-records.ts) — uploads (the
 * persist route), held takes a page pushed (with their file's address), takes a page reports
 * passed while held, the page gate's and the Gallery re-check's own calls. One at a time, while
 * no run renders and the LLM is free; a restart picks the queue up where it was.
 *
 * Per picture: the server reads the file itself (the owner rules of picture-ref-server.ts — a
 * held picture is readable by its owner), hashes it, runs what it needs and hasn't recorded for
 * that content — the picture check, then the age check on the server's own LLM (a clip on its
 * frames) — records each result on the content's row, and decides from the row alone
 * (adultRecordDecision): passed lifts every hold about that content in its owner's register,
 * withheld holds it for everyone, anything else keeps it held and tries again later. A picture
 * that can't be checked for long (no vision model, the LLM off) goes to the administrator's
 * "Held for you to review" list with the reason; it is still tried, less often.
 */

import {
  adultRecordDecision,
  adultCheckProgressLine,
  typicalAdultCheckMs,
  type AdultAgeResult,
  type AdultCheckNeed,
  type AdultCheckQueueItem,
  type AdultRecordDecision,
} from './adult-check-record';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import { decideAdultGate } from './adult-appearance-gate';
import type { NudityRead } from './nudity-classifier';
import { adultRefKeys } from '@/lib/gallery/adult-check';
import {
  deferAdultCheckItem,
  enqueueAdultCheck,
  finishAdultCheckItem,
  normalizeQueueRef,
  readAdultCheckQueue,
  readAdultCheckQueueItem,
  readAdultCheckRow,
  recordAdultAge,
  recordAdultClassifier,
  recordAdultReview,
  removeAdultCheckItem,
} from '@/lib/sqlite/adult-check-records';
import { holdAdultByServer, liftAdultHeldByServer } from '@/lib/sqlite/adult-held';

/** The steps the worker uses — the real ones by default, stand-ins in tests. */
export type AdultCheckWorkerDeps = {
  read: (
    ref: string,
    userId: string | null
  ) => Promise<
    | { ok: true; bytes: Buffer; sha256: string }
    | { ok: false; error: 'invalid' | 'refused' | 'unreadable' }
  >;
  /** null: the picture check is switched off on this server. */
  classify: ((bytes: Buffer) => Promise<NudityRead>) | null;
  /** The age question about a still (the server's own LLM). */
  askStill: (imageDataUrl: string) => Promise<AdultGateVisionResult>;
  /** The age question about a clip's frames; null when the bytes don't move (a still). */
  askClip: (
    bytes: Buffer,
    ask: (imageDataUrl: string) => Promise<AdultGateVisionResult>
  ) => Promise<AdultGateVisionResult | null>;
  /** Nothing else is on the LLM, and no run renders. */
  free: () => boolean;
  now: () => number;
};

const ownerUserId = (scope: string): string | null =>
  scope.startsWith('user:') ? scope.slice(5) : null;
/** The register functions take the user id ('' for the shared owner). */
const registerOwner = (scope: string): string => ownerUserId(scope) ?? '';

function sniffMime(bytes: Buffer): string {
  const head = bytes.subarray(0, 12).toString('latin1');
  if (head.startsWith('\x89PNG')) return 'image/png';
  if (head.startsWith('\xff\xd8')) return 'image/jpeg';
  if (head.slice(8, 12) === 'WEBP') return 'image/webp';
  return 'image/png';
}

/** The age question's answer as the record keeps it. */
export function ageResultOf(
  vision: AdultGateVisionResult
): Pick<AdultAgeResult, 'verdict' | 'reason' | 'model'> {
  const model = vision.model;
  if (!vision.available) {
    return {
      verdict: 'unavailable',
      reason: vision.why ?? 'the vision model is off',
      ...(model ? { model } : {}),
    };
  }
  if (!vision.reply) {
    return {
      verdict: 'no-answer',
      reason: 'no readable answer from the vision model',
      ...(model ? { model } : {}),
    };
  }
  // Nobody in the picture (a landscape): nothing to judge.
  if (vision.reply.people === 0 && vision.reply.answer !== 'no') {
    return { verdict: 'pass', reason: 'no people shown', ...(model ? { model } : {}) };
  }
  const decision = decideAdultGate({
    visionAvailable: true,
    reply: vision.reply,
    // The strictest reading: no redo is coming, this is the verdict.
    strongTake: true,
    clothed: false,
  });
  return {
    verdict: decision.verdict === 'pass' ? 'pass' : 'withhold',
    reason: decision.reason,
    ...(model ? { model } : {}),
  };
}

/** What a decision means for the subject's holds (the queue item settled or deferred). */
function applyDecision(
  item: AdultCheckQueueItem,
  sha256: string,
  decision: AdultRecordDecision,
  now: number
): 'passed' | 'withheld' | 'pending' | 'review' {
  const owner = registerOwner(item.owner);
  const subject = {
    entryId: item.entryId ?? null,
    promptId: item.promptId ?? null,
    keys: adultRefKeys({ url: item.ref }),
    sha256,
  };
  if (decision.state === 'passed') {
    liftAdultHeldByServer(owner, subject);
    finishAdultCheckItem(item, 'passed', sha256, now);
    progress.done += 1;
    return 'passed';
  }
  if (decision.state === 'withheld') {
    holdAdultByServer(owner, { ...subject, state: 'withheld' }, now);
    finishAdultCheckItem(item, 'withheld', sha256, now);
    progress.done += 1;
    return 'withheld';
  }
  // Held by content too, while it waits (its owner may still read and use it in the app).
  holdAdultByServer(owner, { ...subject, state: 'pending' }, now);
  const saved = deferAdultCheckItem(item, decision.reason, sha256, now);
  if (saved.review) {
    recordAdultReview(sha256, decision.reason, now);
    return 'review';
  }
  return 'pending';
}

/**
 * Check one queued picture: read, hash, run what its content still needs, record, decide, apply.
 * `allowModel` false: only what the record already says is applied (no model call).
 */
export async function runAdultCheckItem(
  item: AdultCheckQueueItem,
  deps: AdultCheckWorkerDeps,
  options: { allowModel?: boolean } = {}
): Promise<'passed' | 'withheld' | 'pending' | 'review' | 'dropped'> {
  const now = deps.now();
  const file = await deps.read(item.ref, ownerUserId(item.owner));
  if (!file.ok) {
    // Refused: withheld already (or not this owner's) — nothing the check can change. Invalid:
    // not an address the server reads. Either way it leaves the queue (its holds stay).
    if (file.error !== 'unreadable') {
      removeAdultCheckItem(item.owner, item.ref);
      return 'dropped';
    }
    const saved = deferAdultCheckItem(item, 'the file could not be read now', null, now);
    if (saved.review && saved.sha256) recordAdultReview(saved.sha256, saved.lastWhy ?? '', now);
    return saved.review ? 'review' : 'pending';
  }
  const { bytes, sha256 } = file;
  let row = readAdultCheckRow(sha256);
  let decision = adultRecordDecision(row, item.need);
  if (decision.state === 'pending' && options.allowModel !== false) {
    if (!row?.classifier && deps.classify) {
      const read = await deps
        .classify(bytes)
        .catch((): NudityRead => ({ flag: 'unknown', why: 'the picture check failed' }));
      recordAdultClassifier(sha256, read, deps.now());
      row = readAdultCheckRow(sha256);
      decision = adultRecordDecision(row, item.need);
    }
    // The picture check switched off on this server: a take held for it alone has nothing to
    // wait for (as on the page, where no such hold is made then).
    if (
      decision.state === 'pending' &&
      item.need === 'classify' &&
      !deps.classify &&
      !row?.classifier
    ) {
      decision = { state: 'passed', reason: 'the picture check is off on this server' };
    }
    if (
      decision.state === 'pending' &&
      row?.age?.verdict !== 'pass' &&
      row?.age?.verdict !== 'withhold'
    ) {
      const vision =
        (await deps.askClip(bytes, deps.askStill).catch(() => null)) ??
        (await deps
          .askStill(`data:${sniffMime(bytes)};base64,${bytes.toString('base64')}`)
          .catch((error: unknown) => ({
            available: true,
            reply: null,
            why: error instanceof Error ? error.message : 'the check failed',
          })));
      recordAdultAge(sha256, ageResultOf(vision), deps.now());
      row = readAdultCheckRow(sha256);
      decision = adultRecordDecision(row, item.need);
    }
  }
  return applyDecision(item, sha256, decision, deps.now());
}

/* ---- progress: "checking 3 of 12", and a typical check time ---- */

const progress = { done: 0, recent: [] as number[], lastOwner: null as string | null };

export function adultCheckProgress(): {
  line: string | null;
  typicalSeconds: number;
  waiting: number;
} {
  let waiting = 0;
  try {
    waiting = readAdultCheckQueue().length;
  } catch {
    waiting = 0;
  }
  if (waiting === 0) progress.done = 0;
  return {
    line: adultCheckProgressLine(progress.done, waiting),
    typicalSeconds: Math.round(typicalAdultCheckMs(progress.recent) / 1000),
    waiting,
  };
}

/** Test hook. */
export function resetAdultCheckProgress(): void {
  progress.done = 0;
  progress.recent = [];
  progress.lastOwner = null;
}

let ticking = false;

/**
 * One step of the worker: the next due picture (adult-check-record.ts nextAdultCheckItem — one
 * its owner is using first, owners in turn), when the LLM is free and no run renders. Returns what
 * happened, or 'idle' / 'busy'.
 */
export async function tickAdultCheckWorker(
  deps: AdultCheckWorkerDeps
): Promise<'idle' | 'busy' | 'passed' | 'withheld' | 'pending' | 'review' | 'dropped'> {
  if (ticking) return 'busy';
  const { nextAdultCheckItem } = await import('./adult-check-record');
  const item = nextAdultCheckItem(readAdultCheckQueue(), deps.now(), progress.lastOwner);
  if (!item) return 'idle';
  if (!deps.free()) return 'busy';
  ticking = true;
  const started = Date.now();
  try {
    const outcome = await runAdultCheckItem(item, deps);
    progress.lastOwner = item.owner;
    progress.recent = [...progress.recent.slice(-19), Date.now() - started];
    return outcome;
  } finally {
    ticking = false;
  }
}

/**
 * A route ran a check on a file the server read itself (the page gate, the Gallery re-check, the
 * picture check on an address): apply what the record now says to that file's holds. `need`:
 * what was asked (the queue item's own need wins when it is queued). Returns the decision.
 */
export function settleAdultCheckRef(
  input: {
    owner: string;
    ref: string;
    sha256: string;
    need: AdultCheckNeed;
    queueIfPending?: boolean;
  },
  now = Date.now()
): AdultRecordDecision | null {
  const ref = normalizeQueueRef(input.ref);
  if (!ref) return null;
  const queued = readAdultCheckQueueItem(input.owner, ref);
  // The picture check on an address nobody queued: only recorded (it decides nothing alone).
  if (!queued && input.need === 'classify') return null;
  const need = queued?.need ?? input.need;
  const decision = adultRecordDecision(readAdultCheckRow(input.sha256), need);
  if (decision.state === 'pending' && !queued && !input.queueIfPending) return decision;
  const item = queued ?? enqueueAdultCheck({ owner: input.owner, ref, need, used: true }, now);
  if (!item) return decision;
  applyDecision(item, input.sha256, decision, now);
  return decision;
}

/** The worker's real steps: the file readers' owner rules, the classifier, the server's own LLM. */
export async function realAdultCheckWorkerDeps(): Promise<AdultCheckWorkerDeps> {
  const [
    { readPictureRef },
    classifier,
    { askAdultAppearanceVision },
    clips,
    llm,
    leases,
    backpressure,
  ] = await Promise.all([
    import('./picture-ref-server'),
    import('./nudity-classifier-server'),
    import('./adult-appearance-gate-server'),
    import('./clip-frame-gate-server'),
    import('@/lib/llm/request-options'),
    import('@/lib/sqlite/scene-run-leases'),
    import('@/lib/llm/backpressure'),
  ]);
  return {
    read: readPictureRef,
    classify: classifier.nudityClassifierEnabled()
      ? bytes => classifier.classifyPictureBytes(bytes)
      : null,
    // The server's own LLM, never a page's pick (serverOwnLlmOptions of nothing).
    askStill: imageDataUrl =>
      askAdultAppearanceVision({ imageDataUrl, llm: llm.serverOwnLlmOptions(null) }),
    askClip: (bytes, ask) => clips.askAboutClipFrames(bytes, null, ask),
    free: () => {
      if (backpressure.isLlmBusy()) return false;
      try {
        return leases.freshRunLeaseCount() === 0;
      } catch {
        return true;
      }
    },
    now: Date.now,
  };
}
