import { ADULT_GENERATOR_TOOL } from '@/lib/adult/adult-check-needed';
import { queueRatingOf } from '@/lib/adult/queue-rating';
import { pushAppToast } from '@/lib/app/toast';
import { postComfyUiPrompt } from '@/lib/comfyui/queue-request';
import {
  requeueMoireCleanFromGalleryEntry,
  requeueRefineFromGalleryEntry,
  requeueUpscaleFromGalleryEntry,
} from '@/lib/comfyui/requeue';
import { refreshSharedHealth } from '@/lib/storage/shared-health-poll';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import {
  awaitFullGalleryHydration,
  galleryReadState,
  getGalleryEntryById,
} from '@/lib/gallery/db-store';
import { scheduleComfyGalleryPoll } from '@/lib/gallery/comfyui-gallery-poller';
import { flushBrowserStorageNow, reloadBrowserStorageKeys } from '@/lib/storage/browser-storage';
import {
  HELD_MAX_JOBS_STORAGE_KEY,
  heldJobRegistration,
  heldMaxFlushStatus,
  listHeldMaxJobs,
  notifyHeldMaxDropped,
  isRawHealthIdle,
  mergeHeldMaxJobs,
  removeHeldMaxJob,
  replaceHeldMaxJobs,
  type HeldMaxJob,
} from '@/lib/queue/held-max-queue';

const FLUSH_LOCK_NAME = 'castcut-held-best-flush';
export const AUTO_FLUSH_RETRY_COOLDOWN_MS = 5 * 60_000;

export type FlushHeldBestResult = {
  flushed: number;
  dropped: number;
  failed: number;
  heldAgain: boolean;
  skipped: boolean;
  error: string | null;
  message: string;
};

let inFlight = false;
const failedAtByJob = new Map<string, { at: number; reason: string }>();
const cooldownAtByJob = new Map<string, number>();
const LOCK_STEP_TIMEOUT_MS = 15_000;
const toastedByJob = new Map<string, string>();
type WhyHeld = { failed: string } | 'not in Gallery' | 'Gallery unread';
const whyHeldByJob = new Map<string, WhyHeld>();

function keptNote(reasons: readonly (WhyHeld | undefined)[]): string {
  const missing = reasons.filter(reason => reason === 'not in Gallery').length;
  const unread = reasons.filter(reason => reason === 'Gallery unread').length;
  return [
    missing === 1 ? "1 kept: its picture isn't in your Gallery." : '',
    missing > 1 ? `${missing} kept: their pictures aren't in your Gallery.` : '',
    unread > 0 ? `${unread} kept: the Gallery couldn't be fully read.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** For Queue (desk and phone): why the jobs that are held now weren't sent, if that is known. */
export function getLastHeldBestFlushError(): string | null {
  const reasons = listHeldMaxJobs().map(job => whyHeldByJob.get(job.id));
  const failed = new Set(
    reasons.flatMap(reason => (typeof reason === 'object' ? [reason.failed] : []))
  );
  return [...failed, keptNote(reasons)].filter(Boolean).join(' ') || null;
}

/** Test helper: clear in-memory cooldowns and dedupe maps between test cases. */
export function resetHeldBestFlushState(): void {
  inFlight = false;
  failedAtByJob.clear();
  cooldownAtByJob.clear();
  toastedByJob.clear();
  whyHeldByJob.clear();
}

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
        return {
          flushed: 0,
          dropped: 0,
          failed: 0,
          heldAgain: false,
          skipped: true,
          error: null,
          message: '',
        };
      }
      return work(true);
    }
  )) as FlushHeldBestResult;
}

function isJobCoolingDown(jobId: string, now: number): boolean {
  const fail = failedAtByJob.get(jobId);
  if (fail && now - fail.at < AUTO_FLUSH_RETRY_COOLDOWN_MS) return true;
  const cool = cooldownAtByJob.get(jobId);
  return cool !== undefined && now - cool < AUTO_FLUSH_RETRY_COOLDOWN_MS;
}

function withStepTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, ms);
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
    promise.then(
      value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

async function putBackHeldMaxJob(job: HeldMaxJob): Promise<void> {
  await reloadBrowserStorageKeys([HELD_MAX_JOBS_STORAGE_KEY]);
  replaceHeldMaxJobs(mergeHeldMaxJobs([job], listHeldMaxJobs()));
  await flushBrowserStorageNow();
}

async function removeAndFlushHeldMaxJob(id: string): Promise<void> {
  await reloadBrowserStorageKeys([HELD_MAX_JOBS_STORAGE_KEY]);
  removeHeldMaxJob(id);
  await flushBrowserStorageNow();
}

function noteAutoFailure(jobId: string, reason: string, now: number): void {
  failedAtByJob.set(jobId, { at: now, reason });
  whyHeldByJob.set(jobId, { failed: reason });
  if (toastedByJob.get(jobId) !== reason) {
    toastedByJob.set(jobId, reason);
    pushAppToast({ tone: 'danger', text: `Held Best job could not be sent: ${reason}` });
  }
}

/**
 * Flush held Best jobs when ComfyUI is idle (or when the user presses "Flush held Best").
 * - Reads the latest stored list inside the lock and before each job so stale tabs or Clear held
 *   never send removed jobs.
 * - Automatic flushes back off for 5 minutes after a failure (manual flushes retry at once).
 * - `result.held` (ComfyUI became busy again) is not a failure: the job stays and the loop stops.
 */
export async function flushHeldBestJobs(
  requestedJobs?: HeldMaxJob[],
  options?: {
    auto?: boolean;
    now?: () => number;
    onStatus?: (message: string | null, isError?: boolean) => void;
  }
): Promise<FlushHeldBestResult> {
  const auto = options?.auto === true;
  const nowFn = options?.now ?? Date.now;
  if (inFlight) {
    const busyMessage = auto ? '' : 'Already sending held Best jobs.';
    if (!auto) options?.onStatus?.(busyMessage, false);
    return {
      flushed: 0,
      dropped: 0,
      failed: 0,
      heldAgain: false,
      skipped: true,
      error: null,
      message: busyMessage,
    };
  }
  if (requestedJobs && requestedJobs.length === 0) {
    return {
      flushed: 0,
      dropped: 0,
      failed: 0,
      heldAgain: false,
      skipped: true,
      error: null,
      message: '',
    };
  }
  if (auto) {
    const nowBefore = nowFn();
    // The list in memory, not the page's: nobody tells a page that another tab sent its job, and
    // asking ComfyUI for a job that is gone gives the page a new answer, and so asks again.
    const candidateList = listHeldMaxJobs();
    if (candidateList.every(job => isJobCoolingDown(job.id, nowBefore))) {
      return {
        flushed: 0,
        dropped: 0,
        failed: 0,
        heldAgain: false,
        skipped: true,
        error: null,
        message: '',
      };
    }
  }
  inFlight = true;
  const setStatus = (msg: string | null, isError = false) => options?.onStatus?.(msg, isError);
  try {
    return await withFlushLock(async hasLock => {
      // Automatic flush: re-read ComfyUI health inside the lock so a stale idle reading from
      // up to 20s ago never sends onto a busy queue (#1130).
      if (auto) {
        const freshHealth = await withStepTimeout(
          refreshSharedHealth({ force: true }),
          LOCK_STEP_TIMEOUT_MS
        );
        if (!isRawHealthIdle(freshHealth)) {
          return {
            flushed: 0,
            dropped: 0,
            failed: 0,
            heldAgain: false,
            skipped: true,
            error: null,
            message: '',
          };
        }
      }
      // Reload from IndexedDB inside the lock so another tab's removals are seen (#1131/#1130).
      if (!(await reloadBrowserStorageKeys([HELD_MAX_JOBS_STORAGE_KEY]))) {
        return {
          flushed: 0,
          dropped: 0,
          failed: 0,
          heldAgain: false,
          skipped: true,
          error: null,
          message: '',
        };
      }
      // Read the stored list fresh inside the lock so a tab waiting with an old list never
      // re-sends jobs another tab already flushed (#1130).
      const storedNow = listHeldMaxJobs();
      const now = nowFn();
      const jobs = auto ? storedNow.filter(job => !isJobCoolingDown(job.id, now)) : storedNow;
      if (jobs.length === 0) {
        return {
          flushed: 0,
          dropped: 0,
          failed: 0,
          heldAgain: false,
          skipped: true,
          error: null,
          message: '',
        };
      }

      setStatus(`Flushing ${jobs.length} held Best job(s)…`, false);
      const needsGallery = jobs.some(job => job.kind !== 'generate');
      if (needsGallery) await withStepTimeout(awaitFullGalleryHydration(), LOCK_STEP_TIMEOUT_MS);
      const gallery = loadComfyGallery();
      let flushed = 0;
      let dropped = 0;
      let failed = 0;
      const kept: WhyHeld[] = [];
      const keep = (jobId: string, why: WhyHeld) => {
        kept.push(why);
        whyHeldByJob.set(jobId, why);
      };
      let heldAgain = false;
      let lastError: string | null = null;

      for (const job of jobs) {
        // Re-check right before each job: Clear held or another tab may have removed it (#1130).
        if (!(await reloadBrowserStorageKeys([HELD_MAX_JOBS_STORAGE_KEY]))) {
          break;
        }
        if (!listHeldMaxJobs().some(item => item.id === job.id)) {
          continue;
        }
        // Without navigator.locks, take the job out of the list before sending and restore it
        // if sending fails so two open tabs never send the same job twice (#1130).
        if (!hasLock) {
          removeHeldMaxJob(job.id);
          await flushBrowserStorageNow();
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
              if (!hasLock) {
                await putBackHeldMaxJob(job);
                await flushBrowserStorageNow();
              }
              failed += 1;
              lastError = queued.error ?? 'Held generate flush failed.';
              if (auto) noteAutoFailure(job.id, lastError, nowFn());
              else failedAtByJob.set(job.id, { at: nowFn(), reason: lastError });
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
            if (hasLock) await removeAndFlushHeldMaxJob(job.id);
            failedAtByJob.delete(job.id);
            cooldownAtByJob.delete(job.id);
            toastedByJob.delete(job.id);
            whyHeldByJob.delete(job.id);
            flushed += 1;
            continue;
          }

          const fullEntry = getGalleryEntryById(job.entryId);
          const entry = gallery.find(item => item.id === job.entryId);
          if (!entry) {
            if (fullEntry) {
              // Entry exists, just not in the visible Gallery list: keep and wait 5 min on auto (#1130).
              if (!hasLock) await putBackHeldMaxJob(job);
              if (auto) cooldownAtByJob.set(job.id, nowFn());
              keep(job.id, 'not in Gallery');
              continue;
            }
            if (galleryReadState() === 'all') {
              if (hasLock) await removeAndFlushHeldMaxJob(job.id);
              dropped += 1;
              continue;
            }
            // Gallery is not fully read yet: never drop a held enhancement job (#1130).
            if (!hasLock) await putBackHeldMaxJob(job);
            if (auto) cooldownAtByJob.set(job.id, nowFn());
            keep(job.id, 'Gallery unread');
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
          if (result.ok && result.held) {
            // ComfyUI became busy again halfway: not a failure; keep the job and stop for now.
            if (!hasLock) {
              await putBackHeldMaxJob(job);
              await flushBrowserStorageNow();
            }
            if (auto) cooldownAtByJob.set(job.id, nowFn());
            heldAgain = true;
            break;
          }
          if (result.ok) {
            if (hasLock) await removeAndFlushHeldMaxJob(job.id);
            failedAtByJob.delete(job.id);
            cooldownAtByJob.delete(job.id);
            toastedByJob.delete(job.id);
            whyHeldByJob.delete(job.id);
            flushed += 1;
          } else {
            if (!hasLock) {
              await putBackHeldMaxJob(job);
              await flushBrowserStorageNow();
            }
            failed += 1;
            lastError =
              ('error' in result && typeof result.error === 'string' && result.error) ||
              'Held job flush failed.';
            if (auto) noteAutoFailure(job.id, lastError, nowFn());
            else failedAtByJob.set(job.id, { at: nowFn(), reason: lastError });
            setStatus(lastError, true);
          }
        } catch (err) {
          if (!hasLock) {
            await putBackHeldMaxJob(job);
            await flushBrowserStorageNow();
          }
          failed += 1;
          lastError = err instanceof Error ? err.message : 'Held job flush failed.';
          if (auto) noteAutoFailure(job.id, lastError, nowFn());
          else failedAtByJob.set(job.id, { at: nowFn(), reason: lastError });
          setStatus(lastError, true);
        }
      }

      const note = keptNote(kept);
      if (dropped > 0) notifyHeldMaxDropped(dropped);
      const summary = heldMaxFlushStatus(flushed, dropped);
      const baseMessage = lastError
        ? flushed > 0 || dropped > 0
          ? `${summary} (${failed} failed: ${lastError})`
          : `Could not send held Best job: ${lastError}`
        : summary;
      const message = note
        ? flushed > 0 || dropped > 0 || lastError
          ? `${baseMessage} ${note}`
          : note
        : baseMessage;
      await flushBrowserStorageNow();
      setStatus(message, failed > 0);
      return { flushed, dropped, failed, heldAgain, skipped: false, error: lastError, message };
    });
  } finally {
    inFlight = false;
  }
}
