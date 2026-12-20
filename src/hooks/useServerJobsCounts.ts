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

const noSubscription = () => () => undefined;

/**
 * Whether a feature lists the server's jobs here (Castcut's Play does; the classic Studio app
 * doesn't, and shows no "On the server" section). False on the server's render, so a page
 * rendered there and in the browser agrees until it hydrates.
 */
export function useServerJobsListed(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => serverJobsPoller().hasSource(),
    () => false
  );
}
