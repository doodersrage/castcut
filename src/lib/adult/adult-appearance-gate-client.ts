import type { AnatomyAsk } from './anatomy-check';
import {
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
  try {
    // A kept copy of a held picture is not served (/api/gallery/media/[id]): the server reads
    // it itself for the question.
    const durable = isDurableGalleryMediaUrl(input.imageUrl);
    // A still by reference too (P3): the server reads the file itself, so its verdict counts
    // when the take's hold is lifted. Too large to read that way (400): sent as bytes, and the
    // server then checks it again itself before the hold comes off.
    const stillByReference =
      !input.clip && !durable && input.imageUrl.startsWith('/api/comfyui/view?');
    const bytesPayload = async () =>
      prepareVisionScanImagePayload(
        await resolveStillFileForVisionScan({
          file: null,
          urls: [input.imageUrl],
          fallbackName: 'adult-check-still.png',
        })
      );
    const payload =
      input.clip && byReference
        ? {
            pictureUrl: input.imageUrl,
            ...(input.clip.frames?.length ? { frames: [...input.clip.frames] } : {}),
          }
        : durable
          ? { durableUrl: input.imageUrl }
          : stillByReference
            ? { pictureUrl: input.imageUrl }
            : await bytesPayload();
    const ask = (sent: object) =>
      fetch('/api/adult-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          ...sent,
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
    let response = await ask(payload);
    if (stillByReference && response.status === 400) response = await ask(await bytesPayload());
    const data = await parseVisionScanApiResponse<{
      available?: boolean;
      why?: string;
      reply?: AdultGateReply | null;
      error?: string;
    }>(response);
    if (response.ok) {
      available = data.available !== false;
      why = typeof data.why === 'string' ? data.why : undefined;
      reply = data.reply ?? null;
    }
  } catch {
    reply = null;
  }
  return { ...decide(available, reply, why), reply };
}
