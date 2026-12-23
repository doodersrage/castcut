import { isSavedWorkUnread } from './browser-storage';

/** Why a render doesn't start: what it makes could not be kept (#722). */
export const UNREAD_NO_RENDER_TEXT =
  'Castcut couldn’t read the work saved in this browser, so a new render couldn’t be kept. Reload the page first.';

export function assertRenderCanBeKept(): void {
  if (isSavedWorkUnread()) throw new Error(UNREAD_NO_RENDER_TEXT);
}
