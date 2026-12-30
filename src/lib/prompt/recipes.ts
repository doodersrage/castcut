import { readBrowserValue, writeBrowserValue } from '../storage/browser-storage';
import type { ComfyImageModel } from '../comfy-models/client';
import { registerComfyGalleryJob } from '../gallery/comfyui-gallery-client';
import { scheduleComfyGalleryPoll } from '../gallery/comfyui-gallery-poller';
import { postComfyUiPrompt } from '../comfyui/queue-request';
import { resolveRuntimeForQueue } from '../comfyui/runtime-for-model';
import { resolveQueueParams } from '../queue/params-settings';
import { guardQueueQualityForVram } from '../queue/vram-queue-guard';
import { heldMaxFullMessage, maybeHoldMaxGenerateJobs } from '../queue/held-max-queue';
import { runRecipeSteps, type PromptRecipeStep, type RecipeStepRunners } from './recipe-steps';

export type { PromptRecipeStep };

export type PromptRecipe = {
  id: string;
  name: string;
  steps: PromptRecipeStep[];
  createdAt: number;
};

const KEY = 'comfy-prompt-recipes-v1';

export function loadPromptRecipes(): PromptRecipe[] {
  if (typeof window === 'undefined') {
    return [];
  }
  return readBrowserValue<PromptRecipe[]>(KEY) ?? [];
}

export function savePromptRecipes(recipes: PromptRecipe[]): void {
  writeBrowserValue(KEY, recipes);
}

export function upsertPromptRecipe(
  recipe: Omit<PromptRecipe, 'createdAt'> & { createdAt?: number }
): PromptRecipe {
  const next: PromptRecipe = {
    ...recipe,
    createdAt: recipe.createdAt ?? Date.now(),
  };
  savePromptRecipes([next, ...loadPromptRecipes().filter(entry => entry.id !== recipe.id)]);
  return next;
}

/** POST one recipe step's route; a refusal throws its reason (the runner names the step). */
async function postRecipeStep<T>(route: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? `HTTP ${response.status}`);
  }
  return data;
}

/** The page's way of doing each step: the step's route, and the page's ComfyUI client. */
const pageRecipeSteps: RecipeStepRunners = {
  lint: (prompt, model) => postRecipeStep('/api/lint', { prompt, model }),
  fix: (prompt, model) => postRecipeStep('/api/fix', { prompt, model }),
  compact: (prompt, model) => postRecipeStep('/api/compact', { prompt, model }),
  queue: async (prompt, model) => {
    const comfyModel = model as ComfyImageModel;
    const baseRuntime = resolveRuntimeForQueue(comfyModel, 'recipe');
    const vramGuard = await guardQueueQualityForVram({ runtime: baseRuntime });
    const runtime = vramGuard.runtime ?? baseRuntime;
    const params = resolveQueueParams({
      model: comfyModel,
      tool: 'recipe',
      qualityProfile: vramGuard.profile,
    });
    const held = await maybeHoldMaxGenerateJobs({
      profile: vramGuard.profile,
      jobs: [{ prompt, model: comfyModel, tool: 'recipe', params, comfy: runtime }],
    });
    // Said by the step's error, which both recipe buttons show: no notice as well.
    if (held.skipped) throw new Error(heldMaxFullMessage(held.skipped));
    if (held.held) return { held: true };
    const queued = await postComfyUiPrompt({
      prompt,
      params,
      ...(runtime ? { comfy: runtime } : {}),
    });
    if (!queued.ok || !queued.promptId) {
      queued.releaseLiveSocket();
      throw new Error(queued.error ?? 'ComfyUI did not take the job');
    }
    registerComfyGalleryJob({
      promptId: queued.promptId,
      prompt,
      tool: 'recipe',
      model: comfyModel,
      comfyUrl: queued.comfyUrl ?? 'http://127.0.0.1:8188',
      clientId: queued.clientId,
      queueParams: params,
      queueQualityProfile: runtime.queueQualityProfile,
    });
    void scheduleComfyGalleryPoll(queued.promptId, {
      comfyUrl: queued.comfyUrl ?? 'http://127.0.0.1:8188',
      clientId: queued.clientId,
    });
    queued.releaseLiveSocket();
    return { promptId: queued.promptId };
  },
};

/**
 * Run a recipe's steps in the page (both recipe buttons): the shared step loop
 * (recipe-steps.ts) with the page's steps. The server runs the same loop with its own steps
 * (recipes-server.ts, /api/recipes/run). A step that fails stops the recipe with its reason.
 */
export async function runPromptRecipeSteps(
  prompt: string,
  steps: PromptRecipeStep[],
  model: string
): Promise<{ prompt: string; log: string[] }> {
  const result = await runRecipeSteps(prompt, steps, model, pageRecipeSteps);
  return { prompt: result.prompt, log: result.log };
}
