/**
 * Work folders in use by this server process: a film encode's `film-work/<id>/` while it runs,
 * the delivery check's. The Storage page's clear-up (storage/cache-clear-server.ts) never offers a
 * folder held here, nor one inside or around it. Held on globalThis, so a dev reload still sees
 * the encodes the old module started.
 */
import path from 'node:path';

function held(): Map<string, number> {
  const flag = globalThis as { __castcutHeldWorkFolders?: Map<string, number> };
  return (flag.__castcutHeldWorkFolders ??= new Map());
}

/** Hold `dir` while work uses it; call the returned function (once is enough) when done. */
export function holdWorkFolder(dir: string): () => void {
  const key = path.resolve(/* turbopackIgnore: true */ dir);
  const map = held();
  map.set(key, (map.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (map.get(key) ?? 1) - 1;
    if (left > 0) map.set(key, left);
    else map.delete(key);
  };
}

/** The folders held now. */
export function heldWorkFolders(): string[] {
  return [...held().keys()];
}

/** Whether `target` is a held folder, inside one, or holds one. */
export function isWorkFolderHeld(target: string): boolean {
  const resolved = path.resolve(/* turbopackIgnore: true */ target);
  for (const dir of held().keys()) {
    if (dir === resolved) return true;
    if (dir.startsWith(`${resolved}${path.sep}`)) return true;
    if (resolved.startsWith(`${dir}${path.sep}`)) return true;
  }
  return false;
}
