'use client';

import { useEffect } from 'react';
import { flushHeldBestJobs } from '@/lib/queue/flush-held-best';
import { isComfyQueueIdle, type HeldMaxJob } from '@/lib/queue/held-max-queue';

/**
 * Invisible auto-flush driver for held Best jobs (#1130).
 * Rendered once inside AppStatusLine so it runs on every page using the shared health poll.
 */
export default function HeldBestAutoFlush({
  comfyOk,
  queueHealth,
  heldJobs,
}: {
  comfyOk: boolean;
  queueHealth: { ok?: boolean; queueRunning?: number; queuePending?: number } | null;
  heldJobs: HeldMaxJob[];
}) {
  useEffect(() => {
    if (!comfyOk || !queueHealth?.ok || !isComfyQueueIdle(queueHealth) || heldJobs.length === 0) {
      return;
    }
    void flushHeldBestJobs(heldJobs, { auto: true });
  }, [comfyOk, queueHealth, heldJobs]);
  return null;
}
