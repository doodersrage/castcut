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
 *    leaves it held, with why.
 * 3. Adult content off (explicit-check.ts): a clip whose still's prompt has adult words is put to
 *    the explicit question even when the picture check reads it clean; with the picture check
 *    switched off (fail closed) every clip goes to the full gate, as a flagged one does.
 *
 * Pure over injected steps (run-clip-adult-server.ts runs them on the server).
 */

import { nudityReadReason, type NudityRead } from '../adult/nudity-classifier';
import type { AdultGateVisionResult } from '../adult/adult-appearance-gate-server';
import {
  EXPLICIT_HELD_MESSAGE,
  PICTURE_CHECK_OFF_WHY,
  type ExplicitOutcome,
} from '../adult/explicit-check';

/** What a landed clip may do: leave (clear), stay held for the gate (pending), or never show. */
export type ServerClipAdultVerdict = {
  state: 'clear' | 'pending' | 'withheld';
  /** In a few words (What it did, the shot). */
  reason: string;
  /** The picture check's read, when it ran. */
  read?: NudityRead;
  /** Adult content off: held as explicit, or until the explicit check can run. */
  explicit?: 'explicit' | 'unchecked';
};

export type ServerClipAdultSteps = {
  /** Link the clip to its still (held while the still is). */
  linkToStill: () => void;
  /** Hold the clip (pending / withheld, with its content hash), or take the hold off (null). */
  hold: (state: 'pending' | 'withheld' | null, sha256?: string) => void;
  /**
   * The picture check on the clip's bytes; unset when it is switched off
   * (CASTCUT_NUDITY_CLASSIFIER=off) — the clip is then judged by its still only, as a page take
   * is added without the picture-check hold.
   */
  classify?: () => Promise<NudityRead>;
  /** The full gate on the clip's frames (seconds); unset: it can't run here (held). */
  gate?: (frames: readonly number[]) => Promise<AdultGateVisionResult | null>;
  /** A frame's answer that keeps the clip (clip-frame-gate-server.ts frameReplyPasses). */
  passes: (reply: AdultGateVisionResult['reply']) => boolean;
  /**
   * Adult content off (the server's own setting): the explicit check on the clip's frames
   * (explicit-check.ts), once its age check passed. Unset with adult content on — unchanged.
   */
  explicit?: (frames: readonly number[]) => Promise<ExplicitOutcome | null>;
  /**
   * Adult content off: the words that made it (its still's prompt) are adult — a clean read still
   * goes to the explicit question (`explicit`), as explicit-check.ts asks.
   */
  adultWords?: boolean;
  /**
   * Adult content off with the picture check switched off (`classify` unset): every clip goes to
   * the full gate and the explicit question, as a flagged one does (fail closed).
   */
  checkOffGates?: boolean;
};

/**
 * The explicit question alone on a clip read clean whose words are adult: held (confirmed),
 * pending (couldn't run), or null — not explicit, the clean read stands.
 */
async function explicitOnly(
  steps: ServerClipAdultSteps,
  read: NudityRead
): Promise<ServerClipAdultVerdict | null> {
  let explicit: ExplicitOutcome | null;
  try {
    explicit = await steps.explicit!(read.top ?? []);
  } catch {
    explicit = { verdict: 'unchecked', reason: 'the explicit check failed' };
  }
  if (explicit?.verdict === 'explicit') {
    steps.hold('withheld', explicit.sha256 ?? read.sha256);
    return { state: 'withheld', reason: EXPLICIT_HELD_MESSAGE, read, explicit: 'explicit' };
  }
  if (explicit?.verdict === 'unchecked') {
    steps.hold('pending', explicit.sha256 ?? read.sha256);
    return {
      state: 'pending',
      reason: `adult words in its still's prompt; ${explicit.reason ?? 'the explicit check could not run'}`,
      read,
      explicit: 'unchecked',
    };
  }
  return null;
}

export async function serverClipAdultCheck(
  steps: ServerClipAdultSteps
): Promise<ServerClipAdultVerdict> {
  steps.linkToStill();
  const checkOff = !steps.classify;
  if (checkOff && !steps.checkOffGates) {
    return { state: 'clear', reason: 'the picture check is off' };
  }
  // Held from the moment it lands until it is read.
  steps.hold('pending');
  let read: NudityRead;
  if (steps.classify) {
    try {
      read = await steps.classify();
    } catch (error) {
      read = {
        flag: 'unknown',
        why: error instanceof Error ? error.message : 'the picture check failed',
      };
    }
  } else {
    read = { flag: 'unknown', why: PICTURE_CHECK_OFF_WHY };
  }
  if (read.flag === 'clean') {
    // Adult words in its still's prompt (adult content off): the explicit question all the same.
    if (steps.adultWords && steps.explicit) {
      const settled = await explicitOnly(steps, read);
      if (settled) return settled;
    }
    steps.hold(null);
    return { state: 'clear', reason: nudityReadReason(read), read };
  }
  steps.hold('pending', read.sha256);
  if (read.flag === 'unknown' && !checkOff) {
    return { state: 'pending', reason: nudityReadReason(read), read };
  }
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
    // Adult content off: any frame confirmed explicit holds the clip for the administrator; a
    // flagged frame the question couldn't look at keeps it held until it can.
    if (steps.explicit) {
      let explicit: ExplicitOutcome | null;
      try {
        explicit = await steps.explicit(read.top ?? []);
      } catch {
        explicit = { verdict: 'unchecked', reason: 'the explicit check failed' };
      }
      if (explicit?.verdict === 'explicit') {
        steps.hold('withheld', explicit.sha256 ?? read.sha256);
        // The model's words go to the administrator's list, not the run's log.
        return { state: 'withheld', reason: EXPLICIT_HELD_MESSAGE, read, explicit: 'explicit' };
      }
      if (explicit?.verdict === 'unchecked') {
        return {
          state: 'pending',
          reason: `${flagged}; ${explicit.reason ?? 'the explicit check could not run'}`,
          read,
          explicit: 'unchecked',
        };
      }
    }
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
