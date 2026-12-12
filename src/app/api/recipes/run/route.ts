import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled, userCanAccessFeature } from '@/lib/auth/store';
import { comfyOwnerOfRequest } from '@/lib/comfyui/file-owner-server';
import { normalizeRecipeSteps, RecipeStepError } from '@/lib/prompt/recipe-steps';
import { RECIPE_QUEUE_NOT_ON_SERVER, runPromptRecipeOnServer } from '@/lib/prompt/recipes-server';

export const runtime = 'nodejs';

/** Longest prompt a recipe takes (the step routes have no cap of their own; this one does). */
const MAX_RECIPE_PROMPT_CHARS = 20_000;

type RecipeRunBody = {
  prompt?: unknown;
  steps?: unknown;
  model?: unknown;
};

/**
 * Sign-in, checked here as well as in the proxy: with sign-in on, an enabled user (a session or
 * their own pt_ key) allowed `llm-api`, or the operator's PROMPT_API_TOKEN. The same reading of a
 * request as the server's ComfyUI owner rule (comfyOwnerOfRequest).
 */
function refuseUnlessSignedIn(request: Request): Response | null {
  if (!isAuthEnabled()) return null;
  if (comfyOwnerOfRequest(request) === null) return apiError('Sign in required.', 401);
  const user = resolveRequestUser(request);
  // A user the request names must be allowed llm-api; with none, comfyOwnerOfRequest accepted
  // the operator token.
  if (user && !userCanAccessFeature(user, 'llm-api')) {
    return apiError('Access to llm-api is blocked for your account.', 403);
  }
  return null;
}

/**
 * Run a prompt recipe on the server (issue #134): lint, fix and compact, in order, the same step
 * loop the page runs (recipe-steps.ts). Sign-in, the API token and the `llm-api` feature are
 * checked by the proxy (auth/features.ts maps /api/recipes) and again here. A recipe with a queue step is
 * refused (501) before any step runs: the queue step is page-only for now.
 *
 * 200 `{ prompt, log, queued }`; 400 a bad body; 422 a step failed (`error` names it, `prompt`
 * and `log` are as they stood before it); 501 a queue step.
 */
export async function POST(request: Request) {
  const denied = refuseUnlessSignedIn(request);
  if (denied) return denied;

  let body: RecipeRunBody;
  try {
    body = (await request.json()) as RecipeRunBody;
  } catch {
    return apiError('Send a JSON body: { prompt, steps, model }.', 400);
  }
  if (!body || typeof body !== 'object') {
    return apiError('Send a JSON body: { prompt, steps, model }.', 400);
  }
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt) return apiError('prompt is required.', 400);
  if (prompt.length > MAX_RECIPE_PROMPT_CHARS) {
    return apiError(`prompt is too long (at most ${MAX_RECIPE_PROMPT_CHARS} characters).`, 400);
  }
  const steps = normalizeRecipeSteps(body.steps);
  if (!steps.ok) return apiError(steps.error, 400);
  if (steps.steps.includes('queue')) return apiError(RECIPE_QUEUE_NOT_ON_SERVER, 501);

  try {
    const result = await runPromptRecipeOnServer(prompt, steps.steps, body.model);
    return apiJson(result);
  } catch (error) {
    if (error instanceof RecipeStepError) {
      return apiJson(
        { error: error.message, step: error.step, prompt: error.prompt, log: error.log },
        { status: 422 }
      );
    }
    return apiError(error instanceof Error ? error.message : 'Recipe run failed.', 500);
  }
}

export async function OPTIONS() {
  return apiMethodNotAllowed(['POST'], '/api/recipes/run');
}
