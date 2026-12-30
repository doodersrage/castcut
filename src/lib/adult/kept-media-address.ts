/**
 * The name a kept file is checked under as itself (its picture check, its hold): its place in the
 * media folder. `original`: its kept original's own name ('' for none given); null: only its small
 * copy is kept.
 */
export function keptFileRef(
  owner: string,
  entryId: string,
  index: number,
  original: string | null
): { filename: string; subfolder: string; type: string } {
  const extension = /\.[a-z0-9]{1,8}$/i.exec(original ?? '')?.[0] ?? '';
  return {
    filename: original === null ? `thumb-${index}.webp` : `original-${index}${extension}`,
    subfolder: `gallery-media/${owner || '_global'}/${entryId}`,
    type: 'kept',
  };
}

/**
 * Which of the app's own kept pictures an address names: a Gallery entry's kept copy
 * (/api/gallery/media/<id>) or the identity lock (/api/gallery/media/identity), whatever host or
 * query it has. Null: neither.
 */
export function keptMediaOf(
  raw: string | null | undefined
): { identity: true } | { identity: false; entryId: string } | null {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.startsWith('data:')) return null;
  try {
    const { pathname } = new URL(trimmed, 'http://castcut.local');
    const name = /^\/api\/gallery\/media\/([^/]+)\/?$/.exec(pathname)?.[1];
    if (!name) return null;
    const entryId = decodeURIComponent(name);
    return entryId === 'identity' ? { identity: true } : { identity: false, entryId };
  } catch {
    return null;
  }
}
