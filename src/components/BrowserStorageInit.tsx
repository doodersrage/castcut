'use client';

import { useEffect } from 'react';
import { startSaveFailedNotice } from '@/lib/app/save-failed-notice';
import { startSaveSizeNotice } from '@/lib/app/save-size-notice';
import { initBrowserStorage } from '@/lib/storage/browser-storage';

/**
 * Eager IndexedDB hydrate — settings/history must not read stale localStorage mirrors. And the
 * notices for a save the browser refuses, and for one that is too big for the server.
 */
export default function BrowserStorageInit() {
  useEffect(() => {
    void initBrowserStorage();
    const stops = [startSaveFailedNotice(), startSaveSizeNotice()];
    return () => stops.forEach(stop => stop());
  }, []);

  return null;
}
