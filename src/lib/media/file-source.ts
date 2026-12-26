/**
 * Which address a picture in the page's hands was read from (or, for one made from other pictures,
 * theirs), kept with the File or Blob itself. So an upload names what that very file came from: a
 * file picked from disk has none, whatever address a form still holds from the picture before it.
 * Client-safe; no imports.
 */
const sources = new WeakMap<Blob, readonly string[]>();

/**
 * `file` was read from this address, or made from these files: returned as it came. Every one is
 * kept, however many: a source left out is one the copy no longer waits for.
 */
export function madeFrom<T extends Blob>(
  file: T,
  ...from: readonly (string | Blob | null | undefined)[]
): T {
  const found = new Set<string>();
  for (const each of from) {
    if (!each) continue;
    if (typeof each !== 'string') for (const url of sourcesOf(each)) found.add(url);
    // A page-only address says nothing of where the picture is from.
    else if (each.trim() && !/^(?:blob|data):/i.test(each.trim())) found.add(each.trim());
  }
  if (found.size > 0) sources.set(file, [...found]);
  return file;
}

export function sourcesOf(file: Blob): readonly string[] {
  return sources.get(file) ?? [];
}

/** The fields an upload names its sources in: the first, and any more. */
export function uploadSources(
  given: string | null | undefined,
  file: Blob
): { sourceUrl?: string; moreSourceUrls?: string[] } {
  const [sourceUrl, ...moreSourceUrls] = given?.trim() ? [given.trim()] : sourcesOf(file);
  if (!sourceUrl || /^(?:blob|data):/i.test(sourceUrl)) return {};
  return { sourceUrl, ...(moreSourceUrls.length ? { moreSourceUrls } : {}) };
}

/** …and as they are sent: one `sourceUrl` field each. */
export function appendUploadSources(
  form: FormData,
  named: { sourceUrl?: string; moreSourceUrls?: readonly string[] } | undefined
): void {
  if (named?.sourceUrl) form.append('sourceUrl', named.sourceUrl);
  for (const url of named?.moreSourceUrls ?? []) form.append('sourceUrl', url);
}
