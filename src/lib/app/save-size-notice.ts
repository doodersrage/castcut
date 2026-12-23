import {
  BROWSER_STORAGE_HEALTH_EVENT,
  getBrowserStorageHealth,
  writeBrowserString,
} from '../storage/browser-storage';
import { SYNC_STORAGE_NAMESPACES, type StorageNamespace } from '../storage/namespaces';
import { STUDIO_BACKUP_LAST_EXPORT_KEY } from '../storage/studio-backup-meta';
import {
  getSyncStatus,
  noteNearSaid,
  saveSizeStage,
  saveSizeText,
  subscribeSyncStatus,
} from '../storage/sync-status';
import { dismissSystemTrayMessage, pushSystemTrayMessage } from './system-tray-messages';

/** Made from what the page holds, so changes the server hasn't are in it. */
export async function exportBackupNow(): Promise<void> {
  const { downloadStudioBackup } = await import('../storage/studio-backup');
  downloadStudioBackup();
  writeBrowserString(STUDIO_BACKUP_LAST_EXPORT_KEY, String(Date.now()));
}

/**
 * The corner notice for a record close to the server's size limit, or refused for its size (#771).
 * Close: once per crossing, reloads included. Refused: until it is dismissed or a save goes
 * through, and not while the browser can't save either (save-failed-notice.ts says that; "in this
 * browser only" would be wrong). Returns the stop.
 */
export function startSaveSizeNotice(): () => void {
  const shown = new Map<StorageNamespace, { stage: string; id: string | null }>();
  const check = () => {
    const browserFails = Boolean(getBrowserStorageHealth().lastError);
    for (const namespace of SYNC_STORAGE_NAMESPACES) {
      const status = getSyncStatus();
      const stage = saveSizeStage(status, namespace);
      const waits = browserFails && stage !== 'near';
      const open = shown.get(namespace);
      if (open && (open.stage !== stage || waits)) {
        if (open.id) dismissSystemTrayMessage(open.id);
        shown.delete(namespace);
      }
      const note = status.size?.[namespace];
      if (!note || !stage || waits || shown.has(namespace)) continue;
      if (stage === 'near' && note.nearSaid) continue;
      const id = pushSystemTrayMessage({
        text: saveSizeText(namespace, note, stage),
        tone: stage === 'near' ? 'warning' : 'danger',
        ttlMs: 0,
        always: true,
        buttons: [{ label: 'Export backup', onClick: () => void exportBackupNow() }],
      });
      shown.set(namespace, { stage, id });
      if (stage === 'near') noteNearSaid(namespace);
    }
  };
  const unsubscribe = subscribeSyncStatus(check);
  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, check);
  check();
  return () => {
    unsubscribe();
    window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, check);
  };
}
