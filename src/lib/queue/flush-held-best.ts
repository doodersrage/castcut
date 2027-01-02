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
  restoreClearedHeldMaxJobs,
  type HeldMaxJob,
} from '@/lib/queue/held-max-queue';

const FLUSH_LOCK_NAME = 'castcut-held-best-flush';

export type FlushHeldBestResult = {
  flushed: number;
  dropped: number;
  failed: number;
  skipped: boolean;
  error: string | null;
  message: string;
};

let inFlight = false;

/**
 * Only one tab flushes held Best jobs at a time (Web Locks API, same pattern as
 * clip-jobs-tracker.ts). When `navigator.locks` is unavailable, `hasLock` is false and
 * callers claim each job before sending (putting it back if sending fails).
 */
async function withFlushLock(
  work: (hasLock: boolean) => Promise<FlushHeldBestResult>
): Promise<FlushHeldBestResult> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks?.request) {
    return work(false);
  }
  return (await locks.request(
    FLUSH_LOCK_NAME,
    { ifAvailable: true },
    async (lock): Promise<FlushHeldBestResult> => {
      if (!lock) {
        return { flushed: 0, dropped: 0, failed: 0, skipped: true, error: null, message: '' };
      }
      return work(true);
    }
  )) as FlushHeldBestResult;
}

/**
 * Flush held Best jobs when ComfyUI is idle (or when the user presses "Flush held Best").
 * Keeps failed jobs in the held list and preserves the failure reason so callers never show
 * an error in green or lose why a job stayed held (#1130).
 */
export async function flushHeldBestJobs(
  jobs: HeldMaxJob[],
  options?: { onStatus?: (message: string | null, isError?: boolean) => void }
): Promise<FlushHeldBestResult> {
  if (jobs.length === 0 || inFlight) {
    return { flushed: 0, dropped: 0, failed: 0, skipped: true, error: null, message: '' };
  }
  inFlight = true;
  const setStatus = (msg: string | null, isError = false) => options?.onStatus?.(msg, isError);
  try {
    return await withFlushLock(async hasLock => {
      setStatus(`Flushing ${jobs.length} held Best job(s)…`, false);
      const gallery = loadComfyGallery();
      let flushed = 0;
      let dropped = 0;
      let failed = 0;
      let lastError: string | null = null;

      for (const job of jobs) {
        // Without navigator.locks, take the job out of the list before sending and restore it
        // if sending fails so two open tabs never send the same job twice (#1130).
        if (!hasLock) {
          removeHeldMaxJob(job.id);
        }
        try {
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
              if (!hasLock) restoreClearedHeldMaxJobs([job]);
              failed += 1;
              lastError = queued.error ?? 'Held generate flush failed.';
              setStatus(lastError, true);
              continue;
            }
            const { registerComfyGalleryJob } =
              await import('@/lib/gallery/comfyui-gallery-client');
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
            if (hasLock) removeHeldMaxJob(job.id);
            flushed += 1;
            continue;
          }

          const entry = gallery.find(item => item.id === job.entryId);
          if (!entry) {
            if (hasLock) removeHeldMaxJob(job.id);
            dropped += 1;
            continue;
          }
          const result =
            job.kind === 'moire'
              ? await requeueMoireCleanFromGalleryEntry(entry, {
                  qualityProfile: job.qualityProfile,
                  force: true,
                  onStatus: msg => setStatus(msg, false),
                })
              : job.kind === 'refine'
                ? await requeueRefineFromGalleryEntry(entry, {
                    qualityProfile: job.qualityProfile,
                    force: true,
                    onStatus: msg => setStatus(msg, false),
                  })
                : await requeueUpscaleFromGalleryEntry(entry, {
                    qualityProfile: job.qualityProfile,
                    force: true,
                    onStatus: msg => setStatus(msg, false),
                  });
          if (result.ok && !result.held) {
            if (hasLock) removeHeldMaxJob(job.id);
            flushed += 1;
          } else {
            if (!hasLock) restoreClearedHeldMaxJobs([job]);
            failed += 1;
            lastError =
              ('error' in result && typeof result.error === 'string' && result.error) ||
              'Held job flush failed.';
            setStatus(lastError, true);
          }
        } catch (err) {
          if (!hasLock) restoreClearedHeldMaxJobs([job]);
          failed += 1;
          lastError = err instanceof Error ? err.message : 'Held job flush failed.';
          setStatus(lastError, true);
        }
      }

      if (dropped > 0) notifyHeldMaxDropped(dropped);
      const summary = heldMaxFlushStatus(flushed, dropped);
      const message = lastError
        ? flushed > 0 || dropped > 0
          ? `${summary} (${failed} failed: ${lastError})`
          : `Could not send held Best job: ${lastError}`
        : summary;
      setStatus(message, failed > 0);
      return { flushed, dropped, failed, skipped: false, error: lastError, message };
    });
  } finally {
    inFlight = false;
  }
}
