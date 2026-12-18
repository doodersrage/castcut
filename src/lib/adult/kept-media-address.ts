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
