/**
 * Compose transfer scan: the vision model names what is on each picture, and the instruction is
 * built from those names (compose-picture-words.ts). Server-only: do not import from 'use client'
 * modules.
 */

import 'server-only';

import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  resolveRequestLlmModel,
  type LlmRequestOptions,
} from '@/lib/llm/request-options';
import { mapWithConcurrency } from '@/lib/queue/concurrency';
import { getLlmMaxInflight } from '@/lib/llm/backpressure';
import { chatCompletion, visionCompletion } from '@/lib/llm/client';
import { resolveVisionModel } from '@/lib/vision/model-auto';
import { normalizeImageDataUrl } from '@/lib/specialized/image-prompt-generator';
import {
  COMPOSE_MOVE_KINDS,
  COMPOSE_PICTURE_SYSTEM_PROMPT,
  composeCompletedInstruction,
  composeMovesFromWords,
  composeRecipeInstruction,
  composeRecipeMoves,
  extractJsonObject,
  normalizeComposePictureFacts,
  type ComposeMove,
  type ComposePictureFacts,
  type ComposeTransferScanPart,
} from '@/lib/prompt/compose-picture-words';
import type { ComposeTransferRecipe } from '@/lib/prompt/compose-transfer-scan-shared';

export type ComposeTransferScanImage = {
  image: string;
  mimeType?: string;
  /** 1-based Image N label */
  index: number;
};

async function readPicture(
  picture: ComposeTransferScanImage,
  model: string,
  llm?: LlmRequestOptions
): Promise<ComposePictureFacts> {
  for (const temperature of [0.2, 0]) {
    const reply = await visionCompletion({
      systemPrompt: COMPOSE_PICTURE_SYSTEM_PROMPT,
      textPrompt: 'Name what is visible in this photo. Return only the JSON.',
      imageDataUrl: normalizeImageDataUrl(picture.image, picture.mimeType),
      maxTokens: 900,
      temperature,
      model,
      endpoint: resolveRequestLlmEndpoint(llm),
      usageContext: { route: 'compose-transfer-scan' },
    });
    const facts = normalizeComposePictureFacts(reply);
    if (facts) return facts;
  }
  throw new Error(`The vision model gave no usable answer for Image ${picture.index}.`);
}

/** What comes from a picture the words name without a noun we know ("make her look like Image 2"). */
async function askWhatMoves(
  instruction: string,
  images: number[],
  llm?: LlmRequestOptions
): Promise<ComposeMove[]> {
  try {
    const reply = await chatCompletion({
      maxTokens: 160,
      temperature: 0,
      model: resolveRequestLlmModel(llm),
      endpoint: resolveRequestLlmEndpoint(llm),
      usageContext: { route: 'compose-transfer-scan' },
      messages: [
        {
          role: 'system',
          content: `An instruction edits Image 1 with something from other images. Say what it takes from each image asked about. Return ONLY JSON, image number to a list, like {"2":["clothes"]}.
Allowed words: ${COMPOSE_MOVE_KINDS.join(', ')}. "face" means the whole face; a beard or make-up alone is none of these. Use [] when none fits. Do not guess.`,
        },
        { role: 'user', content: `Instruction: ${instruction}\nImages: ${images.join(', ')}` },
      ],
    });
    const answer = extractJsonObject(reply) ?? {};
    return images.flatMap(image => {
      const kinds = Array.isArray(answer[image]) ? (answer[image] as unknown[]) : [];
      return COMPOSE_MOVE_KINDS.filter(kind => kinds.includes(kind)).map(kind => ({
        image,
        kind,
        words: instruction,
      }));
    });
  } catch {
    // The caller reports these pictures as not understood.
    return [];
  }
}

export type ComposeTransferScanResult = {
  prompt: string;
  /** What was seen, per picture: the page sends it back instead of the picture next time. */
  parts: ComposeTransferScanPart[];
  /** Pictures nothing could be named from: what they bring isn't clear, or the recipe has no use for them. */
  unnamed: number[];
};

/**
 * `instruction`: complete these words with names. Without one: write the recipe's instruction, with
 * `extra` words after it. Pictures in `known` were read before and are not read again.
 */
export async function runComposeTransferScan(options: {
  images: ComposeTransferScanImage[];
  known?: ComposeTransferScanPart[];
  recipe: ComposeTransferRecipe;
  instruction?: string;
  extra?: string;
  llm?: LlmRequestOptions;
}): Promise<ComposeTransferScanResult> {
  const { images, known = [], recipe, llm } = options;
  const indexes = new Set([...images, ...known].map(entry => entry.index));
  if (!indexes.has(1) || indexes.size < 2) {
    throw new Error('Add at least Image 1 and one donor (Image 2–4) before a transfer scan.');
  }

  let read: ComposeTransferScanPart[] = [];
  if (images.length) {
    if (!resolveRequestLlmEnabled(llm)) {
      throw new Error(
        llm?.llmEnabled === false
          ? 'The language model is off for this browser.'
          : 'No vision model is set up.'
      );
    }
    const model = await resolveVisionModel(llm);
    if (!model) throw new Error('No vision model is set up.');
    read = await mapWithConcurrency(images, getLlmMaxInflight(), async picture => ({
      index: picture.index,
      facts: await readPicture(picture, model, llm),
    }));
  }
  const fresh = new Set(read.map(part => part.index));
  const parts = [...read, ...known.filter(part => !fresh.has(part.index))].sort(
    (a, b) => a.index - b.index
  );

  const instruction = options.instruction?.trim();
  if (!instruction) {
    const extra = options.extra?.trim();
    const written = composeRecipeInstruction(parts, recipe);
    const used = new Set(composeRecipeMoves(recipe, parts).map(move => move.image));
    const unnamed = parts.map(part => part.index).filter(index => index > 1 && !used.has(index));
    return { prompt: extra ? `${written} ${extra}` : written, parts, unnamed };
  }

  const donors = parts.map(part => part.index).filter(index => index > 1);
  const asked = composeMovesFromWords(instruction, donors);
  let moves = asked.silent ? composeRecipeMoves(recipe, parts) : asked.moves;
  let unsure = asked.unsure;
  if (unsure.length && resolveRequestLlmEnabled(llm)) {
    const answered = await askWhatMoves(instruction, unsure, llm);
    moves = [...moves, ...answered];
    unsure = unsure.filter(image => !answered.some(move => move.image === image));
  }
  const completed = composeCompletedInstruction(instruction, parts, moves);
  return {
    prompt: completed.prompt,
    parts,
    unnamed: [...new Set([...unsure, ...completed.unnamed])].sort(),
  };
}
