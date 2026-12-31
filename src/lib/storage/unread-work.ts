import { isNoDatabase, isSavedWorkLoaded, isSavedWorkUnread } from './browser-storage';

/** Why a render doesn't start: what it makes could not be kept (#722). */
export const UNREAD_NO_RENDER_TEXT =
  'Castcut couldn’t read the work saved in this browser, so a new render couldn’t be kept. Reload the page first.';

/** Why nothing takes the place of the saved work, or is added to it, while it isn't known. */
export const UNREAD_NO_REPLACE_TEXT =
  'Castcut couldn’t read the work saved in this browser. It may be whole, and newer than what would replace it. Reload the page first, then try again.';
export const LOADING_NO_REPLACE_TEXT =
  'The work saved in this browser is still loading. Try again in a moment.';

/** Restoring a backup, taking the server's copy, importing: only once the saved work is known. */
export function assertSavedWorkKnown(): void {
  if (isSavedWorkUnread()) throw new Error(UNREAD_NO_REPLACE_TEXT);
  if (!isSavedWorkLoaded() && !isNoDatabase()) throw new Error(LOADING_NO_REPLACE_TEXT);
}

export function assertRenderCanBeKept(): void {
  if (isSavedWorkUnread()) throw new Error(UNREAD_NO_RENDER_TEXT);
}
