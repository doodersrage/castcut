/**
 * Prompt recipes on the server (issue #134, option B): the shared step loop (recipe-steps.ts) with
 * the server's steps. Lint, fix and compact call the functions their routes call (/api/lint,
 * /api/fix, /api/compact), with the same trimming and refusals, so a recipe run here reads as one
 * run in the page.
 *
 * The queue step queues the prompt as POST /api/comfyui queues one (queueTakeToComfyUi), with no
 * page runtime: the server's own ComfyUI (COMFYUI_API_URL or its pool, server/engine-addresses.ts)
 * and its own workflow (COMFYUI_WORKFLOW_JSON / _PATH, else the minimal graph). A request never
 * names the address. Not here, by design (they are the page's): the page's workflow and LoRA
 * settings, the VRAM guard, holding a Best job until ComfyUI is idle, live previews and filing
 * the job in the page's Gallery (Gallery → Import completed host jobs brings it in).
 *
 * Nothing here may import recipes.ts (page code).
 */
import { normalizeComfyModel } from '../comfy-models';
import { cancelComfyPrompt } from '../comfyui/comfy-utility-graph-server';
import type { ComfyReader } from '../comfyui/graph-file-access-server';
import { queueTakeToComfyUi } from '../comfyui/queue-take-server';
import { RequestAbandonedError, throwIfAbandoned } from '../server/request-abort';
import { compactPromptToLimit } from './compact-prompt';
import { normalizeDetailLevel } from './detail-level';
import { lintPrompt } from './diagnostics';
import { fixPromptRules } from './fix';
import {
  runRecipeSteps,
  type PromptRecipeStep,
  type RecipeRunResult,
  type RecipeStepRunners,
} from './recipe-steps';

/** The page's word for a job ComfyUI did not take with no reason given (recipes.ts). */
const NOT_TAKEN = 'ComfyUI did not take the job';

function requiredPrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) throw new Error('Prompt is required.');
  return trimmed;
}

export type ServerRecipeContext = {
  /** The request's abort signal: no step starts once it has aborted, and a job queued as it did is taken back. */
  signal?: AbortSignal;
  /** Whose files the queued graph may load (the request's; comfyReaderOf). Unset: the work's own. */
  fileReader?: ComfyReader;
  /** How the queue step reaches ComfyUI (tests record it); queueTakeToComfyUi otherwise. */
  queueTake?: typeof queueTakeToComfyUi;
  /** How a job queued for a page that went away is taken back (tests); cancelComfyPrompt otherwise. */
  cancel?: typeof cancelComfyPrompt;
};

/** The server's steps for one request: the routes' own functions, called in-process. */
export function serverRecipeStepsFor(context: ServerRecipeContext = {}): RecipeStepRunners {
  const { signal } = context;
  const queueTake = context.queueTake ?? queueTakeToComfyUi;
  const cancel = context.cancel ?? cancelComfyPrompt;
  const notAbandoned = () => throwIfAbandoned(signal, 'The recipe');
  return {
    // As /api/lint: no hints from a recipe, the prompt trimmed.
    lint: async prompt => {
      notAbandoned();
      const trimmed = prompt.trim();
      if (!trimmed) throw new Error('Provide hints and/or prompt to lint.');
      return lintPrompt({ hints: '', prompt: trimmed });
    },
    fix: async prompt => {
      notAbandoned();
      return fixPromptRules({ prompt: requiredPrompt(prompt) });
    },
    compact: async (prompt, model) => {
      notAbandoned();
      return compactPromptToLimit(
        requiredPrompt(prompt),
        normalizeComfyModel(model),
        normalizeDetailLevel(undefined)
      );
    },
    // As POST /api/comfyui with { prompt, model } and no runtime: the server's configured ComfyUI.
    queue: async (prompt, model) => {
      notAbandoned();
      const trimmed = requiredPrompt(prompt);
      const queued = await queueTake(
        { prompt: trimmed, model },
        trimmed,
        context.fileReader !== undefined ? { fileReader: context.fileReader } : {}
      );
      if (!queued.ok || !queued.promptId) {
        throw new Error(queued.error?.trim() || NOT_TAKEN);
      }
      if (signal?.aborted) {
        // The page went while the job was being queued: take back this job only, by its id.
        if (queued.comfyUrl) await cancel(queued.comfyUrl, queued.promptId, 'recipe');
        throw new RequestAbandonedError('The recipe');
      }
      return { promptId: queued.promptId };
    },
  };
}

/** The server's steps with no request (tests, and callers with nothing to stop them). */
export const serverRecipeSteps: RecipeStepRunners = serverRecipeStepsFor();

/** Run a recipe on the server. The model is untrusted: it is normalised as /api/compact does. */
export async function runPromptRecipeOnServer(
  prompt: string,
  steps: PromptRecipeStep[],
  model: unknown,
  runners: RecipeStepRunners = serverRecipeSteps
): Promise<RecipeRunResult> {
  const safeModel = normalizeComfyModel(typeof model === 'string' ? model : undefined);
  return runRecipeSteps(prompt, steps, safeModel, runners);
}
