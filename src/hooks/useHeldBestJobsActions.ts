'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { flushHeldBestJobs } from '@/lib/queue/flush-held-best';
import type { HeldMaxJob } from '@/lib/queue/held-max-queue';
import { loadSettingsCache, saveSharedSettings } from '@/lib/settings/cache';

/**
 * Shared state and actions for held Best jobs (jobs waiting for ComfyUI to be idle).
 * Automatic flushing lives once in AppStatusLine so it works on every page (#1130).
 */
export function useHeldBestJobsActions(options: {
  onStatus: (message: string | null, isError?: boolean) => void;
  onFlushed?: () => void;
}) {
  const { onStatus, onFlushed } = options;
  const [holdMaxUntilIdle, setHoldMaxUntilIdle] = useState(false);
  const [flushing, setFlushing] = useState(false);
  const onStatusRef = useRef(onStatus);
  const onFlushedRef = useRef(onFlushed);
  useEffect(() => {
    onStatusRef.current = onStatus;
    onFlushedRef.current = onFlushed;
  });
  useEffect(() => {
    scheduleAfterCommit(() => {
      setHoldMaxUntilIdle(loadSettingsCache().shared.holdMaxUntilIdle === true);
    });
  }, []);

  const toggleHoldMax = useCallback((next: boolean) => {
    setHoldMaxUntilIdle(next);
    const shared = loadSettingsCache().shared;
    saveSharedSettings({ ...shared, holdMaxUntilIdle: next });
  }, []);

  const flushHeldJobs = useCallback(async (jobs: HeldMaxJob[]) => {
    if (jobs.length === 0) return;
    setFlushing(true);
    try {
      await flushHeldBestJobs(jobs, {
        onStatus: (msg, isError) => onStatusRef.current(msg, isError),
      });
    } finally {
      setFlushing(false);
      onFlushedRef.current?.();
    }
  }, []);

  return {
    holdMaxUntilIdle,
    setHoldMaxUntilIdle,
    flushing,
    toggleHoldMax,
    flushHeldJobs,
  };
}
