import { readBrowserValue, writeBrowserValue } from '../storage/browser-storage';
import type { ComfyImageModel } from '../comfy-models/client';
import { registerComfyGalleryJob } from '../gallery/comfyui-gallery-client';
import { scheduleComfyGalleryPoll } from '../gallery/comfyui-gallery-poller';
import { postComfyUiPrompt } from '../comfyui/queue-request';
import { resolveRuntimeForQueue } from '../comfyui/runtime-for-model';
import { resolveQueueParams } from '../queue/params-settings';
import { guardQueueQualityForVram } from '../queue/vram-queue-guard';
import { maybeHoldMaxGenerateJobs } from '../queue/held-max-queue';

export type PromptRecipeStep = 'generate' | 'lint' | 'fix' | 'compact' | 'queue';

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

/** POST one recipe step's route; a refusal stops the recipe with its reason (no silent skips). */
async function postRecipeStep<T>(
  route: string,
  label: string,
  body: Record<string, unknown>
): Promise<T> {
  const response = await fetch(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) {
    throw new Error(`${label} failed: ${data.error ?? `HTTP ${response.status}`}`);
  }
  return data;
}

/**
 * Run a recipe's steps in the browser (issue #134, option A): each step calls its own route with
 * a page-relative URL, and the queue step uses the page's ComfyUI client, so this is page code.
 * `/api/recipes/run` refuses (501); a step that fails stops the recipe with its reason.
 */
export async function runPromptRecipeSteps(
  prompt: string,
  steps: PromptRecipeStep[],
  model: string
): Promise<{ prompt: string; log: string[] }> {
  let current = prompt;
  const log: string[] = [];

  for (const step of steps) {
    if (step === 'lint') {
      const data = await postRecipeStep<{ issues?: unknown[] }>('/api/lint', 'Lint', {
        prompt: current,
        model,
      });
      // A reply it can't read is a failure, never a pass.
      if (!Array.isArray(data.issues)) throw new Error('Lint failed: unexpected reply');
      const issues = data.issues.length;
      log.push(
        issues === 0 ? 'Lint passed' : `Lint found ${issues} issue${issues === 1 ? '' : 's'}`
      );
      continue;
    }
    if (step === 'fix') {
      const data = await postRecipeStep<{ prompt?: string }>('/api/fix', 'Fix', {
        prompt: current,
        model,
      });
      if (data.prompt && data.prompt !== current) {
        current = data.prompt;
        log.push('Applied rule fixes');
      } else {
        log.push('Fix: nothing to change');
      }
      continue;
    }
    if (step === 'compact') {
      const data = await postRecipeStep<{ prompt?: string }>('/api/compact', 'Compact', {
        prompt: current,
        model,
      });
      if (data.prompt && data.prompt !== current) {
        current = data.prompt;
        log.push('Compacted prompt');
      } else {
        log.push('Compact: already short enough');
      }
      continue;
    }
    if (step === 'queue') {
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
        jobs: [
          {
            prompt: current,
            model: comfyModel,
            tool: 'recipe',
            params,
            comfy: runtime,
          },
        ],
      });
      if (held.held) {
        log.push('Held Best until ComfyUI queue is idle');
        continue;
      }
      const queued = await postComfyUiPrompt({
        prompt: current,
        params,
        ...(runtime ? { comfy: runtime } : {}),
      });
      if (!queued.ok || !queued.promptId) {
        queued.releaseLiveSocket();
        // Stops the recipe like any other step: the page must not read it as queued.
        throw new Error(`Queue failed: ${queued.error ?? 'ComfyUI did not take the job'}`);
      }
      registerComfyGalleryJob({
        promptId: queued.promptId,
        prompt: current,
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
      log.push('Queued to ComfyUI');
    }
  }

  return { prompt: current, log };
}
