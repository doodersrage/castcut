'use client';

import { useCallback, useSyncExternalStore } from 'react';
import {
  serverJobsPoller,
  SERVER_JOBS_UNKNOWN,
  type ServerJobsSnapshot,
} from '@/lib/app/server-jobs-poll';

const unknownOnServer = () => SERVER_JOBS_UNKNOWN;

/**
 * The server's long jobs, counted (lib/app/server-jobs-poll.ts: one poller for the page).
 * `open`: this view shows the jobs, so they are asked for every 4 s while it does.
 * `unknown` until the first answer, and with no source registered (the classic Studio app).
 */
export function useServerJobsCounts(options: { open?: boolean } = {}): ServerJobsSnapshot {
  const open = options.open === true;
  const subscribe = useCallback(
    (onChange: () => void) => serverJobsPoller().subscribe(() => onChange(), { open }),
    [open]
  );
  return useSyncExternalStore(subscribe, () => serverJobsPoller().snapshot(), unknownOnServer);
}
