'use client';

import { useEffect } from 'react';
import { startSaveFailedNotice } from '@/lib/app/save-failed-notice';
import { startUnreadWorkNotice } from '@/lib/app/unread-work-notice';
import { initBrowserStorage } from '@/lib/storage/browser-storage';

/**
 * Eager IndexedDB hydrate — settings/history must not read stale localStorage mirrors. And the
 * notices for a save the browser refuses, and for saved work it couldn't read.
 */
export default function BrowserStorageInit() {
  useEffect(() => {
    void initBrowserStorage();
    const stops = [startSaveFailedNotice(), startUnreadWorkNotice()];
    return () => stops.forEach(stop => stop());
  }, []);

  return null;
}
