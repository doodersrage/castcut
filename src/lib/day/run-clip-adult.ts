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
 *
 * Pure over injected steps (run-clip-adult-server.ts runs them on the server).
 */

import { nudityReadReason, type NudityRead } from '../adult/nudity-classifier';
import type { AdultGateVisionResult } from '../adult/adult-appearance-gate-server';
import {
  adultCheckAfterPictureRead,
  normalizeAdultSha256,
  strictestAdultCheck,
  type GalleryAdultCheck,
} from '../gallery/adult-check';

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
   * The picture check on the clip's bytes; unset when it is switched off
   * (CASTCUT_NUDITY_CLASSIFIER=off) — the clip is then judged by its still only, as a page take
   * is added without the picture-check hold.
   */
  classify?: () => Promise<NudityRead>;
  /** The full gate on the clip's frames (seconds); unset: it can't run here (held). */
  gate?: (frames: readonly number[]) => Promise<AdultGateVisionResult | null>;
  /** A frame's answer that keeps the clip (clip-frame-gate-server.ts frameReplyPasses). */
  passes: (reply: AdultGateVisionResult['reply']) => boolean;
};

export async function serverClipAdultCheck(
  steps: ServerClipAdultSteps
): Promise<ServerClipAdultVerdict> {
  steps.linkToStill();
  if (!steps.classify) return { state: 'clear', reason: 'the picture check is off' };
  // Held from the moment it lands until it is read.
  steps.hold('pending');
  let read: NudityRead;
  try {
    read = await steps.classify();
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

/**
 * The mark a server run's clip is filed in the page's Gallery with (2026-12-08): its own verdict
 * and its still's mark on the register as the clip lands, the strictest of the two. Without it the
 * Gallery filed a held or withheld clip unmarked — shown, copied, and its push took the server's
 * hold off (adult-check.ts nextAdultHeldRegister lets a filed clip's own verdict decide).
 *
 * - withheld by its own gate: withheld for good;
 * - held (the picture check or its gate couldn't run): pending, for the Gallery's re-check;
 * - a flag its gate passed: passed (its own pass);
 * - read clean, or the picture check off: no mark of its own;
 * - its still held on the register now: held as the still is, marked as inherited — on the page
 *   it then follows its still's entry (propagateAdultCheck); with no such entry there, the
 *   Gallery's re-check looks at the clip itself (`sweep`), so it is never held for good.
 *
 * Undefined: no mark. Pure.
 */
export function serverClipAdultMark(
  verdict: ServerClipAdultVerdict | null | undefined,
  stillState: string | null | undefined
): Omit<GalleryAdultCheck, 'at'> | undefined {
  const own = verdict ? ownClipMark(verdict) : undefined;
  const still = stillMark(stillState);
  const mark = strictestAdultCheck(
    own ? { ...own, at: 0 } : undefined,
    still ? { ...still, at: 0 } : undefined
  );
  if (!mark) return undefined;
  const { at: _at, ...rest } = mark;
  return rest;
}

function ownClipMark(verdict: ServerClipAdultVerdict): Omit<GalleryAdultCheck, 'at'> | undefined {
  const read = verdict.read;
  const sha256 = normalizeAdultSha256(read?.sha256);
  const picture = read
    ? {
        picture: {
          flag: read.flag,
          ...(typeof read.score === 'number' ? { score: read.score } : {}),
          ...(read.top?.length ? { frames: read.top.slice(0, 4) } : {}),
        },
      }
    : {};
  if (verdict.state === 'withheld') {
    return {
      state: 'withheld',
      reason: verdict.reason,
      ...picture,
      ...(sha256 ? { sha256 } : {}),
    };
  }
  if (verdict.state === 'pending') {
    const fromRead = read ? adultCheckAfterPictureRead(read, 0) : undefined;
    return {
      state: 'pending',
      sweep: true,
      reason: verdict.reason,
      ...(fromRead?.picture ? { picture: fromRead.picture } : picture),
      ...(sha256 ? { sha256 } : {}),
    };
  }
  // Clear: its own gate's pass after a flag is a mark of its own; a clean read leaves none.
  if (read && read.flag !== 'clean') {
    return { state: 'passed', reason: verdict.reason, ...picture, ...(sha256 ? { sha256 } : {}) };
  }
  return undefined;
}

function stillMark(state: string | null | undefined): Omit<GalleryAdultCheck, 'at'> | undefined {
  if (state === 'withheld') {
    return { state: 'withheld', reason: 'derived from a withheld still', inherited: true };
  }
  if (state === 'pending' || state === 'unchecked') {
    return {
      state: 'pending',
      sweep: true,
      reason: 'its still is held for the adult check',
      inherited: true,
    };
  }
  return undefined;
}
