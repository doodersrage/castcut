import {
  BROWSER_STORAGE_HEALTH_EVENT,
  flushBrowserStorageNow,
  getBrowserStorageHealth,
  isGallerySaveRefused,
  takeLostEdits,
  writeBrowserString,
} from '../storage/browser-storage';
import { STUDIO_BACKUP_LAST_EXPORT_KEY } from '../storage/studio-backup-meta';
import { toolPageName } from '../gallery/tool-href';
import { dismissSystemTrayMessage, pushSystemTrayMessage } from './system-tray-messages';

export const SAVE_FAILED_TEXT =
  'This browser couldn’t save your last changes. They may be lost when you close or reload this page.';
export const SAVE_STILL_FAILED_TEXT =
  'Still not saved. Export a backup before you close or reload this page.';

/** What the last page's edits lost, if any (#693): each reason said once, with its pages. */
export function lostEditsText(): string {
  const why = { 'too large': [] as string[], 'newer saved': [] as string[] };
  for (const edit of takeLostEdits()) why[edit.why].push(edit.tool ?? '');
  const say = (tools: string[], reason: string) => {
    if (!tools.length) return '';
    const names = [...new Set(tools.map(toolPageName).filter(Boolean))];
    const where = names.length ? ` in ${names.join(', ')}` : '';
    return `Your last change${where} wasn’t saved before the page closed. ${reason}`;
  };
  return [
    say(why['too large'], 'It was too large to keep a copy of.'),
    say(why['newer saved'], 'Another tab or window saved newer settings.'),
  ]
    .filter(Boolean)
    .join(' ');
}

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
 * It is shown with Activity notifications off too. An edit the last page lost is said here too,
 * once, unless a save is failing now. Returns the stop.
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
    if (shown) {
      shown = false;
      if (noticeId) dismissSystemTrayMessage(noticeId);
      noticeId = null;
    }
    const lost = lostEditsText();
    if (lost)
      noticeId = pushSystemTrayMessage({ text: lost, tone: 'danger', ttlMs: 0, always: true });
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
