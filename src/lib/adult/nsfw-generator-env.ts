/**
 * Env-gated adult content: Story's Sultry / Explicit / Raunchy and the adult moods of Short, Shot
 * and Script (and Prompt Studio's Adult generator, whose name the variables keep).
 */

export const NSFW_GENERATOR_ENV_SERVER = 'PROMPT_NSFW_GENERATOR_ENABLED';
export const NSFW_GENERATOR_ENV_CLIENT = 'NEXT_PUBLIC_PROMPT_NSFW_GENERATOR_ENABLED';

export function isNsfwGeneratorEnabledServer(): boolean {
  return process.env[NSFW_GENERATOR_ENV_SERVER]?.trim().toLowerCase() === 'true';
}

/**
 * Client/build-time flag — must match server gate for a working deployment. Read as the literal
 * `process.env.NEXT_PUBLIC_…`: Next builds only that form into the page. Read with a computed key
 * (`process.env[name]`) it was never built in, and every page waited for
 * /api/health even with the flag set at build (2026-12-12).
 */
export function isNsfwGeneratorEnabledClient(): boolean {
  if (typeof process !== 'undefined') {
    return process.env.NEXT_PUBLIC_PROMPT_NSFW_GENERATOR_ENABLED?.trim().toLowerCase() === 'true';
  }
  return false;
}

export function nsfwGeneratorEnvHint(): string {
  return `Set ${NSFW_GENERATOR_ENV_SERVER}=true and ${NSFW_GENERATOR_ENV_CLIENT}=true, then rebuild.`;
}
