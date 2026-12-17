import { normalizeQueueQualityProfile, type QueueQualityProfile } from './quality-profile';

/**
 * Settings → Free VRAM after Max: a finished Max job frees ComfyUI's memory. One rule for the
 * page (the gallery's completion hook) and server runs (run-free-vram-server.ts, audit B9).
 */
export function freesVramAfterMax(
  freeVramAfterMax: boolean | undefined,
  profile: QueueQualityProfile | string | null | undefined
): boolean {
  return freeVramAfterMax === true && normalizeQueueQualityProfile(profile) === 'max';
}
