/**
 * Whether a finished job's files are still the ones it made (#750). ComfyUI numbers its files from
 * what is in its folder: once that is cleaned, a name is given out again, and an old job's answer
 * then names another job's picture. A file changed after the job finished isn't the job's.
 */
import { getComfyUiBaseUrl } from './client';
import { coerceComfyTimestampMs } from './render-duration';
import type { ComfyPromptStatus } from './status';
import { statComfyFile } from '@/lib/gallery/adult-seal-server';

/**
 * True only when it can be shown for every file: ComfyUI says when the job finished, still has the
 * file, and last changed it no later. The app's own copy (input-store-server.ts) doesn't count: it
 * is kept by name, without which job it came from.
 */
export async function jobFilesAreItsOwn(
  status: Pick<ComfyPromptStatus, 'status' | 'comfyUrl' | 'images' | 'executionEndedAt'>,
  stat: typeof statComfyFile = statComfyFile
): Promise<boolean> {
  const finishedAt = coerceComfyTimestampMs(status.executionEndedAt);
  if (status.status !== 'completed' || finishedAt == null || !status.images?.length) return false;
  try {
    const baseUrl = getComfyUiBaseUrl({ apiUrl: status.comfyUrl });
    for (const image of status.images) {
      const changedAt = await stat(baseUrl, {
        filename: image.filename,
        subfolder: image.subfolder ?? '',
        type: image.type || 'output',
      });
      if (changedAt == null || changedAt > finishedAt) return false;
    }
    return true;
  } catch {
    // ComfyUI can't say: not shown to be the job's.
    return false;
  }
}
