/**
 * Pictures the page cuts or makes from other pictures and puts in ComfyUI's input folder — the Day
 * face-plate crops, the dress plate, the partner stand-in and face — by the name it gives them
 * before they are staged (`<prefix>-<stamp>.png`; ComfyUI then gets `<prefix>…-<16 hex>.png`).
 *
 * Their bytes come from the page, so a source the page names for them can only add a hold
 * (tool-output-check.ts: they always get their own picture check, linked or not).
 * Client-safe: no server imports.
 */
export const PAGE_MADE_INPUT_PREFIXES = [
  'day-vacation-face', // and day-vacation-face-cast
  'day-vacation-keep',
  'day-identity-rl',
  'day-outfit-vl',
  'day-nude-face',
  'day-dress-plate', // and day-dress-plate-feet
  'day-partner', // day-partner-vl, day-partner-<noun>
] as const;

/** Is this upload name (before staging) one of the page-made pictures above? */
export function isPageMadeInputName(name: string | null | undefined): boolean {
  const leaf = (name ?? '').trim().split(/[\\/]/).pop() ?? '';
  return PAGE_MADE_INPUT_PREFIXES.some(prefix => leaf.startsWith(`${prefix}-`));
}
