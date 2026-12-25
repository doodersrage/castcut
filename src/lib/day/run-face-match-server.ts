/**
 * One face reading per take on a server run (Castcut nodes review, 2026-12-21, item 2): the run's
 * checks (run-checks-server.ts checkServerTake) and its Auto-review (run-review-server.ts) both
 * measure the take against the plate, one after the other. Same plate, same still: the review
 * reads the outcome the checks got rather than asking ComfyUI again.
 */
import { parseComfyViewRef, type ComfyImageRef } from '@/lib/comfyui/comfy-utility-graph-server';
import { measureFaceMatchInComfy } from '@/lib/face/match-server';

/** Takes remembered: the run checks and reviews a take before the next lands. */
const REMEMBERED_TAKES = 8;

function fileKey(ref: ComfyImageRef): string {
  return JSON.stringify([ref.type ?? '', ref.subfolder ?? '', ref.filename]);
}

/**
 * The face match a run shares between its checks and its Auto-review, remembered by the plate's
 * and the still's ComfyUI files. The outcome is kept as it came back — a reading, "unavailable",
 * or the error — so each path keeps its own handling of it: the checks turn any error into
 * "could not check"; the review skips a still with no face and passes other errors on. A failed
 * or timed-out reading is replayed as that failure, never taken again as a pass. Kept in memory
 * for this run only; nothing is stored.
 */
export function takeFaceMatchMemo(
  measure: typeof measureFaceMatchInComfy = measureFaceMatchInComfy
): typeof measureFaceMatchInComfy {
  const readings = new Map<string, ReturnType<typeof measureFaceMatchInComfy>>();
  return input => {
    const reference = parseComfyViewRef(input.referenceUrl);
    const image = parseComfyViewRef(input.imageUrl);
    // Not ComfyUI files, or a call a page can abandon: measured as asked.
    if (!reference || !image || input.signal) return measure(input);
    const key = JSON.stringify([fileKey(reference), fileKey(image), input.comfyUrl ?? '']);
    const known = readings.get(key);
    if (known) return known;
    const reading = measure(input);
    readings.set(key, reading);
    while (readings.size > REMEMBERED_TAKES) {
      readings.delete(readings.keys().next().value!);
    }
    return reading;
  };
}
