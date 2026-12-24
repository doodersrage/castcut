import {
  BROWSER_STORAGE_HEALTH_EVENT,
  getBrowserStorageHealth,
  writeBrowserString,
} from '../storage/browser-storage';
import { SYNC_STORAGE_NAMESPACES, type StorageNamespace } from '../storage/namespaces';
import { STUDIO_BACKUP_LAST_EXPORT_KEY } from '../storage/studio-backup-meta';
import { saveLimits, saveMegabytes } from '../storage/save-size';
import {
  getSyncStatus,
  hasRoomAdvice,
  noteNearSaid,
  recordName,
  saveSizeStage,
  subscribeSyncStatus,
} from '../storage/sync-status';
import { dismissSystemTrayMessage, pushSystemTrayMessage } from './system-tray-messages';
import { serverStoragePath } from './ui-labels';

/** The corner's short words; Settings → Server storage has them in full (saveSizeText). */
export function saveSizeCornerText(
  namespace: StorageNamespace,
  bytes: number,
  stage: 'too-big' | 'proxy' | 'near'
): string {
  const { name, are } = recordName(namespace);
  const max = saveMegabytes(saveLimits.max);
  if (stage === 'near') {
    const lead = hasRoomAdvice(namespace) ? 'How to make room' : 'More';
    return `Your ${name} ${are} close to the most one save can hold: ${saveMegabytes(bytes, Math.floor)} of ${max} MB. Export a backup. ${lead}: ${serverStoragePath()}.`;
  }
  const what =
    stage === 'too-big'
      ? `Your ${name} ${are} too big to save to the server (${saveMegabytes(bytes, Math.ceil)} of ${max} MB).`
      : `A proxy in front of the server refused your ${name} as too big (${saveMegabytes(bytes)} MB).`;
  return `${what} Your latest changes aren’t there yet. Export a backup. More: ${serverStoragePath()}.`;
}

/** Made from what the page holds, so changes the server hasn't are in it. */
export async function exportBackupNow(): Promise<void> {
  const { downloadStudioBackup } = await import('../storage/studio-backup');
  downloadStudioBackup();
  writeBrowserString(STUDIO_BACKUP_LAST_EXPORT_KEY, String(Date.now()));
}

/**
 * The corner notice for a record close to the server's size limit, or refused for its size (#771).
 * Close: once per crossing, reloads included. Refused: until it is dismissed or a save goes
 * through, and not while the browser can't save either (save-failed-notice.ts says that, and is
 * the more urgent). Returns the stop.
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
        text: saveSizeCornerText(namespace, note.bytes, stage),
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
