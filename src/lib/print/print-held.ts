/**
 * Which pictures a printed sheet may not show (the Lookbook, the Script page's Wardrobe print): a
 * picture the adult check holds — pending, withheld, or a stored 'unchecked' mark — or one made
 * from such a take. Asked of this page's Gallery (adult-check.ts adultHeldIndexFromEntries) and of
 * the server's held list (/api/adult-check/held), which also knows pictures that are no Gallery
 * entry: a dressed plate, a file no one could be traced to. Fail closed: an ask the server refuses
 * or doesn't answer holds every picture it was about. Client only.
 */
import { ADULT_HELD_ASK_MAX, adultHeldIndexFromEntries } from '../gallery/adult-check';

export type PrintHeldDeps = {
  fetcher?: typeof fetch;
  /** This page's Gallery as the held list (default: the stored Gallery). */
  heldHere?: (url: string) => boolean;
};

async function galleryHolds(): Promise<(url: string) => boolean> {
  const { loadComfyGallery } = await import('../gallery/comfyui-gallery');
  const index = adultHeldIndexFromEntries(loadComfyGallery());
  return url => index.held({ url });
}

/** The addresses among `urls` a print must leave out (each as given). */
export async function heldPrintPictures(
  urls: readonly (string | undefined | null)[],
  deps: PrintHeldDeps = {}
): Promise<Set<string>> {
  const asked = [...new Set(urls.map(url => url?.trim() ?? '').filter(Boolean))];
  const held = new Set<string>();
  if (!asked.length) return held;
  try {
    const here = deps.heldHere ?? (await galleryHolds());
    for (const url of asked) if (here(url)) held.add(url);
  } catch {
    return new Set(asked);
  }
  // A picture made in the page itself (data:, blob:) has no address the server could know, so
  // where it came from can't be checked: held (fail closed), never printed on trust.
  for (const url of asked) if (/^(data|blob):/i.test(url)) held.add(url);
  const toServer = asked.filter(url => !held.has(url));
  const fetcher = deps.fetcher ?? fetch;
  for (let start = 0; start < toServer.length; start += ADULT_HELD_ASK_MAX) {
    const batch = toServer.slice(start, start + ADULT_HELD_ASK_MAX);
    try {
      const response = await fetcher('/api/adult-check/held', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: batch }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as { held?: Array<{ url?: unknown }> };
      if (!Array.isArray(body.held)) throw new Error('no answer');
      for (const item of body.held) if (typeof item?.url === 'string') held.add(item.url);
    } catch {
      for (const url of batch) held.add(url);
    }
  }
  return held;
}
