'use client';

import { updateComfyGalleryEntryById, type ComfyGalleryEntry } from '../gallery/comfyui-gallery';
import { cancelComfyGalleryPoll } from '../gallery/comfyui-gallery-poller';
import { pushSystemTrayMessage } from '../app/system-tray-messages';
import { toastQueueOutcome } from '../app/toast';
import { cancelComfyUiJob, type ComfyQueueActionResult } from './queue-control';

export type CancelComfyGalleryJobInput = Pick<
  ComfyGalleryEntry,
  'id' | 'promptId' | 'comfyUrl' | 'status'
>;

/**
 * Cancels a pending or running gallery job: targeted interrupt + queue delete,
 * prune Comfy history so import cannot resurrect it, stop the local poller,
 * and mark the gallery entry cancelled.
 */
export async function cancelComfyGalleryJob(
  entry: CancelComfyGalleryJobInput
): Promise<ComfyQueueActionResult> {
  const promptId = entry.promptId?.trim();
  if (!promptId) {
    return { ok: false, error: 'Missing prompt id.' };
  }

  const cancelled = await cancelComfyUiJob({
    promptId,
    comfyUrl: entry.comfyUrl,
    deleteHistory: true,
  });

  cancelComfyGalleryPoll(promptId);

  updateComfyGalleryEntryById(entry.id, {
    status: 'error',
    statusMessage: 'Cancelled',
    queuePosition: null,
    progressValue: undefined,
    progressMax: undefined,
    progressNode: undefined,
    completedAt: Date.now(),
  });

  return cancelled;
}

/** What a cancel did, in words for the page: never a plain "cancelled" when it couldn't stop it. */
export const CANCEL_LEFT_RUNNING_TEXT =
  'Couldn’t stop it safely on this ComfyUI version; it will finish and be discarded.';
export const CANCEL_COULD_NOT_CHECK_TEXT =
  'Cancelled, but ComfyUI’s queue couldn’t be read; if it was already rendering, it will finish and be discarded.';

export function cancelOutcomeText(result: ComfyQueueActionResult): string {
  if (!result.ok) return result.error ?? 'Cancel failed.';
  if (result.couldNotCheck) return CANCEL_COULD_NOT_CHECK_TEXT;
  if (result.leftRunning) return CANCEL_LEFT_RUNNING_TEXT;
  return 'Job cancelled.';
}

/** The system-tray note for a cancel: a warning, not a success, when it couldn't stop it. */
export function toastCancelOutcome(result: ComfyQueueActionResult): void {
  if (!result.ok) {
    toastQueueOutcome({ ok: false, text: cancelOutcomeText(result) });
    return;
  }
  if (result.leftRunning) {
    pushSystemTrayMessage({
      text: cancelOutcomeText(result),
      tone: 'warning',
      href: '/queue',
      ttlMs: 0,
    });
    return;
  }
  toastQueueOutcome({ ok: true, text: 'Job cancelled' });
}

/** A job the player cancelled (stored as an error with this message) — not a failure. */
export function isCancelledJob(entry: { status?: string; statusMessage?: string | null }): boolean {
  return entry.status === 'error' && entry.statusMessage?.trim().toLowerCase() === 'cancelled';
}
