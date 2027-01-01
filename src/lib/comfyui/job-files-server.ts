/**
 * Whether a finished job's files are still the ones it made (#750). ComfyUI numbers its files from
 * what is in its folder: once that is cleaned, a name is given out again, and an old job's answer
 * then names another job's picture. A restored backup or a merged folder can put an older file under
 * the name too. Only a file last changed while the job ran is the job's.
 */
import { getComfyUiBaseUrl } from './client';
import { coerceComfyTimestampMs } from './render-duration';
import type { ComfyPromptStatus } from './status';
import { statComfyFile } from '@/lib/gallery/adult-seal-server';

/**
 * True only when it can be shown for every file: ComfyUI says when the job started and finished,
 * still has the file, and it was last changed between the two (the start's whole second, as a
 * file's time is given in seconds). A job that only gave an earlier job's file again isn't shown.
 * The app's own copy (input-store-server.ts) doesn't count: it is kept by name, without which job
 * it came from.
 */
export async function jobFilesAreItsOwn(
  status: Pick<
    ComfyPromptStatus,
    'status' | 'comfyUrl' | 'images' | 'executionStartedAt' | 'executionEndedAt'
  >,
  stat: typeof statComfyFile = statComfyFile
): Promise<boolean> {
  const finishedAt = coerceComfyTimestampMs(status.executionEndedAt);
  const startedAt = coerceComfyTimestampMs(status.executionStartedAt);
  if (status.status !== 'completed' || startedAt == null || finishedAt == null) return false;
  if (!status.images?.length) return false;
  const from = Math.floor(startedAt / 1000) * 1000;
  // ComfyUI gives a file's time in whole seconds, rounded up: one saved just before the job finished
  // reads as up to a second later.
  const to = Math.ceil(finishedAt / 1000) * 1000;
  try {
    const baseUrl = getComfyUiBaseUrl({ apiUrl: status.comfyUrl });
    for (const image of status.images) {
      const changedAt = await stat(baseUrl, {
        filename: image.filename,
        subfolder: image.subfolder ?? '',
        type: image.type || 'output',
      });
      if (changedAt == null || changedAt < from || changedAt > to) return false;
    }
    return true;
  } catch {
    // ComfyUI can't say: not shown to be the job's.
    return false;
  }
}
