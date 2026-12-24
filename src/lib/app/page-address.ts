/**
 * Changes what the page's address asks for: each name set to its value, or taken off (undefined).
 * Always from the address as it is now, and at once, so that two steps of a page never write back
 * what the other has taken off, and a reload, Back or a restored tab doesn't ask again. The entry
 * in the history is replaced. Not on another page than `path`, where a slow step may end.
 */
export function changePageAddress(
  changes: Readonly<Record<string, string | undefined>>,
  path?: string
): void {
  if (typeof window === 'undefined') return;
  const { pathname, search, hash } = window.location;
  if (path !== undefined && path !== pathname) return;
  const params = new URLSearchParams(search);
  const before = params.toString();
  for (const [name, value] of Object.entries(changes)) {
    if (value === undefined) params.delete(name);
    else params.set(name, value);
  }
  const query = params.toString();
  if (query === before) return;
  window.history.replaceState(null, '', `${pathname}${query && `?${query}`}${hash}`);
}
