import { namedVisionModel, resolveVisionModel } from '@/lib/vision/model-auto';
import {
  adultGateVisionPrompt,
  ORDINARY_PICTURE_PROMPT,
  parseAdultGateReply,
  type AdultGateReply,
} from './adult-appearance-gate';
import { LlmReplyUnreadableError, visionCompletion } from '../llm/client';
import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  serverOwnLlmOptions,
  type LlmRequestOptions,
} from '../llm/request-options';

export type AdultGateVisionResult = {
  /** A vision model is configured (or found on the LLM server). */
  available: boolean;
  /** Why not, when `available` is false. */
  why?: string;
  /** The model's answer; null when the call failed or the reply could not be read. */
  reply: AdultGateReply | null;
  model?: string;
  /** Raw reply text (capped), for the log. */
  text?: string;
};

/**
 * Server: ask the vision model the adult-appearance question about one still. `available`
 * false (with `why`) when the LLM is off or no vision model is set up or found — the gate then
 * withholds the still. A failed call with a model set up is `reply: null` (uncertain, withheld);
 * for the server's own checks (`own`) one that brought no reply counts as not available.
 * Always the server's own LLM (2026-12-08): the picture is held until this answers, so a provider,
 * address, key or model the page named is never used — only "the LLM off" is kept.
 */
export async function askAdultAppearanceVision(options: {
  imageDataUrl: string;
  llm?: LlmRequestOptions;
  /** A clothed-mood still: also ask whether anyone's chest, genitals or buttocks are bare. */
  clothed?: boolean;
  /** Ask only whether it is clearly an ordinary picture of dressed people (still-questions.ts). */
  ordinary?: boolean;
  /** The server's own check of a file: with no reply from the model, it couldn't be asked. */
  own?: boolean;
  /**
   * Asked by the server's own idea: only the model its settings name, and ComfyUI isn't asked for
   * room. When that fails, it couldn't be asked.
   */
  quiet?: boolean;
  /** A nude adult still: also ask the anatomy question (anatomy-check.ts). */
  anatomy?: import('./anatomy-check').AnatomyAsk | null;
  /**
   * The still as a ComfyUI view URL: with the anatomy question, the crop check runs too
   * (anatomy-crops-server.ts) — a second opinion the whole-picture answer misses.
   */
  comfyImageUrl?: string;
  comfyUrl?: string;
}): Promise<AdultGateVisionResult> {
  const llm = serverOwnLlmOptions(options.llm);
  if (!resolveRequestLlmEnabled(llm))
    return { available: false, why: 'the LLM is off', reply: null };
  const model = options.quiet ? namedVisionModel() : await resolveVisionModel(llm);
  if (!model) return { available: false, why: 'no vision model found', reply: null };
  try {
    const text = await visionCompletion({
      systemPrompt: '',
      textPrompt: options.ordinary
        ? ORDINARY_PICTURE_PROMPT
        : adultGateVisionPrompt({
            clothed: options.clothed === true,
            anatomy: options.anatomy ?? null,
          }),
      imageDataUrl: options.imageDataUrl,
      maxTokens: 200,
      temperature: 0,
      model,
      ...(options.quiet ? { keepComfyMemory: true } : {}),
      endpoint: resolveRequestLlmEndpoint(llm),
      usageContext: { route: 'adult-check' },
    });
    const reply = parseAdultGateReply(text);
    // The crop check, when the whole picture read as adult and not already a mismatch: a woman's
    // extra penis given to the man beside her, a man's missing one filled in (anatomy-check.ts).
    if (
      reply &&
      options.anatomy &&
      !options.clothed &&
      options.comfyImageUrl &&
      reply.answer === 'yes' &&
      reply.anatomy !== 'mismatch'
    ) {
      const { anatomyFromCrops } = await import('./anatomy-crops-server');
      const comma = options.imageDataUrl.indexOf(',');
      const crops = await anatomyFromCrops({
        imageUrl: options.comfyImageUrl,
        image: Buffer.from(options.imageDataUrl.slice(comma + 1), 'base64'),
        ...(options.comfyUrl ? { comfyUrl: options.comfyUrl } : {}),
        llm,
        ...(reply.people ? { peopleInPhoto: reply.people } : {}),
      });
      if (crops === 'mismatch') reply.anatomy = 'mismatch';
    }
    return { available: true, reply, model, text: text?.slice(0, 400) };
  } catch (error) {
    if ((options.own || options.quiet) && !(error instanceof LlmReplyUnreadableError))
      return { available: false, why: 'the vision model did not answer', reply: null };
    return { available: true, reply: null, model };
  }
}
