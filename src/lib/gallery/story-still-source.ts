/**
 * A Story still's picture, as the Gallery sees it (Story brief item 1): where it lives, from its
 * address, and what the server knows of it. Shared — the Gallery's story-stills route reads it;
 * the Play side (day/story-stills.ts) builds the shot's Story stills on it.
 */

/** What the server knows of a Story still's picture (story-stills route). */
export type StoryStillStatus =
  /** Its Gallery entry is there (a live one the page's list didn't reach, or a held one). */
  | 'in-gallery'
  /** A kept copy whose Gallery entry is gone. */
  | 'removed'
  /** A ComfyUI file with no Gallery entry: removed or never added, the app can't tell. */
  | 'not-in-gallery'
  /** Neither its kept copy nor a Gallery entry is there. */
  | 'missing';

const ENTRY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Where a Story still's picture lives, from its address. Null: neither form. */
export type StoryStillSource =
  | { kind: 'kept'; entryId: string }
  | { kind: 'comfy'; filename: string; subfolder: string; type: string; comfyUrl?: string };

export function storyStillSource(url: string): StoryStillSource | null {
  let parsed: URL;
  try {
    parsed = new URL(url, 'http://castcut.local');
  } catch {
    return null;
  }
  if (parsed.origin !== 'http://castcut.local') return null;
  const kept = /^\/api\/gallery\/media\/([^/]+)$/.exec(parsed.pathname);
  if (kept) {
    const entryId = decodeURIComponent(kept[1]!);
    return ENTRY_ID.test(entryId) ? { kind: 'kept', entryId } : null;
  }
  if (parsed.pathname === '/api/comfyui/view') {
    const filename = parsed.searchParams.get('filename')?.trim() ?? '';
    if (!filename || filename.includes('/') || filename.includes('..')) return null;
    const comfyUrl = parsed.searchParams.get('comfyUrl')?.trim();
    return {
      kind: 'comfy',
      filename,
      subfolder: parsed.searchParams.get('subfolder')?.trim() ?? '',
      type: parsed.searchParams.get('type')?.trim() || 'output',
      ...(comfyUrl ? { comfyUrl } : {}),
    };
  }
  return null;
}
