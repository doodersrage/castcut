/**
 * A server run's clip and the adult check (2026-12-08, the user): a clip the server makes has no
 * Gallery entry when it lands, so nothing held it — not its still's mark, not its own picture.
 * Now, as it lands and before its take shows it:
 *
 * 1. It is linked to its still (sqlite/adult-held.ts recordAdultHeldDerived): held exactly while
 *    the still is, and whenever the still is held later.
 * 2. With the picture check on (nudity-classifier.ts), it is held from that moment until read —
 *    about one frame a second, at least 8, the first and last included (clipSampleTimes). A clean
 *    read takes the hold off. A flag sends it to the full gate (its highest-scoring frames to the
 *    vision model, as the Gallery's re-check asks — clip-frame-gate-server.ts), whatever its
 *    still's mark: a pass takes the hold off, a fail withholds it. A read or a gate that can't run
 *    leaves it held, with why. With the classifier's model switched off
 *    (CASTCUT_NUDITY_CLASSIFIER=off) every read is 'unknown': held and queued for the adult check,
 *    never clear (fail closed, 2026-12-08).
 *
 * Pure over injected steps (run-clip-adult-server.ts runs them on the server).
 */

import {
  PICTURE_CHECK_OFF_WHY,
  nudityReadReason,
  type NudityRead,
} from '../adult/nudity-classifier';
import type { AdultGateVisionResult } from '../adult/adult-appearance-gate-server';

/** What a landed clip may do: leave (clear), stay held for the gate (pending), or never show. */
export type ServerClipAdultVerdict = {
  state: 'clear' | 'pending' | 'withheld';
  /** In a few words (What it did, the shot). */
  reason: string;
  /** The picture check's read, when it ran. */
  read?: NudityRead;
};

export type ServerClipAdultSteps = {
  /** Link the clip to its still (held while the still is). */
  linkToStill: () => void;
  /** Hold the clip (pending / withheld, with its content hash), or take the hold off (null). */
  hold: (state: 'pending' | 'withheld' | null, sha256?: string) => void;
  /**
   * The picture check on the clip's bytes (with its model switched off it answers 'unknown').
   * Unset: no read — held as 'unknown', never clear — unless `wordsOnly`.
   */
  classify?: () => Promise<NudityRead>;
  /**
   * The e2e harness's words-only switch (nudity-classifier.ts pictureCheckWordsOnly — a
   * Playwright build only): the clip is judged by its still only, as a page take is added
   * without the picture-check hold.
   */
  wordsOnly?: boolean;
  /** The full gate on the clip's frames (seconds); unset: it can't run here (held). */
  gate?: (frames: readonly number[]) => Promise<AdultGateVisionResult | null>;
  /** A frame's answer that keeps the clip (clip-frame-gate-server.ts frameReplyPasses). */
  passes: (reply: AdultGateVisionResult['reply']) => boolean;
};

/** How What it did says a held clip whose check could not finish (never "Checking…" for good). */
export const CLIP_NOT_CHECKED = 'could not check its clip';

/**
 * The What it did line for a clip left held (`pending`): its check could not finish — the picture
 * check could not read it, or the gate could not run on a flagged clip. It stays held: it can't
 * leave the app until a check passes it. Null for a clip that was cleared or withheld.
 */
export function serverClipNotCheckedDetail(
  name: string,
  verdict: Pick<ServerClipAdultVerdict, 'state' | 'reason'>
): string | null {
  if (verdict.state !== 'pending') return null;
  return `${name}: ${CLIP_NOT_CHECKED} — ${verdict.reason}. It can't leave the app until it is checked.`;
}

/** How many of a run's clips were left held because their check could not finish. */
export function runClipsNotChecked(
  log: readonly { event?: string; detail?: string }[] | undefined
): number {
  return (log ?? []).filter(
    entry => entry.event === 'flagged' && (entry.detail ?? '').includes(`: ${CLIP_NOT_CHECKED} — `)
  ).length;
}

/** The count line in What it did (empty: none). */
export function clipsNotCheckedLine(count: number): string {
  if (count <= 0) return '';
  return `${count} clip${count === 1 ? '' : 's'} could not be checked — held, ${
    count === 1 ? 'it' : 'they'
  } can't leave the app until checked (why: on ${count === 1 ? 'its' : 'each'} line below)`;
}

export async function serverClipAdultCheck(
  steps: ServerClipAdultSteps
): Promise<ServerClipAdultVerdict> {
  steps.linkToStill();
  if (!steps.classify && steps.wordsOnly) {
    return { state: 'clear', reason: 'read by its words only (test build)' };
  }
  // Held from the moment it lands until it is read.
  steps.hold('pending');
  let read: NudityRead;
  try {
    read = steps.classify
      ? await steps.classify()
      : { flag: 'unknown', why: PICTURE_CHECK_OFF_WHY };
  } catch (error) {
    read = {
      flag: 'unknown',
      why: error instanceof Error ? error.message : 'the picture check failed',
    };
  }
  if (read.flag === 'clean') {
    steps.hold(null);
    return { state: 'clear', reason: nudityReadReason(read), read };
  }
  steps.hold('pending', read.sha256);
  if (read.flag === 'unknown') return { state: 'pending', reason: nudityReadReason(read), read };
  // Flagged: the full gate on its highest-scoring frames.
  const flagged = nudityReadReason(read);
  if (!steps.gate) {
    return { state: 'pending', reason: `${flagged}; the adult check can't run here`, read };
  }
  let result: AdultGateVisionResult | null;
  try {
    result = await steps.gate(read.top ?? []);
  } catch {
    result = null;
  }
  if (!result || !result.available) {
    const why = result?.why ? ` (${result.why})` : '';
    return { state: 'pending', reason: `${flagged}; the adult check could not run${why}`, read };
  }
  if (steps.passes(result.reply)) {
    steps.hold(null);
    return { state: 'clear', reason: 'the adult check passed it', read };
  }
  steps.hold('withheld', read.sha256);
  return {
    state: 'withheld',
    reason: result.reply ? 'a frame did not read as clearly adult' : 'no readable answer',
    read,
  };
}
