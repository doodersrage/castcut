/**
 * Whether a person has done anything on this page since it loaded. Until then its saves are its
 * own (a tool's defaults, the workflow it picks), not edits (saveSettingsCache).
 *
 * The browser knows of a mouse press, a tap or a key. A picture dropped in from outside, a paste
 * from the browser's menu, dictation, autofill and a screen reader's press may not count there, so
 * those are listened for. An event a script made has `isTrusted: false`.
 */
const SIGNS = ['input', 'change', 'click', 'drop', 'paste'] as const;

let seen = false;

function note(event: Event): void {
  if (!event.isTrusted) return;
  seen = true;
  for (const type of SIGNS) window.removeEventListener(type, note, true);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  for (const type of SIGNS) window.addEventListener(type, note, true);
}

/** True as well where the browser can't tell: then every save counts as a person's. */
export function hasPersonTouchedPage(): boolean {
  if (seen || typeof navigator === 'undefined') return true;
  return navigator.userActivation?.hasBeenActive !== false;
}
