/**
 * Prompt recipes on the server (issue #134, option B): the shared step loop (recipe-steps.ts) with
 * the server's steps. Lint, fix and compact call the functions their routes call (/api/lint,
 * /api/fix, /api/compact), with the same trimming and refusals, so a recipe run here reads as one
 * run in the page.
 *
 * The queue step is not on the server yet: a recipe with one is refused before any step runs
 * (RECIPE_QUEUE_NOT_ON_SERVER). Nothing here may import recipes.ts (page code).
 */
import { normalizeComfyModel } from '../comfy-models';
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

export const RECIPE_QUEUE_NOT_ON_SERVER =
  'The queue step is not available on the server yet: run lint, fix and compact here, or run ' +
  'the whole recipe from the page (Settings → Advanced → Prompt recipes).';

function requiredPrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) throw new Error('Prompt is required.');
  return trimmed;
}

/** The server's steps: the routes' own functions, called in-process. */
export const serverRecipeSteps: RecipeStepRunners = {
  // As /api/lint: no hints from a recipe, the prompt trimmed.
  lint: async prompt => {
    const trimmed = prompt.trim();
    if (!trimmed) throw new Error('Provide hints and/or prompt to lint.');
    return lintPrompt({ hints: '', prompt: trimmed });
  },
  fix: async prompt => fixPromptRules({ prompt: requiredPrompt(prompt) }),
  compact: async (prompt, model) =>
    compactPromptToLimit(
      requiredPrompt(prompt),
      normalizeComfyModel(model),
      normalizeDetailLevel(undefined)
    ),
  queue: async () => {
    throw new Error(RECIPE_QUEUE_NOT_ON_SERVER);
  },
};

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
