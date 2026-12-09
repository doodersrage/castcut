/**
 * Cache-Control for a picture the server serves (/api/comfyui/view, /api/gallery/media/<id>).
 *
 * With sign-in on, the server decides per account who sees which picture, so no browser copy may
 * outlive the request: one browser can be shared by several accounts, and a kept copy is served
 * to the next one without asking the server (the browser's HTTP cache, and public/sw-gallery.js).
 * A picture the adult check marked (held or withheld somewhere) is never kept either. Only with
 * sign-in off (one local user) is an unmarked picture kept for a while.
 */
export const PER_ACCOUNT_CACHE_CONTROL = 'private, no-store';

export function pictureCacheControl(options: {
  /** Sign-in on: answers depend on who asks. */
  perAccount: boolean;
  /** The adult check marked this picture (held or withheld somewhere). */
  marked: boolean;
  /** What an unmarked picture gets with sign-in off. */
  shared: string;
}): string {
  return options.perAccount || options.marked ? PER_ACCOUNT_CACHE_CONTROL : options.shared;
}
