'use client';

import { useEffect } from 'react';
import { flushHeldBestJobs } from '@/lib/queue/flush-held-best';
import { isRawHealthIdle, type HeldMaxJob } from '@/lib/queue/held-max-queue';
import type { RawHealthResponse } from '@/lib/storage/shared-health-poll';

/**
 * Invisible auto-flush driver for held Best jobs (#1130).
 * Rendered once inside AppStatusLine (every variant, desk & phone) using the raw /api/health
 * payload — never useSystemTrayState.queueHealth, which coerces missing counts to 0 (#294).
 */
export default function HeldBestAutoFlush({
  rawHealth,
  heldJobs,
}: {
  rawHealth: RawHealthResponse;
  heldJobs: HeldMaxJob[];
}) {
  useEffect(() => {
    if (!isRawHealthIdle(rawHealth) || heldJobs.length === 0) {
      return;
    }
    void flushHeldBestJobs(heldJobs, { auto: true });
  }, [rawHealth, heldJobs]);
  return null;
}
