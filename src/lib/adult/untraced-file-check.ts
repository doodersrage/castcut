/**
 * A ComfyUI file no one could be traced to (2026-12-08, the user: "Such a file is treated as
 * unknown source: it goes through the classifier and the gate, and the administrator sees it as
 * pending meanwhile. Other users never get it."). Checked when it is first opened — never by
 * listing ComfyUI's folders:
 *
 * 1. Held ('pending') from that moment, under its file and content hash: it can't leave the app
 *    (films, exports, packages, review links, backups refuse it) and only the administrator sees
 *    it (comfy-file-access-server.ts).
 * 2. The picture check reads it (nudity-classifier.ts). Clean: the hold comes off.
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

import { nudityReadReason, type NudityRead } from './nudity-classifier';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import { replyCouldNotCheck, replyShowsNobody } from './adult-appearance-gate';

export type UntracedFileState = 'clear' | 'pending' | 'withheld';

export type UntracedFileVerdict = {
  state: UntracedFileState;
  /** In a few words, for the log and the check's record. */
  reason: string;
  read?: NudityRead;
  /** The gate itself passed it (not only a clean picture read). */
  gated?: boolean;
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
  /**
   * The server can tell the gate was needed (the graph it sent has adult words — P3 ruling 5): a
   * clean picture read alone doesn't let it go.
   */
  needsGate?: boolean;
};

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
  if (read.flag === 'clean' && !steps.needsGate) {
    steps.hold(null);
    return { state: 'clear', reason: nudityReadReason(read), read };
  }
  steps.hold('pending', read.sha256);
  // Flagged, or not read at all: the full adult gate decides.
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
  // "Nobody shown" on a picture the picture check flagged: held for another look, not cleared.
  if (read.flag === 'adult' && replyShowsNobody(result.reply)) {
    return { state: 'pending', reason: `${flagged}; the adult check saw nobody`, read };
  }
  if (steps.passes(result.reply)) {
    steps.hold(null);
    return { state: 'clear', reason: 'the adult check passed it', read, gated: true };
  }
  // No answer it can use: couldn't check, held for another look (not withheld for good).
  if (replyCouldNotCheck(result.reply)) {
    return { state: 'pending', reason: `${flagged}; the adult check gave no usable answer`, read };
  }
  steps.hold('withheld', read.sha256);
  return {
    state: 'withheld',
    reason: 'it did not read as clearly adult',
    read,
  };
}
