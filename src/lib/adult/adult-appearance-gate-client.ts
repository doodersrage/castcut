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
import { isExplicitOutcome, withExplicitOutcome, type ExplicitOutcome } from './explicit-check';
import { ADULT_WORDS_MAX_CHARS, adultGraphText } from './adult-check-needed';

/** The words a Gallery entry was made with, for the explicit check (adult content off). */
export function explicitWordsOfEntry(entry: {
  prompt?: string | null;
  workflowJson?: string | null;
}): { prompt?: string; graphText?: string } {
  const prompt = entry.prompt?.trim() ? entry.prompt : undefined;
  const graphText = entry.workflowJson ? adultGraphText(entry.workflowJson) : '';
  return { ...(prompt ? { prompt } : {}), ...(graphText.trim() ? { graphText } : {}) };
}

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
  /** The take's job id: a label on the administrator's list if it is held as explicit. */
  promptId?: string;
  /**
   * The prompt that made it and its graph's text inputs (adultGraphText): with adult content off
   * on the server, adult words ask the explicit question whatever the picture check reads.
   */
  prompt?: string;
  graphText?: string;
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
  // Adult content off on the server: its explicit check (explicit-check.ts), when it applied.
  let explicit: ExplicitOutcome | null = null;
  try {
    // A kept copy of a held picture is not served (/api/gallery/media/[id]): the server reads
    // it itself for the question.
    const durable = isDurableGalleryMediaUrl(input.imageUrl);
    const payload =
      input.clip && byReference
        ? {
            pictureUrl: input.imageUrl,
            ...(input.clip.frames?.length ? { frames: [...input.clip.frames] } : {}),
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
        // The still's own address beside its bytes: the server's explicit check (adult content
        // off) reads the file itself. The server ignores it with adult content on.
        ...(byReference && !input.clip ? { ref: input.imageUrl } : {}),
        ...(input.promptId ? { promptId: input.promptId } : {}),
        ...(input.prompt?.trim() ? { prompt: input.prompt.slice(0, ADULT_WORDS_MAX_CHARS) } : {}),
        ...(input.graphText?.trim()
          ? { graphText: input.graphText.slice(0, ADULT_WORDS_MAX_CHARS) }
          : {}),
        ...(input.shared ? sharedLlmRequestBody(input.shared) : {}),
      }),
    });
    const data = await parseVisionScanApiResponse<{
      available?: boolean;
      why?: string;
      reply?: AdultGateReply | null;
      error?: string;
      explicit?: unknown;
    }>(response);
    if (response.ok) {
      available = data.available !== false;
      why = typeof data.why === 'string' ? data.why : undefined;
      reply = data.reply ?? null;
      explicit = isExplicitOutcome(data.explicit) ? data.explicit : null;
    }
  } catch {
    reply = null;
  }
  return { ...withExplicitOutcome(decide(available, reply, why), explicit), reply };
}
