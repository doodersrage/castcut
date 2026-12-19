/**
 * The address the page last read a picture from (isolate-subject.ts loadImageBlobFromUrls), taken
 * by the next upload of a page-made picture (adult/page-made-names.ts) as the source it names:
 * the server links the upload to it, so it is held while that is. A link can only add a hold —
 * the upload is picture-checked itself either way — so a source taken by a different upload in
 * flight at the same time costs a wait, never a leak. Client-side; no server imports.
 */
let lastRead: string | null = null;

export function notePageRead(url: string | null | undefined): void {
  const trimmed = url?.trim() ?? '';
  if (!trimmed || /^(?:blob|data):/i.test(trimmed)) return;
  lastRead = trimmed;
}

/** The last address read, once: the next take sees none until another picture is read. */
export function takePageRead(): string | undefined {
  const url = lastRead ?? undefined;
  lastRead = null;
  return url;
}
