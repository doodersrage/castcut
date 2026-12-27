import 'server-only';

/**
 * Server: the adult gate on a clip (2026-12-07). The gate is a still's question; a clip the
 * picture check flagged (nudity-classifier.ts) has no adult source to inherit a mark from, so the
 * gate looks at its highest-scoring frames, each as a still. Every frame looked at must read
 * clearly adult (or show nobody) for the clip to pass.
 */

import { decideAdultGate, replyShowsNobody, type AdultGateReply } from './adult-appearance-gate';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import { gateFrameTimes, pictureFrameAt, type PictureInput } from './nudity-classifier-server';

/** At most this many frames are put to the vision model for one clip. */
export const CLIP_GATE_MAX_FRAMES = 3;

/** A frame's answer that keeps the clip: a clear adult read, or nobody in that frame. */
export function frameReplyPasses(reply: AdultGateReply | null): boolean {
  if (!reply) return false;
  // Nobody in the frame, said plainly: an "unsure" about an empty frame is not a pass.
  if (replyShowsNobody(reply)) return true;
  return decideAdultGate({ visionAvailable: true, reply, strongTake: true }).verdict === 'pass';
}

/**
 * Ask the gate's question about a clip's frames — `frames` (seconds: the picture check's
 * highest-scoring ones), or ones picked here. The answer returned is the first frame's that
 * doesn't pass (else the last's); a frame that can't be read is no answer (the clip stays held).
 * Null when `bytes` is a still: the caller asks about it as one.
 */
export async function askAboutClipFrames(
  bytes: PictureInput,
  frames: unknown,
  ask: (imageDataUrl: string) => Promise<AdultGateVisionResult>
): Promise<AdultGateVisionResult | null> {
  const given = Array.isArray(frames)
    ? frames.map(Number).filter(value => Number.isFinite(value))
    : null;
  const { motion, times } = await gateFrameTimes(bytes, given);
  if (!motion) return null;
  let last: AdultGateVisionResult | null = null;
  for (const at of times.slice(0, CLIP_GATE_MAX_FRAMES)) {
    const png = await pictureFrameAt(bytes, at);
    if (!png) return { available: true, reply: null };
    const result = await ask(`data:image/png;base64,${png.toString('base64')}`);
    if (!result.available || !frameReplyPasses(result.reply)) return result;
    last = result;
  }
  return last ?? { available: true, reply: null };
}
