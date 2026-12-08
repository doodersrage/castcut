import type { AnatomyAsk } from './anatomy-check';
import {
  adultGateCouldNotRun,
  decideAdultGate,
  decideBackdropGate,
  type AdultGateDecision,
  type AdultGateReply,
} from './adult-appearance-gate';
import { sharedLlmRequestBody } from '../llm/request-options';
import type { SharedToolSettings } from '../settings/cache';
import {
  parseVisionScanApiResponse,
  prepareVisionScanImagePayload,
  resolveStillFileForVisionScan,
} from '../vision/scan-still';
import { judgeStillBackdrop } from '../checks/still-backdrop';
import { measureStillBackdrop } from '../checks/still-backdrop-client';
import { isDurableGalleryMediaUrl } from '../gallery/media-client';

type VisionShared = Pick<
  SharedToolSettings,
  | 'sessionLlmTemperature'
  | 'sessionAllowTemplateFallback'
  | 'sessionLlmModel'
  | 'sessionLlmVisionModel'
  | 'sessionLlmEnabled'
  | 'sessionLlmProvider'
  | 'sessionLlmApiKey'
>;

/**
 * Ask `/api/adult-check` about one landed adult still and decide (adult-appearance-gate.ts).
 * A still it can't check — the LLM switched off, no vision model — is withheld at once. Any other
 * failure — the still could not be read, the route failed — is uncertain, and uncertain is withheld.
 */
export async function checkStillAdultAppearance(input: {
  imageUrl: string;
  /** This take already used the stronger age sentence. */
  strongTake: boolean;
  /** The still must stay clothed (Day Suggestive): the bare-skin question is asked too. */
  clothed?: boolean;
  /** This take already used the strong coverage line. */
  coveredTake?: boolean;
  /** This take was already the redo for a still with no scene. */
  backdropTake?: boolean;
  /** The moment's place (a place meant to be white is never judged as "no scene"). */
  place?: string;
  /** A nude still: the anatomy question is asked too (anatomy-check.ts). */
  anatomy?: AnatomyAsk | null;
  /** This take is already the anatomy redo. */
  anatomyTake?: boolean;
  /** Not a Short / Story still (the Gallery's re-check): no "no scene" test, only the question. */
  skipBackdrop?: boolean;
  /**
   * A clip (the picture check flagged it — nudity-classifier.ts): the server asks the question
   * about its frames — `frames` (seconds; its highest-scoring ones), or ones it picks.
   */
  clip?: { frames?: readonly number[] };
  shared?: VisionShared;
}): Promise<AdultGateDecision & { reply: AdultGateReply | null }> {
  const byReference =
    input.imageUrl.startsWith('/api/comfyui/view?') ||
    input.imageUrl.startsWith('/api/gallery/media/');
  // No scene (the plate handed back, a white void): pixels first, no vision call needed.
  const noScene =
    input.skipBackdrop || input.clip
      ? null
      : decideBackdropGate(
          judgeStillBackdrop(await measureStillBackdrop(input.imageUrl), { place: input.place }),
          input.backdropTake === true
        );
  if (noScene) return { ...noScene, reply: null };
  const decide = (visionAvailable: boolean, reply: AdultGateReply | null, why?: string) =>
    decideAdultGate({
      visionAvailable,
      ...(why ? { unavailableWhy: why } : {}),
      reply,
      strongTake: input.strongTake,
      clothed: input.clothed === true,
      coveredTake: input.coveredTake === true,
      anatomy: Boolean(input.anatomy) && input.clothed !== true,
      anatomyTake: input.anatomyTake === true,
    });
  if (input.shared?.sessionLlmEnabled === false) {
    return { ...decide(false, null, 'the LLM is off'), reply: null };
  }
  let available = true;
  let why: string | undefined;
  let reply: AdultGateReply | null = null;
  let serverRecord: { state?: string; reason?: string } | null = null;
  try {
    // A kept copy of a held picture is not served (/api/gallery/media/[id]): the server reads
    // it itself for the question.
    const durable = isDurableGalleryMediaUrl(input.imageUrl);
    // By reference (a ComfyUI file, a kept copy): the server reads the file itself and records
    // what it found for that content (adult-check-record.ts) — its record, not this page, decides
    // the picture's holds. Bytes only for a picture the server can't name (a cloud engine's).
    const payload = byReference
      ? {
          pictureUrl: input.imageUrl,
          ...(input.clip?.frames?.length ? { frames: [...input.clip.frames] } : {}),
        }
      : durable
        ? { durableUrl: input.imageUrl }
        : await prepareVisionScanImagePayload(
            await resolveStillFileForVisionScan({
              file: null,
              urls: [input.imageUrl],
              fallbackName: 'adult-check-still.png',
            })
          );
    const response = await fetch('/api/adult-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        ...payload,
        ...(input.clothed ? { clothed: true } : {}),
        ...(input.anatomy && !input.clothed ? { anatomy: input.anatomy } : {}),
        ...(input.anatomy && !input.clothed && input.imageUrl.startsWith('/api/comfyui/view?')
          ? { comfyImageUrl: input.imageUrl }
          : {}),
        // The check runs on the server's own LLM: no provider, key or model is sent — only
        // "the LLM off for this browser" (/api/adult-check ignores the rest anyway).
        ...(input.shared && sharedLlmRequestBody(input.shared).llmEnabled === false
          ? { llmEnabled: false }
          : {}),
      }),
    });
    const data = await parseVisionScanApiResponse<{
      available?: boolean;
      why?: string;
      reply?: AdultGateReply | null;
      error?: string;
      record?: { state?: string; reason?: string };
    }>(response);
    if (response.ok) {
      available = data.available !== false;
      why = typeof data.why === 'string' ? data.why : undefined;
      reply = data.reply ?? null;
      serverRecord = data.record ?? null;
    }
  } catch {
    reply = null;
  }
  return { ...serverRecordDecides(decide(available, reply, why), serverRecord), reply };
}

/**
 * The server's record has the last word (2026-12-08): what this page decided can only be made
 * stricter by it — withheld there is withheld here; still waiting there (it couldn't decide yet)
 * is "held while the server checks" here, never a pass the page made on its own.
 */
export function serverRecordDecides(
  decision: AdultGateDecision,
  record: { state?: string; reason?: string } | null
): AdultGateDecision {
  if (!record || decision.verdict !== 'pass') return decision;
  if (record.state === 'withheld') {
    return {
      verdict: 'withhold',
      reason: record.reason ?? 'withheld by the server’s check',
      cause: 'age',
    };
  }
  if (record.state === 'pending' || record.state === 'review') {
    return adultGateCouldNotRun('held while the server checks');
  }
  return decision;
}
