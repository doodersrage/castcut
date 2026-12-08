import { resolveVisionModel } from '@/lib/vision/model-auto';
import { chatCompletion, visionCompletion } from '../llm/client';
import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  type LlmRequestOptions,
} from '../llm/request-options';
import {
  gestureVisionPrompt,
  MAX_STILL_VISION_QUESTIONS,
  parseGestureAnswers,
  type GestureAnswer,
  type GestureQuestion,
  type GestureVisionUnchecked,
} from './gesture';
import { parseRealismReply, realismVisionPrompt } from '../still/realism';
import { llmFailureReason, type LlmFallbackReason } from '../llm/fallback-tally';
import {
  decidePlace,
  PLACE_DESCRIBE_PROMPT,
  placeJudgePrompt,
  type PlaceVerdict,
} from '../still/place';
import { llmForPictures } from '@/lib/adult/held-picture-llm-server';

/**
 * Server: ask the vision model the pose check's yes/no questions about a still (the beat's
 * gesture questions and the posture question), all in one call — and, when `realism` is set, the
 * realism rating (`still-realism.ts`) in the same request but as its own model call: folded into
 * the question prompt it stopped seeing computer-made stills (2026-10-04: caught 4 of 20 merged,
 * 15 of 20 alone). `answers` null when nothing was asked or the reply can't be read; both null
 * when no vision model is set up. A failed realism call is null (never a miss). `unchecked` says
 * why each part asked got no answer (the LLM off, no vision model, busy, unreadable) — a part
 * that couldn't answer is never read as passing.
 */
export async function askGestureVision(options: {
  imageDataUrl: string;
  questions: GestureQuestion[];
  realism?: boolean;
  /** The slot's planned place: also ask where the still was taken (still-place.ts). */
  place?: string;
  /** What happens there (the beat), for the place judge. */
  moment?: string;
  llm?: LlmRequestOptions;
}): Promise<{
  answers: GestureAnswer[] | null;
  realism: number | null;
  place: PlaceVerdict | null;
  unchecked?: GestureVisionUnchecked;
}> {
  // A picture held for the adult check: the server's own LLM only (held-picture-llm-server.ts).
  const llm = llmForPictures(options.llm, [options.imageDataUrl]);
  const questions = options.questions.slice(0, MAX_STILL_VISION_QUESTIONS);
  const realism = options.realism === true;
  const planned = options.place?.trim();
  const none = { answers: null, realism: null, place: null };
  if (questions.length === 0 && !realism && !planned) return none;
  // Every part asked, unanswered for one reason.
  const all = (reason: LlmFallbackReason): GestureVisionUnchecked => ({
    ...(questions.length ? { answers: reason } : {}),
    ...(realism ? { realism: reason } : {}),
    ...(planned ? { place: reason } : {}),
  });
  if (!resolveRequestLlmEnabled(llm)) return { ...none, unchecked: all('off') };
  const model = await resolveVisionModel(llm);
  if (!model) return { ...none, unchecked: all('novision') };
  const unchecked: GestureVisionUnchecked = {};
  const ask = (textPrompt: string, maxTokens: number) =>
    visionCompletion({
      systemPrompt: '',
      textPrompt,
      imageDataUrl: options.imageDataUrl,
      maxTokens,
      temperature: 0,
      model,
      endpoint: resolveRequestLlmEndpoint(llm),
      usageContext: { route: 'pose-gesture' },
    });
  const answers =
    questions.length > 0
      ? parseGestureAnswers(await ask(gestureVisionPrompt(questions), 300), questions)
      : null;
  if (questions.length > 0 && !answers) unchecked.answers = 'unreadable';
  const rating = realism
    ? await ask(realismVisionPrompt(), 60)
        .then(reply => {
          const read = parseRealismReply(reply);
          if (read === null) unchecked.realism = 'unreadable';
          return read;
        })
        .catch((error: unknown) => {
          unchecked.realism = llmFailureReason(error);
          return null;
        })
    : null;
  // Describe, then judge text-only on the same model, as calibrated. A failed call is no verdict.
  const place = planned
    ? await ask(PLACE_DESCRIBE_PROMPT, 120)
        .then(async seen =>
          decidePlace(
            seen,
            await chatCompletion({
              messages: [
                { role: 'user', content: placeJudgePrompt(planned, seen.trim(), options.moment) },
              ],
              maxTokens: 5,
              temperature: 0,
              model,
              endpoint: resolveRequestLlmEndpoint(llm),
              usageContext: { route: 'pose-gesture' },
            })
          )
        )
        .then(verdict => {
          if (!verdict) unchecked.place = 'unreadable';
          return verdict;
        })
        .catch((error: unknown) => {
          unchecked.place = llmFailureReason(error);
          return null;
        })
    : null;
  return {
    answers,
    realism: rating,
    place,
    ...(Object.keys(unchecked).length ? { unchecked } : {}),
  };
}
