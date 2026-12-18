/**
 * A prompt recipe's step loop, shared by the page and the server (issue #134): the order, the log
 * lines and the errors live here once. Each side passes its own way of doing a step — the page
 * posts the step's route and queues with its ComfyUI client (recipes.ts); the server calls the
 * functions those routes call and queues with its own ComfyUI (recipes-server.ts).
 *
 * No imports: the page and the server both load this file.
 */

export type PromptRecipeStep = 'generate' | 'lint' | 'fix' | 'compact' | 'queue';

/** The steps a recipe can run ('generate' is in the stored type, but no button offers it). */
export const RUNNABLE_RECIPE_STEPS = ['lint', 'fix', 'compact', 'queue'] as const;

/** Most steps one recipe may have (the panel offers four; a CLI caller may repeat one). */
export const MAX_RECIPE_STEPS = 10;

/** How a step is done. A step that can't be done throws with its reason (no label). */
export type RecipeStepRunners = {
  lint: (prompt: string, model: string) => Promise<{ issues?: unknown }>;
  fix: (prompt: string, model: string) => Promise<{ prompt?: string }>;
  compact: (prompt: string, model: string) => Promise<{ prompt?: string }>;
  /** `held`: kept back (a Best job until ComfyUI is idle; the page only). */
  queue: (prompt: string, model: string) => Promise<{ held?: boolean; promptId?: string }>;
};

export type RecipeRunResult = {
  prompt: string;
  log: string[];
  /** Jobs the queue steps sent to ComfyUI. */
  queued: Array<{ promptId: string }>;
};

/** A step failed: its message says which and why; `prompt` and `log` are as they stood before it. */
export class RecipeStepError extends Error {
  readonly step: PromptRecipeStep;
  readonly prompt: string;
  readonly log: string[];
  readonly queued: Array<{ promptId: string }>;

  constructor(
    step: PromptRecipeStep,
    message: string,
    progress: { prompt: string; log: string[]; queued: Array<{ promptId: string }> }
  ) {
    super(message);
    this.name = 'RecipeStepError';
    this.step = step;
    this.prompt = progress.prompt;
    this.log = [...progress.log];
    this.queued = [...progress.queued];
  }
}

const STEP_LABEL: Record<PromptRecipeStep, string> = {
  generate: 'Generate',
  lint: 'Lint',
  fix: 'Fix',
  compact: 'Compact',
  queue: 'Queue',
};

function reasonOf(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message.trim() : 'unknown error';
}

/**
 * A recipe's steps from untrusted JSON: names (`"lint"`) or `{ id: "lint" }` (what the CLI sent
 * before #134). Returns the steps, or the reason they can't run.
 */
export function normalizeRecipeSteps(
  raw: unknown
): { ok: true; steps: PromptRecipeStep[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: 'steps must be a non-empty list (lint, fix, compact, queue).' };
  }
  if (raw.length > MAX_RECIPE_STEPS) {
    return { ok: false, error: `A recipe can have at most ${MAX_RECIPE_STEPS} steps.` };
  }
  const steps: PromptRecipeStep[] = [];
  for (const entry of raw) {
    const id =
      typeof entry === 'string'
        ? entry
        : entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string'
          ? (entry as { id: string }).id
          : '';
    const step = id.trim().toLowerCase();
    if (!(RUNNABLE_RECIPE_STEPS as readonly string[]).includes(step)) {
      return {
        ok: false,
        error: `Unknown recipe step "${id.trim() || String(entry)}". Steps: ${RUNNABLE_RECIPE_STEPS.join(', ')}.`,
      };
    }
    steps.push(step as PromptRecipeStep);
  }
  return { ok: true, steps };
}

/**
 * Run a recipe's steps in order. A step that fails stops the recipe with a RecipeStepError
 * ("Fix failed: Prompt is required."); none is skipped without a word.
 */
export async function runRecipeSteps(
  prompt: string,
  steps: PromptRecipeStep[],
  model: string,
  runners: RecipeStepRunners
): Promise<RecipeRunResult> {
  let current = prompt;
  const log: string[] = [];
  const queued: Array<{ promptId: string }> = [];
  const fail = (step: PromptRecipeStep, message: string) =>
    new RecipeStepError(step, message, { prompt: current, log, queued });

  for (const step of steps) {
    const label = STEP_LABEL[step] ?? String(step);
    if (step === 'lint') {
      let data: { issues?: unknown };
      try {
        data = await runners.lint(current, model);
      } catch (error) {
        throw fail(step, `${label} failed: ${reasonOf(error)}`);
      }
      // A reply it can't read is a failure, never a pass.
      if (!Array.isArray(data.issues)) throw fail(step, 'Lint failed: unexpected reply');
      const issues = data.issues.length;
      log.push(
        issues === 0 ? 'Lint passed' : `Lint found ${issues} issue${issues === 1 ? '' : 's'}`
      );
      continue;
    }
    if (step === 'fix' || step === 'compact') {
      let data: { prompt?: string };
      try {
        data = await runners[step](current, model);
      } catch (error) {
        throw fail(step, `${label} failed: ${reasonOf(error)}`);
      }
      if (data.prompt && data.prompt !== current) {
        current = data.prompt;
        log.push(step === 'fix' ? 'Applied rule fixes' : 'Compacted prompt');
      } else {
        log.push(step === 'fix' ? 'Fix: nothing to change' : 'Compact: already short enough');
      }
      continue;
    }
    if (step === 'queue') {
      let result: { held?: boolean; promptId?: string };
      try {
        result = await runners.queue(current, model);
      } catch (error) {
        // Stops the recipe like any other step: the caller must not read it as queued.
        throw fail(step, `${label} failed: ${reasonOf(error)}`);
      }
      if (result.held) {
        log.push('Held Best until ComfyUI queue is idle');
        continue;
      }
      if (result.promptId) queued.push({ promptId: result.promptId });
      log.push('Queued to ComfyUI');
      continue;
    }
    // 'generate' (stored type only) or anything else: say so instead of skipping it.
    throw fail(step, `${label} is not a step recipes can run.`);
  }

  return { prompt: current, log, queued };
}
