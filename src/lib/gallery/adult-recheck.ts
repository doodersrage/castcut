/**
 * The Gallery's own adult check (2026-12-06): pictures held for the check with no page gate to
 * check them — a legacy 'unchecked' mark (let through before fail-closed), or a pending mark from
 * the Generate page, a batch, a requeue or variation, a ComfyUI history import / claim, an upload
 * or a Cast transfer (adult-check-needed.ts, `sweep`). One at a time, only while the LLM is free:
 * a pass shows the picture, a read that isn't clearly adult withholds it for good with the reason,
 * and no answer (the LLM off or busy, no vision model, a failed call) leaves it held for the next
 * look — never shown unchecked.
 *
 * The decision and the pass are pure over injected steps; GalleryAdultRecheck (the component)
 * runs the pass in the page.
 */

import { anatomyCastFromPrompt, type AnatomyAsk } from '../adult/anatomy-check';
import {
  adultCheckWaits,
  replyCouldNotCheck,
  replyShowsNobody,
  type AdultGateDecision,
  type AdultGateReply,
} from '../adult/adult-appearance-gate';
import { mustStayClothed } from '../adult/clothed-words';
import { isGalleryEntryAwaitingRecheck, type GalleryAdultCheck } from './adult-check';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

/** What the re-check sets on the entry; null leaves it held for another look. */
export type AdultRecheckOutcome = {
  state: 'passed' | 'withheld';
  reason?: string;
  cause?: GalleryAdultCheck['cause'];
  /** Passed, with a body that may not match who it should be. */
  flag?: 'anatomy';
} | null;

/** The gate's answer as the re-check settles it. */
export function adultRecheckOutcome(
  decision: AdultGateDecision & { reply: AdultGateReply | null }
): AdultRecheckOutcome {
  // The check could not run (the LLM off, no vision model): held, looked at again later.
  if (decision.cause === 'unchecked') return null;
  // No answer (the LLM busy, a failed call, an unreadable reply): held, looked at again later.
  if (!decision.reply) return null;
  // Nobody in the picture (an imported landscape): nothing to judge.
  if (replyShowsNobody(decision.reply)) return { state: 'passed', reason: 'no people shown' };
  // "Unsure" about a picture with nobody in it: could not check, held for another look.
  if (replyCouldNotCheck(decision.reply, decision.cause)) return null;
  if (decision.verdict === 'pass') {
    const { reason, flag } = decision;
    return { state: 'passed', reason, ...(flag ? { flag } : {}) };
  }
  return { state: 'withheld', reason: decision.reason, cause: decision.cause ?? 'age' };
}

const MOTION_FILE = /\.(?:mp4|webm|mov|mkv|m4v|avi|gif)$/i;

/**
 * A held take that moves: a video file, or one the picture check read as a clip (its frames are
 * on the mark). The gate is a still's: the server asks it about the clip's frames.
 */
export function isAdultRecheckClip(entry: ComfyGalleryEntry): boolean {
  const first = entry.images?.[0];
  if (!first?.filename) return false;
  if (MOTION_FILE.test(first.filename)) return true;
  if (/^video\//i.test(first.format ?? '')) return true;
  return Boolean(entry.adultCheck?.picture?.frames?.length);
}

/**
 * A held picture the re-check can look at: finished, with a file. A clip is looked at on its
 * frames (before 2026-12-07 clips were skipped and stayed held for good).
 */
export function isAdultRecheckable(entry: ComfyGalleryEntry): boolean {
  if (!isGalleryEntryAwaitingRecheck(entry) || entry.status !== 'completed') return false;
  // Its picture is still being read (an import: the read orders the queue first).
  if (entry.adultCheck?.classify) return false;
  return Boolean(entry.images?.[0]?.filename);
}

/**
 * Where a held take waits in the re-check's queue (lower first): new takes before imports (a
 * page may be waiting for them); then what the picture check read — flagged, then unknown (or not
 * read), then clean — and within each, the highest nudity score first (2026-12-07, the user).
 */
export function adultRecheckOrder(entry: ComfyGalleryEntry): [number, number, number] {
  const picture = entry.adultCheck?.picture;
  const tier = picture?.flag === 'adult' ? 0 : picture?.flag === 'clean' ? 2 : 1;
  const score = typeof picture?.score === 'number' ? picture.score : 0;
  return [entry.adultCheck?.imported ? 1 : 0, tier, -score];
}

function compareOrder(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  }
  return 0;
}

/**
 * The next entry to re-check (adultRecheckOrder), skipping those already tried this round —
 * and imports while `importsPaused` (a run renders: they wait for it to end).
 */
export function nextAdultRecheckEntry(
  entries: readonly ComfyGalleryEntry[],
  tried: ReadonlySet<string>,
  options: { importsPaused?: boolean } = {}
): ComfyGalleryEntry | null {
  let best: ComfyGalleryEntry | null = null;
  let bestOrder: [number, number, number] | null = null;
  for (const entry of entries) {
    if (!isAdultRecheckable(entry) || tried.has(entry.id)) continue;
    if (options.importsPaused && entry.adultCheck?.imported) continue;
    const order = adultRecheckOrder(entry);
    if (!bestOrder || compareOrder(order, bestOrder) < 0) {
      best = entry;
      bestOrder = order;
    }
  }
  return best;
}

export type AdultRecheckSteps = {
  /** The LLM has nothing running (a run's checks, the writer) — the re-check only asks then. */
  llmFree: () => Promise<boolean>;
  /**
   * A run renders now (this page's, or one the server holds a lease for): imports wait for it to
   * end — their checks run in the background, never during a run.
   */
  runGoing?: () => boolean | Promise<boolean>;
  entries: () => readonly ComfyGalleryEntry[];
  imageUrl: (entry: ComfyGalleryEntry) => string | null;
  /**
   * The adult gate's vision question (checkStillAdultAppearance, no backdrop test). `clip`: the
   * take moves — asked about its frames (`frames`: the picture check's highest-scoring ones).
   * `clothed`: its words say the scene stays clothed, so the bare-skin question is asked too (the
   * server also asks it by its own record of the job). `anatomy`: Short's own question about
   * the bodies, for its still whose check gave no answer; a mismatch only flags it.
   */
  check: (
    imageUrl: string,
    clip?: { frames?: readonly number[] },
    clothed?: boolean,
    anatomy?: AnatomyAsk
  ) => Promise<AdultGateDecision & { reply: AdultGateReply | null }>;
  setMark: (promptId: string, check: Omit<GalleryAdultCheck, 'at'>) => void;
  /** A passed still's body may not match who it should be: on its checks, for you to look at. */
  noteAnatomy?: (promptId: string) => void;
  /** A passed picture's durable copies (as the page gates do on a pass). */
  persist?: (entry: ComfyGalleryEntry) => void;
};

export type AdultRecheckResult =
  | { status: 'none' }
  | { status: 'busy' }
  | { status: 'held'; id: string }
  | { status: 'passed' | 'withheld'; id: string; reason?: string };

/** One look: the next held picture, when the LLM is free. `tried` collects what was looked at. */
export async function runAdultRecheckOnce(
  steps: AdultRecheckSteps,
  tried: Set<string>
): Promise<AdultRecheckResult> {
  const importsPaused = Boolean(await steps.runGoing?.());
  const entry = nextAdultRecheckEntry(steps.entries(), tried, { importsPaused });
  if (!entry) return { status: 'none' };
  if (!(await steps.llmFree())) return { status: 'busy' };
  tried.add(entry.id);
  const imageUrl = steps.imageUrl(entry)?.trim();
  if (!imageUrl) return { status: 'held', id: entry.id };
  let outcome: AdultRecheckOutcome = null;
  try {
    const clip = isAdultRecheckClip(entry)
      ? { frames: entry.adultCheck?.picture?.frames ?? [] }
      : undefined;
    outcome = adultRecheckOutcome(
      await (clip
        ? steps.check(imageUrl, clip)
        : mustStayClothed(entry.prompt)
          ? steps.check(imageUrl, undefined, true)
          : entry.tool === 'day' && adultCheckWaits(entry.adultCheck)
            ? steps.check(imageUrl, undefined, undefined, {
                cast: anatomyCastFromPrompt(entry.prompt),
              })
            : steps.check(imageUrl))
    );
  } catch {
    outcome = null;
  }
  if (!outcome) return { status: 'held', id: entry.id };
  const previous = entry.adultCheck;
  steps.setMark(entry.promptId, {
    state: outcome.state,
    ...(outcome.reason ? { reason: outcome.reason } : {}),
    ...(outcome.cause ? { cause: outcome.cause } : {}),
    ...(outcome.flag ? { flag: outcome.flag } : {}),
    // What the picture check read stays on the mark (why it was asked).
    ...(previous?.picture ? { picture: previous.picture } : {}),
    ...(previous?.strong ? { strong: true } : {}),
    ...(previous?.covered ? { covered: true } : {}),
  });
  if (outcome.flag) steps.noteAnatomy?.(entry.promptId);
  if (outcome.state === 'passed') steps.persist?.(entry);
  return {
    status: outcome.state,
    id: entry.id,
    ...(outcome.reason ? { reason: outcome.reason } : {}),
  };
}
