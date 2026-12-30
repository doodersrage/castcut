'use client';

import { useEffect } from 'react';
import { startSaveFailedNotice } from '@/lib/app/save-failed-notice';
import { initBrowserStorage } from '@/lib/storage/browser-storage';

/**
 * Eager IndexedDB hydrate — settings/history must not read stale localStorage mirrors. And the
 * notice for a save the browser refuses.
 */
export default function BrowserStorageInit() {
  useEffect(() => {
    void initBrowserStorage();
    return startSaveFailedNotice();
  }, []);

  return null;
}
