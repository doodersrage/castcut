/**
 * The files the app itself keeps in a take's folder and beside the face lock (kept-files.ts), by
 * name: a backup carries and a restore takes these only.
 */
export type KeptFilePart = 'original' | 'meta' | 'thumb';
export type KeptFileName = {
  /** The take it is of; '' for the face lock. */
  entryId: string;
  index: number;
  part: KeptFilePart;
};

const NAME =
  /^(?:original(?:-([1-9]|[1-5]\d|6[0-3]))?(\.meta\.json)?|thumb(?:-([1-9]|[1-5]\d|6[0-3]))?\.webp)$/;
const ENTRY_ID = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/;

/** What a file under `gallery-media/<owner>/` or `identity/<owner>/` is; null: not one the app writes. */
export function keptFileName(rel: string, lock: boolean): KeptFileName | null {
  if (lock) {
    if (rel === 'lock') return { entryId: '', index: 0, part: 'original' };
    return rel === 'lock.meta.json' ? { entryId: '', index: 0, part: 'meta' } : null;
  }
  const [entryId = '', name = '', ...more] = rel.split('/');
  const match = more.length === 0 && ENTRY_ID.test(entryId) ? NAME.exec(name) : null;
  if (!match) return null;
  return {
    entryId,
    index: Number(match[1] ?? match[3] ?? 0),
    part: name.startsWith('thumb') ? 'thumb' : match[2] ? 'meta' : 'original',
  };
}

/** A kept file's details with its type and file name only; null: they can't be read as that. */
export function plainDetails(bytes: Uint8Array): Uint8Array | null {
  try {
    const raw = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return null;
    const { contentType, filename } = raw;
    const type =
      typeof contentType === 'string' &&
      contentType.length <= 200 &&
      /^[\w.+-]+\/[\w.+-]+(?:\s*;[\x20-\x7e]*)?$/.test(contentType.trim())
        ? contentType.trim()
        : 'application/octet-stream';
    const name = typeof filename === 'string' ? filename.trim().slice(0, 255) : '';
    return new TextEncoder().encode(
      JSON.stringify({ contentType: type, ...(name ? { filename: name } : {}) })
    );
  } catch {
    return null;
  }
}
