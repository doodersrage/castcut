import { readBrowserValue, removeBrowserKey, writeBrowserValue } from '../storage/browser-storage';
import type { WorkflowParamValues } from '../comfyui/config';

export const LAST_FAILED_QUEUE_KEY = 'comfy-last-failed-queue-v1';
export const RETRY_LAST_FAILED_QUEUE_EVENT = 'comfy-retry-last-failed-queue';

export type LastFailedQueuePayload = {
  prompt: string;
  negativePrompt?: string;
  model?: string;
  tool?: string;
  queueParams?: WorkflowParamValues;
  workflowJson?: string;
  galleryEntryId?: string;
  savedAt: number;
};

export function saveLastFailedQueue(payload: Omit<LastFailedQueuePayload, 'savedAt'>): void {
  if (typeof window === 'undefined' || !payload.prompt?.trim()) {
    return;
  }
  writeBrowserValue(LAST_FAILED_QUEUE_KEY, {
    ...payload,
    prompt: payload.prompt.trim(),
    savedAt: Date.now(),
  } satisfies LastFailedQueuePayload);
}

export function loadLastFailedQueue(): LastFailedQueuePayload | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const raw = readBrowserValue<Partial<LastFailedQueuePayload>>(LAST_FAILED_QUEUE_KEY);
  if (!raw?.prompt?.trim()) {
    return null;
  }
  return {
    prompt: raw.prompt.trim(),
    negativePrompt: raw.negativePrompt,
    model: raw.model,
    tool: raw.tool,
    queueParams: raw.queueParams,
    workflowJson: raw.workflowJson,
    galleryEntryId: raw.galleryEntryId,
    savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : Date.now(),
  };
}

export function clearLastFailedQueue(): void {
  removeBrowserKey(LAST_FAILED_QUEUE_KEY);
}

/** How long a Retry pressed before the tray listens still runs once it does. */
export const RETRY_PENDING_MS = 10_000;

// The tray (SystemTray) runs the retry, and it loads after the page (a deferred chunk). A
// Retry pressed before it listens is kept for a few seconds and handed over once it does;
// before, it was lost (the Gallery's "Retry last failed" did nothing while the page loaded).
// The same hold as the jobs panel's press (system-tray-panel.ts).
let retryListening = 0;
let pendingRetryAt: number | null = null;

export function requestRetryLastFailedQueue(now = Date.now()): void {
  if (typeof window === 'undefined') {
    return;
  }
  if (retryListening === 0) {
    pendingRetryAt = now;
    return;
  }
  window.dispatchEvent(new Event(RETRY_LAST_FAILED_QUEUE_EVENT));
}

/**
 * The tray listens for Retry; one pressed before it listened (within a few seconds) runs at
 * once, and only once (several presses then are one retry). One pressed longer ago is not run:
 * `onExpired` is told, so the person can be asked to press again. Returns the way to stop
 * listening.
 */
export function listenRetryLastFailedQueue(
  onRetry: () => void,
  options: { onExpired?: () => void; now?: number } = {}
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  const now = options.now ?? Date.now();
  const handler = () => onRetry();
  window.addEventListener(RETRY_LAST_FAILED_QUEUE_EVENT, handler);
  retryListening += 1;
  const asked = pendingRetryAt;
  pendingRetryAt = null;
  if (asked !== null) {
    if (now - asked <= RETRY_PENDING_MS) onRetry();
    else options.onExpired?.();
  }
  return () => {
    retryListening = Math.max(0, retryListening - 1);
    window.removeEventListener(RETRY_LAST_FAILED_QUEUE_EVENT, handler);
  };
}

type RetryOutcome = { ok: boolean; message: string };
let retryInFlight: Promise<RetryOutcome> | null = null;

/**
 * Runs the retry unless one is already running: overlapping presses make one requeue, not two.
 * Returns null while one runs. `run` is for tests.
 */
export function retryLastFailedQueueOnce(
  run: () => Promise<RetryOutcome> = () => retryLastFailedQueue()
): Promise<RetryOutcome> | null {
  if (retryInFlight) return null;
  const running = run().finally(() => {
    retryInFlight = null;
  });
  retryInFlight = running;
  return running;
}

/** Re-queue the last failed prompt (gallery entry preferred, else rebuilt job). */
export async function retryLastFailedQueue(options?: {
  onStatus?: (message: string) => void;
}): Promise<{ ok: boolean; message: string }> {
  const payload = loadLastFailedQueue();
  if (!payload) {
    return { ok: false, message: 'No failed queue to retry.' };
  }

  if (payload.galleryEntryId?.trim()) {
    const { getGalleryEntryById } = await import('../gallery/db-store');
    const entry = getGalleryEntryById(payload.galleryEntryId.trim());
    if (entry) {
      const { requeueComfyJobFromEntry } = await import('../comfyui/requeue');
      const result = await requeueComfyJobFromEntry(entry, {
        newSeed: false,
        exactGraph: true,
        onStatus: options?.onStatus,
      });
      if (result.ok) {
        clearLastFailedQueue();
        return {
          ok: true,
          message: result.promptId
            ? `Retried · prompt_id ${result.promptId}`
            : 'Retried last failed queue.',
        };
      }
      return { ok: false, message: result.error ?? 'Retry failed.' };
    }
  }

  const { requeueComfyJob } = await import('../comfyui/requeue');
  const result = await requeueComfyJob({
    prompt: payload.prompt,
    negativePrompt: payload.negativePrompt,
    model: payload.model,
    tool: payload.tool,
    queueParams: payload.queueParams,
    workflowJson: payload.workflowJson,
    onStatus: options?.onStatus,
  });
  if (result.ok) {
    clearLastFailedQueue();
    return {
      ok: true,
      message: result.promptId
        ? `Retried · prompt_id ${result.promptId}`
        : 'Retried last failed queue.',
    };
  }
  return { ok: false, message: result.error ?? 'Retry failed.' };
}
