import {
  BROWSER_STORAGE_HEALTH_EVENT,
  flushBrowserStorageNow,
  getBrowserStorageHealth,
  isGallerySaveRefused,
  writeBrowserString,
} from '../storage/browser-storage';
import { STUDIO_BACKUP_LAST_EXPORT_KEY } from '../storage/studio-backup-meta';
import { dismissSystemTrayMessage, pushSystemTrayMessage } from './system-tray-messages';

export const SAVE_FAILED_TEXT =
  'This browser couldn’t save your last changes. They may be lost when you close or reload this page.';
export const SAVE_STILL_FAILED_TEXT =
  'Still not saved. Export a backup before you close or reload this page.';

/** Tries the refused saves again, the Gallery's too. True once everything is saved. */
export async function retryFailedSaves(): Promise<boolean> {
  if (isGallerySaveRefused()) {
    const { persistGalleryCache } = await import('../gallery/db-store');
    await persistGalleryCache();
  }
  await flushBrowserStorageNow();
  return !getBrowserStorageHealth().lastError;
}

/**
 * The first save the browser refuses shows one notice, which stays until it is dismissed or
 * saving works again (#642). Later failures add none; a new one after saving worked does.
 * It is shown with Activity notifications off too. Returns the stop.
 */
export function startSaveFailedNotice(): () => void {
  let shown = false;
  let noticeId: string | null = null;

  const show = (text: string) => {
    if (noticeId) dismissSystemTrayMessage(noticeId);
    noticeId = pushSystemTrayMessage({
      text,
      tone: 'danger',
      ttlMs: 0,
      always: true,
      buttons: [
        { label: 'Retry', onClick: () => void retry() },
        { label: 'Export backup', onClick: () => void exportBackup() },
      ],
    });
  };
  const check = () => {
    if (getBrowserStorageHealth().lastError) {
      if (!shown) {
        shown = true;
        show(SAVE_FAILED_TEXT);
      }
      return;
    }
    shown = false;
    if (noticeId) dismissSystemTrayMessage(noticeId);
    noticeId = null;
  };
  const retry = async () => {
    if (!(await retryFailedSaves())) show(SAVE_STILL_FAILED_TEXT);
  };
  // The backup is made from what the page holds, so the unsaved changes are in it.
  const exportBackup = async () => {
    const { downloadStudioBackup } = await import('../storage/studio-backup');
    downloadStudioBackup();
    writeBrowserString(STUDIO_BACKUP_LAST_EXPORT_KEY, String(Date.now()));
  };

  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, check);
  check();
  return () => window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, check);
}
