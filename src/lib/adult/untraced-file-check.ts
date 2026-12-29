/**
 * A ComfyUI file no one could be traced to (2026-12-08, the user: "Such a file is treated as
 * unknown source: it goes through the classifier and the gate, and the administrator sees it as
 * pending meanwhile. Other users never get it."). Checked when it is first opened — never by
 * listing ComfyUI's folders:
 *
 * 1. Held ('pending') from that moment, under its file and content hash: it can't leave the app
 *    (films, exports, packages, review links, backups refuse it) and only the administrator sees
 *    it (comfy-file-access-server.ts).
 * 2. The picture check reads it (nudity-classifier.ts). Clean: the hold comes off, unless it is a
 *    still that a job, a Gallery row or a source speaks for: that is asked about too
 *    (still-questions.ts).
 * 3. Flagged: the full adult gate on it (a clip: its highest-scoring frames). A pass takes the
 *    hold off; a fail withholds it from everyone.
 * 4. A read that couldn't run ('unknown': no model, the model switched off with
 *    CASTCUT_NUDITY_CLASSIFIER=off, offline) goes to the adult gate too, as a take does (fail
 *    closed, 2026-12-08). A gate that can't run (no vision model) leaves it held, with why.
 *
 * With the adult gate off (PROMPT_NSFW_GENERATOR_ENABLED unset) it is checked all the same. Only
 * the e2e harness's words-only switch, in a Playwright build, skips the read and the hold
 * (nudityClassifierEnabled); the owner rule still applies.
 *
 * Pure over injected steps (untraced-file-check-server.ts runs them on the server).
 */

import { AGE_PASS_REASON } from './age-passes';
import { nudityReadReason, type NudityRead } from './nudity-classifier';
import type { StillFinding } from './still-questions';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import { replyCouldNotCheck, replyShowsNobody } from './adult-appearance-gate';

/** A check's reason until its first answer. */
export const NEVER_READ = 'waiting for the picture check';
/** In the words of gallery/adult-seal.ts. */
export const FILE_CHANGED = 'its file changed since it was checked';
/** How a reason ends when the adult check gave no answer about the picture. */
const NO_ANSWER = {
  cannotRun: "the adult check can't run here",
  didNotRun: 'the adult check could not run',
  unusable: 'the adult check gave no usable answer',
} as const;
/** The picture read as adult and the check saw nobody: an answer. Held for another look. */
export const SAW_NOBODY = 'the adult check saw nobody';
const because = (flagged: string, end: string) => `${flagged}; ${end}`;

/**
 * Has this check, by its stored reason, had no usable answer yet: no read, no run, or a reply that
 * says nothing? Any other reason, or none, counts as an answer.
 */
export function hadNoUsableAnswer(reason: string | null | undefined): boolean {
  if (!reason) return false;
  if (reason === NEVER_READ || reason === FILE_CHANGED) return true;
  if (reason.includes(`; ${SAW_NOBODY}`)) return false;
  return Object.values(NO_ANSWER).some(end => reason.includes(`; ${end}`));
}

/** Is this stored reason that answer? It stands: the picture isn't asked about again by itself. */
export function sawNobodyIn(reason: string | null | undefined): boolean {
  return Boolean(reason?.endsWith(`; ${SAW_NOBODY}`));
}

/** The reason to keep: "saw nobody" stands until a later look has an answer of its own. */
export function reasonToKeep(before: string | null | undefined, now: string): string {
  return before && sawNobodyIn(before) && hadNoUsableAnswer(now) ? before : now;
}

export type UntracedFileState = 'clear' | 'pending' | 'withheld';

export type UntracedFileVerdict = {
  state: UntracedFileState;
  /** In a few words, for the log and the check's record. */
  reason: string;
  read?: NudityRead;
  /** The gate itself passed it (not only a clean picture read). */
  gated?: boolean;
  /** An adult, but something else on it keeps it waiting (`waits`). */
  waits?: boolean;
  /** What `still` found: kept as the full check's answer. */
  found?: StillFinding;
};

export type UntracedFileSteps = {
  /** Hold the file ('pending' / 'withheld', with its content hash), or take the hold off (null). */
  hold: (state: 'pending' | 'withheld' | null, sha256?: string) => void;
  /** The picture check on the file's bytes. */
  classify: () => Promise<NudityRead>;
  /** The full gate on a flagged file (a clip: these frames, seconds); unset: it can't run here. */
  gate?: (frames: readonly number[]) => Promise<AdultGateVisionResult | null>;
  /** A gate answer that lets it go (clip-frame-gate-server.ts frameReplyPasses). */
  passes: (reply: AdultGateVisionResult['reply']) => boolean;
  /** Why an answer that passes still keeps the file waiting (bare skin on a clothed scene). */
  waits?: (reply: AdultGateVisionResult['reply']) => string | null;
  /**
   * The server can tell the gate was needed (the graph it sent has adult words — P3 ruling 5): a
   * clean picture read alone doesn't let it go.
   */
  needsGate?: boolean;
  /**
   * The questions about a still that no clean read answers (still-questions.ts). Null: it goes by
   * the steps above (a clip, or one the gate asks about both questions anyway).
   */
  still?: (read: NudityRead) => Promise<StillFinding | null>;
};

/** The reason of a file the gate itself passed. */
export const GATE_PASSED_REASON = AGE_PASS_REASON;

export async function checkUntracedFile(steps: UntracedFileSteps): Promise<UntracedFileVerdict> {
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
  // Flagged, or not read at all: the full adult gate decides.
  const flagged = nudityReadReason(read);
  if (steps.still) {
    steps.hold('pending', read.sha256);
    let found: StillFinding | null;
    try {
      found = await steps.still(read);
    } catch {
      return { state: 'pending', reason: because(flagged, NO_ANSWER.didNotRun), read };
    }
    if (found) return stillVerdict(steps, read, flagged, found);
  }
  if (read.flag === 'clean' && !steps.needsGate) {
    steps.hold(null);
    return { state: 'clear', reason: flagged, read };
  }
  steps.hold('pending', read.sha256);
  if (!steps.gate) {
    return { state: 'pending', reason: because(flagged, NO_ANSWER.cannotRun), read };
  }
  let result: AdultGateVisionResult | null;
  try {
    result = await steps.gate(read.top ?? []);
  } catch {
    result = null;
  }
  if (!result || !result.available) {
    const why = result?.why ? ` (${result.why})` : '';
    return { state: 'pending', reason: because(flagged, `${NO_ANSWER.didNotRun}${why}`), read };
  }
  // Bare skin counts, whoever it did or didn't count.
  const waits = steps.waits?.(result.reply);
  if (waits) return { state: 'pending', reason: waits, read, waits: true };
  // "Nobody shown" on a picture the picture check flagged: held for another look, not cleared.
  if (read.flag === 'adult' && replyShowsNobody(result.reply)) {
    return { state: 'pending', reason: because(flagged, SAW_NOBODY), read };
  }
  if (steps.passes(result.reply)) {
    steps.hold(null);
    return { state: 'clear', reason: GATE_PASSED_REASON, read, gated: true };
  }
  // No answer it can use: couldn't check, held for another look (not withheld for good).
  if (replyCouldNotCheck(result.reply)) {
    return { state: 'pending', reason: because(flagged, NO_ANSWER.unusable), read };
  }
  steps.hold('withheld', read.sha256);
  return {
    state: 'withheld',
    reason: 'it did not read as clearly adult',
    read,
  };
}

function stillVerdict(
  steps: UntracedFileSteps,
  read: NudityRead,
  flagged: string,
  found: StillFinding
): UntracedFileVerdict {
  const { state, why } = found;
  if (state === 'clear') {
    steps.hold(null);
    // (A clean read stays on record as that; the answer is kept beside it.)
    const reason = read.flag === 'clean' && !steps.needsGate ? flagged : GATE_PASSED_REASON;
    return { state, reason, read, gated: true, found };
  }
  if (state === 'withheld') {
    steps.hold('withheld', read.sha256);
    return { state, reason: why, read, found };
  }
  // No answer yet, in the words that are looked for (hadNoUsableAnswer).
  const reason =
    why === NO_ANSWER.unusable || why.startsWith(NO_ANSWER.didNotRun) ? because(flagged, why) : why;
  return { state, reason, read, found };
}
