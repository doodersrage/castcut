'use client';

import { useEffect } from 'react';
import { startSaveFailedNotice } from '@/lib/app/save-failed-notice';
import { startUnreadWorkNotice } from '@/lib/app/unread-work-notice';
import { showRestoreNotice } from '@/lib/storage/restore-finish';
import { initBrowserStorage } from '@/lib/storage/browser-storage';

/**
 * Eager IndexedDB hydrate — settings/history must not read stale localStorage mirrors. And the
 * notices for a save the browser refuses or saved work it couldn't read (#715, #722).
 */
export default function BrowserStorageInit() {
  useEffect(() => {
    void initBrowserStorage();
    showRestoreNotice();
    const stopSave = startSaveFailedNotice();
    const stopUnread = startUnreadWorkNotice();
    return () => {
      stopSave();
      stopUnread();
    };
  }, []);

  return null;
}
