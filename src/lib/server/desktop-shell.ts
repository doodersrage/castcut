/** Desktop Tauri shell — set at spawn (`PROMPT_DESKTOP`) and desktop Next builds. */

export const DESKTOP_SHELL_ENV = 'PROMPT_DESKTOP';
export const DESKTOP_SHELL_PUBLIC_ENV = 'NEXT_PUBLIC_PROMPT_DESKTOP';

function flagEnabled(value: string | undefined | null): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

export function isDesktopShellServer(): boolean {
  return flagEnabled(process.env[DESKTOP_SHELL_ENV]);
}

/**
 * Read as the literal `process.env.NEXT_PUBLIC_PROMPT_DESKTOP`: Next builds only that form into
 * the page. Read with a computed key (`process.env[name]`) it was never built in, so in a desktop
 * build this was always false in the browser (#297; the same bug as the Adult flag, #296).
 * scripts/check-public-env-reads.mjs (part of `npm run lint`) keeps the computed form out.
 */
export function isDesktopShellClient(): boolean {
  if (typeof process === 'undefined') return false;
  return flagEnabled(process.env.NEXT_PUBLIC_PROMPT_DESKTOP);
}
