'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { ADULT_GENERATOR_TOOL } from '@/lib/adult/adult-check-needed';
import { queueRatingOf } from '@/lib/adult/queue-rating';
import { postComfyUiPrompt } from '@/lib/comfyui/queue-request';
import {
  requeueMoireCleanFromGalleryEntry,
  requeueRefineFromGalleryEntry,
  requeueUpscaleFromGalleryEntry,
} from '@/lib/comfyui/requeue';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { scheduleComfyGalleryPoll } from '@/lib/gallery/comfyui-gallery-poller';
import {
  heldJobRegistration,
  heldMaxFlushStatus,
  notifyHeldMaxDropped,
  removeHeldMaxJob,
  type HeldMaxJob,
} from '@/lib/queue/held-max-queue';
import { loadSettingsCache, saveSharedSettings } from '@/lib/settings/cache';

/**
 * Shared state and actions for held Best jobs (jobs waiting for ComfyUI to be idle).
 * Used by both desk QueueOrchestrationPanel and phone MobileQueueTool (#1121).
 */
export function useHeldBestJobsActions(options: {
  onStatus: (message: string | null) => void;
  onFlushed?: () => void;
}) {
  const { onStatus, onFlushed } = options;
  const [holdMaxUntilIdle, setHoldMaxUntilIdle] = useState(false);
  const [flushing, setFlushing] = useState(false);
  const flushingRef = useRef(false);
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
    if (jobs.length === 0 || flushingRef.current) {
      return;
    }
    const setStatus = (msg: string | null) => onStatusRef.current(msg);
    flushingRef.current = true;
    setFlushing(true);
    setStatus(`Flushing ${jobs.length} held Best job(s)…`);
    const gallery = loadComfyGallery();
    let flushed = 0;
    let dropped = 0;
    try {
      for (const job of jobs) {
        if (job.kind === 'generate') {
          const { guardQueueQualityForVram } = await import('@/lib/queue/vram-queue-guard');
          const vramGuard = await guardQueueQualityForVram({
            profile: job.qualityProfile,
            runtime: job.comfy,
          });
          const rating = queueRatingOf({
            rating: job.rating,
            tool: job.adultGenerator === true ? ADULT_GENERATOR_TOOL : job.tool,
          });
          const queued = await postComfyUiPrompt({
            prompt: job.prompt,
            negativePrompt: job.negativePrompt,
            model: job.model,
            params: job.params,
            ...(rating ? { rating } : {}),
            ...(job.repeatOf ? { repeatOf: job.repeatOf } : {}),
            ...(vramGuard.runtime
              ? { comfy: vramGuard.runtime }
              : job.comfy
                ? { comfy: job.comfy }
                : {}),
          });
          if (!queued.ok || !queued.promptId) {
            queued.releaseLiveSocket();
            setStatus(queued.error ?? 'Held generate flush failed.');
            continue;
          }
          const { registerComfyGalleryJob } = await import('@/lib/gallery/comfyui-gallery-client');
          registerComfyGalleryJob({
            promptId: queued.promptId,
            ...heldJobRegistration(job, id => gallery.some(item => item.id === id)),
            negativePrompt: job.negativePrompt,
            model: job.model,
            comfyUrl: queued.comfyUrl ?? 'http://127.0.0.1:8188',
            clientId: queued.clientId,
            queueParams: job.params,
            queueQualityProfile: job.qualityProfile,
          });
          void scheduleComfyGalleryPoll(queued.promptId, {
            comfyUrl: queued.comfyUrl ?? 'http://127.0.0.1:8188',
            clientId: queued.clientId,
          });
          queued.releaseLiveSocket();
          removeHeldMaxJob(job.id);
          flushed += 1;
          continue;
        }

        const entry = gallery.find(item => item.id === job.entryId);
        if (!entry) {
          removeHeldMaxJob(job.id);
          dropped += 1;
          continue;
        }
        const result =
          job.kind === 'moire'
            ? await requeueMoireCleanFromGalleryEntry(entry, {
                qualityProfile: job.qualityProfile,
                force: true,
                onStatus: setStatus,
              })
            : job.kind === 'refine'
              ? await requeueRefineFromGalleryEntry(entry, {
                  qualityProfile: job.qualityProfile,
                  force: true,
                  onStatus: setStatus,
                })
              : await requeueUpscaleFromGalleryEntry(entry, {
                  qualityProfile: job.qualityProfile,
                  force: true,
                  onStatus: setStatus,
                });
        if (result.ok && !result.held) {
          removeHeldMaxJob(job.id);
          flushed += 1;
        }
      }
      if (dropped > 0) notifyHeldMaxDropped(dropped);
      setStatus(heldMaxFlushStatus(flushed, dropped));
    } finally {
      flushingRef.current = false;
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
