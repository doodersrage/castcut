import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled, userCanAccessFeature } from '@/lib/auth/store';
import { comfyOwnerOfRequest } from '@/lib/comfyui/file-owner-server';
import { comfyReaderOf } from '@/lib/comfyui/file-access-server';
import { normalizeRecipeSteps, RecipeStepError } from '@/lib/prompt/recipe-steps';
import { runPromptRecipeOnServer, serverRecipeStepsFor } from '@/lib/prompt/recipes-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';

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
 * A queue step queues on ComfyUI, as POST /api/comfyui does, so it also needs that route's
 * feature (`comfyui-api`): a user allowed llm-api but not ComfyUI can't queue through a recipe.
 * The operator token (no user named) keeps working, as it does for /api/comfyui.
 */
function refuseQueueUnlessAllowed(request: Request, steps: readonly string[]): Response | null {
  if (!steps.includes('queue') || !isAuthEnabled()) return null;
  const user = resolveRequestUser(request);
  if (user && !userCanAccessFeature(user, 'comfyui-api')) {
    return apiError('Access to comfyui-api is blocked for your account.', 403);
  }
  return null;
}

/**
 * Run a prompt recipe on the server (issue #134): lint, fix, compact and queue, in order, the same
 * step loop the page runs (recipe-steps.ts). The queue step sends the prompt to the server's own
 * ComfyUI as POST /api/comfyui does (recipes-server.ts); `queued` lists each job's prompt id.
 * Sign-in, the API token and the `llm-api` feature are checked by the proxy (auth/features.ts
 * maps /api/recipes) and again here; a recipe with a queue step also needs `comfyui-api`. When the caller goes away (stopsWithPage), no further step
 * starts, a job queued as it went is taken back by its id, and the answer is an empty 499.
 *
 * 200 `{ prompt, log, queued }`; 400 a bad body; 422 a step failed (`error` names it, `prompt`,
 * `log` and `queued` are as they stood before it).
 */
async function handlePost(request: Request) {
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
  const queueDenied = refuseQueueUnlessAllowed(request, steps.steps);
  if (queueDenied) return queueDenied;

  try {
    const runners = serverRecipeStepsFor({
      signal: request.signal,
      fileReader: comfyReaderOf(request),
    });
    const result = await runPromptRecipeOnServer(prompt, steps.steps, body.model, runners);
    return apiJson(result);
  } catch (error) {
    if (error instanceof RecipeStepError) {
      return apiJson(
        {
          error: error.message,
          step: error.step,
          prompt: error.prompt,
          log: error.log,
          queued: error.queued,
        },
        { status: 422 }
      );
    }
    return apiError(error instanceof Error ? error.message : 'Recipe run failed.', 500);
  }
}

export const POST = stopsWithPage(handlePost);

export async function OPTIONS() {
  return apiMethodNotAllowed(['POST'], '/api/recipes/run');
}
