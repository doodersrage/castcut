'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { exportBackupNow } from '@/lib/app/save-size-notice';
import {
  describeSyncStatus,
  getServerSyncStatus,
  getSyncStatus,
  subscribeSyncStatus,
} from '@/lib/storage/sync-status';

const TONE_CLASS = {
  ok: 'text-[var(--text-muted)]',
  none: 'text-[var(--text-muted)]',
  waiting: 'text-[var(--text-secondary)]',
  error: 'text-[var(--tint-danger-text)] font-medium',
} as const;

/** "Synced 2 min ago" / "Couldn't reach the server…" for Settings → Server storage. */
export function SyncStatusLine() {
  const status = useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getServerSyncStatus);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const { text, tone, backup } = describeSyncStatus(status, now);
  return (
    <>
      <p
        className={`mt-1 text-sm ${TONE_CLASS[tone]}`}
        data-testid="sync-status-line"
        data-tone={tone}
        role="status"
      >
        {text}
      </p>
      {backup ? (
        <Button variant="secondary" className="mt-2" onClick={() => void exportBackupNow()}>
          Export backup
        </Button>
      ) : null}
    </>
  );
}
