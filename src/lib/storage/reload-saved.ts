import { appDb } from '../app/db';
import { pageIsHeld } from '../app/page-hold';
import { flushBrowserStorageNow, getBrowserStorageHealth } from './browser-storage';

/** A database that doesn't answer: the page stays as it is rather than reload over an edit. */
const SAVE_WAIT_MS = 10_000;

/**
 * Reload once everything this page has changed is stored. Saved first, so it leaves no copy of
 * unsaved work behind: the next load would put that copy, a whole list, over what another tab saved
 * (#723). No reload when something couldn't be saved, or while a run renders in this tab, which
 * leaving would stop.
 */
export async function reloadOnceSaved(
  reload: () => void = () => window.location.reload()
): Promise<'reloaded' | 'held' | 'unsaved'> {
  if (pageIsHeld()) return 'held';
  const save = async () => {
    const { hydrateGalleryStore, persistGalleryCache } = await import('../gallery/db-store');
    await hydrateGalleryStore();
    await persistGalleryCache();
    await flushBrowserStorageNow();
    // A save already on its way isn't waited for above: a read is answered after every write asked
    // for before it. Then an edit made meanwhile.
    await appDb?.kv.get('');
    await new Promise(resolve => setTimeout(resolve, 0));
    if (getBrowserStorageHealth().dirtyCount > 0) await flushBrowserStorageNow();
    const { lastError, dirtyCount } = getBrowserStorageHealth();
    return !lastError && dirtyCount === 0;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const saved = await Promise.race([
    save().catch(() => false),
    new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), SAVE_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!saved) return 'unsaved';
  // A run started meanwhile.
  if (pageIsHeld()) return 'held';
  reload();
  return 'reloaded';
}
