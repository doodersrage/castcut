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

import type { AdultGateDecision, AdultGateReply } from '../adult/adult-appearance-gate';
import { isGalleryEntryAwaitingRecheck, type GalleryAdultCheck } from './adult-check';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

/** What the re-check sets on the entry; null leaves it held for another look. */
export type AdultRecheckOutcome = {
  state: 'passed' | 'withheld';
  reason?: string;
  cause?: GalleryAdultCheck['cause'];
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
  if (decision.reply.people === 0 && decision.reply.answer !== 'no') {
    return { state: 'passed', reason: 'no people shown' };
  }
  if (decision.verdict === 'pass') return { state: 'passed', reason: decision.reason };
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
  return Boolean(entry.images?.[0]?.filename);
}

/** The next entry to re-check, skipping those already tried this round. */
export function nextAdultRecheckEntry(
  entries: readonly ComfyGalleryEntry[],
  tried: ReadonlySet<string>
): ComfyGalleryEntry | null {
  return entries.find(entry => isAdultRecheckable(entry) && !tried.has(entry.id)) ?? null;
}

export type AdultRecheckSteps = {
  /** The LLM has nothing running (a run's checks, the writer) — the re-check only asks then. */
  llmFree: () => Promise<boolean>;
  entries: () => readonly ComfyGalleryEntry[];
  imageUrl: (entry: ComfyGalleryEntry) => string | null;
  /**
   * The adult gate's vision question (checkStillAdultAppearance, no backdrop test). `clip`: the
   * take moves — asked about its frames (`frames`: the picture check's highest-scoring ones).
   */
  check: (
    imageUrl: string,
    clip?: { frames?: readonly number[] }
  ) => Promise<AdultGateDecision & { reply: AdultGateReply | null }>;
  setMark: (promptId: string, check: Omit<GalleryAdultCheck, 'at'>) => void;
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
  const entry = nextAdultRecheckEntry(steps.entries(), tried);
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
      await (clip ? steps.check(imageUrl, clip) : steps.check(imageUrl))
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
    // What the picture check read stays on the mark (why it was asked).
    ...(previous?.picture ? { picture: previous.picture } : {}),
    ...(previous?.strong ? { strong: true } : {}),
    ...(previous?.covered ? { covered: true } : {}),
  });
  if (outcome.state === 'passed') steps.persist?.(entry);
  return {
    status: outcome.state,
    id: entry.id,
    ...(outcome.reason ? { reason: outcome.reason } : {}),
  };
}
