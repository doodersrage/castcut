'use client';

/**
 * Restoring a deleted Gallery entry from the trash (M10 T2). It comes back under a new id — the
 * old id's deletion is a synced tombstone every device keeps — with its kept media copied to that
 * id on the server and its links moved to it.
 */
import { addComfyGalleryEntry, loadComfyGallery, type ComfyGalleryEntry } from './comfyui-gallery';
import { loadTrash, restoredGalleryEntry, takeFromTrash } from './trash';
import { GalleryFullError } from './trash-undo';

/** Restores under way, by trash id: Undo and Restore on one item bring it back once. */
const restoring = new Map<string, Promise<ComfyGalleryEntry | null>>();

export function restoreGalleryTrashItem(trashId: string): Promise<ComfyGalleryEntry | null> {
  const running = restoring.get(trashId);
  if (running) return running;
  const restore = restoreItem(trashId).finally(() => restoring.delete(trashId));
  restoring.set(trashId, restore);
  return restore;
}

/**
 * The item leaves Recently deleted only once its entry is back in the Gallery (#446): taken out
 * first, an error or a closed page while the files were copied left it in neither.
 */
async function restoreItem(trashId: string): Promise<ComfyGalleryEntry | null> {
  const item = loadTrash().find(entry => entry.id === trashId);
  if (!item?.entry) return null;
  const newId = crypto.randomUUID();
  const copied = await fetch('/api/gallery/media/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: item.entry.id, to: newId }),
  })
    .then(response => (response.ok ? (response.json() as Promise<{ copied?: boolean }>) : null))
    .then(body => body?.copied === true)
    .catch(() => false);
  // Media not copied (server storage off, or none kept): the old links still lead to what there
  // is — ComfyUI's outputs — so only the id changes.
  const entry = copied ? restoredGalleryEntry(item.entry, newId) : { ...item.entry, id: newId };
  // Not a new take: it comes back with the adult mark it had (none: none), not a picture-check
  // hold — a restored render was listed before and is listed again.
  const added = addComfyGalleryEntry(entry, { restored: true });
  // A full Gallery trims its oldest entry as it saves, which can be this one.
  if (!loadComfyGallery().some(kept => kept.id === added.id)) throw new GalleryFullError();
  takeFromTrash(trashId);
  return added;
}
