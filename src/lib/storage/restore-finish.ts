import { retryFailedSaves, SAVE_FAILED_TEXT } from '../app/save-failed-notice';
import { pushSystemTrayMessage } from '../app/system-tray-messages';
import { isSettingsSyncedWithServer } from '../settings/push-flush';
import { assertSavedWorkKnown } from './unread-work';

/** A restore's notice for the page after its reload. This tab only, read once. */
const RESTORE_NOTICE_KEY = 'castcut-restore-notice-v1';
const STEP_LIMIT_MS = 15_000;
/** Long enough to see that the page reloads, and for the copy's download to begin. */
const RELOAD_DELAY_MS = 600;

export const RESTORE_NOT_SENT_TEXT =
  'The backup is restored in this browser, but not on the server yet. Check that the server is running, then restore the file again.';

export const RESTORE_RELOAD_FIRST_TEXT = 'Reload this page first, then restore.';
export const RESTORE_NO_SERVER_TEXT =
  'Castcut’s server didn’t answer as it should. Check that it is running and that you are signed in, reload this page, then restore.';

/** Whether the server keeps data. Null when it doesn't say: no answer, or this page is signed out. */
async function serverKeepsData(): Promise<boolean | null> {
  try {
    const response = await fetch('/api/health', { signal: AbortSignal.timeout(STEP_LIMIT_MS) });
    const health = (await response.json()) as { storage?: { enabled?: unknown } } | null;
    const enabled = health?.storage?.enabled;
    return typeof enabled === 'boolean' ? enabled : null;
  } catch {
    return null;
  }
}

/**
 * Why a backup can't be restored on this page now; null when it can. A page that hasn't read the
 * server ("Reset local data" without a reload, a first load that failed) sends nothing, and the
 * next start takes the server's copy over the restored one. Asked before anything is changed.
 */
async function restoreRefusal(): Promise<string | null> {
  const keeps = await serverKeepsData();
  if (keeps === null) return RESTORE_NO_SERVER_TEXT;
  return keeps && !isSettingsSyncedWithServer() ? RESTORE_RELOAD_FIRST_TEXT : null;
}

async function saveEverything(): Promise<boolean> {
  const { persistGalleryCache } = await import('../gallery/db-store');
  await persistGalleryCache();
  return retryFailedSaves();
}

/** The restored copy on the server. True too where the server keeps no data. */
async function sendEverything(): Promise<boolean> {
  if ((await serverKeepsData()) === false) return true;
  const { pushSavedWorkNow } = await import('./auto-storage-sync');
  return (await pushSavedWorkNow({ restored: true })).pushed;
}

/** What `run` says; false when it breaks off or takes longer than `limitMs`. */
async function inTime(run: () => Promise<boolean>, limitMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>(resolve => {
    timer = setTimeout(() => resolve(false), limitMs);
  });
  try {
    return await Promise.race([run().catch(() => false), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * After a backup was restored: once this browser has stored it and the server has it, the page
 * reloads by itself, so the next start adds the Shorts and shots the server still has before anyone
 * writes over them. Not stored, or not in time: no reload, which could lose the restore. Not sent:
 * none either, as another device's later copy could go over it. Throws what to say.
 */
export async function reloadAfterRestore(
  notice: string,
  {
    save = saveEverything,
    send = sendEverything,
    limitMs = STEP_LIMIT_MS,
    delayMs = RELOAD_DELAY_MS,
    reload = () => window.location.reload(),
  } = {}
): Promise<void> {
  if (!(await inTime(save, limitMs))) throw new Error(SAVE_FAILED_TEXT);
  if (!(await inTime(send, limitMs))) throw new Error(RESTORE_NOT_SENT_TEXT);
  try {
    window.sessionStorage.setItem(RESTORE_NOTICE_KEY, notice);
  } catch {
    // Private mode: the notice was on the page before the reload.
  }
  setTimeout(reload, delayMs);
}

/**
 * Restores a backup: `restore` puts it in this browser and returns what to add to `notice` ('' none),
 * then the page reloads. Returns the whole notice, which is shown after the reload too. Where it
 * can't be done yet, nothing is changed and it throws why.
 */
export async function restoreThenReload(
  restore: () => string | void,
  notice: string,
  options?: Parameters<typeof reloadAfterRestore>[1]
): Promise<string> {
  // Saved work that couldn't be read says so itself; a reload alone doesn't help there.
  assertSavedWorkKnown();
  const refusal = await restoreRefusal();
  if (refusal) throw new Error(refusal);
  const said = `${notice}${restore() ?? ''}`;
  await reloadAfterRestore(said, options);
  return said;
}

/** Shows the notice a restore left for this page, once. */
export function showRestoreNotice(): void {
  try {
    const text = window.sessionStorage.getItem(RESTORE_NOTICE_KEY);
    if (!text) return;
    window.sessionStorage.removeItem(RESTORE_NOTICE_KEY);
    pushSystemTrayMessage({ text, tone: 'success', always: true });
  } catch {
    // Private mode: nothing was left.
  }
}
